/**
 * Client-side Web Audio slicer, speech-optimized WAV encoder, AND
 * sample-accurate zero-bleed precomputed cut playback engine.
 *
 * 1) Prevents HTTP 413 (Request Entity Too Large) on Cloud Run / proxies by slicing
 *    focused windows or compact mono speech chunks (< 8 MB each) for AI endpoints.
 * 2) Precomputes exact trimmed AudioBuffer cuts [startSec..endSec] (with 4ms fade-in
 *    and 6ms fade-out) and plays them through AudioBufferSourceNode so cut playback
 *    NEVER bleeds ("לזלוג") past endSec and replays instantaneously from cache.
 */

export const MAX_AI_AUDIO_BYTES = 8 * 1024 * 1024; // 8 MB safe ceiling (under proxy & inline limits)
const DEFAULT_SPEECH_RATE = 16000; // 16 kHz mono 16-bit PCM = 32 KB/sec (~1.92 MB/min)

interface CachedDecode {
  key: string;
  buffer: AudioBuffer;
}

interface CachedCutBuffer {
  key: string;
  buffer: AudioBuffer;
  startSec: number;
  endSec: number;
}

const decodeCache: CachedDecode[] = [];
const cutBufferCache: CachedCutBuffer[] = [];
const pendingDecodes = new Map<string, Promise<AudioBuffer>>();

let sharedAudioCtx: AudioContext | null = null;

function getSharedAudioContext(): AudioContext {
  const AudioCtx =
    window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Browser Web Audio API is unavailable.');
  }
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

export async function decodeAudioBlobCached(blob: Blob, filename: string): Promise<AudioBuffer> {
  const key = `${filename}|${blob.size}|${blob.type}`;
  const hit = decodeCache.find((c) => c.key === key);
  if (hit) {
    // Move to front (LRU)
    const idx = decodeCache.indexOf(hit);
    if (idx > 0) {
      decodeCache.splice(idx, 1);
      decodeCache.unshift(hit);
    }
    return hit.buffer;
  }

  const inflight = pendingDecodes.get(key);
  if (inflight) return inflight;

  const task = (async () => {
    const ctx = getSharedAudioContext();
    const ab = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(ab.slice(0));
    decodeCache.unshift({ key, buffer: decoded });
    if (decodeCache.length > 4) decodeCache.pop();
    return decoded;
  })();

  pendingDecodes.set(key, task);
  try {
    return await task;
  } finally {
    pendingDecodes.delete(key);
  }
}

/**
 * Precompute and cache an exact sample-accurate trimmed AudioBuffer for [startSec..endSec].
 * Samples outside [startSec..endSec] are physically omitted, and tiny 4ms fade-in / 6ms fade-out
 * ramps eliminate clicks while guaranteeing ZERO audio bleed past endSec.
 */
