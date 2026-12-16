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

interface CachedCutBuffer {
  key: string;
  buffer: AudioBuffer;
  startSec: number;
  endSec: number;
}

const decodeCache = new Map<string, AudioBuffer>();
const cutBufferCache = new Map<string, CachedCutBuffer>();
const pendingDecodes = new Map<string, Promise<AudioBuffer>>();
const waveformPeaksCache = new WeakMap<AudioBuffer, Map<string, Float32Array>>();
const MAX_DECODE_CACHE = 24;
const MAX_CUT_BUFFER_CACHE = 256;
const MAX_PEAKS_PER_BUFFER = 24;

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
  const hit = decodeCache.get(key);
  if (hit) {
    decodeCache.delete(key);
    decodeCache.set(key, hit);
    return hit;
  }

  const inflight = pendingDecodes.get(key);
  if (inflight) return inflight;

  const task = (async () => {
    const ctx = getSharedAudioContext();
    const ab = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(ab.slice(0));
    decodeCache.set(key, decoded);
    if (decodeCache.size > MAX_DECODE_CACHE) {
      const oldestKey = decodeCache.keys().next().value;
      if (oldestKey !== undefined) decodeCache.delete(oldestKey);
    }
    return decoded;
  })();

  pendingDecodes.set(key, task);
  try {
    return await task;
  } finally {
    pendingDecodes.delete(key);
  }
}

export const DEFAULT_CUT_PAD_BEFORE_SEC = 0.045; // 45ms natural breath lead-in before word onset a
export const DEFAULT_CUT_PAD_AFTER_SEC = 0.065; // 65ms natural release decay after word offset b
export const EXACT_CUT_STORAGE_KEY = 'naghada_exact_cut_playback';

export function getExactCutPlaybackPref(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(EXACT_CUT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setExactCutPlaybackPref(exact: boolean): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(EXACT_CUT_STORAGE_KEY, exact ? '1' : '0');
    }
  } catch {
    // ignore storage errors
  }
}

/**
 * Extract normalized [0..1] amplitude peaks for a time slice [startSec..endSec] of a decoded AudioBuffer.
 * Fast enough to re-run interactively on zoom/pan at 60fps.
 */
export function extractWaveformPeaks(
  sourceBuffer: AudioBuffer,
  startSec: number,
  endSec: number,
  barCount = 240,
): Float32Array {
  const count = Math.max(8, Math.min(2048, Math.floor(barCount)));
  const clampedStart = Math.max(0, startSec);
  const clampedEnd = Math.min(sourceBuffer.duration, endSec);
  const peakKey = `${clampedStart.toFixed(3)}|${clampedEnd.toFixed(3)}|${count}`;
  let perBuf = waveformPeaksCache.get(sourceBuffer);
  const hit = perBuf?.get(peakKey);
  if (hit) {
    perBuf!.delete(peakKey);
    perBuf!.set(peakKey, hit);
    return hit;
  }

  const out = new Float32Array(count);
  const ch = sourceBuffer.getChannelData(0);
  if (!ch || ch.length === 0) return out;
  const sr = sourceBuffer.sampleRate;
  const s0 = Math.max(0, Math.min(ch.length - 1, Math.floor(clampedStart * sr)));
  const s1 = Math.max(s0 + 1, Math.min(ch.length, Math.ceil(clampedEnd * sr)));
  const span = Math.max(1, s1 - s0);
  const samplesPerBar = span / count;

  let maxPeak = 0.001;
  for (let i = 0; i < count; i++) {
    const a = s0 + Math.floor(i * samplesPerBar);
    const b = Math.min(s1, Math.max(a + 1, s0 + Math.floor((i + 1) * samplesPerBar)));
    const stride = Math.max(1, Math.floor((b - a) / 64));
    let peak = 0;
    for (let j = a; j < b; j += stride) {
      const v = Math.abs(ch[j]);
      if (v > peak) peak = v;
    }
    out[i] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }
  const inv = 1 / maxPeak;
  for (let i = 0; i < count; i++) {
    out[i] = Math.max(0.03, out[i] * inv);
  }
  if (!perBuf) {
    perBuf = new Map<string, Float32Array>();
    waveformPeaksCache.set(sourceBuffer, perBuf);
  }
  perBuf.set(peakKey, out);
  if (perBuf.size > MAX_PEAKS_PER_BUFFER) {
    const oldest = perBuf.keys().next().value;
    if (oldest !== undefined) perBuf.delete(oldest);
  }
  return out;
}

/**
 * Precompute and cache a sample-accurate buffered AudioBuffer for an exact word cut [startSec..endSec].
 * - In Padded mode (default): buffers 45ms before startSec and 65ms after endSec with smooth outside-word
 *   cosine fades so isolated words sound completely natural.
 * - In Exact mode (exact: true or padBeforeSec=0 & padAfterSec=0): 0ms widening outside [startSec..endSec],
 *   with only a 2ms anti-click micro-taper strictly inside the cut bounds for precise manual boundary auditing.
 */
