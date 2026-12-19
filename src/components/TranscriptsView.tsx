import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines,
  BookmarkPlus,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  Eraser,
  FolderOpen,
  Languages,
  Lock,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Scissors,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import type {
  Attestation,
  BatchJobStatus,
  IgtGloss,
  IgtToken,
  SpeakerProfile,
  SurfaceMatch,
  TranscriptRecording,
  TranscriptSegment,
  WordTiming,
} from '../../shared/types';
import { api, resolvePlayableAudio } from '../lib/api';
import {
  alignWordTimingsToAudioBuffer,
  decodeAudioBlobCached,
  refineWordCutToAudioBuffer,
} from '../lib/audioSlice';
import { useAudioCuts } from '../lib/audioCutContext';
import { foldClientSearch, stripNuclearStress } from '../lib/conjugator';
import {
  getSegmentAudioRef,
  isMultiClipRecording,
  localStore,
  sanitizeSegmentContextNotes,
} from '../lib/localStore';
import { prewarmLocalAudioRef } from '../lib/prewarmEngine';
import {
  buildBidiDisplayRuns,
  computeWordKaraokeState,
  getLangSpanTheme,
  getTranscriptLanguageMeta,
  isHebrewDominant,
  splitSentenceForTimingOrIgt,
  TRANSCRIPT_LANGUAGES,
  type DisplayTokenGroup,
} from '../lib/transcriptTokens';
import { isAbortError } from '../lib/requestTracker';
import {
  reconcileWordStampsWithText,
  resolveSegmentWordStamps,
  type ResolvedWordStamp,
} from '../lib/wordStampSync';
import type { EntityIndex } from '../lib/entityResolver';
import { collectVerifiedCalibration } from '../lib/verifiedCalibration';
import { AutoResizeTextarea } from './AutoResizeTextarea';
import { EntityRefLink } from './EntityRefLink';
import { SegmentedToggle, ToggleFilterButton, WindowSearchInput } from './FilterToolbar';
import { InteractiveWaveformTimeline } from './InteractiveWaveformTimeline';
import type { WordClipAlignerInitial } from './WordClipAlignerModal';

interface TranscriptsViewProps {
  transcripts: TranscriptRecording[];
  speakers: SpeakerProfile[];
  igtList: IgtGloss[];
  resolver: EntityIndex;
  aiEnabled: boolean;
  focusTarget: { recordingId: string; segmentId?: string; startSec?: number } | null;
  jobs: BatchJobStatus[];
  onTranscriptSaved: (rec: TranscriptRecording) => void;
  onTranscriptDeleted?: (id: string) => void;
  onIgtSaved: (igt: IgtGloss) => void;
  onIgtDeleted?: (id: string) => void;
  onAttestationSaved: (att: Attestation) => void;
  onOpenWordClipAligner?: (init: WordClipAlignerInitial) => void;
  onOpenEntry: (type: 'word' | 'root', id: string) => void;
  onRefreshBootstrap: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

function fmtSec(s?: number): string {
  const n = typeof s === 'number' && Number.isFinite(s) ? Math.max(0, s) : 0;
  const m = Math.floor(n / 60);
  const rem = (n % 60).toFixed(1).padStart(4, '0');
  return `${m}:${rem}`;
}

function parseTimeInput(raw: string): number | null {
  const cleaned = raw.trim().replace(/s$/i, '').trim();
  if (!cleaned) return null;
  if (cleaned.includes(':')) {
    const parts = cleaned.split(':').map((p) => Number(p.trim()));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (parts.length === 2) return Number((parts[0] * 60 + parts[1]).toFixed(2));
    if (parts.length === 3) return Number((parts[0] * 3600 + parts[1] * 60 + parts[2]).toFixed(2));
    return null;
  }
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) return null;
  return Number(n.toFixed(2));
}

// Tokenization & bidi helpers live in ../lib/transcriptTokens.ts so hyphens and mixed RTL/LTR stay consistent across views.