export function precomputeCutAudioBuffer(
  sourceBuffer: AudioBuffer,
  sourceKey: string,
  startSec: number,
  endSec: number,
): { buffer: AudioBuffer; startSec: number; endSec: number; durationSec: number } {
  const sr = sourceBuffer.sampleRate;
  const safeStart = Math.max(0, Math.min(sourceBuffer.duration - 0.02, Number.isFinite(startSec) ? startSec : 0));
  const safeEnd = Math.max(
    safeStart + 0.04,
    Math.min(sourceBuffer.duration, Number.isFinite(endSec) ? endSec : safeStart + 0.8),
  );
  const cutKey = `${sourceKey}|${safeStart.toFixed(3)}-${safeEnd.toFixed(3)}`;
  const hit = cutBufferCache.find((c) => c.key === cutKey);
  if (hit) {
    const idx = cutBufferCache.indexOf(hit);
    if (idx > 0) {
      cutBufferCache.splice(idx, 1);
      cutBufferCache.unshift(hit);
    }
    return {
      buffer: hit.buffer,
      startSec: hit.startSec,
      endSec: hit.endSec,
      durationSec: hit.buffer.duration,
    };
  }

  const startSample = Math.max(0, Math.min(sourceBuffer.length - 1, Math.floor(safeStart * sr)));
  const endSample = Math.max(startSample + 1, Math.min(sourceBuffer.length, Math.ceil(safeEnd * sr)));
  const frameCount = Math.max(1, endSample - startSample);

  const ctx = getSharedAudioContext();
  const trimmed = ctx.createBuffer(sourceBuffer.numberOfChannels, frameCount, sr);

  // Subtle 4ms fade-in and 6ms fade-out to prevent edge pops with zero bleed
  const fadeInSamples = Math.min(Math.floor(sr * 0.004), Math.floor(frameCount / 4));
  const fadeOutSamples = Math.min(Math.floor(sr * 0.006), Math.floor(frameCount / 3));

  for (let ch = 0; ch < sourceBuffer.numberOfChannels; ch++) {
    const src = sourceBuffer.getChannelData(ch);
    const dst = trimmed.getChannelData(ch);
    dst.set(src.subarray(startSample, startSample + frameCount));

    for (let i = 0; i < fadeInSamples; i++) {
      const gain = 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, fadeInSamples)));
      dst[i] *= gain;
    }
    for (let i = 0; i < fadeOutSamples; i++) {
      const idx = frameCount - 1 - i;
      const gain = 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, fadeOutSamples)));
      dst[idx] *= gain;
    }
  }

  const entry: CachedCutBuffer = { key: cutKey, buffer: trimmed, startSec: safeStart, endSec: safeEnd };
  cutBufferCache.unshift(entry);
  if (cutBufferCache.length > 48) cutBufferCache.pop();

  return {
    buffer: trimmed,
    startSec: safeStart,
    endSec: safeEnd,
    durationSec: trimmed.duration,
  };
}

/**
 * Prewarm a cut's decoded & trimmed AudioBuffer in the background so playback starts in 0ms.
 */
export async function prewarmCutAudio(
  blob: Blob,
  filename: string,
  startSec: number,
  endSec: number,
): Promise<void> {
  try {
    const full = await decodeAudioBlobCached(blob, filename);
    const key = `${filename}|${blob.size}|${blob.type}`;
    precomputeCutAudioBuffer(full, key, startSec, endSec);
  } catch {
    // Non-fatal; fallback playback handles unsupported codecs
  }
}

export interface ActiveCutPlaybackHandle {
  stop: () => void;
  setPlaybackRate: (rate: number) => void;
}

/**
 * Play a precomputed exact audio cut via Web Audio AudioBufferSourceNode.
 * Guarantees 0ms bleed past endSec (samples beyond endSec do not exist in the played buffer).
 */
export async function playPrecomputedCut(opts: {
  blob: Blob;
  filename: string;
  startSec: number;
  endSec: number;
  playbackRate?: number;
  loop?: boolean;
  onStart?: (info: { startSec: number; endSec: number; durationSec: number }) => void;
  onProgress?: (info: { progress: number; currentSec: number }) => void;
  onEnded?: () => void;
}): Promise<ActiveCutPlaybackHandle> {
  const full = await decodeAudioBlobCached(opts.blob, opts.filename);
  const sourceKey = `${opts.filename}|${opts.blob.size}|${opts.blob.type}`;
  const cut = precomputeCutAudioBuffer(full, sourceKey, opts.startSec, opts.endSec);

  const ctx = getSharedAudioContext();
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }

  const source = ctx.createBufferSource();
  source.buffer = cut.buffer;
  source.loop = Boolean(opts.loop);
  let rate = opts.playbackRate && Number.isFinite(opts.playbackRate) ? opts.playbackRate : 1;
  source.playbackRate.value = rate;
  source.connect(ctx.destination);

  let stopped = false;
  let rafId: number | null = null;
  let lastCtxTime = ctx.currentTime;
  let elapsedBufferSec = 0;

  const cleanup = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  source.onended = () => {
    cleanup();
    if (!stopped) {
      stopped = true;
      opts.onProgress?.({ progress: 1, currentSec: cut.endSec });
      opts.onEnded?.();
    }
  };

  opts.onStart?.({ startSec: cut.startSec, endSec: cut.endSec, durationSec: cut.durationSec });
  source.start(0);

  const tick = () => {
    if (stopped) return;
    const now = ctx.currentTime;
    const dt = Math.max(0, now - lastCtxTime);
    lastCtxTime = now;
    elapsedBufferSec += dt * rate;
    if (source.loop && cut.durationSec > 0) {
      elapsedBufferSec = elapsedBufferSec % cut.durationSec;
    }
    const clamped = Math.max(0, Math.min(cut.durationSec, elapsedBufferSec));
    const pct = cut.durationSec > 0 ? clamped / cut.durationSec : 1;
    opts.onProgress?.({
      progress: pct,
      currentSec: cut.startSec + clamped,
    });
    if (!stopped) {
      rafId = requestAnimationFrame(tick);
    }
  };
  rafId = requestAnimationFrame(tick);

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      cleanup();
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // already stopped
      }
    },
    setPlaybackRate: (nextRate: number) => {
      if (stopped || !Number.isFinite(nextRate) || nextRate <= 0) return;
      const now = ctx.currentTime;
      elapsedBufferSec += Math.max(0, now - lastCtxTime) * rate;
      lastCtxTime = now;
      rate = nextRate;
      source.playbackRate.value = nextRate;
    },
  };
}

