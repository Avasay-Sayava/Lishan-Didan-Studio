import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines,
  BookmarkPlus,
  Check,
  Edit3,
  FolderOpen,
  Languages,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Scissors,
  Sparkles,
  Timer,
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
import { getSegmentAudioRef, isMultiClipRecording, localStore } from '../lib/localStore';
import type { EntityIndex } from '../lib/entityResolver';
import { EntityRefLink } from './EntityRefLink';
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

// Split hyphenated Naghada clitic/preposition complexes (e.g. "əm-rēši" -> ["əm", "rēši"])
// into individually clickable sub-words while preserving proportional timings and visual "-" joiner.
interface ClickableSubToken {
  display: string;
  clean: string;
  timed?: WordTiming;
}

function splitHyphenSubTokens(rawText: string, timed?: WordTiming): ClickableSubToken[] {
  const parts = rawText.split('-');
  if (parts.length <= 1 || parts.some((p) => p.length === 0)) {
    const clean = rawText.replace(/^[,.;:!?()[\]"'״׳—–]+|[,.;:!?()[\]"'״׳—–]+$/g, '');
    return [{ display: rawText, clean, timed }];
  }
  const totalChars = Math.max(1, parts.reduce((acc, p) => acc + p.length, 0));
  const dur = timed ? Math.max(0.05, timed.end - timed.start) : 0;
  let offset = timed ? timed.start : 0;

  return parts.map((part, idx) => {
    const clean = part.replace(/^[,.;:!?()[\]"'״׳—–]+|[,.;:!?()[\]"'״׳—–]+$/g, '');
    let subTimed: WordTiming | undefined;
    if (timed) {
      const share = dur * (part.length / totalChars);
      const start = Number(offset.toFixed(2));
      const end = idx === parts.length - 1 ? timed.end : Number((offset + share).toFixed(2));
      offset += share;
      subTimed = { word: clean || part, start, end, confidence: timed.confidence };
    }
    return { display: part, clean, timed: subTimed };
  });
}

// Split a sentence into flat atomic tokens (including splitting hyphenated clitics like əm-rēši)
function splitSentenceForTimingOrIgt(ld: string): string[] {
  const out: string[] = [];
  for (const w of (ld || '').split(/\s+/).filter(Boolean)) {
    const parts = w.split('-').filter(Boolean);
    if (parts.length > 1) {
      out.push(...parts);
    } else {
      out.push(w);
    }
  }
  return out;
}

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

  // Audio deck state
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [curTime, setCurTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [loopSeg, setLoopSeg] = useState<TranscriptSegment | null>(null);

  // M-key manual word timing tapper
  const [timingSegId, setTimingSegId] = useState<string | null>(null);
  const [timingTokens, setTimingTokens] = useState<string[]>([]);
  const [timingIdx, setTimingIdx] = useState(0);
  const [timingCaptured, setTimingCaptured] = useState<WordTiming[]>([]);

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

  const filteredTranscripts = useMemo(() => {
    const q = clipQuery.trim().toLowerCase();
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
  }, [transcripts, clipQuery, clipFilter, audioKeys]);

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
        selectedRec.segments.find((s) => localStore.hasSegmentAudioInSet(s, audioKeys)) ||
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

  // Audio loop + time tracking
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const onTime = () => {
      setCurTime(a.currentTime);
      if (loopSeg && a.currentTime >= loopSeg.end) {
        a.currentTime = loopSeg.start;
      }
    };
    const onMeta = () => setDuration(a.duration || 0);
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    a.addEventListener('timeupdate', onTime);
    a.addEventListener('loadedmetadata', onMeta);
    a.addEventListener('play', onPlay);
    a.addEventListener('pause', onPause);
    return () => {
      a.removeEventListener('timeupdate', onTime);
      a.removeEventListener('loadedmetadata', onMeta);
      a.removeEventListener('play', onPlay);
      a.removeEventListener('pause', onPause);
    };
  }, [loopSeg, resolvedAudioSrc]);

  // Space to play/pause & M-key manual word timing tapper!
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space' && resolvedAudioSrc) {
        e.preventDefault();
        const a = audioRef.current;
        if (a) a.paused ? void a.play() : a.pause();
      } else if (e.key.toLowerCase() === 'm' && timingSegId && audioRef.current) {
        e.preventDefault();
        const now = Number(audioRef.current.currentTime.toFixed(2));
        if (timingIdx < timingTokens.length) {
          setTimingCaptured((prev) => {
            const copy = [...prev];
            if (copy.length > 0 && copy[copy.length - 1].end <= copy[copy.length - 1].start) {
              copy[copy.length - 1] = { ...copy[copy.length - 1], end: Math.max(now, copy[copy.length - 1].start + 0.08) };
            }
            copy.push({ word: timingTokens[timingIdx], start: now, end: now + 0.35 });
            return copy;
          });
          setTimingIdx((i) => i + 1);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [resolvedAudioSrc, timingSegId, timingIdx, timingTokens]);

  const seekAndPlay = (sec: number) => {
    const a = audioRef.current;
    if (!a || !resolvedAudioSrc) {
      onNotify('Attach the local audio file or folder first to play.', 'error');
      return;
    }
    a.currentTime = Math.max(0, sec);
    void a.play();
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
      setResolvedAudioSrc(url);
      const a = audioRef.current;
      if (a) {
        if (a.src !== url) {
          a.src = url;
        }
        a.currentTime = Math.max(0, targetSec);
        a.playbackRate = speed;
        void a.play().catch(() => {});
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
      const safeStart = Number.isFinite(inspected.startSec) ? inspected.startSec : 0;
      const safeEnd = Number.isFinite(inspected.endSec) ? inspected.endSec : 0;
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
        `Pinned audio cut (${safeStart.toFixed(1)}s–${safeEnd.toFixed(1)}s) → ${match.slot.surface} (${match.entryId})`,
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
      await api.saveStaging({
        word: g?.lemma || inspected.token,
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
      onNotify(`Added "${g?.lemma || inspected.token}" to Staging`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to add to Staging', 'error');
    }
  };

  const saveSegmentEdit = async () => {
    if (!selectedRec || !editDraft) return;
    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const nextRec: TranscriptRecording = {
      ...selectedRec,
      segments: selectedRec.segments.map((s) => (s.id === editDraft.id ? editDraft : s)),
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

  const handleAddSegment = async () => {
    if (!selectedRec) return;
    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const lastSeg = selectedRec.segments[selectedRec.segments.length - 1];
    const startSec = Number.isFinite(lastSeg?.end) ? Number(lastSeg.end) : Number(curTime.toFixed(1)) || 0;
    const newSeg: TranscriptSegment = {
      id: `seg_${selectedRec.segments.length + 1}_${Date.now().toString(36).slice(-3)}`,
      start: startSec,
      end: Number((startSec + 5).toFixed(1)),
      sender: selectedRec.speaker || undefined,
      ld: '',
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
      onNotify('Added new segment');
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

  const saveManualWordTimings = async () => {
    if (!selectedRec || !timingSegId) return;
    setClipUndoStack((prev) => [...prev.slice(-14), structuredClone(selectedRec)]);
    const nextRec: TranscriptRecording = {
      ...selectedRec,
      segments: selectedRec.segments.map((s) => (s.id === timingSegId ? { ...s, words: timingCaptured } : s)),
    };
    try {
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      setTimingSegId(null);
      onNotify(`Saved ${timingCaptured.length} word timestamps`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save timings', 'error');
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
      });

      if (nextRec.segments.length === 0) {
        nextRec.segments = [
          {
            id: `${nextRec.id}_00`,
            start: 0,
            end: res.words.length ? res.words[res.words.length - 1].end : 30,
            sender: nextRec.speaker || 'Speaker',
            language: 'Naghada LD',
            ld: res.ld,
            en: res.en,
            he: res.he,
            words: res.words,
          },
        ];
      } else if (nextRec.segments.length === 1) {
        nextRec.segments[0].ld = res.ld || nextRec.segments[0].ld;
        if (res.en && !nextRec.segments[0].en) nextRec.segments[0].en = res.en;
        if (res.he && !nextRec.segments[0].he) nextRec.segments[0].he = res.he;
        if (res.words.length) nextRec.segments[0].words = res.words;
      }
      const { transcript } = await api.saveTranscript(nextRec);
      onTranscriptSaved(transcript);
      onNotify(`Transcribed via ${res.provider}/${res.model} (${res.words.length} timed words)`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'AI transcription failed', 'error');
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
                en: res.en || s.en || '',
                he: res.he || s.he || '',
                words: res.words.length ? res.words : s.words,
              }
            : s,
        ),
      };
      const { transcript } = await api.saveTranscript(updated);
      onTranscriptSaved(transcript);
      onNotify(`Transcribed ${stored.filename} via ${res.provider}/${res.model}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Segment transcription failed', 'error');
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
      onNotify(err instanceof Error ? err.message : 'AI IGT glossing failed', 'error');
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

          <input
            value={clipQuery}
            onChange={(e) => setClipQuery(e.target.value)}
            placeholder="Filter clips, speaker, file…"
            className="w-full h-7 px-2 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
          />

          <div className="grid grid-cols-4 gap-1 text-[10.5px]">
            {(
              [
                ['all', 'All'],
                ['ready', 'Ready'],
                ['missing', 'Missing'],
                ['whatsapp', 'WA'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setClipFilter(k)}
                className={`h-6 rounded border cursor-pointer ${
                  clipFilter === k
                    ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white font-medium'
                    : 'border-[#D8D4C8] dark:border-[#2C323B] text-[#57544C] dark:text-[#9CA3AF]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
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
                onClick={() => {
                  setSelectedId(rec.id);
                  setActiveSegId(null);
                  setMobileListOpen(false);
                  setLoopSeg(null);
                  setTimingSegId(null);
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
                  onClick={() => void handleAddSegment()}
                  className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] hover:border-[#0F5C6E] text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Segment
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

                    <div className="inline-flex items-center rounded border border-[#D8D4C8] dark:border-[#2C323B] overflow-hidden bg-white dark:bg-[#1E2228]">
                      <select
                        value={aiAudioProvider}
                        onChange={(e) => setAiAudioProvider(e.target.value as 'gemini' | 'groq')}
                        className="h-7 px-1.5 text-[11px] bg-transparent border-r border-[#D8D4C8] dark:border-[#2C323B]"
                      >
                        <option value="gemini">Gemini</option>
                        <option value="groq">Groq</option>
                      </select>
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
              <select
                value={speed}
                onChange={(e) => setSpeed(Number(e.target.value))}
                className="h-7 px-1 font-mono text-[11px] rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228]"
              >
                <option value={0.5}>0.5×</option>
                <option value={0.75}>0.75×</option>
                <option value={1}>1.0×</option>
                <option value={1.25}>1.25×</option>
              </select>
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

            {/* M-Key Word Timing Banner */}
            {timingSegId && (
              <div className="px-2.5 py-1.5 rounded border border-[#0F5C6E] bg-[#0F5C6E]/10 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <Timer className="w-4 h-4 text-[#0F5C6E] dark:text-[#38BDF8]" />
                  <span>
                    Press <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-[#1E2228] border font-mono font-semibold">M</kbd> as each word begins:{' '}
                    <strong className="text-[#0F5C6E] dark:text-[#38BDF8]">
                      {timingTokens[timingIdx] || 'All words stamped!'}
                    </strong>{' '}
                    <span className="font-mono text-[11px]">
                      ({timingIdx}/{timingTokens.length})
                    </span>
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={saveManualWordTimings}
                    className="h-6 px-2.5 rounded bg-[#0F5C6E] text-white text-xs font-medium cursor-pointer"
                  >
                    Save Timings
                  </button>
                  <button
                    type="button"
                    onClick={() => setTimingSegId(null)}
                    className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-xs cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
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
                visibleSegs < selectedRec.segments.length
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

            {selectedRec?.segments.slice(0, visibleSegs).map((seg) => {
              const isEditing = editingSegId === seg.id && editDraft;
              const segAudioRef = getSegmentAudioRef(seg, selectedRec);
              const segHasAudio = segAudioRef.isSegmentOwn
                ? localStore.hasSegmentAudioInSet(seg, audioKeys)
                : Boolean(resolvedAudioSrc);
              const isActive = segAudioRef.isSegmentOwn
                ? activeSegId === seg.id && Boolean(resolvedAudioSrc)
                : Boolean(resolvedAudioSrc) && curTime >= seg.start && curTime <= seg.end;
              const tokens = seg.words?.length
                ? seg.words.map((w, i) => ({ text: w.word, timed: w, key: `${seg.id}-w-${i}` }))
                : (seg.ld || '')
                    .split(/\s+/)
                    .filter(Boolean)
                    .map((t, i) => ({ text: t, timed: undefined, key: `${seg.id}-t-${i}` }));

              return (
                <div
                  key={seg.id}
                  className={`px-4 py-2.5 space-y-1.5 transition-colors ${
                    isActive ? 'bg-[#0F5C6E]/6 dark:bg-[#38BDF8]/8' : ''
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
                        <Play className="w-3 h-3 fill-current" />
                        {segAudioRef.isSegmentOwn
                          ? segAudioRef.filename || seg.id
                          : `${fmtSec(seg.start)}–${fmtSec(seg.end)}`}
                      </button>
                      {seg.date && <span>{seg.date}</span>}
                      <span>{seg.sender || selectedRec.speaker}</span>
                      {!segAudioRef.isSegmentOwn && <span>· {seg.id}</span>}
                      {seg.words?.length ? <span>· {seg.words.length} timed</span> : null}
                    </div>
                    <div className="flex items-center gap-1.5">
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
                      <button
                        type="button"
                        onClick={() => {
                          setTimingSegId(seg.id);
                          setTimingTokens(splitSentenceForTimingOrIgt(seg.ld || ''));
                          setTimingIdx(0);
                          setTimingCaptured([]);
                          void playSegment(seg);
                        }}
                        title="Tap M-key to stamp exact word timings"
                        className="h-5 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Timer className="w-2.5 h-2.5" /> Time
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingSegId(seg.id);
                          setEditDraft(structuredClone(seg));
                          setConfirmDeleteSegId(null);
                        }}
                        title="Edit segment text, speaker, timestamps"
                        className="h-5 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-2.5 h-2.5" /> Edit
                      </button>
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
                          onClick={() => setConfirmDeleteSegId(seg.id)}
                          title="Delete segment"
                          className="h-5 px-1.5 rounded border border-red-300/80 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-2.5 h-2.5" /> Delete
                        </button>
                      )}
                    </div>
                  </div>

                  {!isEditing && seg.notes && (
                    <div className="text-[11px] text-[#6C6960] dark:text-[#8E959E] bg-[#FAF9F5] dark:bg-[#16191D] px-2 py-1 rounded border border-[#ECEAE2] dark:border-[#232830]">
                      {seg.notes}
                    </div>
                  )}

                  {!isEditing && !seg.ld?.trim() && (
                    <div className="text-xs italic text-[#8A867C]">
                      Untranscribed voice note{aiEnabled && segHasAudio ? ' — click Transcribe or Edit' : ' — click Edit to transcribe'}
                    </div>
                  )}

                  {isEditing ? (
                    <div className="space-y-2 pt-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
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
                      <textarea
                        rows={3}
                        value={editDraft.ld}
                        onChange={(e) => setEditDraft({ ...editDraft, ld: e.target.value })}
                        placeholder="Naghada Lishan Didan transcript…"
                        className="w-full p-2 text-xs rounded border border-[#0F5C6E] bg-white dark:bg-[#171A1E]"
                      />
                      <textarea
                        rows={2}
                        value={editDraft.en || ''}
                        onChange={(e) => setEditDraft({ ...editDraft, en: e.target.value })}
                        placeholder="English translation…"
                        className="w-full p-2 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                      />
                      <textarea
                        dir="rtl"
                        rows={2}
                        value={editDraft.he || ''}
                        onChange={(e) => setEditDraft({ ...editDraft, he: e.target.value })}
                        placeholder="תרגום עברי…"
                        className="w-full p-2 text-xs font-hebrew rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                      />
                      <input
                        value={editDraft.notes || ''}
                        onChange={(e) => setEditDraft({ ...editDraft, notes: e.target.value })}
                        placeholder="Segment note / context…"
                        className="w-full h-7 px-2 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={saveSegmentEdit}
                          className="h-7 px-3 rounded bg-[#0F5C6E] text-white text-xs font-medium cursor-pointer"
                        >
                          Save Segment
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingSegId(null);
                            setEditDraft(null);
                          }}
                          className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-xs cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {/* Clickable Naghada Tokens — Hyphen-separated clitics like əm-rēši render as distinct clickable words */}
                      <div className="text-[13.5px] leading-relaxed flex flex-wrap gap-x-1 gap-y-0.5">
                        {tokens.map((t) => {
                          const subTokens = splitHyphenSubTokens(t.text, t.timed);
                          if (subTokens.length === 1) {
                            const sub = subTokens[0];
                            const isUncertain = t.text.includes('[?]');
                            const isWordPlaying =
                              sub.timed && resolvedAudioSrc && curTime >= sub.timed.start && curTime <= sub.timed.end;
                            return (
                              <button
                                key={t.key}
                                type="button"
                                onClick={() => void handleTokenClick(sub.display, seg, sub.timed)}
                                className={`px-0.5 rounded transition-colors cursor-pointer ${
                                  isWordPlaying
                                    ? 'bg-[#0F5C6E] text-white'
                                    : isUncertain
                                      ? 'bg-[#FEF3C7] dark:bg-[#451A03] text-[#92400E] dark:text-[#FDE68A]'
                                      : 'hover:bg-[#0F5C6E]/12 dark:hover:bg-[#38BDF8]/15 text-[#171614] dark:text-[#ECEEEB]'
                                }`}
                              >
                                {sub.display}
                              </button>
                            );
                          }

                          return (
                            <span key={t.key} className="inline-flex items-baseline">
                              {subTokens.map((sub, sIdx) => {
                                const isUncertain = sub.display.includes('[?]');
                                const isSubPlaying =
                                  sub.timed && resolvedAudioSrc && curTime >= sub.timed.start && curTime <= sub.timed.end;
                                return (
                                  <span key={`${t.key}-h-${sIdx}`} className="inline-flex items-baseline">
                                    {sIdx > 0 && (
                                      <span className="text-[#8A867C] select-none px-0">-</span>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => void handleTokenClick(sub.display, seg, sub.timed)}
                                      title={`Inspect "${sub.clean || sub.display}" (part of ${t.text})`}
                                      className={`px-0.5 rounded transition-colors cursor-pointer ${
                                        isSubPlaying
                                          ? 'bg-[#0F5C6E] text-white'
                                          : isUncertain
                                            ? 'bg-[#FEF3C7] dark:bg-[#451A03] text-[#92400E] dark:text-[#FDE68A]'
                                            : 'hover:bg-[#0F5C6E]/15 dark:hover:bg-[#38BDF8]/20 text-[#171614] dark:text-[#ECEEEB]'
                                      }`}
                                    >
                                      {sub.display}
                                    </button>
                                  </span>
                                );
                              })}
                            </span>
                          );
                        })}
                      </div>
                      {seg.en && (
                        <p className="text-xs text-[#57544C] dark:text-[#9CA3AF] leading-snug">{seg.en}</p>
                      )}
                      {seg.he && (
                        <p dir="rtl" className="text-xs font-hebrew text-[#0F5C6E] dark:text-[#7DD3FC] leading-snug">
                          {seg.he}
                        </p>
                      )}

                      {/* Inline Leipzig 4-Tier Interlinear Gloss (IGT) Editor */}
                      {openIgtSegId === seg.id && igtDraft && (
                        <div className="mt-2 p-2.5 rounded border border-[#0F5C6E]/35 bg-[#FAF9F5] dark:bg-[#15181C] space-y-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-[11px] uppercase tracking-wider text-[#0F5C6E] dark:text-[#38BDF8]">
                              Leipzig 4-Tier Interlinear Gloss (IGT)
                            </span>
                            <div className="flex items-center gap-1.5">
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
                    </>
                  )}
                </div>
              );
            })}
          </div>

          {/* Right Token Inspector & Form-Exact Audio Pin Drawer */}
          {inspected && (
            <aside className="w-full lg:w-[320px] shrink-0 border-t lg:border-t-0 lg:border-l border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#14171A] p-3 overflow-y-auto space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-base font-semibold text-[#171614] dark:text-white">{inspected.token}</div>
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
                  onClick={() => seekAndPlay(inspected.startSec)}
                  className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] text-xs inline-flex items-center gap-1 cursor-pointer"
                >
                  <Play className="w-3 h-3 fill-current" /> Play Cut
                </button>
                {onOpenWordClipAligner && selectedRec && (
                  <button
                    type="button"
                    onClick={() => {
                      const ref = getSegmentAudioRef(inspected.seg, selectedRec);
                      const firstMatch = inspected.matches[0];
                      onOpenWordClipAligner({
                        targetWord: inspected.token,
                        entryType: firstMatch?.entryType,
                        entryId: firstMatch?.entryId,
                        slotKind: firstMatch?.slot.kind,
                        formKey: firstMatch?.slot.formKey,
                        stemId: firstMatch?.slot.stemId,
                        baseKey: firstMatch?.slot.baseKey,
                        recordingId: selectedRec.id,
                        segmentId: inspected.seg.id,
                        audioFilename: ref.filename,
                        audioUrl: ref.audioUrl,
                        driveFileId: ref.driveFileId,
                        speaker: inspected.seg.sender || selectedRec.speaker || 'Grandma',
                        startSec: inspected.startSec,
                        endSec: inspected.endSec,
                        contextLd: inspected.seg.ld,
                        contextHe: inspected.seg.he,
                        contextEn: inspected.seg.en,
                      });
                    }}
                    className="h-7 px-2.5 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                    title="Define exact word start/end on waveform or with AI & link to Glossary"
                  >
                    <Scissors className="w-3 h-3" /> Define Cut (AI)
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
                {inspected.matches.map((m, idx) => (
                  <div
                    key={`${m.entryId}-${idx}`}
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
                    </div>
                    <button
                      type="button"
                      onClick={() => void handlePinAttestation(m)}
                      className="w-full h-7 px-2 rounded border border-[#0F5C6E]/40 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-[11px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <BookmarkPlus className="w-3 h-3" />
                      Pin Audio Cut to exact form "{m.slot.surface}"
                    </button>
                  </div>
                ))}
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
          )}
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
