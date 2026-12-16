/**
 * Background Idle Precalculation & Preloading Engine.
 *
 * Politely warms every heavy linguistic calculation, lazy UI chunk, audio key index,
 * decoded AudioBuffer, waveform peak overview, and trimmed word cut during browser idle
 * slices so switching tabs, opening modals, searching, inspecting waveforms, and playing
 * spoken words respond instantaneously—without ever blocking user interaction or
 * sacrificing linguistic accuracy or cache consistency.
 */

import type { Attestation, RootEntry, TranscriptRecording, WordEntry } from '../../shared/types';
import { computeNaghadaIpa } from '../../shared/naghadaIpa';
import { generateNaghadaParadigm } from './conjugator';
import { localStore, getSegmentAudioRef, isMultiClipRecording } from './localStore';
import { getExactCutPlaybackPref, prewarmCutAudio, prewarmRecordingAudio } from './audioSlice';

type IdleWindow = Window & {
  requestIdleCallback?: (cb: (deadline: { didTimeout: boolean; timeRemaining: () => number }) => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (id: number) => void;
};

function nextIdleSlice(timeoutMs = 1200): Promise<void> {
  return new Promise((resolve) => {
    const w = window as IdleWindow;
    if (typeof w.requestIdleCallback === 'function') {
      w.requestIdleCallback(() => resolve(), { timeout: timeoutMs });
    } else {
      window.setTimeout(resolve, 32);
    }
  });
}

// Track recently prewarmed refs so rapid hovers/re-renders never duplicate work
const recentlyWarmedCuts = new Set<string>();
const recentlyWarmedAudio = new Set<string>();

/**
 * Predictive hover/selection prewarm for a single word attestation cut (local IndexedDB only).
 */
export async function prewarmAttestationCut(att: Attestation, exact?: boolean): Promise<void> {
  const mode = exact ?? getExactCutPlaybackPref();
  const sig = `${att.id}|${att.startSec.toFixed(3)}-${att.endSec.toFixed(3)}|${mode ? 1 : 0}`;
  if (recentlyWarmedCuts.has(sig)) return;
  recentlyWarmedCuts.add(sig);
  if (recentlyWarmedCuts.size > 400) recentlyWarmedCuts.clear();

  const ref = {
    audioUrl: att.audioUrl,
    filename: att.audioFilename,
    driveFileId: att.driveFileId,
  };
  try {
    const local = await localStore.getLocalAudioBlobOnly(ref);
    if (!local?.blob) return;
    await prewarmCutAudio(local.blob, local.filename || att.recordingId, att.startSec, att.endSec, mode);
  } catch {
    // non-fatal
  }
}

/**
 * Predictive hover/neighbor prewarm for a local recording or segment clip + optional cuts.
 */
export async function prewarmLocalAudioRef(
  ref: { audioUrl?: string; filename?: string; driveFileId?: string },
  cuts?: Array<{ startSec: number; endSec: number; exact?: boolean }>,
): Promise<void> {
  const key = `${ref.filename || ref.audioUrl || ''}|${cuts?.length || 0}`;
  if (!ref.filename && !ref.audioUrl) return;
  if (recentlyWarmedAudio.has(key)) return;
  recentlyWarmedAudio.add(key);
  if (recentlyWarmedAudio.size > 120) recentlyWarmedAudio.clear();

  try {
    const local = await localStore.getLocalAudioBlobOnly(ref);
    if (!local?.blob) return;
    await prewarmRecordingAudio(local.blob, local.filename, cuts);
  } catch {
    // non-fatal
  }
}

export interface IdlePrewarmPayload {
  words: WordEntry[];
  roots: RootEntry[];
  transcripts: TranscriptRecording[];
  attestations: Attestation[];
  exactCutPlayback: boolean;
  warmChunks?: Array<() => Promise<unknown>>;
}

let activePrewarmGeneration = 0;

/**
 * Orchestrates staggered background precalculation & preloading across idle browser frames.
 * Automatically supersedes any older run when workspace data changes.
 */
export function scheduleWorkspacePrewarm(payload: IdlePrewarmPayload): () => void {
  const gen = ++activePrewarmGeneration;
  const cancelled = () => gen !== activePrewarmGeneration;

  void (async () => {
    // 1. Let first paint & immediate interactions settle
    await nextIdleSlice(1500);
    if (cancelled()) return;

    // 2. Warm all lazy tab & modal JS chunks so opening any tab or dialog takes 0ms
    if (payload.warmChunks && payload.warmChunks.length > 0) {
      for (const loader of payload.warmChunks) {
        if (cancelled()) return;
        try {
          void loader();
        } catch {
          // ignore
        }
      }
      await nextIdleSlice(1200);
      if (cancelled()) return;
    }

    // 3. Pre-index IndexedDB audio keys + fetch WordNet antonyms + precalc Coverage & Elicitation
    try {
      await localStore.getAudioFilenameSet();
    } catch {
      // ignore
    }
    if (cancelled()) return;

    try {
      localStore.computeCoverage();
      localStore.buildElicitationQueue();
    } catch {
      // ignore
    }
    await nextIdleSlice(1200);
    if (cancelled()) return;

    // 4. Precalculate full Detector report (including WordNet antonyms preload)
    try {
      await localStore.runDetectors();
    } catch {
      // ignore
    }
    await nextIdleSlice(1200);
    if (cancelled()) return;

    // 5. Precalculate Naghada IPA for all words & roots in small 200-entry idle slices
    const IPA_BATCH = 200;
    for (let i = 0; i < payload.words.length; i += IPA_BATCH) {
      if (cancelled()) return;
      const end = Math.min(payload.words.length, i + IPA_BATCH);
      for (let j = i; j < end; j++) {
        const w = payload.words[j];
        if (w.word) computeNaghadaIpa(w.word, false);
      }
      await nextIdleSlice(800);
    }
    for (let i = 0; i < payload.roots.length; i += IPA_BATCH) {
      if (cancelled()) return;
      const end = Math.min(payload.roots.length, i + IPA_BATCH);
      for (let j = i; j < end; j++) {
        const r = payload.roots[j];
        if (r.root) computeNaghadaIpa(r.root, true);
      }
      await nextIdleSlice(800);
    }

    // 6. Precalculate verb conjugator paradigms for the first 48 roots (8 per idle frame)
    const maxRootsToConjugate = Math.min(payload.roots.length, 48);
    for (let i = 0; i < maxRootsToConjugate; i += 8) {
      if (cancelled()) return;
      const end = Math.min(maxRootsToConjugate, i + 8);
      for (let j = i; j < end; j++) {
        const r = payload.roots[j];
        if (r.root) generateNaghadaParadigm(r.root);
      }
      await nextIdleSlice(900);
    }
    if (cancelled()) return;

    // 7. Pre-decode up to 6 local recordings + overview waveform peaks + up to 24 attested cuts
    // Group attestations by audio reference so each local file is decoded ONLY ONCE!
    const recById = new Map(payload.transcripts.map((t) => [t.id, t]));
    const audioWorkQueue = new Map<
      string,
      {
        ref: { audioUrl?: string; filename?: string; driveFileId?: string };
        cuts: Array<{ startSec: number; endSec: number; exact?: boolean }>;
      }
    >();

    // Priority A: files referenced by saved word attestations (up to 24 cuts across 4 files)
    let queuedCuts = 0;
    for (const att of payload.attestations) {
      if (queuedCuts >= 24) break;
      const rec = recById.get(att.recordingId);
      const seg = att.segmentId ? rec?.segments?.find((s) => s.id === att.segmentId) : undefined;
      const ref = {
        audioUrl: att.audioUrl || seg?.audio_url || rec?.audio_url,
        filename: att.audioFilename || seg?.local_filename || seg?.audio_file || rec?.local_filename,
        driveFileId: att.driveFileId || seg?.driveFileId || rec?.driveFileId,
      };
      const k = ref.filename || ref.audioUrl;
      if (!k) continue;
      if (!audioWorkQueue.has(k) && audioWorkQueue.size >= 4) continue;
      const bucket = audioWorkQueue.get(k) || { ref, cuts: [] };
      bucket.cuts.push({
        startSec: att.startSec,
        endSec: att.endSec,
        exact: payload.exactCutPlayback,
      });
      audioWorkQueue.set(k, bucket);
      queuedCuts++;
    }

    // Priority B: first few recent recordings (top of Audio Studio list) up to 6 total audio files
    for (const rec of payload.transcripts) {
      if (audioWorkQueue.size >= 6) break;
      if (isMultiClipRecording(rec)) {
        const firstSeg = rec.segments?.[0];
        if (firstSeg) {
          const ref = getSegmentAudioRef(firstSeg, rec);
          const k = ref.filename || ref.audioUrl;
          if (k && !audioWorkQueue.has(k)) {
            audioWorkQueue.set(k, { ref, cuts: [] });
          }
        }
      } else {
        const ref = {
          audioUrl: rec.audio_url,
          filename: rec.local_filename,
          driveFileId: rec.driveFileId,
        };
        const k = ref.filename || ref.audioUrl;
        if (k && !audioWorkQueue.has(k)) {
          audioWorkQueue.set(k, { ref, cuts: [] });
        }
      }
    }

    for (const [, item] of audioWorkQueue) {
      if (cancelled()) return;
      try {
        const local = await localStore.getLocalAudioBlobOnly(item.ref);
        if (cancelled()) return;
        if (local?.blob) {
          await prewarmRecordingAudio(local.blob, local.filename, item.cuts);
        }
      } catch {
        // non-fatal
      }
      await nextIdleSlice(1400);
    }
  })();

  return () => {
    if (activePrewarmGeneration === gen) {
      activePrewarmGeneration++;
    }
  };
}