/**
 * Downsample and encode a slice [startSec..endSec] of an AudioBuffer to mono WAV.
 * Uses 16-bit PCM by default (32 KB/s at 16kHz), or 8-bit unsigned PCM if needed for very long clips.
 */
export function encodeAudioSliceToWav(
  buffer: AudioBuffer,
  startSec: number,
  endSec: number,
  targetSampleRate = DEFAULT_SPEECH_RATE,
  bitsPerSample: 16 | 8 = 16,
): { blob: Blob; offsetSec: number; durationSec: number } {
  const safeStart = Math.max(0, Math.min(buffer.duration, startSec));
  const safeEnd = Math.max(safeStart + 0.1, Math.min(buffer.duration, endSec));
  const sliceDuration = safeEnd - safeStart;

  const srcRate = buffer.sampleRate;
  const srcStartIdx = Math.floor(safeStart * srcRate);
  const srcEndIdx = Math.min(buffer.length, Math.ceil(safeEnd * srcRate));
  const srcLen = Math.max(1, srcEndIdx - srcStartIdx);

  const outRate = Math.min(srcRate, targetSampleRate);
  const ratio = srcRate / outRate;
  const outLen = Math.max(1, Math.floor(srcLen / ratio));

  // Mix down all channels to mono
  const channels: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }
  const chCount = Math.max(1, channels.length);

  const bytesPerSample = bitsPerSample === 8 ? 1 : 2;
  const dataBytes = outLen * bytesPerSample;
  const wavBuffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(wavBuffer);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, outRate, true);
  view.setUint32(28, outRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let writeOff = 44;
  for (let i = 0; i < outLen; i++) {
    const srcPos = srcStartIdx + i * ratio;
    const idx0 = Math.min(buffer.length - 1, Math.floor(srcPos));
    const idx1 = Math.min(buffer.length - 1, idx0 + 1);
    const frac = srcPos - Math.floor(srcPos);

    let sample = 0;
    for (let c = 0; c < chCount; c++) {
      const ch = channels[c];
      sample += ch[idx0] * (1 - frac) + ch[idx1] * frac;
    }
    sample /= chCount;
    const clamped = Math.max(-1, Math.min(1, sample));

    if (bitsPerSample === 8) {
      view.setUint8(writeOff, Math.round((clamped + 1) * 127.5));
      writeOff += 1;
    } else {
      view.setInt16(writeOff, clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff), true);
      writeOff += 2;
    }
  }

  return {
    blob: new Blob([wavBuffer], { type: 'audio/wav' }),
    offsetSec: Number(safeStart.toFixed(3)),
    durationSec: Number(sliceDuration.toFixed(3)),
  };
}

/**
 * Encode a slice [startSec..endSec] guaranteed <= maxBytes by stepping down sample rate / bit depth
 * (16kHz 16-bit -> 12kHz 16-bit -> 8kHz 16-bit -> 8kHz 8-bit) when a segment is unusually long (> 220s).
 * Returns null only if even 8kHz 8-bit exceeds maxBytes (~16 min).
 */