export function precomputeCutAudioBuffer(
  sourceBuffer: AudioBuffer,
  sourceKey: string,
  startSec: number,
  endSec: number,
  opts?: {
    padBeforeSec?: number;
    padAfterSec?: number;
    exact?: boolean;
  },
): {
  buffer: AudioBuffer;
  startSec: number;
  endSec: number;
  wordStartSec: number;
  wordEndSec: number;
  durationSec: number;
} {
  const sr = sourceBuffer.sampleRate;
  const wordStart = Math.max(0, Math.min(sourceBuffer.duration - 0.02, Number.isFinite(startSec) ? startSec : 0));
  const wordEnd = Math.max(
    wordStart + 0.04,
    Math.min(sourceBuffer.duration, Number.isFinite(endSec) ? endSec : wordStart + 0.8),
  );
  const useExact = opts?.exact ?? getExactCutPlaybackPref();
  const padBefore = Math.max(0, opts?.padBeforeSec ?? (useExact ? 0 : DEFAULT_CUT_PAD_BEFORE_SEC));
  const padAfter = Math.max(0, opts?.padAfterSec ?? (useExact ? 0 : DEFAULT_CUT_PAD_AFTER_SEC));

  const bufStart = Math.max(0, wordStart - padBefore);
  const bufEnd = Math.min(sourceBuffer.duration, wordEnd + padAfter);

  const cutKey = `${sourceKey}|${wordStart.toFixed(3)}-${wordEnd.toFixed(3)}|${padBefore.toFixed(3)}-${padAfter.toFixed(3)}`;
  const hit = cutBufferCache.get(cutKey);
  if (hit) {
    cutBufferCache.delete(cutKey);
    cutBufferCache.set(cutKey, hit);
    return {
      buffer: hit.buffer,
      startSec: hit.startSec,
      endSec: hit.endSec,
      wordStartSec: wordStart,
      wordEndSec: wordEnd,
      durationSec: hit.buffer.duration,
    };
  }

  const startSample = Math.max(0, Math.min(sourceBuffer.length - 1, Math.floor(bufStart * sr)));
  const endSample = Math.max(startSample + 1, Math.min(sourceBuffer.length, Math.ceil(bufEnd * sr)));
  const frameCount = Math.max(1, endSample - startSample);

  const ctx = getSharedAudioContext();
  const trimmed = ctx.createBuffer(sourceBuffer.numberOfChannels, frameCount, sr);

  const prePadSamples = Math.max(0, Math.round((wordStart - bufStart) * sr));
  const postPadSamples = Math.max(0, Math.round((bufEnd - wordEnd) * sr));
  const isZeroPad = padBefore <= 0.0005 && padAfter <= 0.0005;

  const fadeInSamples = isZeroPad
    ? Math.min(Math.floor(sr * 0.002), Math.floor(frameCount / 8))
    : prePadSamples >= Math.floor(sr * 0.008)
      ? Math.min(Math.max(Math.floor(sr * 0.008), prePadSamples - Math.floor(sr * 0.006)), Math.floor(frameCount / 3))
      : Math.min(Math.floor(sr * 0.004), Math.floor(frameCount / 4));

  const fadeOutSamples = isZeroPad
    ? Math.min(Math.floor(sr * 0.002), Math.floor(frameCount / 8))
    : postPadSamples >= Math.floor(sr * 0.012)
      ? Math.min(Math.max(Math.floor(sr * 0.012), postPadSamples - Math.floor(sr * 0.01)), Math.floor(frameCount / 2))
      : Math.min(Math.floor(sr * 0.006), Math.floor(frameCount / 3));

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

  const entry: CachedCutBuffer = { key: cutKey, buffer: trimmed, startSec: bufStart, endSec: bufEnd };
  cutBufferCache.set(cutKey, entry);
  if (cutBufferCache.size > MAX_CUT_BUFFER_CACHE) {
    const oldestKey = cutBufferCache.keys().next().value;
    if (oldestKey !== undefined) cutBufferCache.delete(oldestKey);
  }

  return {
    buffer: trimmed,
    startSec: bufStart,
    endSec: bufEnd,
    wordStartSec: wordStart,
    wordEndSec: wordEnd,
    durationSec: trimmed.duration,
  };
}

/**
 * Prewarm a cut's decoded & buffered AudioBuffer in the background so playback starts in 0ms.
 */
export async function prewarmCutAudio(
  blob: Blob,
  filename: string,
  startSec: number,
  endSec: number,
  exact?: boolean,
): Promise<void> {
  try {
    const full = await decodeAudioBlobCached(blob, filename);
    const key = `${filename}|${blob.size}|${blob.type}`;
    precomputeCutAudioBuffer(full, key, startSec, endSec, { exact });
  } catch {
    // Non-fatal; fallback playback handles unsupported codecs
  }
}

/**
 * Pre-decode a full recording and precompute its default overview waveform peaks so
 * opening Audio Studio or Word Cut Studio renders instantaneously without a decode spinner.
 */
export async function prewarmRecordingAudio(
  blob: Blob,
  filename: string,
  cuts?: Array<{ startSec: number; endSec: number; exact?: boolean }>,
): Promise<void> {
  try {
    const full = await decodeAudioBlobCached(blob, filename);
    // Precompute standard waveform overview peak resolution
    extractWaveformPeaks(full, 0, full.duration, 360);
    if (cuts && cuts.length > 0) {
      const key = `${filename}|${blob.size}|${blob.type}`;
      for (const c of cuts) {
        precomputeCutAudioBuffer(full, key, c.startSec, c.endSec, { exact: c.exact });
      }
    }
  } catch {
    // Non-fatal; unsupported codecs fall back cleanly
  }
}

export interface ActiveCutPlaybackHandle {
  stop: () => void;
  setPlaybackRate: (rate: number) => void;
}

