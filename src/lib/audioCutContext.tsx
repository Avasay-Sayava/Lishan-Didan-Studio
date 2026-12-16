import { createContext, useContext, useMemo, useSyncExternalStore } from 'react';
import type { ActiveAttestationPlayback, Attestation, WordEntry, RootEntry } from '../../shared/types';
import { foldClientSearch } from './conjugator';
import type { WordClipAlignerInitial } from '../components/WordClipAlignerModal';

// Lightweight 60fps playback progress store so animating cut progress bars NEVER triggers
// full-App or AudioCutProvider re-renders during playback!
let liveProgressState: { attId: string | null; progress: number; currentSec: number } = {
  attId: null,
  progress: 0,
  currentSec: 0,
};
const progressListeners = new Set<() => void>();

export function publishPlaybackProgress(attId: string | null, progress: number, currentSec = 0) {
  if (
    liveProgressState.attId === attId &&
    Math.abs(liveProgressState.progress - progress) < 0.004
  ) {
    return;
  }
  liveProgressState = { attId, progress, currentSec };
  for (const fn of progressListeners) fn();
}

function subscribePlaybackProgress(cb: () => void) {
  progressListeners.add(cb);
  return () => {
    progressListeners.delete(cb);
  };
}

export function usePlaybackProgress(attId: string | null | undefined): number {
  return useSyncExternalStore(
    subscribePlaybackProgress,
    () => (attId && liveProgressState.attId === attId ? liveProgressState.progress : 0),
    () => 0,
  );
}

export function CutProgressFill({
  attestationId,
  className,
}: {
  attestationId: string | null | undefined;
  className: string;
}) {
  const progress = usePlaybackProgress(attestationId);
  return <div className={className} style={{ width: `${Math.round(progress * 100)}%` }} />;
}

export interface PlaySliceRequest {
  id?: string;
  label: string;
  recordingId: string;
  segmentId?: string;
  audioFilename?: string;
  audioUrl?: string;
  driveFileId?: string;
  speaker?: string;
  startSec: number;
  endSec: number;
  entryId?: string;
  contextLd?: string;
  contextHe?: string;
  contextEn?: string;
}

export interface AudioCutContextValue {
  attestations: Attestation[];
  activePlayback: ActiveAttestationPlayback | null;
  exactCutPlayback: boolean;
  setExactCutPlayback: (exact: boolean) => void;
  playAttestation: (att: Attestation) => void;
  playSlice: (req: PlaySliceRequest) => void;
  stopPlayback: () => void;
  openWordClipAligner: (init: WordClipAlignerInitial) => void;
  deleteAttestation?: (id: string) => Promise<void> | void;
  getCutsForEntry: (entryId: string) => Attestation[];
  getBestCutForEntry: (entryId: string, preferredSurface?: string) => Attestation | undefined;
  getCutsForSurface: (surface: string, opts?: { entryId?: string; recordingId?: string; segmentId?: string; audioFilename?: string }) => Attestation[];
  getCutsForSegment: (recordingId: string, segmentId?: string, audioFilename?: string) => Attestation[];
  findExistingCutForSlot: (
    entryId: string,
    kind: string,
    surface: string,
    formKey?: string,
    stemId?: string,
    baseKey?: string,
  ) => Attestation[];
}

const noopContext: AudioCutContextValue = {
  attestations: [],
  activePlayback: null,
  exactCutPlayback: false,
  setExactCutPlayback: () => {},
  playAttestation: () => {},
  playSlice: () => {},
  stopPlayback: () => {},
  openWordClipAligner: () => {},
  getCutsForEntry: () => [],
  getBestCutForEntry: () => undefined,
  getCutsForSurface: () => [],
  getCutsForSegment: () => [],
  findExistingCutForSlot: () => [],
};

const AudioCutContext = createContext<AudioCutContextValue>(noopContext);

function cleanBasename(s?: string): string {
  if (!s) return '';
  return s.replace(/^local_audio:/i, '').split(/[\\/]/).pop()?.toLowerCase().trim() || '';
}