export function encodeSliceUnderLimit(
  buffer: AudioBuffer,
  startSec: number,
  endSec: number,
  maxBytes = MAX_AI_AUDIO_BYTES,
): { blob: Blob; offsetSec: number; durationSec: number } | null {
  const safeStart = Math.max(0, Math.min(buffer.duration, startSec));
  const safeEnd = Math.max(safeStart + 0.1, Math.min(buffer.duration, endSec));
  const span = safeEnd - safeStart;
  const candidates: Array<{ rate: number; bits: 16 | 8 }> = [
    { rate: 16000, bits: 16 },
    { rate: 12000, bits: 16 },
    { rate: 8000, bits: 16 },
    { rate: 8000, bits: 8 },
  ];
  for (const c of candidates) {
    const estBytes = 44 + Math.ceil(span * c.rate) * (c.bits / 8);
    if (estBytes <= maxBytes) {
      return encodeAudioSliceToWav(buffer, safeStart, safeEnd, c.rate, c.bits);
    }
  }
  return null;
}

/**
 * Downsample an entire AudioBuffer into a single WAV guaranteed <= maxBytes by choosing
 * the highest speech sample rate (16kHz -> 12kHz -> 8kHz, 16-bit -> 8-bit) that fits.
 * Returns null if the recording is too long even for 8kHz 8-bit (~16 min) and must be chunked.
 */
export function encodeWholeBufferUnderLimit(
  buffer: AudioBuffer,
  maxBytes = MAX_AI_AUDIO_BYTES,
): { blob: Blob; durationSec: number } | null {
  const res = encodeSliceUnderLimit(buffer, 0, buffer.duration, maxBytes);
  return res ? { blob: res.blob, durationSec: res.durationSec } : null;
}

export function wavFilenameFor(origFilename: string, suffix?: string): string {
  const base = (origFilename || 'clip').replace(/\.[^.]+$/, '');
  return `${base}${suffix ? `_${suffix}` : ''}.wav`;
}

/**
 * Acoustic speech-envelope alignment for AI word timestamps.
 *
 * Multimodal LLMs routinely get relative word lengths & spacing right but anticipate
 * spoken onsets by ~0.25–0.75s (marking words early in the preceding silence).
 * This computes a 10ms RMS + positive onset-flux envelope directly from the decoded
 * AudioBuffer, finds the optimal global time shift delta in [-0.35s, +1.15s] that maximizes
 * energy inside words and onset alignment at speech bursts, shifts the segment cleanly,
 * and trims leading dead silence off each word start.
 */
export function alignWordTimingsToAudioBuffer<
  T extends { word: string; start: number; end: number },