/**
 * Play a precomputed audio cut via Web Audio AudioBufferSourceNode.
 * Respects Exact (0ms widening) vs Padded (45ms/65ms cushion) mode globally or per call.
 */
export async function playPrecomputedCut(opts: {
  blob: Blob;
  filename: string;
  startSec: number;
  endSec: number;
  padBeforeSec?: number;
  padAfterSec?: number;
  exact?: boolean;
  playbackRate?: number;
  loop?: boolean;
  onStart?: (info: { startSec: number; endSec: number; durationSec: number }) => void;
  onProgress?: (info: { progress: number; currentSec: number }) => void;
  onEnded?: () => void;
}): Promise<ActiveCutPlaybackHandle> {
  const full = await decodeAudioBlobCached(opts.blob, opts.filename);
  const sourceKey = `${opts.filename}|${opts.blob.size}|${opts.blob.type}`;
  const cut = precomputeCutAudioBuffer(full, sourceKey, opts.startSec, opts.endSec, {
    padBeforeSec: opts.padBeforeSec,
    padAfterSec: opts.padAfterSec,
    exact: opts.exact,
  });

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

export interface WordTimingAnchor {
  word: string;
  start: number;
  end: number;
}

function foldAnchorToken(raw: string): string {
  return (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f\u0591-\u05C7]/g, '')
    .replace(/^[,.;:!?()[\]"'״׳—–\-+]+|[,.;:!?()[\]"'״׳—–\-+]+$/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Acoustic speech-envelope + verified-cut anchor alignment for AI word timestamps.
 *
 * Fixes both constant AI delay/anticipation and cumulative clock drift across longer
 * segments:
 * 1. If verified word cuts (`anchors`) exist for the segment, matches them monotonically
 *    to the word list and applies offset (1 anchor) or piecewise-linear time warping
 *    (2+ anchors) so every surrounding word is calibrated to the true acoustic clock.
 * 2. Otherwise (or for residual shift), searches a symmetric [-1.15s, +1.15s] window
 *    using a unified 10ms RMS + high-frequency consonant onset-flux score.
 * 3. Pulls late word starts BACKWARD onto the true consonant onset (when AI landed
 *    mid-vowel) and trims dead silence forward, while keeping verified anchor words
 *    locked strictly to their exact cut [start, end].
 */
export function alignWordTimingsToAudioBuffer<
  T extends { word: string; start: number; end: number },
>(
  buffer: AudioBuffer,
  words: T[],
  opts?: {
    minShiftSec?: number;
    maxShiftSec?: number;
    anchors?: WordTimingAnchor[];
  },
): { words: T[]; shiftSec: number; start: number; end: number; anchorsApplied: number } {
  if (!words.length || !buffer || buffer.duration <= 0.1) {
    const s = words[0]?.start ?? 0;
    const e = words[words.length - 1]?.end ?? s;
    return { words, shiftSec: 0, start: s, end: e, anchorsApplied: 0 };
  }

  const dur = buffer.duration;
  const minShift = opts?.minShiftSec ?? -1.15;
  const maxShift = opts?.maxShiftSec ?? 1.15;
  const frameSec = 0.01; // 10ms resolution
  const sr = buffer.sampleRate;
  const frameSamples = Math.max(1, Math.floor(sr * frameSec));

  // 0. Match verified word cut anchors monotonically to word indices (nearest in time when repeated)
  const validAnchors = (opts?.anchors || [])
    .filter(
      (a) =>
        a &&
        foldAnchorToken(a.word).length > 0 &&
        Number.isFinite(a.start) &&
        Number.isFinite(a.end) &&
        a.end > a.start + 0.02,
    )
    .map((a) => ({
      word: a.word,
      fold: foldAnchorToken(a.word),
      start: Math.max(0, Math.min(dur - 0.04, a.start)),
      end: Math.max(0.04, Math.min(dur, a.end)),
    }))
    .sort((a, b) => a.start - b.start);

  const matchedAnchors: Array<{ wordIdx: number; start: number; end: number }> = [];
  if (validAnchors.length > 0) {
    const wordFolds = words.map((w) => foldAnchorToken(w.word));
    let minWordIdx = 0;
    for (const anc of validAnchors) {
      let bestIdx = -1;
      let bestDist = Infinity;
      const ancMid = 0.5 * (anc.start + anc.end);
      for (let i = minWordIdx; i < words.length; i++) {
        if (!wordFolds[i]) continue;
        const exact = wordFolds[i] === anc.fold;
        const close =
          !exact &&
          anc.fold.length >= 3 &&
          wordFolds[i].length >= 3 &&
          (wordFolds[i].includes(anc.fold) || anc.fold.includes(wordFolds[i]));
        if (!exact && !close) continue;
        const wMid = 0.5 * (words[i].start + words[i].end);
        const dist = Math.abs(wMid - ancMid) + (exact ? 0 : 0.45);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        matchedAnchors.push({ wordIdx: bestIdx, start: anc.start, end: anc.end });
        minWordIdx = bestIdx + 1;
      }
    }
  }

  // Pre-warp words using matched verified cuts before acoustic fine-tuning
  const lockedIdxSet = new Set<number>(matchedAnchors.map((m) => m.wordIdx));
  let workingWords: T[] = words.map((w) => ({ ...w }));
  let anchorAvgShift = 0;

  if (matchedAnchors.length === 1) {
    const m = matchedAnchors[0];
    const origW = words[m.wordIdx];
    const delta = 0.5 * (m.start - origW.start + (m.end - origW.end));
    anchorAvgShift = delta;
    workingWords = words.map((w, i) => {
      if (i === m.wordIdx) {
        return { ...w, start: Number(m.start.toFixed(2)), end: Number(m.end.toFixed(2)) };
      }
      const s = Math.max(0, Math.min(dur - 0.05, w.start + delta));
      const e = Math.max(s + 0.05, Math.min(dur, w.end + delta));
      return { ...w, start: Number(s.toFixed(2)), end: Number(e.toFixed(2)) };
    });
  } else if (matchedAnchors.length >= 2) {
    // Piecewise-linear time mapping anchored at every verified cut
    const origPts: number[] = [];
    const targetPts: number[] = [];
    for (const m of matchedAnchors) {
      const ow = words[m.wordIdx];
      const oMid = 0.5 * (ow.start + ow.end);
      const tMid = 0.5 * (m.start + m.end);
      if (origPts.length === 0 || oMid > origPts[origPts.length - 1] + 0.01) {
        origPts.push(oMid);
        targetPts.push(tMid);
      }
    }
    const mapTime = (t: number): number => {
      if (origPts.length === 0) return t;
      if (origPts.length === 1) return t + (targetPts[0] - origPts[0]);
      if (t <= origPts[0]) {
        return t + (targetPts[0] - origPts[0]);
      }
      const last = origPts.length - 1;
      if (t >= origPts[last]) {
        return t + (targetPts[last] - origPts[last]);
      }
      for (let k = 0; k < last; k++) {
        if (t >= origPts[k] && t <= origPts[k + 1]) {
          const span = Math.max(0.01, origPts[k + 1] - origPts[k]);
          const u = (t - origPts[k]) / span;
          return targetPts[k] + u * (targetPts[k + 1] - targetPts[k]);
        }
      }
      return t;
    };
    const shifts = matchedAnchors.map((m) => {
      const ow = words[m.wordIdx];
      return 0.5 * (m.start - ow.start + (m.end - ow.end));
    });
    anchorAvgShift = shifts.reduce((a, b) => a + b, 0) / shifts.length;
    const anchorByIdx = new Map(matchedAnchors.map((m) => [m.wordIdx, m]));
    workingWords = words.map((w, i) => {
      const exact = anchorByIdx.get(i);
      if (exact) {
        return { ...w, start: Number(exact.start.toFixed(2)), end: Number(exact.end.toFixed(2)) };
      }
      const s = Math.max(0, Math.min(dur - 0.05, mapTime(w.start)));
      const e = Math.max(s + 0.05, Math.min(dur, mapTime(w.end)));
      return { ...w, start: Number(s.toFixed(2)), end: Number(e.toFixed(2)) };
    });
  }

  const rawStart = Math.max(0, workingWords[0].start);
  const rawEnd = Math.min(dur, Math.max(rawStart + 0.1, workingWords[workingWords.length - 1].end));
  const winStart = Math.max(0, rawStart + Math.min(-0.6, minShift - 0.3));
  const winEnd = Math.min(dur, rawEnd + Math.max(0.6, maxShift + 0.3));
  const totalFrames = Math.max(10, Math.ceil((winEnd - winStart) / frameSec));

  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;

  // 1. Compute 10ms RMS + high-frequency consonant (first-difference) energy envelope in [winStart..winEnd]
  const rms = new Float32Array(totalFrames);
  const hfRms = new Float32Array(totalFrames);
  const sortedRms: number[] = [];
  const sortedHf: number[] = [];
  for (let f = 0; f < totalFrames; f++) {
    const t0 = winStart + f * frameSec;
    const idx0 = Math.max(0, Math.min(buffer.length - 1, Math.floor(t0 * sr)));
    const idx1 = Math.min(buffer.length, idx0 + frameSamples);
    let sumSq = 0;
    let sumHfSq = 0;
    let prev = idx0 > 0 ? (ch1 ? 0.5 * (ch0[idx0 - 1] + ch1[idx0 - 1]) : ch0[idx0 - 1]) : 0;
    const count = Math.max(1, idx1 - idx0);
    for (let i = idx0; i < idx1; i++) {
      const v = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
      sumSq += v * v;
      const d = v - prev;
      sumHfSq += d * d;
      prev = v;
    }
    const val = Math.sqrt(sumSq / count);
    const hfVal = Math.sqrt(sumHfSq / count);
    rms[f] = val;
    hfRms[f] = hfVal;
    sortedRms.push(val);
    sortedHf.push(hfVal);
  }
  sortedRms.sort((a, b) => a - b);
  sortedHf.sort((a, b) => a - b);
  const noiseFloor = sortedRms[Math.floor(sortedRms.length * 0.14)] || 0.001;
  const peakLevel = sortedRms[Math.floor(sortedRms.length * 0.96)] || 0.05;
  const dynRange = Math.max(0.004, peakLevel - noiseFloor);
  const hfNoise = sortedHf[Math.floor(sortedHf.length * 0.14)] || 0.0005;
  const hfPeak = sortedHf[Math.floor(sortedHf.length * 0.96)] || 0.02;
  const hfRange = Math.max(0.002, hfPeak - hfNoise);

  // Combined consonant + vowel speech energy [0..1]
  const combEnergy = new Float32Array(totalFrames);
  for (let f = 0; f < totalFrames; f++) {
    const nRms = Math.max(0, Math.min(1, (rms[f] - noiseFloor) / dynRange));
    const nHf = Math.max(0, Math.min(1, (hfRms[f] - hfNoise) / hfRange));
    combEnergy[f] = Math.min(1, nRms + 0.42 * nHf);
  }
  const speechThresh = 0.12;
  const tightThresh = 0.085;

  // Normalized speech activity [-0.45..1] + positive onset flux [0..1]
  const activity = new Float32Array(totalFrames);
  const onsetFlux = new Float32Array(totalFrames);
  for (let f = 0; f < totalFrames; f++) {
    activity[f] = combEnergy[f] >= speechThresh ? Math.pow(combEnergy[f], 0.55) : -0.45;
  }
  for (let f = 2; f < totalFrames; f++) {
    const prevAvg = 0.5 * (combEnergy[f - 1] + combEnergy[f - 2]);
    const diff = combEnergy[f] - prevAvg;
    if (diff > 0 && combEnergy[f] >= speechThresh) {
      onsetFlux[f] = Math.min(1, diff / 0.35);
    }
  }

  // Identify burst onsets in the transcript (word 0 + any word preceded by a pause >= 0.14s)
  const burstStarts: number[] = [];
  for (let i = 0; i < workingWords.length; i++) {
    if (i === 0 || workingWords[i].start - workingWords[i - 1].end >= 0.14) {
      burstStarts.push(workingWords[i].start);
    }
  }

  const timeToFrame = (t: number) => Math.round((t - winStart) / frameSec);

  // 2. Search global shift delta ONLY when no verified anchors already locked the clock
  //    (uses a unified scoreShift function & symmetric range so late stamps shift earlier cleanly!)
  let appliedShift = 0;
  if (matchedAnchors.length === 0) {
    const scoreShift = (delta: number): number => {
      let score = 0;
      for (let i = 0; i < workingWords.length; i++) {
        const s = workingWords[i].start + delta;
        const e = workingWords[i].end + delta;
        if (s < 0 || e > dur) {
          score -= 2.0;
          continue;
        }
        const f0 = Math.max(0, Math.min(totalFrames - 1, timeToFrame(s)));
        const f1 = Math.max(f0 + 1, Math.min(totalFrames, timeToFrame(e)));
        let wordSum = 0;
        for (let f = f0; f < f1; f++) wordSum += activity[f];
        score += wordSum / Math.max(1, f1 - f0);

        // Reward silence inside explicit inter-word pauses (>= 0.18s)
        if (i > 0) {
          const gapStart = workingWords[i - 1].end + delta + 0.03;
          const gapEnd = s - 0.03;
          if (gapEnd - gapStart >= 0.12) {
            const g0 = Math.max(0, Math.min(totalFrames - 1, timeToFrame(gapStart)));
            const g1 = Math.max(g0 + 1, Math.min(totalFrames, timeToFrame(gapEnd)));
            let gapSilence = 0;
            for (let f = g0; f < g1; f++) {
              gapSilence += combEnergy[f] < speechThresh ? 0.5 : -0.35;
            }
            score += (gapSilence / Math.max(1, g1 - g0)) * 0.95;
          }
        }
      }

      // Onset alignment: speech-burst starts should align with acoustic onset flux (quiet right before, speech right after)
      for (const bs of burstStarts) {
        const f = timeToFrame(bs + delta);
        if (f < 3 || f >= totalFrames - 3) continue;
        const localOnset = Math.max(onsetFlux[f - 1], onsetFlux[f], onsetFlux[f + 1]);
        const preQuiet =
          combEnergy[f - 3] < speechThresh && combEnergy[f - 2] < speechThresh ? 0.65 : -0.25;
        const postSpeech = combEnergy[f + 2] >= speechThresh ? 0.55 : -0.45;
        score += (localOnset * 1.5 + preQuiet + postSpeech) * 1.15;
      }

      // Symmetric gentle prior around 0 so neither advancing nor delaying is artificially favored
      score -= Math.abs(delta) * 0.16;
      return score;
    };

    const zeroScore = scoreShift(0);
    let bestShift = 0;
    let bestScore = zeroScore;
    const stepSec = 0.01;
    for (let delta = minShift; delta <= maxShift + 1e-6; delta += stepSec) {
      const sc = scoreShift(delta);
      if (sc > bestScore) {
        bestScore = sc;
        bestShift = delta;
      }
    }

    appliedShift = bestScore > zeroScore + 0.12 ? Number(bestShift.toFixed(2)) : 0;
  }

  // 3. Apply global shift + per-word bidirectional onset snapping (pulls LATE starts earlier & trims dead silence)
  const shifted = workingWords.map((w, idx) => {
    if (lockedIdxSet.has(idx)) {
      return {
        ...w,
        start: Number(w.start.toFixed(2)),
        end: Number(w.end.toFixed(2)),
      };
    }

    let s = Math.max(0, Math.min(dur - 0.05, w.start + appliedShift));
    let e = Math.max(s + 0.05, Math.min(dur, w.end + appliedShift));

    const prevEndLimit =
      idx > 0
        ? lockedIdxSet.has(idx - 1)
          ? workingWords[idx - 1].end
          : Math.max(0, workingWords[idx - 1].end + appliedShift)
        : 0;
    const nextStartLimit =
      idx < workingWords.length - 1
        ? lockedIdxSet.has(idx + 1)
          ? workingWords[idx + 1].start
          : Math.min(dur, workingWords[idx + 1].start + appliedShift)
        : dur;

    const fStart = Math.max(0, Math.min(totalFrames - 1, timeToFrame(s)));
    const fEnd = Math.max(fStart + 2, Math.min(totalFrames - 1, timeToFrame(e)));
    const spanFrames = fEnd - fStart;

    // 3a. If start landed LATE inside already-sounding speech (preceding frame is also loud) and
    //     there is room after the previous word, walk BACKWARD up to 0.22s to catch true consonant onset!
    if (combEnergy[fStart] >= speechThresh && fStart > 2 && combEnergy[fStart - 1] >= tightThresh) {
      const fPrevLimit = Math.max(0, timeToFrame(prevEndLimit));
      const maxBack = Math.min(22, Math.max(0, fStart - fPrevLimit));
      if (maxBack >= 2) {
        let onsetFrame = -1;
        for (let k = 1; k <= maxBack; k++) {
          if (combEnergy[fStart - k] < tightThresh) {
            onsetFrame = fStart - k + 1;
            break;
          }
        }
        if (onsetFrame >= 0 && onsetFrame < fStart) {
          s = Math.max(prevEndLimit, winStart + onsetFrame * frameSec);
        }
      }
    } else if (combEnergy[fStart] < tightThresh) {
      // 3b. Trim leading dead silence forward (up to 45% of word span, max 0.16s)
      const maxTrim = Math.min(16, Math.floor(spanFrames * 0.45));
      for (let k = 1; k <= maxTrim; k++) {
        if (combEnergy[fStart + k] >= tightThresh) {
          const trimmedFrame = Math.max(fStart, fStart + k - 1);
          s = Math.max(prevEndLimit, winStart + trimmedFrame * frameSec);
          break;
        }
      }
    }

    // 3c. Trim trailing dead silence (up to 45% of word span, max 0.16s)
    if (combEnergy[fEnd] < tightThresh) {
      const maxTrim = Math.min(16, Math.floor(spanFrames * 0.45));
      for (let k = 1; k <= maxTrim; k++) {
        if (combEnergy[fEnd - k] >= tightThresh) {
          const trimmedFrame = Math.min(fEnd, fEnd - k + 2);
          e = Math.min(nextStartLimit, winStart + trimmedFrame * frameSec);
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

  // 4. Snap close inter-word boundaries to the local energy valley (within ±0.08s), never moving locked anchors
  for (let i = 1; i < shifted.length; i++) {
    if (lockedIdxSet.has(i - 1) || lockedIdxSet.has(i)) continue;
    const prev = shifted[i - 1];
    const curr = shifted[i];
    const gap = curr.start - prev.end;
    if (gap > -0.05 && gap < 0.08) {
      const midT = 0.5 * (prev.end + curr.start);
      const fMid = timeToFrame(midT);
      const fMin = Math.max(timeToFrame(prev.start) + 4, fMid - 7);
      const fMax = Math.min(timeToFrame(curr.end) - 4, fMid + 7);
      if (fMax > fMin && fMin >= 0 && fMax < totalFrames) {
        let valleyF = fMid;
        let valleyVal = combEnergy[Math.max(0, Math.min(totalFrames - 1, fMid))];
        for (let f = fMin; f <= fMax; f++) {
          if (combEnergy[f] < valleyVal) {
            valleyVal = combEnergy[f];
            valleyF = f;
          }
        }
        const valleyT = Number(Math.max(0, Math.min(dur, winStart + valleyF * frameSec)).toFixed(2));
        if (valleyT >= prev.start + 0.05 && valleyT <= curr.end - 0.05) {
          prev.end = valleyT;
          curr.start = valleyT;
        }
      }
    }
  }

  // Enforce strict monotonicity (keeping locked anchors untouched)
  for (let i = 1; i < shifted.length; i++) {
    if (lockedIdxSet.has(i)) {
      if (!lockedIdxSet.has(i - 1) && shifted[i - 1].end > shifted[i].start) {
        shifted[i - 1].end = Number(Math.max(shifted[i - 1].start + 0.04, shifted[i].start).toFixed(2));
      }
      continue;
    }
    if (shifted[i].start < shifted[i - 1].start) {
      shifted[i].start = shifted[i - 1].start;
    }
    if (lockedIdxSet.has(i - 1) && shifted[i].start < shifted[i - 1].end) {
      shifted[i].start = shifted[i - 1].end;
    }
    if (shifted[i].end < shifted[i].start + 0.05) {
      shifted[i].end = Number(Math.min(dur, shifted[i].start + 0.05).toFixed(2));
    }
  }

  const reportedShift = matchedAnchors.length > 0 ? Number(anchorAvgShift.toFixed(2)) : appliedShift;

  return {
    words: shifted,
    shiftSec: reportedShift,
    start: shifted[0].start,
    end: shifted[shifted.length - 1].end,
    anchorsApplied: matchedAnchors.length,
  };
}

/**
 * High-precision single-word acoustic boundary refiner (5ms resolution, consonant-aware).
 * Tightens an approximate [startSec, endSec] cut directly onto the spoken word's real
 * acoustic onset and offset, eliminating leading/trailing silence and neighbor-word bleed,
 * and snapping to nearest zero-crossings for click-free cuts.
 */
export function refineWordCutToAudioBuffer(
  buffer: AudioBuffer,
  startSec: number,
  endSec: number,
  opts?: {
    maxLeadShiftSec?: number;
    maxEdgeExpandSec?: number;
  },
): { startSec: number; endSec: number; adjusted: boolean } {
  const dur = buffer?.duration || 0;
  if (!buffer || dur <= 0.1 || !Number.isFinite(startSec) || !Number.isFinite(endSec)) {
    return { startSec, endSec, adjusted: false };
  }
  const origStart = Math.max(0, Math.min(dur - 0.06, startSec));
  const origEnd = Math.max(origStart + 0.06, Math.min(dur, endSec));
  // Do not aggressively collapse whole-sentence segments (> 3.5s)
  if (origEnd - origStart > 3.5) {
    return { startSec: Number(origStart.toFixed(2)), endSec: Number(origEnd.toFixed(2)), adjusted: false };
  }

  const sr = buffer.sampleRate;
  const frameSec = 0.005; // 5ms precision
  const frameSamples = Math.max(1, Math.floor(sr * frameSec));
  const maxLeadShift = opts?.maxLeadShiftSec ?? 0.55;
  const maxEdgeExpand = opts?.maxEdgeExpandSec ?? 0.16;

  // Context window for noise-floor estimation (±2.0s) and local search (±0.75s)
  const ctxStart = Math.max(0, origStart - 2.0);
  const ctxEnd = Math.min(dur, origEnd + 2.0);
  const totalFrames = Math.max(16, Math.ceil((ctxEnd - ctxStart) / frameSec));

  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;

  const rms = new Float32Array(totalFrames);
  const hfRms = new Float32Array(totalFrames);
  const sortedRms: number[] = [];
  const sortedHf: number[] = [];

  for (let f = 0; f < totalFrames; f++) {
    const t0 = ctxStart + f * frameSec;
    const idx0 = Math.max(0, Math.min(buffer.length - 1, Math.floor(t0 * sr)));
    const idx1 = Math.min(buffer.length, idx0 + frameSamples);
    let sumSq = 0;
    let sumHfSq = 0;
    let prev = idx0 > 0 ? (ch1 ? 0.5 * (ch0[idx0 - 1] + ch1[idx0 - 1]) : ch0[idx0 - 1]) : 0;
    const count = Math.max(1, idx1 - idx0);
    for (let i = idx0; i < idx1; i++) {
      const v = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
      sumSq += v * v;
      const d = v - prev;
      sumHfSq += d * d;
      prev = v;
    }
    const r = Math.sqrt(sumSq / count);
    const h = Math.sqrt(sumHfSq / count);
    rms[f] = r;
    hfRms[f] = h;
    sortedRms.push(r);
    sortedHf.push(h);
  }

  sortedRms.sort((a, b) => a - b);
  sortedHf.sort((a, b) => a - b);
  const noiseRms = sortedRms[Math.floor(sortedRms.length * 0.12)] || 0.001;
  const peakRms = sortedRms[Math.floor(sortedRms.length * 0.96)] || 0.05;
  const rangeRms = Math.max(0.004, peakRms - noiseRms);

  const noiseHf = sortedHf[Math.floor(sortedHf.length * 0.12)] || 0.0005;
  const peakHf = sortedHf[Math.floor(sortedHf.length * 0.96)] || 0.02;
  const rangeHf = Math.max(0.002, peakHf - noiseHf);

  // Smooth 3-frame combined vocal + fricative/plosive envelope [0..1]
  const rawScore = new Float32Array(totalFrames);
  for (let f = 0; f < totalFrames; f++) {
    const nr = Math.max(0, Math.min(1, (rms[f] - noiseRms) / rangeRms));
    const nh = Math.max(0, Math.min(1, (hfRms[f] - noiseHf) / rangeHf));
    rawScore[f] = Math.min(1, nr + 0.45 * nh);
  }
  const env = new Float32Array(totalFrames);
  for (let f = 0; f < totalFrames; f++) {
    const a = rawScore[Math.max(0, f - 1)];
    const b = rawScore[f];
    const c = rawScore[Math.min(totalFrames - 1, f + 1)];
    env[f] = 0.25 * a + 0.5 * b + 0.25 * c;
  }

  const t2f = (t: number) => Math.max(0, Math.min(totalFrames - 1, Math.round((t - ctxStart) / frameSec)));
  const f2t = (f: number) => Math.max(0, Math.min(dur, ctxStart + f * frameSec));

  let fS = t2f(origStart);
  let fE = Math.max(fS + 4, t2f(origEnd));

  // Measure local peak inside [fS..fE] and slightly ahead (+maxLeadShift) in case AI marked early
  let peakInside = 0;
  for (let f = fS; f <= fE; f++) {
    if (env[f] > peakInside) peakInside = env[f];
  }
  const fLookEnd = Math.min(totalFrames - 1, fE + Math.round(maxLeadShift / frameSec));
  let peakAhead = peakInside;
  for (let f = fS; f <= fLookEnd; f++) {
    if (env[f] > peakAhead) peakAhead = env[f];
  }

  // If virtually no speech signal in this region, return untouched
  if (peakAhead < 0.14) {
    return { startSec: Number(origStart.toFixed(2)), endSec: Number(origEnd.toFixed(2)), adjusted: false };
  }

  // Adaptive local thresholds relative to the word's own peak
  const wordPeak = Math.max(peakInside, peakAhead * 0.85);
  const activeThresh = Math.max(0.09, Math.min(0.22, wordPeak * 0.16));
  const valleyThresh = Math.max(0.11, Math.min(0.28, wordPeak * 0.24));

  // Case A: Entire initial span is mostly silent (AI anticipated the word by ~0.2–0.5s!)
  const origDurFrames = Math.max(12, fE - fS);
  let activeInOrig = 0;
  for (let f = fS; f <= fE; f++) {
    if (env[f] >= activeThresh) activeInOrig++;
  }
  if (activeInOrig / origDurFrames < 0.22 && peakAhead >= activeThresh * 1.4) {
    // Shift forward to the first real speech onset within maxLeadShift
    const maxShiftF = Math.round(maxLeadShift / frameSec);
    for (let f = fS; f <= Math.min(totalFrames - 2, fS + maxShiftF); f++) {
      if (env[f] >= activeThresh && env[Math.min(totalFrames - 1, f + 2)] >= activeThresh) {
        fS = Math.max(0, f - 2);
        fE = Math.min(totalFrames - 1, fS + origDurFrames);
        break;
      }
    }
  }

  // Refine START boundary
  const maxExpandF = Math.round(maxEdgeExpand / frameSec);
  if (env[fS] < activeThresh) {
    // Walk forward past leading silence until speech begins
    const maxTrimF = Math.min(Math.round(0.45 / frameSec), Math.floor((fE - fS) * 0.6));
    for (let k = 1; k <= maxTrimF; k++) {
      if (env[fS + k] >= activeThresh) {
        // Keep 15ms consonant attack pad
        fS = Math.max(0, fS + k - 3);
        break;
      }
    }
  } else {
    // Start landed mid-word (active speech): walk backward to nearest silence onset or local valley
    let minVal = env[fS];
    let minIdx = fS;
    let climbedAfterDip = 0;
    for (let k = 1; k <= maxExpandF && fS - k >= 0; k++) {
      const idx = fS - k;
      const v = env[idx];
      if (v < activeThresh) {
        // Found silence boundary! Keep 15ms natural attack
        minIdx = Math.max(0, idx + 1);
        break;
      }
      if (v < minVal) {
        minVal = v;
        minIdx = idx;
        climbedAfterDip = 0;
      } else if (v > minVal + 0.08) {
        // Energy rising again -> previous word! Stop at the valley.
        climbedAfterDip++;
        if (climbedAfterDip >= 3) break;
      }
    }
    if (minVal <= valleyThresh || minIdx < fS) {
      fS = minIdx;
    }
  }

  // Refine END boundary
  if (env[fE] < activeThresh) {
    // Walk backward past trailing silence to exact word release
    const maxTrimF = Math.min(Math.round(0.45 / frameSec), Math.floor((fE - fS) * 0.6));
    for (let k = 1; k <= maxTrimF; k++) {
      if (env[fE - k] >= activeThresh) {
        // Keep 25ms natural release decay
        fE = Math.min(totalFrames - 1, fE - k + 5);
        break;
      }
    }
  } else {
    // End cut off mid-word: walk forward to silence offset or local valley
    let minVal = env[fE];
    let minIdx = fE;
    let climbedAfterDip = 0;
    for (let k = 1; k <= maxExpandF && fE + k < totalFrames; k++) {
      const idx = fE + k;
      const v = env[idx];
      if (v < activeThresh) {
        minIdx = Math.min(totalFrames - 1, idx + 3);
        break;
      }
      if (v < minVal) {
        minVal = v;
        minIdx = idx;
        climbedAfterDip = 0;
      } else if (v > minVal + 0.08) {
        // Energy rising again -> next word! Stop at the valley.
        climbedAfterDip++;
        if (climbedAfterDip >= 3) break;
      }
    }
    if (minVal <= valleyThresh || minIdx > fE) {
      fE = minIdx;
    }
  }

  let newStart = f2t(fS);
  let newEnd = f2t(fE);
  if (newEnd - newStart < 0.1) {
    // Guardrail: never collapse word shorter than 100ms
    return { startSec: Number(origStart.toFixed(2)), endSec: Number(origEnd.toFixed(2)), adjusted: false };
  }

  // Snap to nearest zero-crossing within ±4ms for click-free playback
  const snapZero = (sec: number): number => {
    const center = Math.max(1, Math.min(buffer.length - 2, Math.round(sec * sr)));
    const rad = Math.min(Math.floor(sr * 0.004), center - 1, buffer.length - 2 - center);
    let bestIdx = center;
    let bestDist = Infinity;
    for (let d = 0; d <= rad; d++) {
      for (const idx of [center - d, center + d]) {
        if (idx <= 0 || idx >= buffer.length) continue;
        const a = ch0[idx - 1];
        const b = ch0[idx];
        if ((a <= 0 && b >= 0) || (a >= 0 && b <= 0)) {
          if (d < bestDist) {
            bestDist = d;
            bestIdx = idx;
          }
          return bestIdx / sr;
        }
      }
    }
    return sec;
  };

  newStart = Number(Math.max(0, snapZero(newStart)).toFixed(2));
  newEnd = Number(Math.min(dur, Math.max(newStart + 0.1, snapZero(newEnd))).toFixed(2));
  const adjusted = Math.abs(newStart - origStart) >= 0.02 || Math.abs(newEnd - origEnd) >= 0.02;
  return { startSec: newStart, endSec: newEnd, adjusted };
}