export function TranscriptsView({
  transcripts,
  speakers,
  igtList,
  resolver,
  aiEnabled,
  focusTarget,
  jobs,
  onTranscriptSaved,
  onTranscriptDeleted,
  onIgtSaved,
  onIgtDeleted,
  onAttestationSaved,
  onOpenWordClipAligner,
  onOpenEntry,
  onRefreshBootstrap,
  onNotify,
}: TranscriptsViewProps) {
  const [selectedId, setSelectedId] = useState<string>(focusTarget?.recordingId || transcripts[0]?.id || '');
  const [visibleSegs, setVisibleSegs] = useState(40);
  const [editingSegId, setEditingSegId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<TranscriptSegment | null>(null);
  const [clipUndoStack, setClipUndoStack] = useState<TranscriptRecording[]>([]);
  const [clipQuery, setClipQuery] = useState('');
  const [clipFilter, setClipFilter] = useState<'all' | 'ready' | 'missing' | 'whatsapp'>('all');
  const [segQuery, setSegQuery] = useState('');
  const [segStampFilter, setSegStampFilter] = useState<'all' | 'stamped' | 'unstamped'>('all');
  const [segTransFilter, setSegTransFilter] = useState<'all' | 'translated' | 'untranslated'>('all');
  const [segCutsOnly, setSegCutsOnly] = useState(false);
  const [segChatterOnly, setSegChatterOnly] = useState(false);
  const [segSpeakerFilter, setSegSpeakerFilter] = useState<string>('all');
  const [audioKeys, setAudioKeys] = useState<Set<string>>(() => new Set());
  const [audioImportProg, setAudioImportProg] = useState<string>('');
  const [audioRevision, setAudioRevision] = useState(0);

  // Explicit Create / Rename / Delete state for recordings & segments
  const [showNewRec, setShowNewRec] = useState(false);
  const [newRecTitle, setNewRecTitle] = useState('');
  const [newRecSpeaker, setNewRecSpeaker] = useState('');
  const [renamingRec, setRenamingRec] = useState(false);
  const [renameDraft, setRenameDraft] = useState<{ title: string; speaker: string; notes: string }>({
    title: '',
    speaker: '',
    notes: '',
  });
  const [confirmDeleteRecId, setConfirmDeleteRecId] = useState<string | null>(null);
  const [confirmDeleteSegId, setConfirmDeleteSegId] = useState<string | null>(null);
  const [confirmClearTextSegId, setConfirmClearTextSegId] = useState<string | null>(null);
  const [confirmClearAllStamps, setConfirmClearAllStamps] = useState(false);
  const [confirmDeleteIgtId, setConfirmDeleteIgtId] = useState<string | null>(null);

  // Audio deck state
  const audioRef = useRef<HTMLAudioElement>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingSeekRef = useRef<{ sec: number; autoplay: boolean } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [curTime, setCurTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [loopSeg, setLoopSeg] = useState<TranscriptSegment | null>(null);

  // Expandable waveform views (inline per-segment + full-width recording timeline)
  const [expandedWaveSegId, setExpandedWaveSegId] = useState<string | null>(null);
  const [fullWidthWaveOpen, setFullWidthWaveOpen] = useState(false);

  const {
    activePlayback,
    playAttestation,
    playSlice,
    stopPlayback,
    deleteAttestation,
    getCutsForSegment,
    getCutsForSurface,
  } = useAudioCuts();

  // Inline Word-Timestamp ("Stamps") Editor & AI Timestamping state
  const [stampsSegId, setStampsSegId] = useState<string | null>(null);
  const [stampsDraft, setStampsDraft] = useState<ResolvedWordStamp[]>([]);
  const [aiStampBusySegId, setAiStampBusySegId] = useState<string | null>(null);
  const [aiStampAllBusy, setAiStampAllBusy] = useState(false);
  const [aligningStampsSegId, setAligningStampsSegId] = useState<string | null>(null);
  const [useVerifiedLearning, setUseVerifiedLearning] = useState(true);
  const [verifyingBusyId, setVerifyingBusyId] = useState<string | null>(null);

  // Opt-in Translation Generation, Inline Edit & Clear state
  const [translatingSegId, setTranslatingSegId] = useState<string | null>(null);
  const [confirmClearAllTranslations, setConfirmClearAllTranslations] = useState(false);
  const [inlineTrEdit, setInlineTrEdit] = useState<{
    segId: string;
    lang: 'en' | 'he';
    value: string;
  } | null>(null);
  const [showEditDetails, setShowEditDetails] = useState(false);

  // Inline Chunk Start/End Time Range Editor
  const [timeEdit, setTimeEdit] = useState<{
    segId: string;
    startText: string;
    endText: string;
  } | null>(null);
  const previewStopAtRef = useRef<number | null>(null);

  // Clicked token inspector
  const [inspected, setInspected] = useState<{
    token: string;
    seg: TranscriptSegment;
    startSec: number;
    endSec: number;
    matches: SurfaceMatch[];
    loading: boolean;
    aiGloss?: {
      lemma: string;
      pos: string;
      gender?: string;
      meaning_en: string;
      meaning_he: string;
      rootGuess?: string;
      morphologyNote: string;
      provider: string;
    };
  } | null>(null);

  // Auto-attest preview modal
  const [autoAttestProposals, setAutoAttestProposals] = useState<
    Array<{
      recordingId: string;
      segmentId: string;
      speaker: string;
      startSec: number;
      endSec: number;
      token: string;
      match: SurfaceMatch;
      contextLd: string;
      contextHe?: string;
      contextEn?: string;
      audioUrl?: string;
      selected: boolean;
    }>
  >([]);
  const [showAutoAttest, setShowAutoAttest] = useState(false);
  const [aiAudioBusy, setAiAudioBusy] = useState(false);
  const [aiAudioProvider, setAiAudioProvider] = useState<'gemini' | 'groq'>('gemini');
  const [mobileListOpen, setMobileListOpen] = useState(false);

  // Inline Leipzig 4-Tier Interlinear Gloss (IGT) Editor state
  const [openIgtSegId, setOpenIgtSegId] = useState<string | null>(null);
  const [igtDraft, setIgtDraft] = useState<{
    tokens: IgtToken[];
    freeEn: string;
    freeHe: string;
    verified: boolean;
    provider?: string;
  } | null>(null);
  const [igtBusy, setIgtBusy] = useState(false);

  const igtByKey = useMemo(() => new Map(igtList.map((g) => [g.id, g])), [igtList]);

  const selectedRec = useMemo(
    () => transcripts.find((t) => t.id === selectedId) || transcripts[0],
    [transcripts, selectedId],
  );

  // Jump from Glossary attestation context button
  useEffect(() => {
    if (focusTarget?.recordingId) {
      setSelectedId(focusTarget.recordingId);
      if (focusTarget.startSec !== undefined && audioRef.current) {
        audioRef.current.currentTime = focusTarget.startSec;
      }
    }
  }, [focusTarget]);

  // Track which recordings have local IndexedDB or Drive audio available
  useEffect(() => {
    void api.getAudioFilenameSet().then(setAudioKeys).catch(() => {});
  }, [transcripts.length, audioRevision]);

  const deferredClipQuery = useDeferredValue(clipQuery);
  const deferredSegQuery = useDeferredValue(segQuery);

  const filteredTranscripts = useMemo(() => {
    const q = deferredClipQuery.trim().toLowerCase();
    return transcripts.filter((rec) => {
      const ready = localStore.hasAudioInSet(rec, audioKeys);
      if (clipFilter === 'ready' && !ready) return false;
      if (clipFilter === 'missing' && ready) return false;
      if (clipFilter === 'whatsapp' && rec.source !== 'whatsapp' && !/^(?:wa_|ptt-|aud-)/i.test(rec.id)) return false;
      if (!q) return true;
      return (
        rec.title.toLowerCase().includes(q) ||
        (rec.speaker || '').toLowerCase().includes(q) ||
        (rec.local_filename || '').toLowerCase().includes(q) ||
        rec.id.toLowerCase().includes(q)
      );
    });
  }, [transcripts, deferredClipQuery, clipFilter, audioKeys]);

  const handleImportAudioBatch = async (fileList: FileList) => {
    const files = Array.from(fileList);
    if (!files.length) return;
    setAudioImportProg(`0/${files.length}`);
    try {
      const res = await api.importAudioFiles(files, {
        createUnmatched: true,
        onProgress: (done, total) => setAudioImportProg(`${done}/${total}`),
      });
      setAudioRevision((n) => n + 1);
      onRefreshBootstrap();
      onNotify(`Saved ${res.total} audio file(s) (${res.matched} matched, ${res.created} new)`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Audio import failed', 'error');
    } finally {
      setAudioImportProg('');
    }
  };

  const handleLinkSingleAudio = async (recordingId: string, file: File) => {
    try {
      const res = await api.linkAudioFileToRecording(recordingId, file);
      onTranscriptSaved(res.transcript);
      setAudioRevision((n) => n + 1);
      onNotify(`Linked ${res.filename}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to link audio', 'error');
    }
  };

  const handleLinkSegmentAudio = async (recordingId: string, segmentId: string, file: File) => {
    try {
      const res = await api.linkAudioFileToSegment(recordingId, segmentId, file);
      onTranscriptSaved(res.transcript);
      setAudioRevision((n) => n + 1);
      onNotify(`Linked ${res.filename} → ${segmentId}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to link segment audio', 'error');
    }
  };

  const isMultiClip = useMemo(() => (selectedRec ? isMultiClipRecording(selectedRec) : false), [selectedRec]);
  const [activeSegId, setActiveSegId] = useState<string | null>(null);
  const [activeSegFilename, setActiveSegFilename] = useState<string>('');
  const [transcribingSegId, setTranscribingSegId] = useState<string | null>(null);

  const segSpeakers = useMemo(() => {
    if (!selectedRec) return [];
    const set = new Set<string>();
    for (const s of selectedRec.segments) {
      const sp = (s.sender || '').trim();
      if (sp) set.add(sp);
    }
    return Array.from(set);
  }, [selectedRec]);

  useEffect(() => {
    setSegSpeakerFilter('all');
  }, [selectedRec?.id]);

  const filteredSegments = useMemo(() => {
    if (!selectedRec) return [];
    const trimmed = deferredSegQuery.trim();
    const q = trimmed.toLowerCase();
    const qFold = trimmed ? foldClientSearch(trimmed) : '';
    return selectedRec.segments.filter((seg) => {
      if (segStampFilter === 'stamped' && !(seg.words && seg.words.length > 0)) return false;
      if (segStampFilter === 'unstamped' && seg.words && seg.words.length > 0) return false;
      if (segTransFilter === 'translated' && !(seg.en?.trim() || seg.he?.trim())) return false;
      if (segTransFilter === 'untranslated' && (seg.en?.trim() || seg.he?.trim())) return false;
      if (segChatterOnly && seg.kind !== 'chatter' && seg.kind !== 'aside' && seg.kind !== 'note') return false;
      if (segSpeakerFilter !== 'all' && (seg.sender || selectedRec.speaker || '') !== segSpeakerFilter) return false;
      if (segCutsOnly) {
        const ref = getSegmentAudioRef(seg, selectedRec);
        if (getCutsForSegment(selectedRec.id, seg.id, ref.filename).length === 0) return false;
      }
      if (!q) return true;
      if (foldClientSearch(seg.ld || '').includes(qFold)) return true;
      if ((seg.en || '').toLowerCase().includes(q)) return true;
      if ((seg.he || '').includes(trimmed)) return true;
      if ((seg.sender || '').toLowerCase().includes(q)) return true;
      if ((seg.notes || '').toLowerCase().includes(q)) return true;
      if ((seg.audio_file || seg.local_filename || seg.id).toLowerCase().includes(q)) return true;
      return false;
    });
  }, [
    selectedRec,
    deferredSegQuery,
    segStampFilter,
    segTransFilter,
    segCutsOnly,
    segChatterOnly,
    segSpeakerFilter,
    getCutsForSegment,
  ]);

  // Resolve playable audio src directly from persistent IndexedDB or private Google Drive audio/
  // Supports both single-file recordings AND monthly WhatsApp recordings (per-segment audio clips).
  const [resolvedAudioSrc, setResolvedAudioSrc] = useState('');
  useEffect(() => {
    let cancelled = false;
    if (!selectedRec) {
      setResolvedAudioSrc('');
      setActiveSegId(null);
      setActiveSegFilename('');
      return;
    }

    if (isMultiClip) {
      const targetSeg =
        (activeSegId ? selectedRec.segments.find((s) => s.id === activeSegId) : undefined) ||
        (focusTarget?.recordingId === selectedRec.id && focusTarget.segmentId
          ? selectedRec.segments.find((s) => s.id === focusTarget.segmentId)
          : undefined) ||
        selectedRec.segments.find((s) => localStore.hasSegmentAudioInSet(s, audioKeys, selectedRec)) ||
        selectedRec.segments[0];

      if (!targetSeg) {
        setResolvedAudioSrc('');
        setActiveSegFilename('');
        return;
      }
      const ref = getSegmentAudioRef(targetSeg, selectedRec);
      if (targetSeg.id !== activeSegId) setActiveSegId(targetSeg.id);
      setActiveSegFilename(ref.filename || targetSeg.id);
      void resolvePlayableAudio(ref)
        .then((url) => {
          if (!cancelled) setResolvedAudioSrc(url || '');
        })
        .catch(() => {
          if (!cancelled) setResolvedAudioSrc('');
        });
      return () => {
        cancelled = true;
      };
    }

    setActiveSegId(null);
    setActiveSegFilename(selectedRec.local_filename || '');
    void resolvePlayableAudio({
      audioUrl: selectedRec.audio_url,
      filename: selectedRec.local_filename,
      driveFileId: selectedRec.driveFileId,
    })
      .then((url) => {
        if (!cancelled) setResolvedAudioSrc(url || '');
      })
      .catch(() => {
        if (!cancelled) setResolvedAudioSrc('');
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRec, isMultiClip, activeSegId, audioRevision, audioKeys, focusTarget]);

  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    a.playbackRate = speed;
  }, [speed, resolvedAudioSrc]);

  // Predictive preloading: warm the next adjacent clip/segment so switching takes 0ms
  useEffect(() => {
    if (!selectedRec) return;
    const timer = window.setTimeout(() => {
      if (isMultiClip) {
        const idx = selectedRec.segments.findIndex((s) => s.id === activeSegId);
        const nextSeg = idx >= 0 ? selectedRec.segments[idx + 1] : selectedRec.segments[1];
        if (nextSeg) {
          void prewarmLocalAudioRef(getSegmentAudioRef(nextSeg, selectedRec));
        }
      } else {
        const idx = filteredTranscripts.findIndex((t) => t.id === selectedRec.id);
        const nextRec = idx >= 0 ? filteredTranscripts[idx + 1] : undefined;
        if (nextRec) {
          const ref = isMultiClipRecording(nextRec)
            ? nextRec.segments?.[0]
              ? getSegmentAudioRef(nextRec.segments[0], nextRec)
              : null
            : { audioUrl: nextRec.audio_url, filename: nextRec.local_filename, driveFileId: nextRec.driveFileId };
          if (ref) void prewarmLocalAudioRef(ref);
        }
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [selectedRec, isMultiClip, activeSegId, filteredTranscripts]);

  // Audio loop + time tracking + pending seek application
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const applyPendingSeek = () => {
      const pending = pendingSeekRef.current;
      if (!pending) return;
      pendingSeekRef.current = null;
      const target = Math.max(0, pending.sec);
      try {
        a.currentTime = target;
      } catch {
        // ignore if metadata not fully ready
      }
      setCurTime(target);
      if (pending.autoplay) {
        void a.play().catch(() => {});
      }
    };
    const onTime = () => {
      setCurTime(a.currentTime);
      if (loopSeg && a.currentTime >= loopSeg.end) {
        a.currentTime = loopSeg.start;
      }
      if (previewStopAtRef.current !== null && a.currentTime >= previewStopAtRef.current) {
        previewStopAtRef.current = null;
        a.pause();
      }
    };
    const onMeta = () => {
      setDuration(a.duration || 0);
      applyPendingSeek();
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => {
      previewStopAtRef.current = null;
      setPlaying(false);
    };
    a.addEventListener('timeupdate', onTime);
    a.addEventListener('loadedmetadata', onMeta);
    a.addEventListener('canplay', applyPendingSeek);
    a.addEventListener('play', onPlay);
    a.addEventListener('pause', onPause);
    return () => {
      a.removeEventListener('timeupdate', onTime);
      a.removeEventListener('loadedmetadata', onMeta);
      a.removeEventListener('canplay', applyPendingSeek);
      a.removeEventListener('play', onPlay);
      a.removeEventListener('pause', onPause);
    };
  }, [loopSeg, resolvedAudioSrc]);

  // Exact 60fps boundary stop & loop enforcement while throttling React UI re-renders to ~22fps (every 45ms)
  useEffect(() => {
    if (!playing) return;
    let rafId = 0;
    let lastUiUpdateMs = 0;
    let lastUiAudioTime = -1;
    const tick = (now: number) => {
      const a = audioRef.current;
      if (a && !a.paused) {
        const t = a.currentTime;
        if (previewStopAtRef.current !== null && t >= previewStopAtRef.current) {
          previewStopAtRef.current = null;
          a.pause();
          setCurTime(t);
          return;
        }
        if (loopSeg && t >= loopSeg.end) {
          a.currentTime = loopSeg.start;
          lastUiUpdateMs = now;
          lastUiAudioTime = loopSeg.start;
          setCurTime(loopSeg.start);
          rafId = requestAnimationFrame(tick);
          return;
        }
        if (now - lastUiUpdateMs >= 45 || Math.abs(t - lastUiAudioTime) >= 0.25) {
          lastUiUpdateMs = now;
          lastUiAudioTime = t;
          setCurTime(t);
        }
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [playing, loopSeg]);

  // Space to play/pause audio deck
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space' && resolvedAudioSrc) {
        e.preventDefault();
        const a = audioRef.current;
        if (a) a.paused ? void a.play() : a.pause();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [resolvedAudioSrc]);

  const seekAndPlay = (sec: number, stopAtSec?: number) => {
    const a = audioRef.current;
    if (!a || !resolvedAudioSrc) {
      onNotify('Attach the local audio file or folder first to play.', 'error');
      return;
    }
    const target = Math.max(0, sec);
    previewStopAtRef.current =
      typeof stopAtSec === 'number' && Number.isFinite(stopAtSec) && stopAtSec > target ? stopAtSec : null;
    a.currentTime = target;
    setCurTime(target);
    void a.play();
  };

  // Smart jump: jumps audio to sec WITHOUT auto-playing; if already playing, jumps and continues playing!
  const jumpToWordTime = async (seg: TranscriptSegment, targetSec: number) => {
    if (!selectedRec) return;
    const safeSec = Math.max(0, Number.isFinite(targetSec) ? targetSec : 0);
    const a = audioRef.current;
    const wasPlaying = Boolean(a && !a.paused && !a.ended);
    const ref = getSegmentAudioRef(seg, selectedRec);

    if (ref.isSegmentOwn) {
      const switchingClip = activeSegId !== seg.id || !resolvedAudioSrc;
      setActiveSegId(seg.id);
      setActiveSegFilename(ref.filename || seg.id);
      const url = await resolvePlayableAudio(ref);
      if (!url) return;
      if (switchingClip || !a || a.src !== url) {
        pendingSeekRef.current = { sec: safeSec, autoplay: wasPlaying };
        setResolvedAudioSrc(url);
        if (a) {
          a.src = url;
          a.playbackRate = speed;
        }
        setCurTime(safeSec);
      } else {
        a.currentTime = safeSec;
        setCurTime(safeSec);
        if (wasPlaying) {
          void a.play().catch(() => {});
        }
      }
      return;
    }

    if (!a || !resolvedAudioSrc) return;
    a.currentTime = safeSec;
    setCurTime(safeSec);
    if (wasPlaying) {
      void a.play().catch(() => {});
    }
  };

  // Context-aware word playback:
  // - If the recording/clip is ALREADY playing -> jump to the word and KEEP playing.
  // - If paused/stopped -> play ONLY that word (respecting global Exact vs Padded) and STOP at word end.
  const handlePlayWordSmart = async (
    seg: TranscriptSegment,
    startSec: number,
    endSec: number,
    wordLabel: string,
  ) => {
    if (!selectedRec) return;
    const safeStart = Math.max(0, Number.isFinite(startSec) ? startSec : 0);
    const safeEnd = Number.isFinite(endSec) ? endSec : safeStart;
    const a = audioRef.current;
    const ref = getSegmentAudioRef(seg, selectedRec);
    const sameClipPlaying = Boolean(a && !a.paused && !a.ended) && (!ref.isSegmentOwn || activeSegId === seg.id);

    if (sameClipPlaying && a) {
      previewStopAtRef.current = null;
      a.currentTime = safeStart;
      setCurTime(safeStart);
      void a.play().catch(() => {});
      return;
    }

    if (safeEnd > safeStart + 0.02) {
      void jumpToWordTime(seg, safeStart);
      playSlice({
        label: wordLabel || seg.id,
        recordingId: selectedRec.id,
        segmentId: seg.id,
        audioFilename: ref.filename,
        audioUrl: ref.audioUrl,
        driveFileId: ref.driveFileId,
        speaker: seg.sender || selectedRec.speaker || 'Naghada speaker',
        startSec: safeStart,
        endSec: safeEnd,
        contextLd: seg.ld,
        contextHe: seg.he,
        contextEn: seg.en,
      });
      return;
    }

    await jumpToWordTime(seg, safeStart);
  };

  const playSegment = async (seg: TranscriptSegment, startOverride?: number) => {
    if (!selectedRec) return;
    const targetSec = startOverride ?? seg.start ?? 0;
    const ref = getSegmentAudioRef(seg, selectedRec);
    if (ref.isSegmentOwn) {
      setActiveSegId(seg.id);
      setActiveSegFilename(ref.filename || seg.id);
      const url = await resolvePlayableAudio(ref);
      if (!url) {
        onNotify(`Audio missing for ${ref.filename || seg.id} — click Link or import folder.`, 'error');
        return;
      }
      const a = audioRef.current;
      if (a && a.src !== url) {
        pendingSeekRef.current = { sec: Math.max(0, targetSec), autoplay: true };
        setResolvedAudioSrc(url);
        a.src = url;
        a.playbackRate = speed;
      } else {
        setResolvedAudioSrc(url);
        if (a) {
          a.currentTime = Math.max(0, targetSec);
          setCurTime(Math.max(0, targetSec));
          a.playbackRate = speed;
          void a.play().catch(() => {});
        }
      }
      return;
    }
    seekAndPlay(targetSec);
  };

  const handleTokenClick = async (token: string, seg: TranscriptSegment, timed?: WordTiming) => {
    const clean = token.replace(/^[,.;:!?()\[\]"'״׳—–]+|[,.;:!?()\[\]"'״׳—–]+$/g, '');
    if (!clean) return;
    const rawStart = timed ? timed.start : seg.start;
    const rawEnd = timed ? timed.end : seg.end;
    const startSec = typeof rawStart === 'number' && Number.isFinite(rawStart) ? rawStart : 0;
    const endSec = typeof rawEnd === 'number' && Number.isFinite(rawEnd) ? rawEnd : 0;

    // Context-aware playback: play ONLY word and stop if paused; jump and continue if already playing!
    if (timed && endSec > startSec + 0.02) {
      void handlePlayWordSmart(seg, startSec, endSec, clean);
    } else if (typeof seg.start === 'number' && Number.isFinite(seg.start)) {
      void jumpToWordTime(seg, startSec);
    }

    setInspected({ token: clean, seg, startSec, endSec, matches: [], loading: true });
    try {
      const res = await api.lookupToken(clean);
      setInspected((prev) => (prev && prev.token === clean ? { ...prev, matches: res.matches, loading: false } : prev));
    } catch {
      setInspected((prev) => (prev ? { ...prev, loading: false } : prev));
    }
  };

  const handlePinAttestation = async (match: SurfaceMatch) => {
    if (!inspected || !selectedRec) return;
    try {
      const segAudio = getSegmentAudioRef(inspected.seg, selectedRec);
      let safeStart = Number.isFinite(inspected.startSec) ? inspected.startSec : 0;
      let safeEnd = Number.isFinite(inspected.endSec) ? inspected.endSec : 0;
      // Acoustically tighten single-word pin boundaries against decoded waveform if available
      if (safeEnd > safeStart + 0.05 && safeEnd - safeStart <= 3.5) {
        try {
          const blobObj = await api.getAudioBlobByRef(segAudio);
          if (blobObj) {
            const buf = await decodeAudioBlobCached(blobObj.blob, blobObj.filename || segAudio.filename || selectedRec.id);
            const refined = refineWordCutToAudioBuffer(buf, safeStart, safeEnd, { maxLeadShiftSec: 0.35 });
            safeStart = refined.startSec;
            safeEnd = refined.endSec;
          }
        } catch {
          // Keep existing timestamps if audio cannot be decoded
        }
      }
      const { attestation } = await api.saveAttestation({
        target: match.slot,
        recordingId: selectedRec.id,
        segmentId: inspected.seg.id,
        audioUrl: segAudio.audioUrl,
        audioFilename: segAudio.filename,
        driveFileId: segAudio.driveFileId,
        startSec: safeStart,
        endSec: safeEnd,
        speaker: inspected.seg.sender || selectedRec.speaker || 'Naghada speaker',
        contextLd: inspected.seg.ld,
        contextHe: inspected.seg.he,
        contextEn: inspected.seg.en,
        verified: true,
      });
      onAttestationSaved(attestation);
      onNotify(
        `Pinned audio cut (${safeStart.toFixed(2)}s–${safeEnd.toFixed(2)}s) → ${match.slot.surface} (${match.entryId})`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to pin audio cut', 'error');
    }
  };

  const handleAiGlossInspected = async () => {
    if (!inspected) return;
    setInspected((p) => (p ? { ...p, loading: true } : p));
    try {
      const res = await api.aiGlossToken({
        token: inspected.token,
        contextLd: inspected.seg.ld,
        contextHe: inspected.seg.he,
        contextEn: inspected.seg.en,
      });
      setInspected((p) =>
        p
          ? {
              ...p,
              loading: false,
              aiGloss: { ...res.data, provider: `${res.provider}/${res.model}` },
            }
          : p,
      );
    } catch (err) {
      setInspected((p) => (p ? { ...p, loading: false } : p));
      onNotify(err instanceof Error ? err.message : 'AI gloss failed', 'error');
    }
  };

  const handleStageInspected = async () => {
    if (!inspected || !selectedRec) return;
    try {
      const g = inspected.aiGloss;
      const stagedWord = stripNuclearStress(g?.lemma || inspected.token);
      await api.saveStaging({
        word: stagedWord,
        entryType: 'word',
        pos: g?.pos,
        gender: g?.gender,
        meaning_en: g?.meaning_en,
        meaning_he: g?.meaning_he,
        rootGuess: g?.rootGuess,
        source: 'transcript',
        sourceMeta: `${selectedRec.title} · ${inspected.seg.id}`,
        context: [inspected.seg.ld],
        status: 'pending',
      });
      onRefreshBootstrap();
      onNotify(`Added "${stagedWord}" to Staging`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to add to Staging', 'error');
    }
  };

  const saveSegmentEdit = async () => {
    if (!selectedRec || !editDraft) return;
    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const prevSeg = selectedRec.segments.find((s) => s.id === editDraft.id);
    const segAudioRef = getSegmentAudioRef(editDraft, selectedRec);
    const segCuts = getCutsForSegment(selectedRec.id, editDraft.id, segAudioRef.filename);
    const hadStampsOrCuts = Boolean((prevSeg?.words && prevSeg.words.length > 0) || segCuts.length > 0);
    let reconciledWords: WordTiming[] | undefined = editDraft.words;
    if (!editDraft.ld?.trim()) {
      reconciledWords = undefined;
    } else if (hadStampsOrCuts) {
      const reconciled = reconcileWordStampsWithText(editDraft.ld, prevSeg?.words || editDraft.words, {
        segStart: editDraft.start,
        segEnd: editDraft.end,
        savedCuts: segCuts,
      });
      reconciledWords = reconciled.length ? reconciled : undefined;
      if (stampsSegId === editDraft.id) {
        setStampsDraft(
          resolveSegmentWordStamps(
            { ...editDraft, words: reconciledWords },
            segCuts,
            !segAudioRef.isSegmentOwn && duration > 0 ? duration : undefined,
          ),
        );
      }
    }
    const updatedSeg: TranscriptSegment = {
      ...editDraft,
      words: reconciledWords,
    };
    const nextRec: TranscriptRecording = {
      ...selectedRec,
      segments: selectedRec.segments.map((s) => (s.id === editDraft.id ? updatedSeg : s)),
    };
    try {
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      setEditingSegId(null);
      setEditDraft(null);
      onNotify(`Saved segment ${editDraft.id}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save segment', 'error');
    }
  };

  const openTimeEdit = (seg: TranscriptSegment) => {
    if (timeEdit?.segId === seg.id) {
      setTimeEdit(null);
      return;
    }
    setTimeEdit({
      segId: seg.id,
      startText: fmtSec(seg.start),
      endText: fmtSec(seg.end),
    });
  };

  const nudgeTimeEdit = (seg: TranscriptSegment, which: 'start' | 'end', delta: number) => {
    setTimeEdit((prev) => {
      if (!prev || prev.segId !== seg.id) return prev;
      const fallback = which === 'start' ? seg.start : seg.end;
      const cur = parseTimeInput(which === 'start' ? prev.startText : prev.endText) ?? fallback ?? 0;
      const maxLim = duration > 0 ? duration : Infinity;
      const next = Math.max(0, Math.min(maxLim, Number((cur + delta).toFixed(2))));
      return which === 'start'
        ? { ...prev, startText: fmtSec(next) }
        : { ...prev, endText: fmtSec(next) };
    });
  };

  const saveTimeEdit = async (seg: TranscriptSegment) => {
    if (!selectedRec || !timeEdit || timeEdit.segId !== seg.id) return;
    const parsedStart = parseTimeInput(timeEdit.startText);
    const parsedEnd = parseTimeInput(timeEdit.endText);
    if (parsedStart === null || parsedEnd === null) {
      onNotify('Enter valid start & end times (e.g. 0:29.3 or 29.3)', 'error');
      return;
    }
    const maxLim = duration > 0 ? duration : Infinity;
    const safeStart = Math.max(0, Math.min(maxLim, Number(parsedStart.toFixed(2))));
    const safeEnd = Math.max(safeStart + 0.1, Math.min(maxLim, Number(parsedEnd.toFixed(2))));
    const updatedSeg: TranscriptSegment = { ...seg, start: safeStart, end: safeEnd };

    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const nextRec: TranscriptRecording = {
      ...selectedRec,
      segments: selectedRec.segments.map((s) => (s.id === seg.id ? updatedSeg : s)),
    };
    try {
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      if (loopSeg?.id === seg.id) setLoopSeg(updatedSeg);
      if (editDraft?.id === seg.id) setEditDraft((d) => (d ? { ...d, start: safeStart, end: safeEnd } : d));
      setTimeEdit(null);
      onNotify(`Updated chunk range to ${fmtSec(safeStart)}–${fmtSec(safeEnd)}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update chunk range', 'error');
    }
  };

  const handleCreateRecording = async () => {
    const title = newRecTitle.trim();
    if (!title) return;
    try {
      const { transcript } = await api.createTranscript({
        id: `rec_${Date.now()}`,
        title,
        speaker: newRecSpeaker.trim() || undefined,
        segments: [],
      });
      onTranscriptSaved(transcript);
      setSelectedId(transcript.id);
      setNewRecTitle('');
      setNewRecSpeaker('');
      setShowNewRec(false);
      setMobileListOpen(false);
      onNotify(`Created "${transcript.title}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not create recording', 'error');
    }
  };

  const handleStartRenameRecording = () => {
    if (!selectedRec) return;
    setRenameDraft({
      title: selectedRec.title || '',
      speaker: selectedRec.speaker || '',
      notes: selectedRec.notes || '',
    });
    setRenamingRec(true);
    setConfirmDeleteRecId(null);
  };

  const handleSaveRenameRecording = async () => {
    if (!selectedRec || !renameDraft.title.trim()) return;
    try {
      const { transcript } = await api.renameTranscript(selectedRec.id, renameDraft);
      onTranscriptSaved(transcript);
      setRenamingRec(false);
      onNotify(`Renamed to "${transcript.title}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Rename failed', 'error');
    }
  };

  const handleDeleteRecording = async (id: string, title: string) => {
    try {
      await api.deleteTranscript(id);
      setConfirmDeleteRecId(null);
      setRenamingRec(false);
      setEditingSegId(null);
      setEditDraft(null);
      const remaining = transcripts.filter((t) => t.id !== id);
      setSelectedId(remaining[0]?.id || '');
      onTranscriptDeleted?.(id);
      onRefreshBootstrap();
      onNotify(`Deleted "${title}" (⌘Z to undo)`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Delete recording failed', 'error');
    }
  };

  const insertOrWrapEditMarkup = (prefix: string, suffix = '', placeholder = '') => {
    if (!editDraft) return;
    const el = editTextareaRef.current;
    const cur = editDraft.ld || '';
    if (!el) {
      const added = `${prefix}${placeholder}${suffix}`;
      const sep = cur.length > 0 && !/\s$/.test(cur) ? ' ' : '';
      setEditDraft({ ...editDraft, ld: `${cur}${sep}${added}` });
      return;
    }
    const selStart = el.selectionStart ?? cur.length;
    const selEnd = el.selectionEnd ?? cur.length;
    const selected = cur.slice(selStart, selEnd);
    const body = selected || placeholder;
    const before = cur.slice(0, selStart);
    const after = cur.slice(selEnd);
    const needLeadSpace = before.length > 0 && !/[\s(\[{]$/.test(before);
    const needTrailSpace = after.length > 0 && !/^[\s,.;:!?)\]}]/.test(after);
    const inserted = `${needLeadSpace ? ' ' : ''}${prefix}${body}${suffix}${needTrailSpace ? ' ' : ''}`;
    const nextText = `${before}${inserted}${after}`;
    setEditDraft({ ...editDraft, ld: nextText });
    requestAnimationFrame(() => {
      el.focus();
      const leadOffset = (needLeadSpace ? 1 : 0) + prefix.length;
      if (selected) {
        const pos = selStart + inserted.length;
        el.setSelectionRange(pos, pos);
      } else {
        el.setSelectionRange(selStart + leadOffset, selStart + leadOffset + body.length);
      }
    });
  };

  const handleAddSegment = async (kind: 'speech' | 'chatter' | 'aside' = 'speech') => {
    if (!selectedRec) return;
    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const lastSeg = selectedRec.segments[selectedRec.segments.length - 1];
    const startSec = Number.isFinite(lastSeg?.end) ? Number(lastSeg.end) : Number(curTime.toFixed(1)) || 0;
    const newSeg: TranscriptSegment = {
      id: `seg_${selectedRec.segments.length + 1}_${Date.now().toString(36).slice(-3)}`,
      start: startSec,
      end: Number((startSec + 5).toFixed(1)),
      sender: selectedRec.speaker || undefined,
      kind: kind === 'speech' ? undefined : kind,
      ld: kind === 'chatter' ? '[chatter] ' : '',
      en: '',
      he: '',
    };
    const nextRec: TranscriptRecording = {
      ...selectedRec,
      segments: [...selectedRec.segments, newSeg],
    };
    try {
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      setVisibleSegs((n) => Math.max(n, transcript.segments.length));
      setEditingSegId(newSeg.id);
      setEditDraft(structuredClone(newSeg));
      onNotify(kind === 'chatter' ? 'Added chatter segment' : 'Added new segment');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not add segment', 'error');
    }
  };

  const handleDeleteSegment = async (segId: string) => {
    if (!selectedRec) return;
    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const nextRec: TranscriptRecording = {
      ...selectedRec,
      segments: selectedRec.segments.filter((s) => s.id !== segId),
    };
    try {
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      setConfirmDeleteSegId(null);
      if (editingSegId === segId) {
        setEditingSegId(null);
        setEditDraft(null);
      }
      onNotify(`Deleted segment ${segId}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Delete segment failed', 'error');
    }
  };

  const handleSaveWaveformWords = async (seg: TranscriptSegment, nextWords: WordTiming[]) => {
    if (!selectedRec) return;
    const ref = getSegmentAudioRef(seg, selectedRec);
    const segCuts = getCutsForSegment(selectedRec.id, seg.id, ref.filename);
    const resolved = resolveSegmentWordStamps(
      { ...seg, words: nextWords },
      segCuts,
      !ref.isSegmentOwn && duration > 0 ? duration : undefined,
    );
    const cleanWords: WordTiming[] = resolved.map((w) => ({
      word: w.word,
      start: w.start,
      end: w.end,
    }));
    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const nextRec: TranscriptRecording = {
      ...selectedRec,
      segments: selectedRec.segments.map((s) =>
        s.id === seg.id ? { ...s, words: cleanWords.length ? cleanWords : undefined } : s,
      ),
    };
    try {
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      if (stampsSegId === seg.id) setStampsDraft(resolved);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save waveform timestamps', 'error');
    }
  };

  const handleWaveformSegmentRangeChange = async (segId: string, startSec: number, endSec: number) => {
    if (!selectedRec) return;
    const safeStart = Number(Math.max(0, startSec).toFixed(2));
    const safeEnd = Number(Math.max(safeStart + 0.1, endSec).toFixed(2));
    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const nextRec: TranscriptRecording = {
      ...selectedRec,
      segments: selectedRec.segments.map((s) =>
        s.id === segId ? { ...s, start: safeStart, end: safeEnd } : s,
      ),
    };
    try {
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      if (loopSeg?.id === segId) {
        const u = transcript.segments.find((s) => s.id === segId);
        if (u) setLoopSeg(u);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update chunk range', 'error');
    }
  };

  const handleOpenStampsEditor = (seg: TranscriptSegment) => {
    if (stampsSegId === seg.id) {
      setStampsSegId(null);
      setStampsDraft([]);
      return;
    }
    if (!selectedRec) return;
    const ref = getSegmentAudioRef(seg, selectedRec);
    const segCuts = getCutsForSegment(selectedRec.id, seg.id, ref.filename);
    const resolved = resolveSegmentWordStamps(
      seg,
      segCuts,
      !ref.isSegmentOwn && duration > 0 ? duration : undefined,
    );
    setStampsDraft(resolved);
    setStampsSegId(seg.id);
  };

  const handleShiftStampsDraft = (deltaSec: number) => {
    setStampsDraft((prev) =>
      prev.map((w) => {
        if (w.lockedByCut) return w;
        const s = Number(Math.max(0, w.start + deltaSec).toFixed(2));
        const e = Number(Math.max(s + 0.05, w.end + deltaSec).toFixed(2));
        return { ...w, start: s, end: e };
      }),
    );
  };

  const handleAcousticAlignStamps = async (seg: TranscriptSegment) => {
    if (!selectedRec || stampsDraft.length === 0) return;
    setAligningStampsSegId(seg.id);
    try {
      const ref = getSegmentAudioRef(seg, selectedRec);
      const stored = await api.getAudioBlobByRef(ref);
      if (!stored) throw new Error('Audio clip not available locally for waveform alignment.');
      const buf = await decodeAudioBlobCached(stored.blob, stored.filename);
      const { words: aligned, shiftSec } = alignWordTimingsToAudioBuffer(buf, stampsDraft);
      const segCuts = getCutsForSegment(selectedRec.id, seg.id, ref.filename || stored.filename);
      const resolved = resolveSegmentWordStamps(
        { ...seg, words: aligned },
        segCuts,
        !ref.isSegmentOwn && duration > 0 ? duration : undefined,
      );
      setStampsDraft(resolved);
      const sign = shiftSec >= 0 ? '+' : '';
      onNotify(
        Math.abs(shiftSec) >= 0.02
          ? `Waveform aligned stamps (${sign}${shiftSec.toFixed(2)}s) — click Save Stamps to keep`
          : 'Stamps are already aligned to the audio waveform',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Waveform alignment failed', 'error');
    } finally {
      setAligningStampsSegId(null);
    }
  };

  const handleTranslateSingleSegment = async (seg: TranscriptSegment) => {
    if (!selectedRec || !seg.ld?.trim()) return;
    setTranslatingSegId(seg.id);
    try {
      const res = await api.aiTranslateSegment({ ld: seg.ld, en: seg.en, he: seg.he });
      setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
      const nextRec: TranscriptRecording = {
        ...selectedRec,
        segments: selectedRec.segments.map((s) =>
          s.id === seg.id
            ? { ...s, en: res.data.en || s.en || '', he: res.data.he || s.he || '' }
            : s,
        ),
      };
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      onNotify(`Generated translations on ${seg.id} via ${res.provider}/${res.model}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Segment translation failed', 'error');
    } finally {
      setTranslatingSegId(null);
    }
  };

  const handleDeleteSegmentTranslation = async (segId: string, lang: 'en' | 'he') => {
    if (!selectedRec) return;
    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const nextRec: TranscriptRecording = {
      ...selectedRec,
      segments: selectedRec.segments.map((s) => (s.id === segId ? { ...s, [lang]: '' } : s)),
    };
    try {
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      if (inlineTrEdit?.segId === segId && inlineTrEdit.lang === lang) setInlineTrEdit(null);
      onNotify(`Deleted ${lang === 'he' ? 'Hebrew' : 'English'} translation on ${segId}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete translation', 'error');
    }
  };

  const handleSaveInlineTranslation = async () => {
    if (!selectedRec || !inlineTrEdit) return;
    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const nextRec: TranscriptRecording = {
      ...selectedRec,
      segments: selectedRec.segments.map((s) =>
        s.id === inlineTrEdit.segId ? { ...s, [inlineTrEdit.lang]: inlineTrEdit.value.trim() } : s,
      ),
    };
    try {
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      setInlineTrEdit(null);
      onNotify(`Saved ${inlineTrEdit.lang === 'he' ? 'Hebrew' : 'English'} translation`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not save translation', 'error');
    }
  };

  const handleClearAllTranslations = async () => {
    if (!selectedRec) return;
    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const nextRec: TranscriptRecording = {
      ...selectedRec,
      segments: selectedRec.segments.map((s) => ({ ...s, en: '', he: '' })),
    };
    try {
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      setConfirmClearAllTranslations(false);
      setInlineTrEdit(null);
      onNotify(`Cleared all EN/HE translations in "${selectedRec.title}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not clear translations', 'error');
    }
  };

  const handleRelabelCut = async (
    cut: Attestation,
    newSurface: string,
    preferredFormKey?: string,
  ) => {
    const clean = newSurface.trim();
    if (!clean) return;
    try {
      const { attestation } = await api.saveAttestation({
        ...cut,
        target: {
          ...cut.target,
          surface: clean,
          formKey: preferredFormKey ?? cut.target.formKey,
        },
      });
      onAttestationSaved(attestation);
      onNotify(`Relabeled cut "${cut.target.surface}" → "${clean}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not relabel audio cut', 'error');
    }
  };

  const handleSaveStampsEditor = async (segId: string) => {
    if (!selectedRec) return;
    const targetSeg = selectedRec.segments.find((s) => s.id === segId);
    if (!targetSeg) return;
    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const ref = getSegmentAudioRef(targetSeg, selectedRec);
    const segCuts = getCutsForSegment(selectedRec.id, segId, ref.filename);
    const draftWords: WordTiming[] = stampsDraft.map((w) => ({
      word: w.word.trim(),
      start: Number(Math.max(0, Number(w.start) || 0).toFixed(2)),
      end: Number(Math.max((Number(w.start) || 0) + 0.04, Number(w.end) || 0).toFixed(2)),
    }));
    const resolved = resolveSegmentWordStamps(
      { ...targetSeg, words: draftWords },
      segCuts,
      !ref.isSegmentOwn && duration > 0 ? duration : undefined,
    );
    const cleaned: WordTiming[] = resolved.map((w) => ({
      word: w.word,
      start: w.start,
      end: w.end,
    }));
    const nextRec: TranscriptRecording = {
      ...selectedRec,
      segments: selectedRec.segments.map((s) =>
        s.id === segId ? { ...s, words: cleaned.length ? cleaned : undefined } : s,
      ),
    };
    try {
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      setStampsSegId(null);
      onNotify(
        cleaned.length
          ? `Saved ${cleaned.length} word timestamps on ${segId}`
          : `Cleared all word timestamps on ${segId}`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save word timestamps', 'error');
    }
  };

  const handleClearSegmentStamps = async (segId: string) => {
    if (!selectedRec) return;
    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const nextRec: TranscriptRecording = {
      ...selectedRec,
      segments: selectedRec.segments.map((s) => (s.id === segId ? { ...s, words: undefined } : s)),
    };
    try {
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      if (stampsSegId === segId) setStampsDraft([]);
      onNotify(`Cleared word timestamps on ${segId}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not clear timestamps', 'error');
    }
  };

  const handleClearAllRecordingStamps = async () => {
    if (!selectedRec) return;
    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const nextRec: TranscriptRecording = {
      ...selectedRec,
      segments: selectedRec.segments.map((s) => ({ ...s, words: undefined })),
    };
    try {
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      setConfirmClearAllStamps(false);
      setStampsSegId(null);
      onNotify(`Cleared all word timestamps in "${selectedRec.title}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not clear timestamps', 'error');
    }
  };

  const handleClearSegmentTranscript = async (segId: string) => {
    if (!selectedRec) return;
    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const nextRec: TranscriptRecording = {
      ...selectedRec,
      segments: selectedRec.segments.map((s) =>
        s.id === segId ? { ...s, ld: '', en: '', he: '', words: undefined } : s,
      ),
    };
    try {
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      setConfirmClearTextSegId(null);
      if (stampsSegId === segId) setStampsSegId(null);
      onNotify(`Cleared transcription & timestamps on ${segId}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not clear transcription', 'error');
    }
  };

  const buildAnchorsForSegment = (seg: TranscriptSegment, rec: TranscriptRecording, audioFilename?: string, isSegmentOwn?: boolean) => {
    const cuts = getCutsForSegment(rec.id, seg.id, audioFilename);
    const hasBounds = !isSegmentOwn && Number.isFinite(seg.start) && Number.isFinite(seg.end) && seg.end > seg.start;
    return cuts
      .filter((c) => {
        if (!c.target?.surface?.trim() || c.endSec <= c.startSec + 0.02) return false;
        if (c.segmentId === seg.id) return true;
        if (hasBounds) {
          return c.startSec >= seg.start - 1.5 && c.endSec <= seg.end + 1.5;
        }
        return true;
      })
      .map((c) => ({
        word: c.target.surface.trim(),
        start: c.startSec,
        end: c.endSec,
      }));
  };

  const verifiedCalibration = useMemo(
    () =>
      collectVerifiedCalibration(transcripts, {
        recordingId: selectedRec?.id,
        speaker: selectedRec?.speaker,
      }),
    [transcripts, selectedRec?.id, selectedRec?.speaker],
  );

  const verifiedSegCountInRec = useMemo(
    () => (selectedRec ? selectedRec.segments.filter((s) => s.verified).length : 0),
    [selectedRec],
  );
  const unverifiedWithTextCountInRec = useMemo(
    () => (selectedRec ? selectedRec.segments.filter((s) => !s.verified && Boolean(s.ld?.trim())).length : 0),
    [selectedRec],
  );

  const handleToggleSegmentVerified = async (seg: TranscriptSegment) => {
    if (!selectedRec) return;
    const nextVal = !seg.verified;
    setVerifyingBusyId(seg.id);
    try {
      const { transcript } = await api.setSegmentVerified(selectedRec.id, seg.id, nextVal);
      onTranscriptSaved(transcript);
      onNotify(
        nextVal
          ? `Verified ${seg.id} — locked & added to studio AI learning`
          : `Unverified ${seg.id}`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update verification status', 'error');
    } finally {
      setVerifyingBusyId(null);
    }
  };

  const handleToggleRecordingVerified = async () => {
    if (!selectedRec) return;
    const nextVal = !selectedRec.verified;
    setVerifyingBusyId('__rec__');
    try {
      const { transcript } = await api.setRecordingVerified(selectedRec.id, nextVal);
      onTranscriptSaved(transcript);
      onNotify(
        nextVal
          ? `Verified entire recording "${selectedRec.title}" — studio AI will now learn from all its stamps & transcripts`
          : `Unverified recording "${selectedRec.title}"`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update recording verification', 'error');
    } finally {
      setVerifyingBusyId(null);
    }
  };

  const handleAiTimestampSegment = async (seg: TranscriptSegment) => {
    if (!selectedRec) return;
    if (!seg.ld?.trim()) {
      onNotify('Add or transcribe segment text before timestamping.', 'error');
      return;
    }
    setAiStampBusySegId(seg.id);
    try {
      const ref = getSegmentAudioRef(seg, selectedRec);
      const stored = await api.getAudioBlobByRef(ref);
      if (!stored) throw new Error(`Audio missing for ${ref.filename || seg.id}`);
      const anchors = buildAnchorsForSegment(seg, selectedRec, ref.filename || stored.filename, ref.isSegmentOwn);
      const res = await api.aiTimestampTranscript({
        file: stored.blob,
        filename: stored.filename,
        segments: [
          {
            id: seg.id,
            ld: seg.ld,
            start: ref.isSegmentOwn ? undefined : seg.start,
            end: ref.isSegmentOwn ? undefined : seg.end,
            anchors,
          },
        ],
        durationSec: !ref.isSegmentOwn && duration > 0 ? duration : undefined,
        provider: aiAudioProvider,
        recordingId: selectedRec.id,
        speaker: seg.sender || selectedRec.speaker,
        useVerifiedLearning,
      });
      const aligned = res.segments[0];
      if (!aligned) throw new Error('AI returned no timestamps');
      const segCuts = getCutsForSegment(selectedRec.id, seg.id, ref.filename || stored.filename);
      const resolvedAligned = resolveSegmentWordStamps(
        { ...seg, start: aligned.start, end: aligned.end, words: aligned.words },
        segCuts,
        !ref.isSegmentOwn && duration > 0 ? duration : undefined,
      );
      const finalWords: WordTiming[] = resolvedAligned.map((w) => ({
        word: w.word,
        start: w.start,
        end: w.end,
      }));
      setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
      const nextRec: TranscriptRecording = {
        ...selectedRec,
        segments: selectedRec.segments.map((s) =>
          s.id === seg.id
            ? {
                ...s,
                start: aligned.start,
                end: aligned.end,
                words: finalWords,
              }
            : s,
        ),
      };
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      if (stampsSegId === seg.id) setStampsDraft(resolvedAligned);
      onNotify(
        `Stamped ${finalWords.length} word(s) on ${seg.id} (${aligned.start.toFixed(2)}s–${aligned.end.toFixed(2)}s)${
          anchors.length > 0 ? ` using ${anchors.length} cut anchor${anchors.length === 1 ? '' : 's'}` : ''
        } via ${res.provider}/${res.model}`,
      );
    } catch (err) {
      if (isAbortError(err)) {
        onNotify('AI timestamping cancelled');
      } else {
        onNotify(err instanceof Error ? err.message : 'AI timestamping failed', 'error');
      }
    } finally {
      setAiStampBusySegId(null);
    }
  };

  const handleAiTimestampRecording = async (onlyUnverified = false) => {
    if (!selectedRec) return;
    const withText = selectedRec.segments.filter((s) => s.ld?.trim() && (!onlyUnverified || !s.verified));
    if (withText.length === 0) {
      onNotify(
        onlyUnverified
          ? 'All segments with text are already verified!'
          : 'No existing transcript text to timestamp — transcribe or add text first.',
        'error',
      );
      return;
    }
    setAiStampAllBusy(true);
    try {
      if (isMultiClip) {
        // Multi-clip monthly recording: timestamp each transcribed segment that has local/Drive audio
        const targets = withText.filter((s) => localStore.hasSegmentAudioInSet(s, audioKeys, selectedRec));
        if (targets.length === 0) {
          throw new Error('No audio attached for transcribed voice notes in this month.');
        }
        setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
        const updatedMap = new Map<string, { start: number; end: number; words: WordTiming[] }>();
        let okCount = 0;
        for (const seg of targets.slice(0, 20)) {
          const ref = getSegmentAudioRef(seg, selectedRec);
          const stored = await api.getAudioBlobByRef(ref);
          if (!stored) continue;
          const anchors = buildAnchorsForSegment(seg, selectedRec, ref.filename || stored.filename, true);
          const res = await api.aiTimestampTranscript({
            file: stored.blob,
            filename: stored.filename,
            segments: [{ id: seg.id, ld: seg.ld, anchors }],
            provider: aiAudioProvider,
            recordingId: selectedRec.id,
            speaker: seg.sender || selectedRec.speaker,
            useVerifiedLearning,
          });
          if (res.segments[0]) {
            const segCuts = getCutsForSegment(selectedRec.id, seg.id, ref.filename || stored.filename);
            const resolved = resolveSegmentWordStamps(
              { ...seg, start: res.segments[0].start, end: res.segments[0].end, words: res.segments[0].words },
              segCuts,
            );
            updatedMap.set(seg.id, {
              start: res.segments[0].start,
              end: res.segments[0].end,
              words: resolved.map((w) => ({ word: w.word, start: w.start, end: w.end })),
            });
            okCount++;
          }
        }
        const nextRec: TranscriptRecording = {
          ...selectedRec,
          segments: selectedRec.segments.map((s) => {
            if (onlyUnverified && s.verified) return s;
            const hit = updatedMap.get(s.id);
            return hit ? { ...s, start: hit.start, end: hit.end, words: hit.words } : s;
          }),
        };
        const { transcript } = await api.saveTranscript(nextRec);
        onTranscriptSaved(transcript);
        onNotify(
          `AI timestamped ${okCount}/${targets.length} ${onlyUnverified ? 'unverified ' : ''}voice-note transcript(s)`,
        );
        return;
      }

      // Single-file recording: align target transcript segments to the audio in one call, using locked verified segments as clock anchors
      const stored = await api.getAudioBlobByRef({
        audioUrl: selectedRec.audio_url,
        filename: selectedRec.local_filename,
        driveFileId: selectedRec.driveFileId,
      });
      if (!stored) {
        throw new Error('Attach or link the audio file first to timestamp this transcription.');
      }
      const res = await api.aiTimestampTranscript({
        file: stored.blob,
        filename: stored.filename,
        segments: withText.map((s) => ({
          id: s.id,
          ld: s.ld,
          start: Number.isFinite(s.start) && s.end > s.start ? s.start : undefined,
          end: Number.isFinite(s.end) && s.end > s.start ? s.end : undefined,
          anchors: buildAnchorsForSegment(s, selectedRec, stored.filename, false),
        })),
        durationSec: duration > 0 ? duration : undefined,
        provider: aiAudioProvider,
        recordingId: selectedRec.id,
        speaker: selectedRec.speaker,
        useVerifiedLearning,
      });
      const byId = new Map(res.segments.map((s) => [s.id, s]));
      setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
      const nextRec: TranscriptRecording = {
        ...selectedRec,
        segments: selectedRec.segments.map((s) => {
          if (onlyUnverified && s.verified) return s;
          const hit = byId.get(s.id);
          if (!hit) return s;
          const segCuts = getCutsForSegment(selectedRec.id, s.id, stored.filename);
          const resolved = resolveSegmentWordStamps(
            { ...s, start: hit.start, end: hit.end, words: hit.words },
            segCuts,
            duration > 0 ? duration : undefined,
          );
          return {
            ...s,
            start: hit.start,
            end: hit.end,
            words: resolved.map((w) => ({ word: w.word, start: w.start, end: w.end })),
          };
        }),
      };
      const totalWords = res.segments.reduce((acc, s) => acc + s.words.length, 0);
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      onNotify(
        `AI timestamped ${res.segments.length} ${onlyUnverified ? 'unverified ' : ''}segment(s) (${totalWords} words)${
          onlyUnverified && verifiedSegCountInRec > 0 ? ` · ${verifiedSegCountInRec} verified locked` : ''
        } via ${res.provider}/${res.model}`,
      );
    } catch (err) {
      if (isAbortError(err)) {
        onNotify('AI timestamping cancelled');
      } else {
        onNotify(err instanceof Error ? err.message : 'AI timestamping failed', 'error');
      }
    } finally {
      setAiStampAllBusy(false);
    }
  };

  const handleClipUndo = async () => {
    const prev = clipUndoStack[clipUndoStack.length - 1];
    if (!prev) return;
    try {
      const { transcript } = await api.saveTranscript(prev);
      setClipUndoStack((s) => s.slice(0, -1));
      onTranscriptSaved(transcript);
      onNotify('Reverted last clip edit');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Undo failed', 'error');
    }
  };

  const handleTranscribeCurrentClip = async (fileOverride?: File) => {
    if (!selectedRec) return;
    setAiAudioBusy(true);
    try {
      let audioBlob: Blob;
      let filename: string;
      let nextRec: TranscriptRecording = structuredClone(selectedRec);

      if (fileOverride) {
        const linked = await api.linkAudioFileToRecording(selectedRec.id, fileOverride);
        nextRec = structuredClone(linked.transcript);
        audioBlob = fileOverride;
        filename = linked.filename;
        setAudioRevision((n) => n + 1);
      } else {
        const stored = await api.getAudioBlobByRef({
          audioUrl: selectedRec.audio_url,
          filename: selectedRec.local_filename,
          driveFileId: selectedRec.driveFileId,
        });
        if (!stored) {
          throw new Error('Link an audio file first.');
        }
        audioBlob = stored.blob;
        filename = stored.filename;
      }

      const refText = [
        nextRec.segments.map((s) => s.ld).filter(Boolean).join(' ').trim(),
        nextRec.notes || '',
      ]
        .filter(Boolean)
        .join('\n')
        .trim();

      const res = await api.aiTranscribe({
        file: audioBlob,
        filename,
        referenceText: refText || undefined,
        provider: aiAudioProvider,
        recordingId: selectedRec.id,
        speaker: selectedRec.speaker,
        useVerifiedLearning,
      });

      if (nextRec.segments.length === 0) {
        nextRec.segments = [
          {
            id: `${nextRec.id}_00`,
            start: 0,
            end: res.words.length ? res.words[res.words.length - 1].end : 30,
            sender: nextRec.speaker || 'Speaker',
            ld: res.ld,
            en: '',
            he: '',
            words: res.words,
          },
        ];
      } else if (nextRec.segments.length === 1) {
        nextRec.segments[0].ld = res.ld || nextRec.segments[0].ld;
        if (res.words.length) nextRec.segments[0].words = res.words;
      }
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      onNotify(`Transcribed via ${res.provider}/${res.model} (${res.words.length} timed words)`);
    } catch (err) {
      if (isAbortError(err)) {
        onNotify('AI transcription cancelled');
      } else {
        onNotify(err instanceof Error ? err.message : 'AI transcription failed', 'error');
      }
    } finally {
      setAiAudioBusy(false);
    }
  };

  const handleTranscribeSegment = async (seg: TranscriptSegment) => {
    if (!selectedRec) return;
    setTranscribingSegId(seg.id);
    try {
      const ref = getSegmentAudioRef(seg, selectedRec);
      const stored = await api.getAudioBlobByRef(ref);
      if (!stored) throw new Error(`Audio missing for ${ref.filename || seg.id}`);
      const res = await api.aiTranscribe({
        file: stored.blob,
        filename: stored.filename,
        referenceText: [seg.ld, seg.notes].filter(Boolean).join('\n').trim() || undefined,
        provider: aiAudioProvider,
        recordingId: selectedRec.id,
        speaker: seg.sender || selectedRec.speaker,
        useVerifiedLearning,
      });
      const endSec = res.words.length ? res.words[res.words.length - 1].end : seg.end || 8;
      const updated: TranscriptRecording = {
        ...selectedRec,
        segments: selectedRec.segments.map((s) =>
          s.id === seg.id
            ? {
                ...s,
                end: s.end > 0 ? s.end : Number(endSec.toFixed(2)),
                ld: res.ld || s.ld,
                words: res.words.length ? res.words : s.words,
              }
            : s,
        ),
      };
      const { transcript } = await api.saveTranscript(updated);
      onTranscriptSaved(transcript);
      onNotify(`Transcribed ${stored.filename} via ${res.provider}/${res.model}`);
    } catch (err) {
      if (isAbortError(err)) {
        onNotify('Segment transcription cancelled');
      } else {
        onNotify(err instanceof Error ? err.message : 'Segment transcription failed', 'error');
      }
    } finally {
      setTranscribingSegId(null);
    }
  };

  const handleOpenAutoAttest = async () => {
    if (!selectedRec) return;
    try {
      const res = await api.previewAutoAttest(selectedRec.id);
      setAutoAttestProposals(res.proposals.map((p) => ({ ...p, selected: true })));
      setShowAutoAttest(true);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Auto-attest scan failed', 'error');
    }
  };

  const handleApplyAutoAttest = async () => {
    const chosen = autoAttestProposals.filter((p) => p.selected);
    if (chosen.length === 0) return;
    try {
      const res = await api.applyAutoAttest(
        chosen.map((p) => ({
          target: p.match.slot,
          recordingId: p.recordingId,
          segmentId: p.segmentId,
          audioUrl: p.audioUrl,
          startSec: p.startSec,
          endSec: p.endSec,
          speaker: p.speaker,
          contextLd: p.contextLd,
          contextHe: p.contextHe,
          contextEn: p.contextEn,
          verified: false,
        })),
      );
      setShowAutoAttest(false);
      onRefreshBootstrap();
      onNotify(`Auto-linked ${res.count} form-exact audio attestations`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Apply failed', 'error');
    }
  };

  const openIgtEditor = (seg: TranscriptSegment) => {
    if (!selectedRec) return;
    if (openIgtSegId === seg.id) {
      setOpenIgtSegId(null);
      setIgtDraft(null);
      return;
    }
    const existing = igtByKey.get(`${selectedRec.id}::${seg.id}`);
    if (existing) {
      setIgtDraft({
        tokens: structuredClone(existing.tokens),
        freeEn: existing.freeEn,
        freeHe: existing.freeHe,
        verified: existing.verified,
        provider: existing.provider,
      });
    } else {
      const baseTokens = splitSentenceForTimingOrIgt(seg.ld || '').map((tok) => {
        const clean = tok.replace(/^[,.;:!?()[\]"'״׳—–]+|[,.;:!?()[\]"'״׳—–]+$/g, '');
        return { surface: clean || tok, morphemes: clean || tok, gloss: '' };
      });
      setIgtDraft({
        tokens: baseTokens,
        freeEn: seg.en || '',
        freeHe: seg.he || '',
        verified: false,
      });
    }
    setOpenIgtSegId(seg.id);
  };

  const handleAiGlossIgt = async (seg: TranscriptSegment) => {
    setIgtBusy(true);
    try {
      const res = await api.aiGlossIgt({ ld: seg.ld, en: seg.en, he: seg.he });
      setIgtDraft({
        tokens: res.data.tokens || [],
        freeEn: res.data.freeEn || seg.en || '',
        freeHe: res.data.freeHe || seg.he || '',
        verified: false,
        provider: `${res.provider}/${res.model}`,
      });
      onNotify(`Drafted Leipzig IGT via ${res.provider}`);
    } catch (err) {
      if (isAbortError(err)) {
        onNotify('AI IGT glossing cancelled');
      } else {
        onNotify(err instanceof Error ? err.message : 'AI IGT glossing failed', 'error');
      }
    } finally {
      setIgtBusy(false);
    }
  };

  const handleSaveIgt = async (seg: TranscriptSegment) => {
    if (!selectedRec || !igtDraft) return;
    setIgtBusy(true);
    try {
      const res = await api.saveIgt(selectedRec.id, seg.id, igtDraft);
      onIgtSaved(res.igt);
      onNotify(`Saved Leipzig IGT for ${seg.id}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save IGT', 'error');
    } finally {
      setIgtBusy(false);
    }
  };

  const handleDeleteIgt = async (seg: TranscriptSegment) => {
    if (!selectedRec) return;
    const igtId = `${selectedRec.id}::${seg.id}`;
    setIgtBusy(true);
    try {
      await api.deleteIgt(igtId);
      setConfirmDeleteIgtId(null);
      setOpenIgtSegId(null);
      setIgtDraft(null);
      onIgtDeleted?.(igtId);
      onRefreshBootstrap();
      onNotify(`Deleted Leipzig IGT for ${seg.id}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to delete IGT', 'error');
    } finally {
      setIgtBusy(false);
    }
  };

  const activeTranslateJobs = jobs.filter((j) => j.kind === 'translate_segments' && (j.status === 'running' || j.status === 'paused'));

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden">
      {/* Left Clip Browser */}
      <aside
        className={`${
          mobileListOpen ? 'flex' : 'hidden md:flex'
        } w-full md:w-[300px] shrink-0 flex-col border-r border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#14171A]`}
      >
        <div className="px-2.5 py-2 border-b border-[#E4E1D8] dark:border-[#252A30] space-y-1.5">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-xs font-semibold text-[#171614] dark:text-white">
              Audio <span className="font-mono font-normal opacity-70">{transcripts.length}</span>
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setShowNewRec((v) => !v)}
                className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] hover:border-[#0F5C6E] text-[11px] font-medium inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
                title="Create new recording"
              >
                <Plus className="w-3 h-3" />
                New
              </button>
              <label className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] hover:border-[#0F5C6E] text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                <Upload className="w-3 h-3" />
                Files
                <input
                  type="file"
                  accept="audio/*,.opus,.ogg,.mp3,.m4a,.wav,.webm,.wma"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) void handleImportAudioBatch(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
              <label className="h-6 px-2 rounded bg-[#0F5C6E] text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
                <FolderOpen className="w-3 h-3" />
                {audioImportProg || 'Folder'}
                <input
                  type="file"
                  multiple
                  {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) void handleImportAudioBatch(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
          </div>

          {showNewRec && (
            <div className="p-2 rounded border border-[#0F5C6E]/40 bg-white dark:bg-[#111315] space-y-1.5 text-xs">
              <input
                value={newRecTitle}
                onChange={(e) => setNewRecTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreateRecording();
                  if (e.key === 'Escape') setShowNewRec(false);
                }}
                placeholder="Recording title…"
                autoFocus
                className="w-full h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-transparent"
              />
              <div className="flex items-center gap-1">
                <input
                  value={newRecSpeaker}
                  onChange={(e) => setNewRecSpeaker(e.target.value)}
                  placeholder="Speaker (optional)"
                  className="flex-1 min-w-0 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-transparent"
                />
                <button
                  type="button"
                  disabled={!newRecTitle.trim()}
                  onClick={() => void handleCreateRecording()}
                  className="h-7 px-2.5 rounded bg-[#0F5C6E] disabled:opacity-45 text-white font-medium cursor-pointer"
                >
                  Create
                </button>
                <button
                  type="button"
                  onClick={() => setShowNewRec(false)}
                  className="h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          <WindowSearchInput
            value={clipQuery}
            onChange={setClipQuery}
            placeholder="Filter clips, speaker, file…"
            primaryShortcut={!selectedRec}
            resultCount={filteredTranscripts.length}
          />

          <SegmentedToggle
            value={clipFilter}
            onChange={setClipFilter}
            className="w-full grid grid-cols-4"
            options={[
              { value: 'all', label: 'All' },
              { value: 'ready', label: 'Ready' },
              { value: 'missing', label: 'Missing' },
              { value: 'whatsapp', label: 'WA' },
            ]}
          />
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#ECEAE2] dark:divide-[#1F242B]">
          {filteredTranscripts.map((rec) => {
            const active = selectedRec?.id === rec.id;
            const segCount = rec.segments?.length || 0;
            const multi = isMultiClipRecording(rec);
            const segAudioStats = multi ? localStore.countReadySegmentsInSet(rec, audioKeys) : null;
            const hasAudio = localStore.hasAudioInSet(rec, audioKeys);
            const hasUncertain = (rec.segments || []).some((s) => s.ld?.includes('[?]'));
            return (
              <button
                key={rec.id}
                type="button"
                onMouseEnter={() => {
                  if (!hasAudio) return;
                  const ref = multi
                    ? rec.segments?.[0]
                      ? getSegmentAudioRef(rec.segments[0], rec)
                      : null
                    : { audioUrl: rec.audio_url, filename: rec.local_filename, driveFileId: rec.driveFileId };
                  if (ref) void prewarmLocalAudioRef(ref);
                }}
                onClick={() => {
                  setSelectedId(rec.id);
                  setActiveSegId(null);
                  setMobileListOpen(false);
                  setLoopSeg(null);
                  setExpandedWaveSegId(null);
                  setTimeEdit(null);
                  setRenamingRec(false);
                  setConfirmDeleteRecId(null);
                }}
                className={`w-full text-left px-2.5 py-1.5 transition-colors cursor-pointer ${
                  active ? 'bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/12' : 'hover:bg-[#EFECE3]/60 dark:hover:bg-[#1C2026]'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        hasAudio ? 'bg-emerald-600 dark:bg-emerald-400' : 'bg-amber-500'
                      }`}
                      title={
                        segAudioStats && segAudioStats.total > 0
                          ? `${segAudioStats.ready}/${segAudioStats.total} clips ready`
                          : hasAudio
                            ? 'Audio ready'
                            : 'Missing audio file'
                      }
                    />
                    <span className="font-medium text-xs text-[#171614] dark:text-white truncate">{rec.title}</span>
                  </div>
                  <span className="font-mono text-[10px] text-[#6C6960] dark:text-[#8E959E] shrink-0 tabular-nums">
                    {segAudioStats && segAudioStats.total > 0
                      ? `${segAudioStats.ready}/${segAudioStats.total}`
                      : segCount === 0
                        ? '—'
                        : `${segCount}`}
                  </span>
                </div>
                <div className="pl-3.5 text-[11px] text-[#6C6960] dark:text-[#8E959E] truncate flex items-center gap-1.5">
                  <span className="truncate">{rec.speaker || rec.local_filename || rec.id}</span>
                  {hasUncertain && <span className="font-mono text-[#B45309] dark:text-[#FBBF24]">[?]</span>}
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main Transcript & Audio Workspace */}
      <section className="flex-1 min-w-0 flex flex-col bg-white dark:bg-[#111315] overflow-hidden">
        {/* Compact Audio Deck + Clip Actions */}
        {selectedRec && (
          <div className="px-3 py-2 border-b border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#15181C] space-y-1.5 shrink-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => setMobileListOpen((v) => !v)}
                  className="md:hidden h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-xs cursor-pointer"
                >
                  Clips
                </button>
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-[#171614] dark:text-white truncate">{selectedRec.title}</h2>
                  <p className="text-[11px] text-[#6C6960] dark:text-[#8E959E] truncate">
                    {isMultiClip ? (
                      <>
                        {selectedRec.segments.length} voice notes
                        {activeSegFilename ? (
                          <>
                            {' '}
                            · playing <span className="font-mono text-[#0F5C6E] dark:text-[#38BDF8]">{activeSegFilename}</span>
                          </>
                        ) : null}
                      </>
                    ) : (
                      <>
                        {selectedRec.speaker || 'Speaker'} ·{' '}
                        <span className="font-mono">{selectedRec.local_filename || selectedRec.id}</span>
                      </>
                    )}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {clipUndoStack.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClipUndo}
                    className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-xs inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> Undo
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleStartRenameRecording}
                  className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] hover:border-[#0F5C6E] text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <Pencil className="w-3 h-3" /> Rename
                </button>

                <button
                  type="button"
                  onClick={() => void handleAddSegment('speech')}
                  className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] hover:border-[#0F5C6E] text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Segment
                </button>
                <button
                  type="button"
                  onClick={() => void handleAddSegment('chatter')}
                  title="Add a chatter / side-talk / non-speech segment"
                  className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] hover:border-amber-500 text-xs text-[#6C6960] dark:text-[#9CA3AF] hover:text-[#171614] dark:hover:text-white inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> Chatter
                </button>

                {confirmDeleteRecId === selectedRec.id ? (
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleDeleteRecording(selectedRec.id, selectedRec.title)}
                      className="h-7 px-2 rounded bg-red-600 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
                    >
                      Confirm Delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteRecId(null)}
                      className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-xs cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteRecId(selectedRec.id)}
                    className="h-7 px-2 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" /> Delete
                  </button>
                )}

                {!isMultiClip && (
                  <label
                    className={`h-7 px-2 rounded border text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                      resolvedAudioSrc
                        ? 'border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228]'
                        : 'border-amber-500 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300'
                    }`}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {resolvedAudioSrc ? 'Replace File' : 'Link Audio File'}
                    <input
                      type="file"
                      accept="audio/*,.opus,.ogg,.mp3,.m4a,.wav,.webm,.wma"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleLinkSingleAudio(selectedRec.id, f);
                        e.target.value = '';
                      }}
                    />
                  </label>
                )}

                <button
                  type="button"
                  onClick={handleOpenAutoAttest}
                  className="h-7 px-2 rounded border border-[#0F5C6E]/40 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <Wand2 className="w-3.5 h-3.5" /> Auto-Attest
                </button>

                {selectedRec.segments.some((s) => s.words && s.words.length > 0) &&
                  (confirmClearAllStamps ? (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleClearAllRecordingStamps()}
                        className="h-7 px-2 rounded bg-red-600 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
                      >
                        Clear All Stamps
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearAllStamps(false)}
                        className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-xs cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmClearAllStamps(true)}
                      title="Delete all word timestamps across this recording (keeps transcript text)"
                      className="h-7 px-2 rounded border border-red-300/80 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                    >
                      <Eraser className="w-3 h-3" /> Clear Stamps
                    </button>
                  ))}

                {selectedRec.segments.some((s) => s.en?.trim() || s.he?.trim()) &&
                  (confirmClearAllTranslations ? (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleClearAllTranslations()}
                        className="h-7 px-2 rounded bg-red-600 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
                      >
                        Clear All EN/HE
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearAllTranslations(false)}
                        className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-xs cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmClearAllTranslations(true)}
                      title="Delete all English & Hebrew translations across this recording (keeps transcripts)"
                      className="h-7 px-2 rounded border border-red-300/80 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                    >
                      <Eraser className="w-3 h-3" /> Clear Translations
                    </button>
                  ))}

                {aiEnabled && (
                  <>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.startTranslateJob(selectedRec.id);
                          onRefreshBootstrap();
                          onNotify('Started segment translation');
                        } catch (err) {
                          onNotify(err instanceof Error ? err.message : 'Batch translate failed', 'error');
                        }
                      }}
                      className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                    >
                      <Languages className="w-3.5 h-3.5" /> Translate
                    </button>

                    <button
                      type="button"
                      disabled={verifyingBusyId === '__rec__'}
                      onClick={() => void handleToggleRecordingVerified()}
                      title={
                        selectedRec.verified
                          ? 'Recording marked Perfect / Verified — click to unverify'
                          : 'Mark everything in this recording as Perfect / Verified so AI learns from its stamps & transcripts across the studio'
                      }
                      className={`h-7 px-2.5 rounded border text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                        selectedRec.verified
                          ? 'border-emerald-600 bg-emerald-600 text-white'
                          : 'border-emerald-600/50 bg-emerald-600/8 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-600/15'
                      }`}
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      {selectedRec.verified
                        ? `Verified All (${selectedRec.segments.length})`
                        : verifiedSegCountInRec > 0
                          ? `Verify All (${verifiedSegCountInRec}/${selectedRec.segments.length})`
                          : 'Verify All'}
                    </button>

                    {verifiedSegCountInRec > 0 && unverifiedWithTextCountInRec > 0 && (
                      <button
                        type="button"
                        disabled={aiStampAllBusy}
                        onClick={() => void handleAiTimestampRecording(true)}
                        title="Keep all verified segments locked untouched and use them as exact clock & speaker anchors to stamp only unverified segments"
                        className="h-7 px-2.5 rounded border border-emerald-600/60 bg-emerald-600/12 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-600/20 text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-50"
                      >
                        <Lock className="w-3 h-3" />
                        {aiStampAllBusy
                          ? 'Stamping…'
                          : `Stamp Unverified (${unverifiedWithTextCountInRec})`}
                      </button>
                    )}

                    {selectedRec.segments.some((s) => s.ld?.trim()) && (
                      <button
                        type="button"
                        disabled={aiStampAllBusy}
                        onClick={() => void handleAiTimestampRecording(false)}
                        title="AI forced-alignment: timestamp your existing transcription segments & words without changing the text"
                        className="h-7 px-2.5 rounded border border-[#0F5C6E]/60 bg-[#0F5C6E]/10 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/20 text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-50"
                      >
                        <Clock className="w-3.5 h-3.5" />
                        {aiStampAllBusy ? 'Timestamping…' : 'AI Timestamp Existing'}
                      </button>
                    )}

                    {verifiedCalibration.totalVerifiedSegments > 0 && (
                      <label
                        title="Feed studio-wide verified segments (prioritizing this recording's locked anchors, same speaker, and matching words) into AI transcribing & timestamping"
                        className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] text-[11px] inline-flex items-center gap-1.5 cursor-pointer select-none whitespace-nowrap"
                      >
                        <input
                          type="checkbox"
                          checked={useVerifiedLearning}
                          onChange={(e) => setUseVerifiedLearning(e.target.checked)}
                          className="accent-emerald-600"
                        />
                        <span className="text-[#57544C] dark:text-[#C8CDD3]">
                          Learn Verified ({verifiedCalibration.sameSpeakerCount > 0
                            ? `${verifiedCalibration.sameSpeakerCount} spk · `
                            : ''}
                          {verifiedCalibration.totalVerifiedSegments})
                        </span>
                      </label>
                    )}

                    <div className="inline-flex items-center gap-1.5">
                      <SegmentedToggle
                        value={aiAudioProvider}
                        onChange={setAiAudioProvider}
                        options={[
                          { value: 'gemini', label: 'Gemini' },
                          { value: 'groq', label: 'Groq' },
                        ]}
                      />
                      {isMultiClip ? (
                        <button
                          type="button"
                          disabled={aiAudioBusy}
                          onClick={async () => {
                            const pendingCount = selectedRec.segments.filter((s) => !s.ld?.trim()).length;
                            if (pendingCount === 0) {
                              onNotify('All clips in this month already have transcripts');
                              return;
                            }
                            await api.startTranscribeWhatsAppJob([selectedRec.id], aiAudioProvider, true, 25);
                            onRefreshBootstrap();
                            onNotify(`Transcribing up to ${Math.min(25, pendingCount)} clip(s) in ${selectedRec.title}`);
                          }}
                          className="h-7 px-2.5 text-xs font-medium bg-[#0F5C6E] text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          Transcribe Month ({selectedRec.segments.filter((s) => !s.ld?.trim()).length})
                        </button>
                      ) : resolvedAudioSrc ? (
                        <button
                          type="button"
                          disabled={aiAudioBusy}
                          onClick={() => void handleTranscribeCurrentClip()}
                          className="h-7 px-2.5 text-xs font-medium bg-[#0F5C6E] text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          {aiAudioBusy ? 'Transcribing…' : 'AI Transcribe'}
                        </button>
                      ) : (
                        <label className="h-7 px-2.5 text-xs font-medium inline-flex items-center gap-1 cursor-pointer hover:bg-[#EFECE3]/60 dark:hover:bg-[#262B33] whitespace-nowrap">
                          <Upload className="w-3.5 h-3.5" />
                          {aiAudioBusy ? 'Processing…' : 'Upload & Transcribe'}
                          <input
                            type="file"
                            accept="audio/*,.opus,.ogg,.mp3,.m4a,.wav,.webm"
                            disabled={aiAudioBusy}
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) void handleTranscribeCurrentClip(f);
                              e.target.value = '';
                            }}
                          />
                        </label>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>

            {renamingRec && (
              <div className="p-2 rounded border border-[#0F5C6E]/45 bg-white dark:bg-[#111315] grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center text-xs">
                <input
                  value={renameDraft.title}
                  onChange={(e) => setRenameDraft((p) => ({ ...p, title: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleSaveRenameRecording();
                    if (e.key === 'Escape') setRenamingRec(false);
                  }}
                  placeholder="Recording title"
                  autoFocus
                  className="sm:col-span-4 h-7 px-2 font-medium rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-transparent"
                />
                <input
                  value={renameDraft.speaker}
                  onChange={(e) => setRenameDraft((p) => ({ ...p, speaker: e.target.value }))}
                  placeholder="Speaker"
                  className="sm:col-span-3 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-transparent"
                />
                <input
                  value={renameDraft.notes}
                  onChange={(e) => setRenameDraft((p) => ({ ...p, notes: e.target.value }))}
                  placeholder="Notes"
                  className="sm:col-span-3 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-transparent"
                />
                <div className="sm:col-span-2 flex items-center justify-end gap-1">
                  <button
                    type="button"
                    disabled={!renameDraft.title.trim()}
                    onClick={() => void handleSaveRenameRecording()}
                    className="h-7 px-2.5 rounded bg-[#0F5C6E] disabled:opacity-45 text-white font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Check className="w-3 h-3" /> Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setRenamingRec(false)}
                    className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {!renamingRec && selectedRec.notes && (
              <div className="px-2 py-1 rounded bg-white dark:bg-[#111315] border border-[#ECEAE2] dark:border-[#232830] text-[11px] text-[#57544C] dark:text-[#9CA3AF] truncate">
                {selectedRec.notes.replace(/\n/g, ' · ')}
              </div>
            )}

            {/* Active Batch Job Progress Strip */}
            {activeTranslateJobs.map((job) => (
              <div
                key={job.id}
                className="px-2.5 py-1.5 rounded bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/12 flex items-center justify-between gap-2 text-xs"
              >
                <span className="font-mono text-[11px]">
                  Batch translate ({job.status}): {job.completed}/{job.total} · {job.currentLabel}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => api.controlJob(job.id, job.status === 'running' ? 'pause' : 'resume').then(onRefreshBootstrap)}
                    className="px-2 py-0.5 rounded border border-current text-[11px] cursor-pointer"
                  >
                    {job.status === 'running' ? 'Pause' : 'Resume'}
                  </button>
                  <button
                    type="button"
                    onClick={() => api.controlJob(job.id, 'cancel').then(onRefreshBootstrap)}
                    className="px-2 py-0.5 rounded border border-current text-[11px] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ))}

            {/* Audio Player Bar */}
            <div className="flex items-center gap-2 text-xs">
              <audio ref={audioRef} src={resolvedAudioSrc || undefined} preload="metadata" />
              <button
                type="button"
                disabled={!resolvedAudioSrc}
                onClick={() => {
                  const a = audioRef.current;
                  if (a) a.paused ? void a.play() : a.pause();
                }}
                className="h-7 w-7 rounded bg-[#0F5C6E] disabled:opacity-40 text-white inline-flex items-center justify-center shrink-0 cursor-pointer"
                title="Play / Pause (Space)"
              >
                {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-current" />}
              </button>
              <button
                type="button"
                disabled={!resolvedAudioSrc}
                onClick={() => audioRef.current && (audioRef.current.currentTime = Math.max(0, audioRef.current.currentTime - 2))}
                className="h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] font-mono text-[11px] disabled:opacity-40 cursor-pointer"
              >
                -2s
              </button>
              <button
                type="button"
                disabled={!resolvedAudioSrc}
                onClick={() => audioRef.current && (audioRef.current.currentTime = audioRef.current.currentTime + 2)}
                className="h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] font-mono text-[11px] disabled:opacity-40 cursor-pointer"
              >
                +2s
              </button>
              <input
                type="range"
                min={0}
                max={duration || 100}
                step={0.1}
                value={curTime}
                disabled={!resolvedAudioSrc}
                onChange={(e) => {
                  if (audioRef.current) audioRef.current.currentTime = Number(e.target.value);
                }}
                className="flex-1 accent-[#0F5C6E] h-1.5"
              />
              <span className="font-mono text-[11px] text-[#6C6960] dark:text-[#8E959E] whitespace-nowrap">
                {fmtSec(curTime)} / {fmtSec(duration)}
              </span>
              <SegmentedToggle
                value={String(speed)}
                onChange={(v) => setSpeed(Number(v))}
                options={[
                  { value: '0.5', label: '0.5×' },
                  { value: '0.75', label: '0.75×' },
                  { value: '1', label: '1×' },
                  { value: '1.25', label: '1.25×' },
                ]}
              />
              <button
                type="button"
                onClick={() => setFullWidthWaveOpen((v) => !v)}
                title="Toggle full-width recording waveform & word locations"
                className={`h-7 px-2 rounded border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0 ${
                  fullWidthWaveOpen
                    ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white'
                    : 'border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] text-[#3F3D38] dark:text-[#C5C9D0] hover:border-[#0F5C6E]'
                }`}
              >
                <AudioLines className="w-3.5 h-3.5" /> Waveform
              </button>
              {loopSeg && (
                <button
                  type="button"
                  onClick={() => setLoopSeg(null)}
                  className="h-7 px-2 rounded bg-[#0F5C6E]/15 text-[#0F5C6E] dark:text-[#38BDF8] font-mono text-[11px] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Repeat className="w-3 h-3" /> Loop {loopSeg.id} ×
                </button>
              )}
              {!resolvedAudioSrc && (
                <span className="text-[11px] text-amber-700 dark:text-amber-400 hidden sm:inline">
                  Missing audio — use Folder or Link Audio File
                </span>
              )}
              {resolvedAudioSrc && /\.wma$/i.test(selectedRec.local_filename || '') && (
                <span className="text-[11px] text-amber-700 dark:text-amber-400 hidden sm:inline">
                  .wma needs mp3/opus conversion for browser audio
                </span>
              )}
            </div>

            {/* Full-Width Recording Waveform Timeline */}
            {fullWidthWaveOpen && (() => {
              const activeFullSeg = isMultiClip
                ? selectedRec.segments.find((s) => s.id === activeSegId) || selectedRec.segments[0]
                : selectedRec.segments.find((s) => curTime >= s.start && curTime <= s.end) ||
                  (expandedWaveSegId ? selectedRec.segments.find((s) => s.id === expandedWaveSegId) : undefined) ||
                  selectedRec.segments[0];
              const fullAudioRef = activeFullSeg && isMultiClip
                ? getSegmentAudioRef(activeFullSeg, selectedRec)
                : {
                    audioUrl: selectedRec.audio_url,
                    filename: selectedRec.local_filename,
                    driveFileId: selectedRec.driveFileId,
                  };
              const fullSegCuts = activeFullSeg
                ? getCutsForSegment(selectedRec.id, activeFullSeg.id, fullAudioRef.filename)
                : [];
              const fullWords: ResolvedWordStamp[] = activeFullSeg
                ? resolveSegmentWordStamps(
                    activeFullSeg,
                    fullSegCuts,
                    !isMultiClip && duration > 0 ? duration : undefined,
                  )
                : [];

              return (
                <InteractiveWaveformTimeline
                  mode={isMultiClip ? 'segment' : 'recording'}
                  audioRef={fullAudioRef}
                  words={fullWords}
                  segments={isMultiClip ? undefined : selectedRec.segments}
                  activeSegmentId={activeFullSeg?.id}
                  onSelectSegment={(seg) => {
                    setExpandedWaveSegId(seg.id);
                    void jumpToWordTime(seg, seg.start);
                  }}
                  onSegmentRangeChange={
                    isMultiClip
                      ? undefined
                      : (segId, s, e) => void handleWaveformSegmentRangeChange(segId, s, e)
                  }
                  currentSec={curTime}
                  isPlaying={playing}
                  playbackRate={speed}
                  onTogglePlaybackRate={() => setSpeed((s) => (s === 1 ? 0.75 : 1))}
                  onTogglePlay={() => {
                    const a = audioRef.current;
                    if (a) a.paused ? void a.play() : a.pause();
                  }}
                  onSeek={(sec) => {
                    const a = audioRef.current;
                    if (a) {
                      a.currentTime = Math.max(0, sec);
                      setCurTime(Math.max(0, sec));
                    }
                  }}
                  onPlayWord={(w) => {
                    if (activeFullSeg) {
                      void handlePlayWordSmart(activeFullSeg, w.start, w.end, w.word);
                    }
                  }}
                  onWordsChange={(nextWords) => {
                    if (activeFullSeg) {
                      void handleSaveWaveformWords(activeFullSeg, nextWords);
                    }
                  }}
                  onOpenCutAligner={
                    onOpenWordClipAligner && activeFullSeg
                      ? (w) =>
                          onOpenWordClipAligner({
                            targetWord: w.word,
                            recordingId: selectedRec.id,
                            segmentId: activeFullSeg.id,
                            audioFilename: fullAudioRef.filename,
                            audioUrl: fullAudioRef.audioUrl,
                            driveFileId: fullAudioRef.driveFileId,
                            speaker: activeFullSeg.sender || selectedRec.speaker || 'Grandma',
                            startSec: w.start,
                            endSec: w.end,
                            contextLd: activeFullSeg.ld,
                            contextHe: activeFullSeg.he,
                            contextEn: activeFullSeg.en,
                            attestation: w.lockedByCut,
                          })
                      : undefined
                  }
                  onAiStamp={
                    aiEnabled && activeFullSeg?.ld?.trim()
                      ? () => void handleAiTimestampSegment(activeFullSeg)
                      : undefined
                  }
                  aiBusy={Boolean(activeFullSeg && aiStampBusySegId === activeFullSeg.id)}
                  onAttachAudio={(file) => {
                    if (isMultiClip && activeFullSeg) {
                      void handleLinkSegmentAudio(selectedRec.id, activeFullSeg.id, file);
                    } else {
                      void handleLinkSingleAudio(selectedRec.id, file);
                    }
                  }}
                  title={
                    isMultiClip && activeFullSeg
                      ? `Full Waveform · ${activeFullSeg.audio_file || activeFullSeg.id}`
                      : `Full Recording Waveform · ${selectedRec.title}`
                  }
                  height={160}
                />
              );
            })()}
          </div>
        )}

        {/* Per-Recording Segment Search & Toggle Filter Bar */}
        {selectedRec && selectedRec.segments.length > 0 && (
          <div className="px-4 py-1.5 border-b border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#14171A] flex flex-wrap items-center gap-1.5 shrink-0">
            <WindowSearchInput
              value={segQuery}
              onChange={(v) => {
                setSegQuery(v);
                setVisibleSegs(40);
              }}
              placeholder="Search segments (LD, EN, HE, speaker, file)…"
              className="flex-1 min-w-[180px] max-w-xs"
              resultCount={filteredSegments.length}
            />
            <div className="flex flex-wrap items-center gap-1">
              <ToggleFilterButton
                active={segStampFilter === 'stamped'}
                onClick={() => setSegStampFilter((cur) => (cur === 'stamped' ? 'all' : 'stamped'))}
              >
                Stamped
              </ToggleFilterButton>
              <ToggleFilterButton
                active={segStampFilter === 'unstamped'}
                onClick={() => setSegStampFilter((cur) => (cur === 'unstamped' ? 'all' : 'unstamped'))}
              >
                Unstamped
              </ToggleFilterButton>
              <ToggleFilterButton
                active={segCutsOnly}
                onClick={() => setSegCutsOnly((v) => !v)}
              >
                Has cuts
              </ToggleFilterButton>
              <ToggleFilterButton
                active={segTransFilter === 'translated'}
                onClick={() => setSegTransFilter((cur) => (cur === 'translated' ? 'all' : 'translated'))}
              >
                Translated
              </ToggleFilterButton>
              <ToggleFilterButton
                active={segTransFilter === 'untranslated'}
                onClick={() => setSegTransFilter((cur) => (cur === 'untranslated' ? 'all' : 'untranslated'))}
              >
                Untranslated
              </ToggleFilterButton>
              <ToggleFilterButton
                active={segChatterOnly}
                onClick={() => setSegChatterOnly((v) => !v)}
              >
                Chatter
              </ToggleFilterButton>
              {segSpeakers.length > 1 &&
                segSpeakers.map((sp) => (
                  <ToggleFilterButton
                    key={sp}
                    active={segSpeakerFilter === sp}
                    onClick={() => setSegSpeakerFilter((cur) => (cur === sp ? 'all' : sp))}
                  >
                    {sp}
                  </ToggleFilterButton>
                ))}
              {(segQuery ||
                segStampFilter !== 'all' ||
                segTransFilter !== 'all' ||
                segCutsOnly ||
                segChatterOnly ||
                segSpeakerFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setSegQuery('');
                    setSegStampFilter('all');
                    setSegTransFilter('all');
                    setSegCutsOnly(false);
                    setSegChatterOnly(false);
                    setSegSpeakerFilter('all');
                  }}
                  className="h-6 px-1.5 text-[10.5px] text-[#0F5C6E] dark:text-[#38BDF8] hover:underline cursor-pointer whitespace-nowrap"
                >
                  Reset
                </button>
              )}
            </div>
          </div>
        )}

        {/* Segments + Token Inspector Split */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          <div
            className="flex-1 overflow-y-auto divide-y divide-[#ECEAE2] dark:divide-[#1F242B]"
            onScroll={(e) => {
              const el = e.currentTarget;
              if (
                selectedRec &&
                el.scrollTop + el.clientHeight > el.scrollHeight - 250 &&
                visibleSegs < filteredSegments.length
              ) {
                setVisibleSegs((n) => n + 40);
              }
            }}
          >
            {selectedRec && selectedRec.segments.length === 0 && (
              <div className="p-8 text-center space-y-2.5">
                <AudioLines className="w-8 h-8 mx-auto text-[#8A867C]" />
                <p className="text-sm font-medium text-[#171614] dark:text-white">
                  {selectedRec.title} has no transcript segments yet
                </p>
                <div className="flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleAddSegment()}
                    className="h-7 px-3 rounded bg-[#0F5C6E] text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Segment
                  </button>
                </div>
              </div>
            )}

            {selectedRec && selectedRec.segments.length > 0 && filteredSegments.length === 0 && (
              <div className="p-8 text-center text-xs text-[#6C6960] dark:text-[#8E959E]">
                No segments match the current search or filters.
              </div>
            )}

            {filteredSegments.slice(0, visibleSegs).map((seg) => {
              const isEditing = editingSegId === seg.id && editDraft;
              const segAudioRef = getSegmentAudioRef(seg, selectedRec);
              const segHasAudio = segAudioRef.isSegmentOwn
                ? localStore.hasSegmentAudioInSet(seg, audioKeys, selectedRec)
                : Boolean(resolvedAudioSrc);
              const segCuts = getCutsForSegment(selectedRec.id, seg.id, segAudioRef.filename);
              const segCutByFold = new Map<string, Attestation>();
              for (const cut of segCuts) {
                const key = foldClientSearch(cut.target.surface);
                if (key && !segCutByFold.has(key)) segCutByFold.set(key, cut);
              }
              const isActive = segAudioRef.isSegmentOwn
                ? activeSegId === seg.id && Boolean(resolvedAudioSrc)
                : Boolean(resolvedAudioSrc) && curTime >= seg.start && curTime <= seg.end;
              const resolvedSegWords = resolveSegmentWordStamps(
                seg,
                segCuts,
                !segAudioRef.isSegmentOwn && duration > 0 ? duration : undefined,
              );
              const wordsForDisplay =
                (seg.words && seg.words.length > 0) || segCuts.length > 0 ? resolvedSegWords : undefined;
              const { baseDir: segBaseDir, runs: bidiRuns } = buildBidiDisplayRuns(
                seg.id,
                seg.ld,
                wordsForDisplay,
              );
              const isHebSeg = segBaseDir === 'rtl';
              const cleanSegNotes = sanitizeSegmentContextNotes(seg.notes);

              const segLangMeta = seg.language ? getTranscriptLanguageMeta(seg.language) : undefined;
              const showSegLang = Boolean(segLangMeta && segLangMeta.code !== 'ld' && segLangMeta.code !== 'mixed');
              const isChatterSeg = seg.kind === 'chatter' || seg.kind === 'aside' || seg.kind === 'note';

              return (
                <div
                  key={seg.id}
                  className={`px-4 py-2.5 space-y-1.5 transition-colors ${
                    isActive
                      ? 'bg-[#0F5C6E]/6 dark:bg-[#38BDF8]/8'
                      : isChatterSeg
                        ? 'bg-[#FAF9F5]/80 dark:bg-[#15181D]/60'
                        : ''
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                    <div className="flex flex-wrap items-center gap-2 font-mono min-w-0">
                      {segAudioRef.isSegmentOwn && (
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            segHasAudio ? 'bg-emerald-600 dark:bg-emerald-400' : 'bg-amber-500'
                          }`}
                          title={segHasAudio ? 'Voice note ready' : 'Missing voice note audio'}
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => void playSegment(seg)}
                        className="inline-flex items-center gap-1 text-[#0F5C6E] dark:text-[#38BDF8] hover:underline cursor-pointer"
                      >
                        {isActive && playing ? (
                          <span className="inline-flex items-end gap-[1.5px] h-3 w-3 shrink-0">
                            <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-1" />
                            <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-2" />
                            <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-3" />
                          </span>
                        ) : (
                          <Play className="w-3 h-3 fill-current" />
                        )}
                        {segAudioRef.isSegmentOwn
                          ? segAudioRef.filename || seg.id
                          : `${fmtSec(seg.start)}–${fmtSec(seg.end)}`}
                      </button>
                      {!segAudioRef.isSegmentOwn && (
                        <button
                          type="button"
                          onClick={() => openTimeEdit(seg)}
                          title="Edit chunk start & end time"
                          className={`p-0.5 rounded transition-colors cursor-pointer ${
                            timeEdit?.segId === seg.id
                              ? 'bg-[#0F5C6E] text-white'
                              : 'text-[#8A867C] hover:text-[#0F5C6E] dark:hover:text-[#38BDF8]'
                          }`}
                        >
                          <Pencil className="w-2.5 h-2.5" />
                        </button>
                      )}
                      {seg.date && <span>{seg.date}</span>}
                      <span dir="auto" className="font-sans">{seg.sender || selectedRec.speaker}</span>
                      {seg.kind && seg.kind !== 'speech' && (
                        <span className="font-sans italic text-[#6C6960] dark:text-[#9CA3AF]">
                          · {seg.kind}
                        </span>
                      )}
                      {showSegLang && segLangMeta && (
                        <span
                          title={`Segment language: ${segLangMeta.label}`}
                          className="font-sans text-[#57544C] dark:text-[#9CA3AF]"
                        >
                          · {segLangMeta.label}
                        </span>
                      )}
                      {!segAudioRef.isSegmentOwn && <span>· {seg.id}</span>}
                      {seg.words?.length ? (
                        <span className="text-emerald-700 dark:text-emerald-400">· {seg.words.length} stamped</span>
                      ) : null}
                      {segCuts.length > 0 && (
                        <span className="text-[#0F5C6E] dark:text-[#38BDF8] font-medium">
                          · {segCuts.length} cut{segCuts.length === 1 ? '' : 's'}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        disabled={verifyingBusyId === seg.id}
                        onClick={() => void handleToggleSegmentVerified(seg)}
                        title={
                          seg.verified
                            ? 'Verified & locked as gold-standard calibration (click to unlock)'
                            : 'Mark this segment as Perfect / Verified — locks timestamps and teaches AI across the studio'
                        }
                        className={`h-5 px-1.5 rounded border text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                          seg.verified
                            ? 'border-emerald-600 bg-emerald-600 text-white'
                            : 'border-[#D8D4C8] dark:border-[#2C323B] text-[#57544C] dark:text-[#9CA3AF] hover:border-emerald-600 hover:text-emerald-700 dark:hover:text-emerald-300'
                        }`}
                      >
                        <CheckCircle2 className="w-2.5 h-2.5" />
                        {seg.verified ? 'Verified' : 'Verify'}
                      </button>
                      {segAudioRef.isSegmentOwn && !segHasAudio && (
                        <label className="h-5 px-1.5 rounded border border-amber-500/70 text-amber-800 dark:text-amber-300 text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer">
                          <Upload className="w-2.5 h-2.5" /> Link
                          <input
                            type="file"
                            accept="audio/*,.opus,.ogg,.mp3,.m4a,.wav,.webm,.wma"
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) void handleLinkSegmentAudio(selectedRec.id, seg.id, f);
                              e.target.value = '';
                            }}
                          />
                        </label>
                      )}
                      {aiEnabled && segAudioRef.isSegmentOwn && segHasAudio && (
                        <button
                          type="button"
                          disabled={transcribingSegId === seg.id}
                          onClick={() => void handleTranscribeSegment(seg)}
                          title="Transcribe this voice note with AI"
                          className="h-5 px-1.5 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <Sparkles className="w-2.5 h-2.5" />
                          {transcribingSegId === seg.id ? '…' : seg.ld ? 'Re-AI' : 'Transcribe'}
                        </button>
                      )}
                      {aiEnabled && segHasAudio && seg.ld?.trim() && (
                        <button
                          type="button"
                          disabled={aiStampBusySegId === seg.id}
                          onClick={() => void handleAiTimestampSegment(seg)}
                          title="AI timestamp existing transcription words on this segment without changing your text"
                          className="h-5 px-1.5 rounded border border-[#0F5C6E]/55 bg-[#0F5C6E]/8 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/15 text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <Clock className="w-2.5 h-2.5" />
                          {aiStampBusySegId === seg.id ? 'Stamping…' : 'AI Stamp'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleOpenStampsEditor(seg)}
                        title="Edit, add, or delete word timestamps (stamps) for this segment"
                        className={`h-5 px-1.5 rounded border text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer ${
                          stampsSegId === seg.id
                            ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white'
                            : seg.words?.length
                              ? 'border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] bg-[#0F5C6E]/8'
                              : 'border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E]'
                        }`}
                      >
                        <Clock className="w-2.5 h-2.5" /> Stamps{seg.words?.length ? ` (${seg.words.length})` : ''}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedWaveSegId((cur) => (cur === seg.id ? null : seg.id))
                        }
                        title="Expand interactive audio waveform & drag-to-stamp words"
                        className={`h-5 px-1.5 rounded border text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer ${
                          expandedWaveSegId === seg.id
                            ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white'
                            : 'border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E]'
                        }`}
                      >
                        <AudioLines className="w-2.5 h-2.5" /> Wave
                      </button>
                      <button
                        type="button"
                        onClick={() => setLoopSeg(loopSeg?.id === seg.id ? null : seg)}
                        title="Loop this segment"
                        className={`h-5 px-1.5 rounded border text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer ${
                          loopSeg?.id === seg.id
                            ? 'border-[#0F5C6E] text-[#0F5C6E] dark:text-[#38BDF8] bg-[#0F5C6E]/10'
                            : 'border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E]'
                        }`}
                      >
                        <Repeat className="w-2.5 h-2.5" /> Loop
                      </button>
                      <button
                        type="button"
                        onClick={() => openIgtEditor(seg)}
                        title="Leipzig 4-Tier Interlinear Gloss (IGT)"
                        className={`h-5 px-1.5 rounded border text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer ${
                          igtByKey.has(`${selectedRec.id}::${seg.id}`)
                            ? 'border-[#0F5C6E]/50 text-[#0F5C6E] dark:text-[#38BDF8] bg-[#0F5C6E]/8'
                            : 'border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E]'
                        }`}
                      >
                        IGT{igtByKey.get(`${selectedRec.id}::${seg.id}`)?.verified ? ' ✓' : ''}
                      </button>
                      {aiEnabled && seg.ld?.trim() && (
                        <button
                          type="button"
                          disabled={translatingSegId === seg.id}
                          onClick={() => void handleTranslateSingleSegment(seg)}
                          title="Generate English & Hebrew translation for this segment"
                          className="h-5 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <Languages className="w-2.5 h-2.5" />
                          {translatingSegId === seg.id ? '…' : 'Translate'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setEditingSegId(seg.id);
                          setEditDraft(structuredClone(seg));
                          setShowEditDetails(false);
                          setConfirmDeleteSegId(null);
                          setConfirmClearTextSegId(null);
                        }}
                        title="Edit transcription text"
                        className="h-5 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-2.5 h-2.5" /> Edit
                      </button>
                      {(seg.ld?.trim() || seg.en?.trim() || seg.he?.trim() || (seg.words?.length ?? 0) > 0) &&
                        (confirmClearTextSegId === seg.id ? (
                          <span className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleClearSegmentTranscript(seg.id)}
                              className="h-5 px-1.5 rounded bg-amber-600 text-white text-[10px] font-medium cursor-pointer"
                            >
                              Clear Text
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmClearTextSegId(null)}
                              className="h-5 px-1 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[10px] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmClearTextSegId(seg.id);
                              setConfirmDeleteSegId(null);
                            }}
                            title="Delete transcription text & timestamps while keeping this audio clip"
                            className="h-5 px-1.5 rounded border border-amber-400/70 dark:border-amber-800 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30 text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Eraser className="w-2.5 h-2.5" /> Clear
                          </button>
                        ))}
                      {confirmDeleteSegId === seg.id ? (
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleDeleteSegment(seg.id)}
                            className="h-5 px-1.5 rounded bg-red-600 text-white text-[10px] font-medium cursor-pointer"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteSegId(null)}
                            className="h-5 px-1 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[10px] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteSegId(seg.id);
                            setConfirmClearTextSegId(null);
                          }}
                          title="Delete segment"
                          className="h-5 px-1.5 rounded border border-red-300/80 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-2.5 h-2.5" /> Delete
                        </button>
                      )}
                    </div>
                  </div>

                  {timeEdit?.segId === seg.id && !segAudioRef.isSegmentOwn && (() => {
                    const draftStart = parseTimeInput(timeEdit.startText);
                    const draftEnd = parseTimeInput(timeEdit.endText);
                    const draftDur =
                      draftStart !== null && draftEnd !== null && draftEnd > draftStart
                        ? (draftEnd - draftStart).toFixed(1)
                        : null;
                    return (
                      <div className="p-2 rounded border border-[#0F5C6E]/45 bg-[#FAF9F5] dark:bg-[#14171A] flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] font-mono">
                        {/* Start time controls */}
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-[#6C6960] dark:text-[#8E959E] text-[10.5px]">Start</span>
                          <input
                            type="text"
                            value={timeEdit.startText}
                            onChange={(e) =>
                              setTimeEdit((prev) => (prev ? { ...prev, startText: e.target.value } : prev))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void saveTimeEdit(seg);
                              }
                              if (e.key === 'Escape') setTimeEdit(null);
                            }}
                            placeholder="0:00.0"
                            className="w-[66px] h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] text-[#171614] dark:text-[#ECEEEB] focus:border-[#0F5C6E] focus:outline-none"
                          />
                          {([-0.5, -0.1, 0.1, 0.5] as const).map((d) => (
                            <button
                              key={`s${d}`}
                              type="button"
                              onClick={() => nudgeTimeEdit(seg, 'start', d)}
                              className="h-6 px-1 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[10px] cursor-pointer"
                            >
                              {d > 0 ? `+${d}` : d}
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() =>
                              setTimeEdit((prev) => (prev ? { ...prev, startText: fmtSec(curTime) } : prev))
                            }
                            title={`Set start to current audio playhead (${fmtSec(curTime)})`}
                            className="h-6 px-1.5 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-[10px] cursor-pointer"
                          >
                            Now
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const s = draftStart ?? seg.start;
                              const e = draftEnd ?? seg.end;
                              seekAndPlay(s, e > s ? e : undefined);
                            }}
                            title="Play from drafted start to drafted end"
                            className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[#0F5C6E] dark:text-[#38BDF8] inline-flex items-center cursor-pointer"
                          >
                            <Play className="w-2.5 h-2.5 fill-current" />
                          </button>
                        </div>

                        {/* End time controls */}
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-[#6C6960] dark:text-[#8E959E] text-[10.5px]">End</span>
                          <input
                            type="text"
                            value={timeEdit.endText}
                            onChange={(e) =>
                              setTimeEdit((prev) => (prev ? { ...prev, endText: e.target.value } : prev))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void saveTimeEdit(seg);
                              }
                              if (e.key === 'Escape') setTimeEdit(null);
                            }}
                            placeholder="0:00.0"
                            className="w-[66px] h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] text-[#171614] dark:text-[#ECEEEB] focus:border-[#0F5C6E] focus:outline-none"
                          />
                          {([-0.5, -0.1, 0.1, 0.5] as const).map((d) => (
                            <button
                              key={`e${d}`}
                              type="button"
                              onClick={() => nudgeTimeEdit(seg, 'end', d)}
                              className="h-6 px-1 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[10px] cursor-pointer"
                            >
                              {d > 0 ? `+${d}` : d}
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() =>
                              setTimeEdit((prev) => (prev ? { ...prev, endText: fmtSec(curTime) } : prev))
                            }
                            title={`Set end to current audio playhead (${fmtSec(curTime)})`}
                            className="h-6 px-1.5 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-[10px] cursor-pointer"
                          >
                            Now
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const s = draftStart ?? seg.start;
                              const e = draftEnd ?? seg.end;
                              const tailStart = Math.max(s, e - 1.5);
                              seekAndPlay(tailStart, e);
                            }}
                            title="Preview last 1.5s up to drafted end"
                            className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[#0F5C6E] dark:text-[#38BDF8] inline-flex items-center gap-0.5 text-[10px] cursor-pointer"
                          >
                            <Play className="w-2.5 h-2.5 fill-current" /> Tail
                          </button>
                        </div>

                        {/* Duration + Save / Cancel */}
                        <div className="flex items-center gap-1.5 ml-auto">
                          {draftDur && (
                            <span className="text-[10px] text-[#6C6960] dark:text-[#8E959E] tabular-nums">
                              {draftDur}s
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => void saveTimeEdit(seg)}
                            className="h-6 px-2 rounded bg-[#0F5C6E] text-white text-[10.5px] font-sans font-medium cursor-pointer"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setTimeEdit(null)}
                            className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[10.5px] font-sans cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    );
                  })()}

                  {cleanSegNotes && !(isEditing && showEditDetails) && (
                    <div className="text-[11px] text-[#6C6960] dark:text-[#8E959E] bg-[#FAF9F5] dark:bg-[#16191D] px-2 py-1 rounded border border-[#ECEAE2] dark:border-[#232830]">
                      {cleanSegNotes}
                    </div>
                  )}

                  {!isEditing && !seg.ld?.trim() && (
                    <div className="text-xs italic text-[#8A867C]">
                      Untranscribed voice note{aiEnabled && segHasAudio ? ' — click Transcribe or Edit' : ' — click Edit to transcribe'}
                    </div>
                  )}

                  {isEditing ? (
                    <div className="space-y-1.5 pt-0.5">
                      <AutoResizeTextarea
                        textareaRef={editTextareaRef}
                        dir={isHebrewDominant(editDraft.ld) ? 'rtl' : 'ltr'}
                        value={editDraft.ld}
                        onChange={(e) => setEditDraft({ ...editDraft, ld: e.target.value })}
                        onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                            e.preventDefault();
                            void saveSegmentEdit();
                          }
                          if (e.key === 'Escape') {
                            setEditingSegId(null);
                            setEditDraft(null);
                            setShowEditDetails(false);
                          }
                        }}
                        autoFocus
                        placeholder="Transcript… use [chatter], [laughter], or {he: עברית} / {fa: فارسی} for language switches"
                        className={`w-full px-2.5 py-2 text-[13.5px] leading-relaxed rounded border border-[#0F5C6E] bg-white dark:bg-[#171A1E] text-[#171614] dark:text-[#ECEEEB] focus:outline-none ${
                          isHebrewDominant(editDraft.ld) ? 'font-hebrew text-right' : ''
                        }`}
                      />
                      {/* Fieldwork Quick-Insert Bar: Chatter / Non-Speech Annotations & Inline Language Switches */}
                      <div className="flex flex-wrap items-center gap-1 text-[10.5px]">
                        <select
                          value={editDraft.kind || 'speech'}
                          onChange={(e) => {
                            const k = e.target.value as 'speech' | 'chatter' | 'aside' | 'note';
                            setEditDraft({ ...editDraft, kind: k === 'speech' ? undefined : k });
                          }}
                          title="Segment type"
                          className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#14171A] text-[#171614] dark:text-[#E5E7EB]"
                        >
                          <option value="speech">Speech</option>
                          <option value="chatter">Chatter</option>
                          <option value="aside">Aside</option>
                          <option value="note">Note</option>
                        </select>
                        <select
                          value={getTranscriptLanguageMeta(editDraft.language)?.code || 'ld'}
                          onChange={(e) => {
                            const lang = e.target.value;
                            setEditDraft({ ...editDraft, language: lang === 'ld' ? undefined : lang });
                          }}
                          title="Primary language of this segment"
                          className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#14171A] text-[#171614] dark:text-[#E5E7EB]"
                        >
                          {TRANSCRIPT_LANGUAGES.map((l) => (
                            <option key={l.code} value={l.code}>
                              {l.label}
                            </option>
                          ))}
                        </select>
                        <span className="text-[#C9C4B6] dark:text-[#2C323B] select-none">|</span>
                        {(['[chatter]', '[laughter]', '[pause]', '[crosstalk]', '[?]'] as const).map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => insertOrWrapEditMarkup(tag)}
                            title={`Insert ${tag} at cursor`}
                            className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#14171A] hover:border-[#0F5C6E] text-[#57544C] dark:text-[#9CA3AF] font-mono text-[10px] cursor-pointer"
                          >
                            {tag}
                          </button>
                        ))}
                        <span className="text-[#C9C4B6] dark:text-[#2C323B] select-none">|</span>
                        {(['he', 'fa', 'ar', 'ku', 'en', 'ld'] as const).map((code) => (
                          <button
                            key={code}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => insertOrWrapEditMarkup(`{${code}: `, '}', '…')}
                            title={`Wrap selected text or insert inline ${code.toUpperCase()} language switch`}
                            className="h-6 px-1.5 rounded border border-indigo-400/50 dark:border-indigo-500/40 bg-indigo-500/8 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/15 font-mono text-[10px] cursor-pointer"
                          >
                            {`{${code}: }`}
                          </button>
                        ))}
                      </div>
                      {showEditDetails && (
                        <div className="p-2 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#14171A] space-y-2 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[#6C6960] dark:text-[#8E959E]">Speaker:</span>
                            {speakers.length > 0 && (
                              <select
                                value={speakers.some((sp) => sp.name === editDraft.sender) ? editDraft.sender : ''}
                                onChange={(e) => {
                                  if (e.target.value) setEditDraft({ ...editDraft, sender: e.target.value });
                                }}
                                className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                              >
                                <option value="">Choose from registry…</option>
                                {speakers.map((sp) => (
                                  <option key={sp.id} value={sp.name}>
                                    {sp.name} ({sp.accessTier})
                                  </option>
                                ))}
                              </select>
                            )}
                            <input
                              value={editDraft.sender || ''}
                              onChange={(e) => setEditDraft({ ...editDraft, sender: e.target.value })}
                              placeholder="Speaker name"
                              className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] flex-1 min-w-[140px] max-w-xs"
                            />
                            {!segAudioRef.isSegmentOwn && (
                              <div className="inline-flex items-center gap-1 font-mono text-[11px]">
                                <input
                                  type="number"
                                  step="0.1"
                                  min={0}
                                  value={Number.isFinite(editDraft.start) ? editDraft.start : 0}
                                  onChange={(e) => setEditDraft({ ...editDraft, start: Number(e.target.value) || 0 })}
                                  title="Start (sec)"
                                  className="w-16 h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                                />
                                <span>–</span>
                                <input
                                  type="number"
                                  step="0.1"
                                  min={0}
                                  value={Number.isFinite(editDraft.end) ? editDraft.end : 0}
                                  onChange={(e) => setEditDraft({ ...editDraft, end: Number(e.target.value) || 0 })}
                                  title="End (sec)"
                                  className="w-16 h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                                />
                                <span className="text-[#8A867C]">s</span>
                              </div>
                            )}
                          </div>
                          <input
                            dir="auto"
                            value={editDraft.notes || ''}
                            onChange={(e) => setEditDraft({ ...editDraft, notes: e.target.value })}
                            placeholder="Segment note / context…"
                            className="w-full h-7 px-2 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                          />
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={saveSegmentEdit}
                          className="h-7 px-2.5 rounded bg-[#0F5C6E] text-white text-[11px] font-medium cursor-pointer"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingSegId(null);
                            setEditDraft(null);
                            setShowEditDetails(false);
                          }}
                          className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowEditDetails((v) => !v)}
                          className="ml-auto h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[10.5px] text-[#6C6960] dark:text-[#8E959E] hover:border-[#0F5C6E] cursor-pointer"
                        >
                          {showEditDetails ? 'Hide Details' : 'Speaker / Time'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    /* Clickable Naghada/Hebrew Tokens — Inline Bidi Runs (<bdi>) + Zero-Shift Natural Karaoke + Cumulative Hyphenated Chains */
                    (() => {
                      const segIsLoadedAudio = segAudioRef.isSegmentOwn ? activeSegId === seg.id : true;
                      const activeChains = new Map<string, { maxActiveIdx: number; intensity: number }>();
                      const chainPlayRanges = new Map<string, WordTiming>();
                      for (const run of bidiRuns) {
                        for (const grp of run.groups) {
                          for (const sub of grp.subs) {
                            if (!sub.chainId || typeof sub.chainIndex !== 'number') continue;
                            const tokenCut = sub.clean ? segCutByFold.get(foldClientSearch(sub.clean)) : undefined;
                            const chainCut = sub.chainRaw ? segCutByFold.get(foldClientSearch(sub.chainRaw)) : undefined;
                            const effectiveTimed: WordTiming | undefined =
                              sub.timed ||
                              (tokenCut
                                ? { word: sub.display, start: tokenCut.startSec, end: tokenCut.endSec }
                                : undefined);
                            // Track the full unsplit audio span of this hyphenated chain
                            const candidateSpan: WordTiming | undefined = chainCut
                              ? { word: sub.chainRaw || sub.display, start: chainCut.startSec, end: chainCut.endSec }
                              : sub.chainTimed || effectiveTimed;
                            if (candidateSpan) {
                              const prevSpan = chainPlayRanges.get(sub.chainId);
                              if (!prevSpan) {
                                chainPlayRanges.set(sub.chainId, { ...candidateSpan });
                              } else {
                                prevSpan.start = Math.min(prevSpan.start, candidateSpan.start);
                                prevSpan.end = Math.max(prevSpan.end, candidateSpan.end);
                              }
                            }
                            const karaoke = computeWordKaraokeState(
                              curTime,
                              effectiveTimed?.start,
                              effectiveTimed?.end,
                              Boolean(effectiveTimed) && Boolean(resolvedAudioSrc) && segIsLoadedAudio,
                            );
                            const isCutPlaying = Boolean(
                              (tokenCut && activePlayback?.attestation.id === tokenCut.id) ||
                                (chainCut && activePlayback?.attestation.id === chainCut.id),
                            );
                            const inst = isCutPlaying ? 1 : karaoke.active ? karaoke.intensity : 0;
                            if (inst > 0) {
                              const prev = activeChains.get(sub.chainId);
                              if (!prev || sub.chainIndex > prev.maxActiveIdx) {
                                activeChains.set(sub.chainId, {
                                  maxActiveIdx: sub.chainIndex,
                                  intensity: Math.max(prev?.intensity ?? 0, inst),
                                });
                              } else {
                                prev.intensity = Math.max(prev.intensity, inst);
                              }
                            }
                          }
                        }
                      }

                      const renderTokenGroup = (group: DisplayTokenGroup) => {
                        if (group.isAnnotation) {
                          const isQ = group.rawText === '[?]';
                          return (
                            <span
                              className={`inline align-baseline font-sans italic text-[12px] select-none ${
                                isQ
                                  ? 'px-1 rounded-[3px] bg-amber-500/15 text-amber-800 dark:text-amber-300'
                                  : 'text-[#7A766C] dark:text-[#8E959E]'
                              }`}
                            >
                              {group.rawText}
                            </span>
                          );
                        }
                        if (group.isStandalonePunct) {
                          return (
                            <span className="text-[#8A867C] select-none px-0.5">
                              {group.rawText}
                            </span>
                          );
                        }
                        const langMeta = group.langCode ? getTranscriptLanguageMeta(group.langCode) : undefined;
                        const langFontCls = langMeta?.fontClass || '';
                        const subTokens = group.subs;
                        if (
                          subTokens.length === 1 &&
                          !subTokens[0].separatorBefore &&
                          !subTokens[0].separatorAfter
                        ) {
                          const sub = subTokens[0];
                          const isUncertain = group.rawText.includes('[?]');
                          const tokenCut = sub.clean ? segCutByFold.get(foldClientSearch(sub.clean)) : undefined;
                          const chainCut = sub.chainRaw ? segCutByFold.get(foldClientSearch(sub.chainRaw)) : undefined;
                          const effectiveTimed: WordTiming | undefined =
                            sub.timed ||
                            (tokenCut
                              ? { word: sub.display, start: tokenCut.startSec, end: tokenCut.endSec }
                              : undefined);
                          const playTimed: WordTiming | undefined =
                            (sub.chainId ? chainPlayRanges.get(sub.chainId) : undefined) ||
                            sub.chainTimed ||
                            effectiveTimed;
                          const karaoke = computeWordKaraokeState(
                            curTime,
                            effectiveTimed?.start,
                            effectiveTimed?.end,
                            Boolean(effectiveTimed) && Boolean(resolvedAudioSrc) && segIsLoadedAudio,
                          );
                          const isCutPlaying = Boolean(
                            (tokenCut && activePlayback?.attestation.id === tokenCut.id) ||
                              (chainCut && activePlayback?.attestation.id === chainCut.id),
                          );
                          const chainInfo = sub.chainId ? activeChains.get(sub.chainId) : undefined;
                          const isPriorInChain = Boolean(
                            chainInfo && typeof sub.chainIndex === 'number' && chainInfo.maxActiveIdx > sub.chainIndex,
                          );
                          const showGlow = isPriorInChain || karaoke.active || isCutPlaying;
                          const glowIntensity = isCutPlaying
                            ? 1
                            : isPriorInChain
                              ? Math.max(chainInfo!.intensity, karaoke.intensity)
                              : karaoke.intensity;
                          const sweepProgress = isPriorInChain
                            ? 1
                            : isCutPlaying
                              ? Math.max(0, Math.min(1, activePlayback?.progress ?? 1))
                              : karaoke.progress;
                          const hasCut = Boolean(tokenCut || chainCut);
                          return (
                            <span className={langFontCls}>
                              <button
                                type="button"
                                dir={sub.dir}
                                onClick={() => void handleTokenClick(sub.display, seg, playTimed)}
                                title={
                                  sub.chainRaw && playTimed
                                    ? `Play chain "${sub.chainRaw}" (${playTimed.start.toFixed(2)}s–${playTimed.end.toFixed(2)}s) · Inspect "${sub.clean || sub.display}"`
                                    : tokenCut
                                      ? `Saved cut (${tokenCut.startSec.toFixed(2)}s–${tokenCut.endSec.toFixed(2)}s) · Click to view cuts & inspect`
                                      : effectiveTimed
                                        ? `${effectiveTimed.start.toFixed(2)}s–${effectiveTimed.end.toFixed(2)}s · Click to jump & inspect`
                                        : 'Click to inspect & jump to segment'
                                }
                                className={`inline-block relative align-baseline px-1 rounded transition-colors duration-150 cursor-pointer ${
                                  showGlow
                                    ? 'text-[#0A4A5A] dark:text-[#BAE6FD]'
                                    : isUncertain
                                      ? 'bg-[#FEF3C7] dark:bg-[#451A03] text-[#92400E] dark:text-[#FDE68A]'
                                      : hasCut
                                        ? 'underline decoration-dotted decoration-[#0F5C6E]/80 dark:decoration-[#38BDF8]/80 underline-offset-4 hover:bg-[#0F5C6E]/12 dark:hover:bg-[#38BDF8]/15 text-[#171614] dark:text-[#ECEEEB]'
                                        : 'hover:bg-[#0F5C6E]/12 dark:hover:bg-[#38BDF8]/15 text-[#171614] dark:text-[#ECEEEB]'
                                }`}
                              >
                                {showGlow && (
                                  <span
                                    className="pointer-events-none absolute inset-0"
                                    style={{ opacity: glowIntensity }}
                                  >
                                    <span
                                      className="absolute bottom-0 inset-x-0 h-[2px] bg-[#0F5C6E] dark:bg-[#38BDF8] rounded-full"
                                      style={{
                                        transform: `scaleX(${sweepProgress})`,
                                        transformOrigin: sub.dir === 'rtl' ? 'right center' : 'left center',
                                        willChange: 'transform',
                                      }}
                                    />
                                  </span>
                                )}
                                <span className="relative">{sub.display}</span>
                              </button>
                            </span>
                          );
                        }

                        // Multi-part or hyphen-attached complex (e.g. g-bet-mədraš or ה-əlha):
                        // Each part stays a separate clickable button for lookup/inspection,
                        // clicking any part plays the FULL hyphenated chain, and whenever part N is active,
                        // all preceding parts (0..N-1) and their connecting '-' stay lit together.
                        const subStates = subTokens.map((sub) => {
                          const tokenCut = sub.clean ? segCutByFold.get(foldClientSearch(sub.clean)) : undefined;
                          const chainCut = sub.chainRaw ? segCutByFold.get(foldClientSearch(sub.chainRaw)) : undefined;
                          const effectiveTimed: WordTiming | undefined =
                            sub.timed ||
                            (tokenCut
                              ? { word: sub.display, start: tokenCut.startSec, end: tokenCut.endSec }
                              : undefined);
                          const playTimed: WordTiming | undefined =
                            (sub.chainId ? chainPlayRanges.get(sub.chainId) : undefined) ||
                            sub.chainTimed ||
                            effectiveTimed;
                          const karaoke = computeWordKaraokeState(
                            curTime,
                            effectiveTimed?.start,
                            effectiveTimed?.end,
                            Boolean(effectiveTimed) && Boolean(resolvedAudioSrc) && segIsLoadedAudio,
                          );
                          const isCutPlaying = Boolean(
                            (tokenCut && activePlayback?.attestation.id === tokenCut.id) ||
                              (chainCut && activePlayback?.attestation.id === chainCut.id),
                          );
                          return { sub, tokenCut, chainCut, effectiveTimed, playTimed, karaoke, isCutPlaying };
                        });

                        const groupDir = group.dir === 'neutral' ? segBaseDir : group.dir;
                        return (
                          <span dir={groupDir} className={`inline-flex items-baseline whitespace-nowrap ${langFontCls}`}>
                            {subStates.map(({ sub, tokenCut, chainCut, effectiveTimed, playTimed, karaoke, isCutPlaying }, sIdx) => {
                              const isUncertain = sub.display.includes('[?]');
                              const chainInfo = sub.chainId ? activeChains.get(sub.chainId) : undefined;
                              const cIdx = typeof sub.chainIndex === 'number' ? sub.chainIndex : sIdx;
                              const isPriorInChain = Boolean(chainInfo && chainInfo.maxActiveIdx > cIdx);
                              const showGlow = isPriorInChain || karaoke.active || isCutPlaying;
                              const glowIntensity = isCutPlaying
                                ? 1
                                : isPriorInChain
                                  ? Math.max(chainInfo!.intensity, karaoke.intensity)
                                  : karaoke.intensity;
                              const sweepProgress = isPriorInChain
                                ? 1
                                : isCutPlaying
                                  ? Math.max(0, Math.min(1, activePlayback?.progress ?? 1))
                                  : karaoke.progress;
                              const hyphenBeforeLit = Boolean(
                                sub.separatorBefore && cIdx > 0 && chainInfo && chainInfo.maxActiveIdx >= cIdx,
                              );
                              const hyphenAfterLit = Boolean(
                                sub.separatorAfter && chainInfo && chainInfo.maxActiveIdx > cIdx,
                              );
                              const hasCut = Boolean(tokenCut || chainCut);
                              return (
                                <span key={`${group.key}-h-${sIdx}`} className="inline-flex items-baseline">
                                  {sub.separatorBefore && (
                                    <span
                                      className={`relative select-none transition-colors duration-150 ${
                                        hyphenBeforeLit
                                          ? 'text-[#0A4A5A] dark:text-[#BAE6FD]'
                                          : 'text-[#8A867C]'
                                      }`}
                                    >
                                      {hyphenBeforeLit && chainInfo && (
                                        <span
                                          className="pointer-events-none absolute inset-0"
                                          style={{ opacity: chainInfo.intensity }}
                                        >
                                          <span className="absolute bottom-0 inset-x-0 h-[2px] bg-[#0F5C6E] dark:bg-[#38BDF8]" />
                                        </span>
                                      )}
                                      <span className="relative">{sub.separatorBefore}</span>
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    dir={sub.dir}
                                    onClick={() => void handleTokenClick(sub.display, seg, playTimed)}
                                    title={
                                      playTimed
                                        ? `Play chain "${sub.chainRaw || group.rawText}" (${playTimed.start.toFixed(2)}s–${playTimed.end.toFixed(2)}s) · Inspect "${sub.clean || sub.display}"`
                                        : tokenCut
                                          ? `Saved cut "${sub.clean || sub.display}" (${tokenCut.startSec.toFixed(2)}s–${tokenCut.endSec.toFixed(2)}s) · Click to view cuts & inspect`
                                          : effectiveTimed
                                            ? `${sub.clean || sub.display} (${effectiveTimed.start.toFixed(2)}s–${effectiveTimed.end.toFixed(2)}s) · Click to jump & inspect`
                                            : `Inspect "${sub.clean || sub.display}" (part of ${group.rawText})`
                                    }
                                    className={`inline-block relative align-baseline px-0.5 rounded transition-colors duration-150 cursor-pointer ${
                                      showGlow
                                        ? 'text-[#0A4A5A] dark:text-[#BAE6FD]'
                                        : isUncertain
                                          ? 'bg-[#FEF3C7] dark:bg-[#451A03] text-[#92400E] dark:text-[#FDE68A]'
                                          : hasCut
                                            ? 'underline decoration-dotted decoration-[#0F5C6E]/80 dark:decoration-[#38BDF8]/80 underline-offset-4 hover:bg-[#0F5C6E]/15 dark:hover:bg-[#38BDF8]/20 text-[#171614] dark:text-[#ECEEEB]'
                                            : 'hover:bg-[#0F5C6E]/15 dark:hover:bg-[#38BDF8]/20 text-[#171614] dark:text-[#ECEEEB]'
                                    }`}
                                  >
                                    {showGlow && (
                                      <span
                                        className="pointer-events-none absolute inset-0"
                                        style={{ opacity: glowIntensity }}
                                      >
                                        <span
                                          className="absolute bottom-0 inset-x-0 h-[2px] bg-[#0F5C6E] dark:bg-[#38BDF8] rounded-full"
                                          style={{
                                            transform: `scaleX(${sweepProgress})`,
                                            transformOrigin: sub.dir === 'rtl' ? 'right center' : 'left center',
                                            willChange: 'transform',
                                          }}
                                        />
                                      </span>
                                    )}
                                    <span className="relative">{sub.display}</span>
                                  </button>
                                  {sub.separatorAfter && (
                                    <span
                                      className={`relative select-none transition-colors duration-150 ${
                                        hyphenAfterLit
                                          ? 'text-[#0A4A5A] dark:text-[#BAE6FD]'
                                          : 'text-[#8A867C]'
                                      }`}
                                    >
                                      {hyphenAfterLit && chainInfo && (
                                        <span
                                          className="pointer-events-none absolute inset-0"
                                          style={{ opacity: chainInfo.intensity }}
                                        >
                                          <span className="absolute bottom-0 inset-x-0 h-[2px] bg-[#0F5C6E] dark:bg-[#38BDF8]" />
                                        </span>
                                      )}
                                      <span className="relative">{sub.separatorAfter}</span>
                                    </span>
                                  )}
                                </span>
                              );
                            })}
                          </span>
                        );
                      };

                      return (
                        <div className="flex items-start justify-between gap-2 group">
                          <div
                            dir={segBaseDir}
                            className={`font-lang-scaled text-[14px] leading-[1.8] flex-1 min-w-0 break-words ${
                              isHebSeg ? 'text-right' : 'text-left'
                            }`}
                          >
                            {bidiRuns.map((run) => {
                              if (run.isLineBreak) {
                                return <br key={run.key} />;
                              }
                              const runContent = run.groups.map((group, gIdx) => (
                                <Fragment key={group.key}>
                                  {gIdx > 0 && !group.noSpaceBefore ? ' ' : null}
                                  {renderTokenGroup(group)}
                                </Fragment>
                              ));
                              if (run.langCode) {
                                const runLangMeta = getTranscriptLanguageMeta(run.langCode);
                                const shortLabel = runLangMeta?.shortLabel || run.langCode.toUpperCase();
                                const theme = getLangSpanTheme(run.langCode);
                                return (
                                  <Fragment key={run.key}>
                                    {run.spaceBefore ? ' ' : null}
                                    <bdi
                                      dir={run.dir}
                                      title={
                                        runLangMeta
                                          ? `Language: ${runLangMeta.label}`
                                          : `Language: ${run.langCode}`
                                      }
                                      className={`inline rounded-[3px] px-1 py-[0.5px] [box-decoration-break:clone] ${theme.spanClass} ${runLangMeta?.fontClass || ''}`}
                                    >
                                      <span
                                        aria-hidden="true"
                                        className={`font-mono text-[9px] font-semibold uppercase tracking-wider opacity-75 me-1 select-none ${theme.labelClass}`}
                                      >
                                        {shortLabel}
                                      </span>
                                      {runContent}
                                    </bdi>
                                  </Fragment>
                                );
                              }
                              if (run.dir !== segBaseDir) {
                                return (
                                  <Fragment key={run.key}>
                                    {run.spaceBefore ? ' ' : null}
                                    {run.leadingPunctBeforeRun ? (
                                      <span className="text-[#171614] dark:text-[#ECEEEB]">
                                        {run.leadingPunctBeforeRun}
                                      </span>
                                    ) : null}
                                    <bdi dir={run.dir} className="font-lang">
                                      {runContent}
                                    </bdi>
                                    {run.trailingPunctAfterRun ? (
                                      <span className="text-[#171614] dark:text-[#ECEEEB]">
                                        {run.trailingPunctAfterRun}
                                      </span>
                                    ) : null}
                                  </Fragment>
                                );
                              }
                              return (
                                <Fragment key={run.key}>
                                  {run.spaceBefore ? ' ' : null}
                                  {runContent}
                                </Fragment>
                              );
                            })}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingSegId(seg.id);
                              setEditDraft(structuredClone(seg));
                              setShowEditDetails(false);
                              setConfirmDeleteSegId(null);
                              setConfirmClearTextSegId(null);
                            }}
                            title="Edit transcription"
                            className="p-0.5 text-[#8A867C] hover:text-[#0F5C6E] dark:hover:text-[#38BDF8] opacity-60 group-hover:opacity-100 shrink-0 cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })()
                  )}

                      {inlineTrEdit?.segId === seg.id && inlineTrEdit.lang === 'en' ? (
                        <div className="space-y-1 text-xs">
                          <AutoResizeTextarea
                            value={inlineTrEdit.value}
                            onChange={(e) => setInlineTrEdit({ ...inlineTrEdit, value: e.target.value })}
                            onKeyDown={(e) => {
                              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                e.preventDefault();
                                void handleSaveInlineTranslation();
                              }
                              if (e.key === 'Escape') setInlineTrEdit(null);
                            }}
                            autoFocus
                            placeholder="English translation…"
                            className="w-full px-2 py-1.5 leading-snug rounded border border-[#0F5C6E] bg-white dark:bg-[#171A1E] focus:outline-none"
                          />
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleSaveInlineTranslation()}
                              className="h-6 px-2 rounded bg-[#0F5C6E] text-white text-[11px] cursor-pointer"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setInlineTrEdit(null)}
                              className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : seg.en ? (
                        <div className="flex items-start justify-between gap-2 group">
                          <p className="font-lang text-xs text-[#57544C] dark:text-[#9CA3AF] leading-snug whitespace-pre-wrap flex-1">
                            {seg.en}
                          </p>
                          <div className="inline-flex items-center gap-0.5 opacity-60 group-hover:opacity-100 shrink-0">
                            <button
                              type="button"
                              onClick={() => setInlineTrEdit({ segId: seg.id, lang: 'en', value: seg.en || '' })}
                              title="Edit English translation"
                              className="p-0.5 text-[#8A867C] hover:text-[#0F5C6E] dark:hover:text-[#38BDF8] cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteSegmentTranslation(seg.id, 'en')}
                              title="Delete English translation"
                              className="p-0.5 text-[#8A867C] hover:text-red-600 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      ) : null}
                      {inlineTrEdit?.segId === seg.id && inlineTrEdit.lang === 'he' ? (
                        <div className="space-y-1 text-xs">
                          <AutoResizeTextarea
                            dir="rtl"
                            value={inlineTrEdit.value}
                            onChange={(e) => setInlineTrEdit({ ...inlineTrEdit, value: e.target.value })}
                            onKeyDown={(e) => {
                              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                e.preventDefault();
                                void handleSaveInlineTranslation();
                              }
                              if (e.key === 'Escape') setInlineTrEdit(null);
                            }}
                            autoFocus
                            placeholder="תרגום עברי…"
                            className="w-full px-2 py-1.5 leading-snug font-hebrew text-right rounded border border-[#0F5C6E] bg-white dark:bg-[#171A1E] focus:outline-none"
                          />
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleSaveInlineTranslation()}
                              className="h-6 px-2 rounded bg-[#0F5C6E] text-white text-[11px] cursor-pointer"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setInlineTrEdit(null)}
                              className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : seg.he ? (
                        <div className="flex items-start justify-between gap-2 group">
                          <p
                            dir="rtl"
                            className="text-xs font-hebrew text-[#0F5C6E] dark:text-[#7DD3FC] leading-snug whitespace-pre-wrap flex-1"
                          >
                            {seg.he}
                          </p>
                          <div className="inline-flex items-center gap-0.5 opacity-60 group-hover:opacity-100 shrink-0">
                            <button
                              type="button"
                              onClick={() => setInlineTrEdit({ segId: seg.id, lang: 'he', value: seg.he || '' })}
                              title="Edit Hebrew translation"
                              className="p-0.5 text-[#8A867C] hover:text-[#0F5C6E] dark:hover:text-[#38BDF8] cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteSegmentTranslation(seg.id, 'he')}
                              title="Delete Hebrew translation"
                              className="p-0.5 text-[#8A867C] hover:text-red-600 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      ) : null}

                      {/* Cuts are shown in the Right Word Inspector when clicking a word */}

                      {/* Expandable Inline Audio Waveform & Drag-to-Stamp View */}
                      {expandedWaveSegId === seg.id && (
                        <div className="mt-2">
                          <InteractiveWaveformTimeline
                            mode="segment"
                            audioRef={segAudioRef}
                            windowStartSec={!segAudioRef.isSegmentOwn ? seg.start : undefined}
                            windowEndSec={
                              !segAudioRef.isSegmentOwn && seg.end > seg.start ? seg.end : undefined
                            }
                            words={resolvedSegWords}
                            currentSec={segAudioRef.isSegmentOwn ? (activeSegId === seg.id ? curTime : 0) : curTime}
                            isPlaying={segAudioRef.isSegmentOwn ? activeSegId === seg.id && playing : playing}
                            playbackRate={speed}
                            onTogglePlaybackRate={() => setSpeed((s) => (s === 1 ? 0.75 : 1))}
                            onTogglePlay={() => {
                              const a = audioRef.current;
                              if (
                                a &&
                                resolvedAudioSrc &&
                                (!segAudioRef.isSegmentOwn || activeSegId === seg.id) &&
                                !a.paused
                              ) {
                                a.pause();
                              } else {
                                void playSegment(seg);
                              }
                            }}
                            onSeek={(sec) => void jumpToWordTime(seg, sec)}
                            onPlayWord={(w) => void handlePlayWordSmart(seg, w.start, w.end, w.word)}
                            onWordsChange={(nextWords) => void handleSaveWaveformWords(seg, nextWords)}
                            onOpenCutAligner={
                              onOpenWordClipAligner
                                ? (w) =>
                                    onOpenWordClipAligner({
                                      targetWord: w.word,
                                      recordingId: selectedRec.id,
                                      segmentId: seg.id,
                                      audioFilename: segAudioRef.filename,
                                      audioUrl: segAudioRef.audioUrl,
                                      driveFileId: segAudioRef.driveFileId,
                                      speaker: seg.sender || selectedRec.speaker || 'Grandma',
                                      startSec: w.start,
                                      endSec: w.end,
                                      contextLd: seg.ld,
                                      contextHe: seg.he,
                                      contextEn: seg.en,
                                      attestation: w.lockedByCut,
                                    })
                                : undefined
                            }
                            onAiStamp={
                              aiEnabled && segHasAudio && seg.ld?.trim()
                                ? () => void handleAiTimestampSegment(seg)
                                : undefined
                            }
                            aiBusy={aiStampBusySegId === seg.id}
                            onAttachAudio={(file) => {
                              if (segAudioRef.isSegmentOwn) {
                                void handleLinkSegmentAudio(selectedRec.id, seg.id, file);
                              } else {
                                void handleLinkSingleAudio(selectedRec.id, file);
                              }
                            }}
                            height={128}
                          />
                        </div>
                      )}

                      {/* Inline Word-Timestamp ("Stamps") Editor — Transcription-Synced, Edit Times Only */}
                      {stampsSegId === seg.id && (
                        <div className="mt-2 p-2.5 rounded border border-[#0F5C6E]/40 bg-[#FAF9F5] dark:bg-[#15181C] space-y-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-[11px] uppercase tracking-wider text-[#0F5C6E] dark:text-[#38BDF8] inline-flex items-center gap-1.5">
                              <Clock className="w-3.5 h-3.5" /> Word Timestamps ({stampsDraft.length})
                              <span className="font-normal normal-case tracking-normal text-[10px] text-[#6C6960] dark:text-[#8E959E]">
                                · Synced to transcription (edit times only)
                              </span>
                            </span>
                            <div className="flex flex-wrap items-center gap-1">
                              {stampsDraft.length > 0 && (
                                <span className="inline-flex items-center rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] overflow-hidden font-mono text-[10.5px]">
                                  <button
                                    type="button"
                                    onClick={() => handleShiftStampsDraft(-0.5)}
                                    title="Shift unlocked word stamps earlier by 0.5s"
                                    className="h-6 px-1.5 hover:bg-[#0F5C6E]/10 cursor-pointer"
                                  >
                                    -0.5s
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleShiftStampsDraft(-0.1)}
                                    title="Shift unlocked word stamps earlier by 0.1s"
                                    className="h-6 px-1.5 border-l border-[#D8D4C8] dark:border-[#2C323B] hover:bg-[#0F5C6E]/10 cursor-pointer"
                                  >
                                    -0.1s
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleShiftStampsDraft(0.1)}
                                    title="Shift unlocked word stamps later by 0.1s"
                                    className="h-6 px-1.5 border-l border-[#D8D4C8] dark:border-[#2C323B] hover:bg-[#0F5C6E]/10 cursor-pointer"
                                  >
                                    +0.1s
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleShiftStampsDraft(0.5)}
                                    title="Shift unlocked word stamps later by 0.5s"
                                    className="h-6 px-1.5 border-l border-[#D8D4C8] dark:border-[#2C323B] hover:bg-[#0F5C6E]/10 cursor-pointer"
                                  >
                                    +0.5s
                                  </button>
                                </span>
                              )}
                              {segHasAudio && stampsDraft.length > 0 && (
                                <button
                                  type="button"
                                  disabled={aligningStampsSegId === seg.id}
                                  onClick={() => void handleAcousticAlignStamps(seg)}
                                  title="Auto-align unlocked word stamps to the audio waveform energy peaks (no AI call)"
                                  className="h-6 px-2 rounded border border-[#0F5C6E]/50 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <AudioLines className="w-3 h-3" />
                                  {aligningStampsSegId === seg.id ? 'Aligning…' : 'Align'}
                                </button>
                              )}
                              {aiEnabled && segHasAudio && seg.ld?.trim() && (
                                <button
                                  type="button"
                                  disabled={aiStampBusySegId === seg.id}
                                  onClick={() => void handleAiTimestampSegment(seg)}
                                  className="h-6 px-2 rounded border border-[#0F5C6E]/50 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <Sparkles className="w-3 h-3" />
                                  {aiStampBusySegId === seg.id ? 'Stamping…' : 'AI Re-Stamp'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleClearSegmentStamps(seg.id)}
                                className="h-6 px-2 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" /> Clear All
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleSaveStampsEditor(seg.id)}
                                className="h-6 px-2.5 rounded bg-[#0F5C6E] text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Check className="w-3 h-3" /> Save Stamps
                              </button>
                              <button
                                type="button"
                                onClick={() => setStampsSegId(null)}
                                className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                              >
                                Close
                              </button>
                            </div>
                          </div>

                          {stampsDraft.length === 0 ? (
                            <div className="py-3 text-center text-[11px] text-[#8A867C]">
                              No words in transcription yet. Edit the transcription text first, then use <strong>Wave</strong> or <strong>AI Re-Stamp</strong>.
                            </div>
                          ) : (
                            <div className="max-h-56 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 pr-1">
                              {stampsDraft.map((w, idx) => (
                                <div
                                  key={`${seg.id}-stamp-${idx}`}
                                  className={`px-2 py-1 rounded border flex items-center gap-1.5 ${
                                    w.lockedByCut
                                      ? 'border-emerald-500/45 bg-emerald-500/5 dark:bg-emerald-950/20'
                                      : 'border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#111315]'
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={() => void handlePlayWordSmart(seg, w.start, w.end, w.word)}
                                    title="Play this word (or jump if already playing)"
                                    className="h-6 w-6 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[#0F5C6E] dark:text-[#38BDF8] inline-flex items-center justify-center shrink-0 cursor-pointer"
                                  >
                                    <Play className="w-2.5 h-2.5 fill-current" />
                                  </button>
                                  <div className="flex-1 min-w-[64px] flex items-center gap-1 truncate">
                                    <span
                                      dir="auto"
                                      className="font-lang font-medium text-xs text-[#171614] dark:text-[#ECEEEB] truncate"
                                      title="Word comes from transcription (edit the transcript text to change words)"
                                    >
                                      {w.word}
                                    </span>
                                    {w.lockedByCut && (
                                      <span
                                        className="shrink-0 inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[9.5px] font-mono"
                                        title="Timing locked to saved cut — click scissors to refine cut"
                                      >
                                        <Lock className="w-2.5 h-2.5" /> Cut
                                      </span>
                                    )}
                                  </div>
                                  <input
                                    type="number"
                                    step="0.05"
                                    min={0}
                                    disabled={Boolean(w.lockedByCut)}
                                    value={w.start}
                                    onChange={(e) => {
                                      const next = [...stampsDraft];
                                      next[idx] = { ...w, start: Number(e.target.value) || 0 };
                                      setStampsDraft(next);
                                    }}
                                    title={w.lockedByCut ? 'Locked by saved cut' : 'Start (sec)'}
                                    className="w-16 h-6 px-1 font-mono tabular-nums text-[11px] rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-transparent disabled:opacity-65 disabled:cursor-not-allowed"
                                  />
                                  <span className="text-[#8A867C]">–</span>
                                  <input
                                    type="number"
                                    step="0.05"
                                    min={0}
                                    disabled={Boolean(w.lockedByCut)}
                                    value={w.end}
                                    onChange={(e) => {
                                      const next = [...stampsDraft];
                                      next[idx] = { ...w, end: Number(e.target.value) || 0 };
                                      setStampsDraft(next);
                                    }}
                                    title={w.lockedByCut ? 'Locked by saved cut' : 'End (sec)'}
                                    className="w-16 h-6 px-1 font-mono tabular-nums text-[11px] rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-transparent disabled:opacity-65 disabled:cursor-not-allowed"
                                  />
                                  {onOpenWordClipAligner && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const ref = getSegmentAudioRef(seg, selectedRec);
                                        onOpenWordClipAligner({
                                          targetWord: w.word,
                                          recordingId: selectedRec.id,
                                          segmentId: seg.id,
                                          audioFilename: ref.filename,
                                          audioUrl: ref.audioUrl,
                                          driveFileId: ref.driveFileId,
                                          speaker: seg.sender || selectedRec.speaker || 'Grandma',
                                          startSec: w.start,
                                          endSec: w.end,
                                          contextLd: seg.ld,
                                          contextHe: seg.he,
                                          contextEn: seg.en,
                                          attestation: w.lockedByCut,
                                        });
                                      }}
                                      title={
                                        w.lockedByCut
                                          ? 'Edit saved cut on waveform'
                                          : 'Refine on waveform & save cut to Glossary'
                                      }
                                      className={`h-6 w-6 rounded inline-flex items-center justify-center shrink-0 cursor-pointer ${
                                        w.lockedByCut
                                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25'
                                          : 'hover:bg-[#0F5C6E]/10 text-[#0F5C6E] dark:text-[#38BDF8]'
                                      }`}
                                    >
                                      <Scissors className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Inline Leipzig 4-Tier Interlinear Gloss (IGT) Editor */}
                      {openIgtSegId === seg.id && igtDraft && (
                        <div className="mt-2 p-2.5 rounded border border-[#0F5C6E]/35 bg-[#FAF9F5] dark:bg-[#15181C] space-y-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-[11px] uppercase tracking-wider text-[#0F5C6E] dark:text-[#38BDF8]">
                              Leipzig 4-Tier Interlinear Gloss (IGT)
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {aiEnabled && (
                                <button
                                  type="button"
                                  disabled={igtBusy}
                                  onClick={() => void handleAiGlossIgt(seg)}
                                  className="h-6 px-2 rounded border border-[#0F5C6E]/40 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <Sparkles className="w-3 h-3" /> {igtBusy ? 'Drafting…' : 'AI Auto-Gloss'}
                                </button>
                              )}
                              <label className="inline-flex items-center gap-1 text-[11px] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={igtDraft.verified}
                                  onChange={(e) => setIgtDraft({ ...igtDraft, verified: e.target.checked })}
                                />
                                Verified
                              </label>
                              <button
                                type="button"
                                disabled={igtBusy}
                                onClick={() => void handleSaveIgt(seg)}
                                className="h-6 px-2.5 rounded bg-[#0F5C6E] text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
                              >
                                Save IGT
                              </button>
                              {igtByKey.has(`${selectedRec.id}::${seg.id}`) &&
                                (confirmDeleteIgtId === seg.id ? (
                                  <span className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={igtBusy}
                                      onClick={() => void handleDeleteIgt(seg)}
                                      className="h-6 px-2 rounded bg-red-600 text-white text-[11px] font-medium cursor-pointer"
                                    >
                                      Confirm Delete
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteIgtId(null)}
                                      className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                                    >
                                      Cancel
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteIgtId(seg.id)}
                                    className="h-6 px-2 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Trash2 className="w-3 h-3" /> Delete IGT
                                  </button>
                                ))}
                            </div>
                          </div>

                          <div className="overflow-x-auto pb-1">
                            <div className="flex gap-1.5 min-w-max">
                              {igtDraft.tokens.map((tk, idx) => (
                                <div
                                  key={`${seg.id}-igt-${idx}`}
                                  className="w-32 p-1.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#111315] space-y-1 shrink-0"
                                >
                                  <div className="font-semibold text-[12px] text-[#171614] dark:text-white truncate">
                                    {tk.surface}
                                  </div>
                                  <input
                                    value={tk.morphemes}
                                    onChange={(e) => {
                                      const next = [...igtDraft.tokens];
                                      next[idx] = { ...tk, morphemes: e.target.value };
                                      setIgtDraft({ ...igtDraft, tokens: next });
                                    }}
                                    placeholder="morph-emes"
                                    className="w-full h-6 px-1.5 font-mono text-[11px] rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#171A1E]"
                                  />
                                  <input
                                    value={tk.gloss}
                                    onChange={(e) => {
                                      const next = [...igtDraft.tokens];
                                      next[idx] = { ...tk, gloss: e.target.value };
                                      setIgtDraft({ ...igtDraft, tokens: next });
                                    }}
                                    placeholder="GLOSS.1SG"
                                    className="w-full h-6 px-1.5 font-mono text-[10.5px] rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#171A1E] text-[#0F5C6E] dark:text-[#7DD3FC]"
                                  />
                                  {tk.entryId && (
                                    <div className="pt-0.5">
                                      <EntityRefLink
                                        id={tk.entryId}
                                        resolver={resolver}
                                        compact
                                        showId={false}
                                        onJump={(t, id) => onOpenEntry(t, id)}
                                      />
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            <input
                              value={igtDraft.freeEn}
                              onChange={(e) => setIgtDraft({ ...igtDraft, freeEn: e.target.value })}
                              placeholder="Free English translation…"
                              className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                            />
                            <input
                              dir="rtl"
                              value={igtDraft.freeHe}
                              onChange={(e) => setIgtDraft({ ...igtDraft, freeHe: e.target.value })}
                              placeholder="תרגום חופשי בעברית…"
                              className="h-7 px-2 font-hebrew rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                            />
                          </div>
                        </div>
                      )}
                </div>
              );
            })}
          </div>

          {/* Right Token Inspector & Form-Exact Audio Pin Drawer */}
          {inspected && selectedRec && (() => {
            const inspectedRef = getSegmentAudioRef(inspected.seg, selectedRec);
            const inspectedFold = foldClientSearch(inspected.token);
            const matchedEntryIds = new Set(inspected.matches.map((m) => m.entryId));
            const segAllCuts = getCutsForSegment(selectedRec.id, inspected.seg.id, inspectedRef.filename);
            const hasExactWordSpan =
              inspected.endSec > inspected.startSec && inspected.endSec - inspected.startSec < 4.5;
            const segTokenFolds = new Set(
              splitSentenceForTimingOrIgt(inspected.seg.ld || '')
                .map((tok) => foldClientSearch(tok.replace(/^[,.;:!?()[\]"'״׳—–]+|[,.;:!?()[\]"'״׳—–]+$/g, '')))
                .filter(Boolean),
            );

            // Match ONLY cuts for the selected word: exact surface match, OR a genuine mislabeled sibling
            // (same Glossary entry or real overlapping time span — never unrelated neighbor words like yāle).
            const segSiblingCuts = segAllCuts
              .filter((c) => {
                const cFold = foldClientSearch(c.target.surface);
                if (cFold === inspectedFold) return true;
                const overlap = Math.max(0, Math.min(c.endSec, inspected.endSec) - Math.max(c.startSec, inspected.startSec));
                const minSpan = Math.max(0.05, Math.min(c.endSec - c.startSec, inspected.endSec - inspected.startSec));
                const overlapRatio = hasExactWordSpan ? overlap / minSpan : 0;
                if (hasExactWordSpan && overlapRatio >= 0.45) return true;
                if (matchedEntryIds.has(c.target.entryId)) {
                  // Only treat as sibling mislabel (e.g. axnan -> axni) if it overlaps OR its label isn't another word in this segment
                  if (hasExactWordSpan) return overlapRatio >= 0.2;
                  return !segTokenFolds.has(cFold);
                }
                return false;
              })
              .sort((a, b) => {
                const aExact = foldClientSearch(a.target.surface) === inspectedFold ? 0 : 1;
                const bExact = foldClientSearch(b.target.surface) === inspectedFold ? 0 : 1;
                if (aExact !== bExact) return aExact - bExact;
                const aEntry = matchedEntryIds.has(a.target.entryId) ? 0 : 1;
                const bEntry = matchedEntryIds.has(b.target.entryId) ? 0 : 1;
                if (aEntry !== bEntry) return aEntry - bEntry;
                return Math.abs(a.startSec - inspected.startSec) - Math.abs(b.startSec - inspected.startSec);
              });

            const allSurfaceCuts = getCutsForSurface(inspected.token);
            const seenCutIds = new Set<string>();
            const displayCuts: Attestation[] = [];
            for (const c of [...segSiblingCuts, ...allSurfaceCuts]) {
              if (!seenCutIds.has(c.id)) {
                seenCutIds.add(c.id);
                displayCuts.push(c);
              }
            }
            const primarySegCut = segSiblingCuts[0];
            const primaryCut = primarySegCut || displayCuts[0];
            const isPrimaryPlaying = Boolean(primaryCut && activePlayback?.attestation.id === primaryCut.id);
            return (
              <aside className="w-full lg:w-[320px] shrink-0 border-t lg:border-t-0 lg:border-l border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#14171A] p-3 overflow-y-auto space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div
                      dir="auto"
                      className="font-lang text-base font-semibold text-[#171614] dark:text-white"
                    >
                      {inspected.token}
                    </div>
                    <div className="font-mono text-[10.5px] text-[#6C6960] dark:text-[#8E959E]">
                      {fmtSec(inspected.startSec)}–{fmtSec(inspected.endSec)} · {inspected.seg.id}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setInspected(null)}
                    className="p-1 text-[#6C6960] hover:text-[#171614] dark:hover:text-white cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (primarySegCut) {
                        if (activePlayback?.attestation.id === primarySegCut.id) {
                          stopPlayback();
                        } else {
                          playAttestation(primarySegCut);
                        }
                        return;
                      }
                      const endVal =
                        inspected.endSec > inspected.startSec + 0.05
                          ? inspected.endSec
                          : inspected.startSec + 1.2;
                      playSlice({
                        label: inspected.token,
                        recordingId: selectedRec.id,
                        segmentId: inspected.seg.id,
                        audioFilename: inspectedRef.filename,
                        audioUrl: inspectedRef.audioUrl,
                        driveFileId: inspectedRef.driveFileId,
                        speaker: inspected.seg.sender || selectedRec.speaker || 'Grandma',
                        startSec: inspected.startSec,
                        endSec: endVal,
                        entryId: inspected.matches[0]?.entryId,
                        contextLd: inspected.seg.ld,
                        contextHe: inspected.seg.he,
                        contextEn: inspected.seg.en,
                      });
                    }}
                    className={`h-7 px-2.5 rounded border text-xs inline-flex items-center gap-1 cursor-pointer ${
                      isPrimaryPlaying
                        ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white'
                        : 'border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228]'
                    }`}
                    title={
                      primarySegCut
                        ? `Play saved precomputed cut "${primarySegCut.target.surface}" (${primarySegCut.startSec.toFixed(2)}s–${primarySegCut.endSec.toFixed(2)}s)`
                        : 'Play precomputed word slice cleanly without bleed'
                    }
                  >
                    {isPrimaryPlaying ? (
                      <span className="inline-flex items-end gap-[1.5px] h-3 w-3 shrink-0">
                        <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-1" />
                        <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-2" />
                        <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-3" />
                      </span>
                    ) : (
                      <Play className="w-3 h-3 fill-current" />
                    )}
                    {primarySegCut ? 'Play Saved Cut' : 'Play Cut'}
                  </button>
                  {onOpenWordClipAligner && (
                    <button
                      type="button"
                      onClick={() => {
                        const firstMatch = inspected.matches[0];
                        const existing = primarySegCut;
                        onOpenWordClipAligner({
                          attestation: existing,
                          targetWord: inspected.token,
                          entryType: existing
                            ? existing.target.kind === 'root_base' || existing.target.entryId.startsWith('r')
                              ? 'root'
                              : 'word'
                            : firstMatch?.entryType,
                          entryId: existing?.target.entryId || firstMatch?.entryId,
                          slotKind: firstMatch?.slot.kind || existing?.target.kind,
                          formKey: firstMatch?.slot.formKey || existing?.target.formKey,
                          stemId: firstMatch?.slot.stemId || existing?.target.stemId,
                          baseKey: firstMatch?.slot.baseKey || existing?.target.baseKey,
                          recordingId: selectedRec.id,
                          segmentId: inspected.seg.id,
                          audioFilename: inspectedRef.filename,
                          audioUrl: inspectedRef.audioUrl,
                          driveFileId: inspectedRef.driveFileId,
                          speaker: inspected.seg.sender || selectedRec.speaker || 'Grandma',
                          startSec: existing?.startSec ?? inspected.startSec,
                          endSec: existing?.endSec ?? inspected.endSec,
                          contextLd: inspected.seg.ld,
                          contextHe: inspected.seg.he,
                          contextEn: inspected.seg.en,
                        });
                      }}
                      className="h-7 px-2.5 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                      title="Define exact word start/end on waveform or with AI & link to Glossary"
                    >
                      <Scissors className="w-3 h-3" /> {primarySegCut ? 'Edit Cut (AI)' : 'Define Cut (AI)'}
                    </button>
                  )}
                  {aiEnabled && (
                    <button
                      type="button"
                      onClick={handleAiGlossInspected}
                      disabled={inspected.loading}
                      className="h-7 px-2.5 rounded bg-[#0F5C6E] text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <Sparkles className="w-3 h-3" /> {inspected.loading ? 'Glossing…' : 'AI Gloss'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleStageInspected}
                    className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] text-xs inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Stage
                  </button>
                </div>

                {/* Saved Precomputed Cuts for this word (including same-segment sibling cuts like axnan -> axni) */}
                {displayCuts.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-[#0F5C6E] dark:text-[#38BDF8]">
                      Saved Cuts ({displayCuts.length})
                    </div>
                    <div className="space-y-1">
                      {displayCuts.slice(0, 6).map((cut) => {
                        const playingThis = activePlayback?.attestation.id === cut.id;
                        const surfaceDiffers = foldClientSearch(cut.target.surface) !== inspectedFold;
                        const matchForEntry = inspected.matches.find((m) => m.entryId === cut.target.entryId);
                        return (
                          <div
                            key={cut.id}
                            className="px-2 py-1 rounded border border-[#0F5C6E]/30 bg-white dark:bg-[#181B20] space-y-1 text-[11px]"
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <button
                                type="button"
                                onClick={() => (playingThis ? stopPlayback() : playAttestation(cut))}
                                className="flex items-center gap-1.5 min-w-0 text-left text-[#0F5C6E] dark:text-[#38BDF8] hover:underline cursor-pointer"
                              >
                                {playingThis ? (
                                  <span className="inline-flex items-end gap-[1.5px] h-3 w-3 shrink-0">
                                    <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-1" />
                                    <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-2" />
                                    <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-3" />
                                  </span>
                                ) : (
                                  <Play className="w-3 h-3 fill-current shrink-0" />
                                )}
                                <span className="font-mono truncate">
                                  {cut.startSec.toFixed(2)}–{cut.endSec.toFixed(2)}s
                                </span>
                                <span className="text-[#6C6960] dark:text-[#8E959E] truncate">
                                  {cut.speaker}
                                </span>
                              </button>
                              <div className="flex items-center gap-1 shrink-0">
                                {onOpenWordClipAligner && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onOpenWordClipAligner({
                                        attestation: cut,
                                        targetWord: inspected.token,
                                        entryType:
                                          cut.target.kind === 'root_base' || cut.target.entryId.startsWith('r')
                                            ? 'root'
                                            : 'word',
                                        entryId: cut.target.entryId,
                                        slotKind: matchForEntry?.slot.kind || cut.target.kind,
                                        formKey: matchForEntry?.slot.formKey || cut.target.formKey,
                                        stemId: matchForEntry?.slot.stemId || cut.target.stemId,
                                        baseKey: matchForEntry?.slot.baseKey || cut.target.baseKey,
                                        recordingId: cut.recordingId,
                                        segmentId: cut.segmentId,
                                        audioFilename: cut.audioFilename,
                                        audioUrl: cut.audioUrl,
                                        driveFileId: cut.driveFileId,
                                        speaker: cut.speaker,
                                        startSec: cut.startSec,
                                        endSec: cut.endSec,
                                        contextLd: cut.contextLd,
                                        contextHe: cut.contextHe,
                                        contextEn: cut.contextEn,
                                      })
                                    }
                                    title="Trim or edit cut"
                                    className="p-0.5 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 rounded cursor-pointer"
                                  >
                                    <Scissors className="w-3 h-3" />
                                  </button>
                                )}
                                {deleteAttestation && (
                                  <button
                                    type="button"
                                    onClick={() => void deleteAttestation(cut.id)}
                                    title="Delete saved cut"
                                    className="p-0.5 text-[#8A867C] hover:text-red-600 rounded cursor-pointer"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            </div>
                            {surfaceDiffers && (
                              <div className="flex items-center justify-between gap-1.5 pt-0.5 border-t border-[#ECEAE2] dark:border-[#232830] text-[10.5px]">
                                <span className="text-amber-700 dark:text-amber-300 truncate">
                                  Labeled as <strong className="font-mono">{cut.target.surface}</strong>
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleRelabelCut(
                                      cut,
                                      inspected.token,
                                      matchForEntry?.slot.formKey,
                                    )
                                  }
                                  className="px-1.5 py-0.5 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white font-medium shrink-0 cursor-pointer"
                                >
                                  Fix → {inspected.token}
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Exact Glossary Surface Matches (e.g., axni -> w0385.forms.plural.axni) */}
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[#57544C] dark:text-[#9CA3AF]">
                    Exact Glossary Matches ({inspected.matches.length})
                  </div>
                  {inspected.matches.length === 0 && !inspected.loading && (
                    <p className="text-xs text-[#6C6960] dark:text-[#8E959E]">
                      Not yet indexed in words/roots. Use AI Gloss or Stage to capture it.
                    </p>
                  )}
                {(() => {
                  const rootCounts = new Map<string, number>();
                  for (const item of inspected.matches) {
                    if (item.entryType === 'root') {
                      rootCounts.set(item.entryId, (rootCounts.get(item.entryId) || 0) + 1);
                    }
                  }
                  return inspected.matches.map((m, idx) => {
                    const hasStemDisambig =
                      m.entryType === 'root' &&
                      ((m.mergedStems && m.mergedStems.length > 1) || (rootCounts.get(m.entryId) || 0) > 1);
                    return (
                      <div
                        key={`${m.entryId}-${m.formId || idx}-${idx}`}
                        className="p-2 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#181B20] space-y-1.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <EntityRefLink
                            id={m.entryId}
                            resolver={resolver}
                            compact
                            onJump={(t, id) => onOpenEntry(t, id)}
                          />
                          {m.slot.kind === 'word_form' && (
                            <span className="text-[10.5px] text-[#6C6960] dark:text-[#8E959E]">
                              {m.slot.formKey}: <strong className="text-[#171614] dark:text-white">{m.slot.surface}</strong>
                            </span>
                          )}
                          {m.isVirtualVerbForm && (
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#0F5C6E]/10 text-[#0F5C6E] dark:text-[#38BDF8]">
                              Stem {m.stemLabel || 'I'} · {[m.tenseLabel, m.morphLabel].filter(Boolean).join(' ')}
                              {m.isOverridden ? ' · custom' : ''}
                            </span>
                          )}
                        </div>
                        {m.formId && (
                          <div className="font-mono text-[10px] text-[#8A867C] truncate" title={m.formId}>
                            ID: {m.formId}
                          </div>
                        )}
                        {hasStemDisambig && (
                          <div className="px-2 py-1 rounded bg-amber-50 dark:bg-amber-950/30 border border-amber-300/70 dark:border-amber-800/60 text-[11px] space-y-0.5">
                            <div className="font-semibold text-amber-800 dark:text-amber-300">
                              {m.mergedStems && m.mergedStems.length > 1
                                ? `${m.mergedStems.join(' ≡ ')} Phonetically Merged · Pick Stem ${m.stemLabel}`
                                : `Stem ${m.stemLabel} Meaning`}
                            </div>
                            {(m.glossEn || m.glossHe) && (
                              <div className="text-[#171614] dark:text-[#ECEEEB]">
                                {m.glossEn}
                                {m.glossEn && m.glossHe ? ' · ' : ''}
                                {m.glossHe && (
                                  <span dir="rtl" className="font-hebrew text-[#0F5C6E] dark:text-[#7DD3FC]">
                                    {m.glossHe}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => void handlePinAttestation(m)}
                          className="w-full h-7 px-2 rounded border border-[#0F5C6E]/40 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-[11px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <BookmarkPlus className="w-3 h-3" />
                          {m.isVirtualVerbForm
                            ? `Pin Cut → Stem ${m.stemLabel || 'I'} "${m.slot.surface}"`
                            : `Pin Audio Cut to exact form "${m.slot.surface}"`}
                        </button>
                      </div>
                    );
                  });
                })()}
              </div>

              {/* AI Contextual Gloss Result */}
              {inspected.aiGloss && (
                <div className="p-2.5 rounded border border-[#0F5C6E]/35 bg-[#0F5C6E]/6 dark:bg-[#38BDF8]/10 space-y-1 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#171614] dark:text-white">
                      {inspected.aiGloss.lemma}{' '}
                      <span className="font-normal text-[#6C6960] dark:text-[#8E959E]">
                        ({inspected.aiGloss.pos}
                        {inspected.aiGloss.gender ? `, ${inspected.aiGloss.gender}` : ''})
                      </span>
                    </span>
                    <span className="font-mono text-[10px] opacity-70">{inspected.aiGloss.provider}</span>
                  </div>
                  <div>{inspected.aiGloss.meaning_en}</div>
                  <div dir="rtl" className="font-hebrew text-[#0F5C6E] dark:text-[#7DD3FC]">
                    {inspected.aiGloss.meaning_he}
                  </div>
                  {inspected.aiGloss.morphologyNote && (
                    <p className="text-[11px] text-[#57544C] dark:text-[#9CA3AF] pt-1">
                      {inspected.aiGloss.morphologyNote}
                    </p>
                  )}
                </div>
              )}
              </aside>
            );
          })()}
        </div>
      </section>

      {/* Auto-Attest Batch Preview Modal */}
      {showAutoAttest && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl max-h-[80vh] flex flex-col rounded-md border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] shadow-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E4E1D8] dark:border-[#252A30] flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold">Auto-Attest Form-Exact Audio Cuts</h3>
                <p className="text-xs text-[#6C6960] dark:text-[#8E959E]">
                  Matches spoken tokens directly to headwords, inflected sub-forms (e.g. axni → w0385.plural), and verb bases.
                </p>
              </div>
              <button type="button" onClick={() => setShowAutoAttest(false)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-[#ECEAE2] dark:divide-[#232830]">
              {autoAttestProposals.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#6C6960]">
                  No new unlinked form matches found in this clip.
                </div>
              ) : (
                autoAttestProposals.map((p, idx) => (
                  <label
                    key={`${p.segmentId}-${p.token}-${idx}`}
                    className="px-4 py-2 flex items-center justify-between gap-3 text-xs hover:bg-[#FAF9F5] dark:hover:bg-[#1C2026] cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={p.selected}
                        onChange={(e) => {
                          const next = [...autoAttestProposals];
                          next[idx] = { ...p, selected: e.target.checked };
                          setAutoAttestProposals(next);
                        }}
                      />
                      <div className="min-w-0 flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold">{p.match.slot.surface}</span>
                        <span className="text-[#6C6960] dark:text-[#8E959E]">→</span>
                        <EntityRefLink
                          id={p.match.entryId}
                          relation={p.match.slot.formKey || p.match.slot.baseKey || undefined}
                          resolver={resolver}
                          compact
                          onJump={(t, id) => {
                            setShowAutoAttest(false);
                            onOpenEntry(t, id);
                          }}
                        />
                      </div>
                    </div>
                    <span className="font-mono text-[11px] text-[#6C6960] dark:text-[#8E959E] shrink-0">
                      {p.speaker} · {fmtSec(p.startSec)}–{fmtSec(p.endSec)}
                    </span>
                  </label>
                ))
              )}
            </div>
            <div className="px-4 py-2.5 border-t border-[#E4E1D8] dark:border-[#252A30] flex items-center justify-between">
              <span className="text-xs font-mono text-[#6C6960]">
                {autoAttestProposals.filter((p) => p.selected).length} selected
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowAutoAttest(false)}
                  className="h-7 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleApplyAutoAttest}
                  className="h-7 px-3 rounded bg-[#0F5C6E] text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" /> Link Selected Audio Cuts
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