>(
  buffer: AudioBuffer,
  words: T[],
  opts?: {
    minShiftSec?: number;
    maxShiftSec?: number;
  },
): { words: T[]; shiftSec: number; start: number; end: number } {
  if (!words.length || !buffer || buffer.duration <= 0.1) {
    const s = words[0]?.start ?? 0;
    const e = words[words.length - 1]?.end ?? s;
    return { words, shiftSec: 0, start: s, end: e };
  }

  const minShift = opts?.minShiftSec ?? -0.35;
  const maxShift = opts?.maxShiftSec ?? 1.15;
  const frameSec = 0.01; // 10ms resolution
  const sr = buffer.sampleRate;
  const frameSamples = Math.max(1, Math.floor(sr * frameSec));
  const dur = buffer.duration;

  const rawStart = Math.max(0, words[0].start);
  const rawEnd = Math.min(dur, Math.max(rawStart + 0.1, words[words.length - 1].end));
  const winStart = Math.max(0, rawStart + Math.min(-0.6, minShift - 0.3));
  const winEnd = Math.min(dur, rawEnd + Math.max(1.4, maxShift + 0.3));
  const totalFrames = Math.max(10, Math.ceil((winEnd - winStart) / frameSec));

  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;

  // 1. Compute 10ms RMS energy envelope in [winStart..winEnd]
  const rms = new Float32Array(totalFrames);
  const sortedRms: number[] = [];
  for (let f = 0; f < totalFrames; f++) {
    const t0 = winStart + f * frameSec;
    const idx0 = Math.max(0, Math.min(buffer.length - 1, Math.floor(t0 * sr)));
    const idx1 = Math.min(buffer.length, idx0 + frameSamples);
    let sumSq = 0;
    const count = Math.max(1, idx1 - idx0);
    for (let i = idx0; i < idx1; i++) {
      const v = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
      sumSq += v * v;
    }
    const val = Math.sqrt(sumSq / count);
    rms[f] = val;
    sortedRms.push(val);
  }
  sortedRms.sort((a, b) => a - b);
  const noiseFloor = sortedRms[Math.floor(sortedRms.length * 0.15)] || 0.001;
  const peakLevel = sortedRms[Math.floor(sortedRms.length * 0.96)] || 0.05;
  const dynRange = Math.max(0.004, peakLevel - noiseFloor);
  // Speech threshold (just above background room noise)
  const speechThresh = noiseFloor + dynRange * 0.14;

  // Normalized speech activity [0..1] + positive onset flux [0..1]
  const activity = new Float32Array(totalFrames);
  const onsetFlux = new Float32Array(totalFrames);
  for (let f = 0; f < totalFrames; f++) {
    const norm = Math.max(0, Math.min(1, (rms[f] - noiseFloor) / dynRange));
    // Soft speech gate: strongly rewards active speech, penalizes silence
    activity[f] = rms[f] >= speechThresh ? Math.pow(norm, 0.55) : -0.45;
  }
  for (let f = 2; f < totalFrames; f++) {
    const prevAvg = 0.5 * (rms[f - 1] + rms[f - 2]);
    const diff = rms[f] - prevAvg;
    if (diff > 0 && rms[f] >= speechThresh) {
      onsetFlux[f] = Math.min(1, diff / (dynRange * 0.35));
    }
  }

  // Identify burst onsets in the AI transcript (word 0 + any word preceded by a pause >= 0.14s)
  const burstStarts: number[] = [];
  for (let i = 0; i < words.length; i++) {
    if (i === 0 || words[i].start - words[i - 1].end >= 0.14) {
      burstStarts.push(words[i].start);
    }
  }

  const timeToFrame = (t: number) => Math.round((t - winStart) / frameSec);

  // 2. Search global shift delta in [minShift..maxShift] in 10ms steps
  let bestShift = 0;
  let bestScore = -Infinity;
  const stepSec = 0.01;
  for (let delta = minShift; delta <= maxShift + 1e-6; delta += stepSec) {
    let score = 0;

    // A) Energy inside predicted word spans vs pauses
    for (let i = 0; i < words.length; i++) {
      const s = words[i].start + delta;
      const e = words[i].end + delta;
      if (s < 0 || e > dur) {
        score -= 2.0;
        continue;
      }
      const f0 = Math.max(0, Math.min(totalFrames - 1, timeToFrame(s)));
      const f1 = Math.max(f0 + 1, Math.min(totalFrames, timeToFrame(e)));
      let wordSum = 0;
      for (let f = f0; f < f1; f++) wordSum += activity[f];
      score += wordSum / Math.max(1, f1 - f0);

      // Reward silence inside explicit inter-word pauses (>= 0.22s)
      if (i > 0) {
        const gapStart = words[i - 1].end + delta + 0.04;
        const gapEnd = s - 0.04;
        if (gapEnd - gapStart >= 0.14) {
          const g0 = Math.max(0, Math.min(totalFrames - 1, timeToFrame(gapStart)));
          const g1 = Math.max(g0 + 1, Math.min(totalFrames, timeToFrame(gapEnd)));
          let gapSilence = 0;
          for (let f = g0; f < g1; f++) {
            gapSilence += rms[f] < speechThresh ? 0.45 : -0.35;
          }
          score += (gapSilence / Math.max(1, g1 - g0)) * 0.9;
        }
      }
    }

    // B) Onset alignment: speech-burst starts should align with positive acoustic onset flux
    //    AND immediately follow quieter frames (silence -> consonant transition)
    for (const bs of burstStarts) {
      const f = timeToFrame(bs + delta);
      if (f < 2 || f >= totalFrames - 2) continue;
      const localOnset = Math.max(onsetFlux[f - 1], onsetFlux[f], onsetFlux[f + 1]);
      const preQuiet = rms[Math.max(0, f - 3)] < speechThresh && rms[Math.max(0, f - 2)] < speechThresh ? 0.55 : 0;
      const postSpeech = rms[Math.min(totalFrames - 1, f + 2)] >= speechThresh ? 0.45 : -0.45;
      score += (localOnset * 1.4 + preQuiet + postSpeech) * 1.1;
    }

    // Mild regularization so we don't jump wildly on flat/noisy recordings, with slight preference
    // for small positive shifts only when acoustic score clearly improves
    const penalty = delta < 0 ? Math.abs(delta) * 0.35 : Math.max(0, delta - 0.7) * 0.25;
    score -= penalty;

    if (score > bestScore) {
      bestScore = score;
      bestShift = delta;
    }
  }

  // Only apply the shift if it meaningfully beats delta = 0
  let zeroScore = 0;
  {
    for (let i = 0; i < words.length; i++) {
      const f0 = Math.max(0, Math.min(totalFrames - 1, timeToFrame(words[i].start)));
      const f1 = Math.max(f0 + 1, Math.min(totalFrames, timeToFrame(words[i].end)));
      let wordSum = 0;
      for (let f = f0; f < f1; f++) wordSum += activity[f];
      zeroScore += wordSum / Math.max(1, f1 - f0);
    }
    for (const bs of burstStarts) {
      const f = timeToFrame(bs);
      if (f >= 2 && f < totalFrames - 2) {
        const localOnset = Math.max(onsetFlux[f - 1], onsetFlux[f], onsetFlux[f + 1]);
        const preQuiet = rms[Math.max(0, f - 3)] < speechThresh && rms[Math.max(0, f - 2)] < speechThresh ? 0.55 : 0;
        const postSpeech = rms[Math.min(totalFrames - 1, f + 2)] >= speechThresh ? 0.45 : -0.45;
        zeroScore += (localOnset * 1.4 + preQuiet + postSpeech) * 1.1;
      }
    }
  }

  const appliedShift = bestScore > zeroScore + 0.12 ? Number(bestShift.toFixed(2)) : 0;

  // 3. Apply global shift + gentle per-word leading-silence trim (max +0.12s) while preserving monotonicity
  const shifted = words.map((w) => {
    let s = Math.max(0, Math.min(dur - 0.05, w.start + appliedShift));
    let e = Math.max(s + 0.05, Math.min(dur, w.end + appliedShift));

    // If word start falls in dead silence and actual speech begins within the next 0.12s, trim leading silence
    const fStart = Math.max(0, Math.min(totalFrames - 1, timeToFrame(s)));
    const fEnd = Math.max(fStart + 1, Math.min(totalFrames - 1, timeToFrame(e)));
    if (rms[fStart] < speechThresh) {
      const maxTrimFrames = Math.min(12, Math.floor((fEnd - fStart) * 0.45));
      for (let k = 1; k <= maxTrimFrames; k++) {
        if (rms[fStart + k] >= speechThresh) {
          // Leave 20ms natural consonant onset margin
          const trimmedFrame = Math.max(fStart, fStart + k - 2);
          s = Math.max(0, winStart + trimmedFrame * frameSec);
          break;
        }
      }
    }
    if (e < s + 0.05) e = Math.min(dur, s + 0.05);
    return {
      ...w,
      start: Number(s.toFixed(2)),
      end: Number(e.toFixed(2)),
    };
  });

  // Enforce strict monotonicity
  for (let i = 1; i < shifted.length; i++) {
    if (shifted[i].start < shifted[i - 1].start) {
      shifted[i].start = shifted[i - 1].start;
    }
    if (shifted[i].end < shifted[i].start + 0.05) {
      shifted[i].end = Number(Math.min(dur, shifted[i].start + 0.05).toFixed(2));
    }
  }

  return {
    words: shifted,
    shiftSec: appliedShift,
    start: shifted[0].start,
    end: shifted[shifted.length - 1].end,
  };
}
