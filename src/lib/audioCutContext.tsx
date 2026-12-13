import { createContext, useContext, useMemo } from 'react';
import type { ActiveAttestationPlayback, Attestation, WordEntry, RootEntry } from '../../shared/types';
import { foldClientSearch } from './conjugator';
import type { WordClipAlignerInitial } from '../components/WordClipAlignerModal';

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
  const value = useMemo<AudioCutContextValue>(() => {
    const byEntry = new Map<string, Attestation[]>();
    const bySurface = new Map<string, Attestation[]>();
    const byRecSeg = new Map<string, Attestation[]>();
    const byRecOnly = new Map<string, Attestation[]>();
    const byAudioFile = new Map<string, Attestation[]>();
    const headwordByEntry = new Map<string, string>();

    for (const w of words) headwordByEntry.set(w.id, foldClientSearch(w.word));
    for (const r of roots) headwordByEntry.set(r.id, foldClientSearch(r.root));

    for (const att of attestations) {
      const eid = att.target.entryId;
      if (eid) {
        const list = byEntry.get(eid) || [];
        list.push(att);
        byEntry.set(eid, list);
      }

      const surfFold = normalizeToken(att.target.surface);
      if (surfFold) {
        const list = bySurface.get(surfFold) || [];
        list.push(att);
        bySurface.set(surfFold, list);
      }

      if (att.recordingId) {
        const rList = byRecOnly.get(att.recordingId) || [];
        rList.push(att);
        byRecOnly.set(att.recordingId, rList);

        if (att.segmentId) {
          const rsKey = `${att.recordingId}::${att.segmentId}`;
          const rsList = byRecSeg.get(rsKey) || [];
          rsList.push(att);
          byRecSeg.set(rsKey, rsList);
        }
      }

      const baseFile = cleanBasename(att.audioFilename || att.audioUrl);
      if (baseFile) {
        const fList = byAudioFile.get(baseFile) || [];
        fList.push(att);
        byAudioFile.set(baseFile, fList);
      }
    }

    const getCutsForEntry = (entryId: string) => byEntry.get(entryId) || [];

    const getBestCutForEntry = (entryId: string, preferredSurface?: string): Attestation | undefined => {
      const list = byEntry.get(entryId);
      if (!list || list.length === 0) return undefined;
      if (preferredSurface) {
        const prefFold = normalizeToken(preferredSurface);
        const exact = list.find((a) => normalizeToken(a.target.surface) === prefFold);
        if (exact) return exact;
      }
      const headFold = headwordByEntry.get(entryId);
      const headCut =
        list.find((a) => a.target.kind === 'word_head') ||
        (headFold ? list.find((a) => normalizeToken(a.target.surface) === headFold) : undefined) ||
        list.find((a) => a.verified);
      return headCut || list[0];
    };

    const getCutsForSegment = (recordingId: string, segmentId?: string, audioFilename?: string): Attestation[] => {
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
      const bf = cleanBasename(audioFilename);
      if (bf) {
        for (const a of byAudioFile.get(bf) || []) {
          if (!segmentId || !a.segmentId || a.segmentId === segmentId) {
            if (!seen.has(a.id)) {
              seen.add(a.id);
              out.push(a);
            }
          }
        }
      }
      return out.sort((a, b) => a.startSec - b.startSec);
    };

    const getCutsForSurface = (
      surface: string,
      opts?: { entryId?: string; recordingId?: string; segmentId?: string; audioFilename?: string },
    ): Attestation[] => {
      const fold = normalizeToken(surface);
      if (!fold) return [];
      const base = bySurface.get(fold) || [];
      if (!opts) return base;
      const bf = cleanBasename(opts.audioFilename);
      return base.filter((a) => {
        if (opts.entryId && a.target.entryId !== opts.entryId) return false;
        if (opts.recordingId && opts.segmentId) {
          const sameSeg = a.recordingId === opts.recordingId && a.segmentId === opts.segmentId;
          const sameFile = Boolean(bf && cleanBasename(a.audioFilename || a.audioUrl) === bf);
          if (!sameSeg && !sameFile) return false;
        } else if (opts.recordingId) {
          const sameRec = a.recordingId === opts.recordingId;
          const sameFile = Boolean(bf && cleanBasename(a.audioFilename || a.audioUrl) === bf);
          if (!sameRec && !sameFile) return false;
        } else if (bf) {
          if (cleanBasename(a.audioFilename || a.audioUrl) !== bf) return false;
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
      const list = byEntry.get(entryId) || [];
      const targetFold = normalizeToken(surface);
      return list.filter(
        (a) =>
          a.target.kind === kind &&
          (!formKey || a.target.formKey === formKey) &&
          (!stemId || !a.target.stemId || a.target.stemId === stemId) &&
          (!baseKey || !a.target.baseKey || a.target.baseKey === baseKey) &&
          (!targetFold || normalizeToken(a.target.surface) === targetFold),
      );
    };

    return {
      attestations,
      activePlayback,
      exactCutPlayback,
      setExactCutPlayback,
      playAttestation,
      playSlice,
      stopPlayback,
      openWordClipAligner,
      deleteAttestation,
      getCutsForEntry,
      getBestCutForEntry,
      getCutsForSurface,
      getCutsForSegment,
      findExistingCutForSlot,
    };
  }, [attestations, words, roots, activePlayback, exactCutPlayback, setExactCutPlayback, playAttestation, playSlice, stopPlayback, openWordClipAligner, deleteAttestation]);

  return <AudioCutContext.Provider value={value}>{children}</AudioCutContext.Provider>;
}