function normalizeToken(s?: string): string {
  if (!s) return '';
  const stripped = s.replace(/^[,.;:!?()[\]"'״׳—–]+|[,.;:!?()[\]"'״׳—–]+$/g, '');
  return foldClientSearch(stripped);
}

export function useAudioCuts(): AudioCutContextValue {
  return useContext(AudioCutContext);
}

export function AudioCutProvider({
  attestations,
  words,
  roots,
  activePlayback,
  exactCutPlayback,
  setExactCutPlayback,
  playAttestation,
  playSlice,
  stopPlayback,
  openWordClipAligner,
  deleteAttestation,
  children,
}: {
  attestations: Attestation[];
  words: WordEntry[];
  roots: RootEntry[];
  activePlayback: ActiveAttestationPlayback | null;
  exactCutPlayback: boolean;
  setExactCutPlayback: (exact: boolean) => void;
  playAttestation: (att: Attestation) => void;
  playSlice: (req: PlaySliceRequest) => void;
  stopPlayback: () => void;
  openWordClipAligner: (init: WordClipAlignerInitial) => void;
  deleteAttestation?: (id: string) => Promise<void> | void;
  children: React.ReactNode;
}) {
  // Memoize the heavy multi-index strictly on [attestations, words, roots] so playback state
  // or preference toggles NEVER rebuild the lookup Maps!
  const cutLookup = useMemo(() => {
    const byEntry = new Map<string, Attestation[]>();
    const bySurface = new Map<string, Attestation[]>();
    const byRecSeg = new Map<string, Attestation[]>();
    const byRecOnly = new Map<string, Attestation[]>();
    const byAudioFile = new Map<string, Attestation[]>();
    const headwordByEntry = new Map<string, string>();
    const normalizedSurfaceByAttId = new Map<string, string>();
    const basenameByAttId = new Map<string, string>();

    for (const w of words) headwordByEntry.set(w.id, foldClientSearch(w.word));
    for (const r of roots) headwordByEntry.set(r.id, foldClientSearch(r.root));

    for (const att of attestations) {
      const eid = att.target.entryId;
      if (eid) {
        const list = byEntry.get(eid);
        if (list) list.push(att);
        else byEntry.set(eid, [att]);
      }

      const surfFold = normalizeToken(att.target.surface);
      normalizedSurfaceByAttId.set(att.id, surfFold);
      if (surfFold) {
        const list = bySurface.get(surfFold);
        if (list) list.push(att);
        else bySurface.set(surfFold, [att]);
      }

      if (att.recordingId) {
        const rList = byRecOnly.get(att.recordingId);
        if (rList) rList.push(att);
        else byRecOnly.set(att.recordingId, [att]);

        if (att.segmentId) {
          const rsKey = `${att.recordingId}::${att.segmentId}`;
          const rsList = byRecSeg.get(rsKey);
          if (rsList) rsList.push(att);
          else byRecSeg.set(rsKey, [att]);
        }
      }

      const baseFile = cleanBasename(att.audioFilename || att.audioUrl);
      basenameByAttId.set(att.id, baseFile);
      if (baseFile) {
        const fList = byAudioFile.get(baseFile);
        if (fList) fList.push(att);
        else byAudioFile.set(baseFile, [att]);
      }
    }

    const EMPTY: Attestation[] = [];
    const getCutsForEntry = (entryId: string) => byEntry.get(entryId) || EMPTY;

    const getBestCutForEntry = (entryId: string, preferredSurface?: string): Attestation | undefined => {
      const list = byEntry.get(entryId);
      if (!list || list.length === 0) return undefined;
      if (preferredSurface) {
        const prefFold = normalizeToken(preferredSurface);
        const exact = list.find((a) => normalizedSurfaceByAttId.get(a.id) === prefFold);
        if (exact) return exact;
      }
      const headFold = headwordByEntry.get(entryId);
      const headCut =
        list.find((a) => a.target.kind === 'word_head') ||
        (headFold ? list.find((a) => normalizedSurfaceByAttId.get(a.id) === headFold) : undefined) ||
        list.find((a) => a.verified);
      return headCut || list[0];
    };

    const segResultCache = new Map<string, Attestation[]>();
    const getCutsForSegment = (recordingId: string, segmentId?: string, audioFilename?: string): Attestation[] => {
      const bf = cleanBasename(audioFilename);
      const cacheKey = `${recordingId}|${segmentId || ''}|${bf}`;
      const cached = segResultCache.get(cacheKey);
      if (cached) return cached;

      const seen = new Set<string>();
      const out: Attestation[] = [];
      const add = (items?: Attestation[]) => {
        if (!items) return;
        for (const a of items) {
          if (!seen.has(a.id)) {
            seen.add(a.id);
            out.push(a);
          }
        }
      };
      if (recordingId && segmentId) {
        add(byRecSeg.get(`${recordingId}::${segmentId}`));
      } else if (recordingId) {
        add(byRecOnly.get(recordingId));
      }
      if (bf) {
        for (const a of byAudioFile.get(bf) || EMPTY) {
          if (!segmentId || !a.segmentId || a.segmentId === segmentId) {
            if (!seen.has(a.id)) {
              seen.add(a.id);
              out.push(a);
            }
          }
        }
      }
      if (out.length > 1) out.sort((a, b) => a.startSec - b.startSec);
      segResultCache.set(cacheKey, out);
      return out;
    };

    const getCutsForSurface = (
      surface: string,
      opts?: { entryId?: string; recordingId?: string; segmentId?: string; audioFilename?: string },
    ): Attestation[] => {
      const fold = normalizeToken(surface);
      if (!fold) return EMPTY;
      const base = bySurface.get(fold);
      if (!base || base.length === 0) return EMPTY;
      if (!opts) return base;
      const bf = cleanBasename(opts.audioFilename);
      return base.filter((a) => {
        if (opts.entryId && a.target.entryId !== opts.entryId) return false;
        if (opts.recordingId && opts.segmentId) {
          const sameSeg = a.recordingId === opts.recordingId && a.segmentId === opts.segmentId;
          const sameFile = Boolean(bf && basenameByAttId.get(a.id) === bf);
          if (!sameSeg && !sameFile) return false;
        } else if (opts.recordingId) {
          const sameRec = a.recordingId === opts.recordingId;
          const sameFile = Boolean(bf && basenameByAttId.get(a.id) === bf);
          if (!sameRec && !sameFile) return false;
        } else if (bf) {
          if (basenameByAttId.get(a.id) !== bf) return false;
        }
        return true;
      });
    };

    const findExistingCutForSlot = (
      entryId: string,
      kind: string,
      surface: string,
      formKey?: string,
      stemId?: string,
      baseKey?: string,
    ): Attestation[] => {
      const list = byEntry.get(entryId);
      if (!list || list.length === 0) return EMPTY;
      const targetFold = normalizeToken(surface);
      return list.filter(
        (a) =>
          a.target.kind === kind &&
          (!formKey || a.target.formKey === formKey) &&
          (!stemId || !a.target.stemId || a.target.stemId === stemId) &&
          (!baseKey || !a.target.baseKey || a.target.baseKey === baseKey) &&
          (!targetFold || normalizedSurfaceByAttId.get(a.id) === targetFold),
      );
    };

    return {
      getCutsForEntry,
      getBestCutForEntry,
      getCutsForSurface,
      getCutsForSegment,
      findExistingCutForSlot,
    };
  }, [attestations, words, roots]);

  const value = useMemo<AudioCutContextValue>(
    () => ({
      attestations,
      activePlayback,
      exactCutPlayback,
      setExactCutPlayback,
      playAttestation,
      playSlice,
      stopPlayback,
      openWordClipAligner,
      deleteAttestation,
      ...cutLookup,
    }),
    [
      attestations,
      activePlayback,
      exactCutPlayback,
      setExactCutPlayback,
      playAttestation,
      playSlice,
      stopPlayback,
      openWordClipAligner,
      deleteAttestation,
      cutLookup,
    ],
  );

  return <AudioCutContext.Provider value={value}>{children}</AudioCutContext.Provider>;
}
