import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Link2,
  Loader2,
  Pause,
  Play,
  Repeat,
  Scissors,
  Search,
  Sparkles,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import type {
  Attestation,
  RootEntry,
  TargetSlot,
  TargetSlotKind,
  TranscriptRecording,
  WordBoundaryMatch,
  WordEntry,
} from '../../shared/types';
import { foldForSearch } from '../../server/yaml';
import { api, resolvePlayableAudio } from '../lib/api';
import {
  decodeAudioBlobCached,
  playPrecomputedCut,
  refineWordCutToAudioBuffer,
  type ActiveCutPlaybackHandle,
} from '../lib/audioSlice';

export interface WordClipAlignerInitial {
  attestation?: Attestation;
  targetWord?: string;
  entryType?: 'word' | 'root';
  entryId?: string;
  slotKind?: TargetSlotKind;
  formKey?: string;
  stemId?: string;
  baseKey?: string;
  recordingId?: string;
  segmentId?: string;
  audioFilename?: string;
  audioUrl?: string;
  driveFileId?: string;
  speaker?: string;
  startSec?: number;
  endSec?: number;
  contextLd?: string;
  contextHe?: string;
  contextEn?: string;
}

interface WordClipAlignerModalProps {
  open: boolean;
  onClose: () => void;
  words: WordEntry[];
  roots: RootEntry[];
  transcripts: TranscriptRecording[];
  attestations?: Attestation[];
  aiEnabled: boolean;
  initial?: WordClipAlignerInitial | null;
  onSaved: (att: Attestation) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

interface AudioSourceOption {
  key: string;
  label: string;
  sublabel: string;
  recordingId: string;
  segmentId?: string;
  audioFilename?: string;
  audioUrl?: string;
  driveFileId?: string;
  speaker: string;
  contextLd?: string;
  contextHe?: string;
  contextEn?: string;
}

interface SlotOption {
  key: string;
  label: string;
  slot: TargetSlot;
}

function fmtSec(v: number): string {
  if (!Number.isFinite(v) || v < 0) return '0.00s';
  return `${v.toFixed(2)}s`;
}

function generateFallbackPeaks(seedText: string, count = 160): number[] {
  let hash = 2166136261;
  for (let i = 0; i < seedText.length; i++) {
    hash ^= seedText.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const peaks: number[] = [];
  for (let i = 0; i < count; i++) {
    hash = Math.imul(hash ^ (i * 2654435761), 1597334677);
    const n = ((hash >>> 0) % 1000) / 1000;
    const envelope = Math.sin((i / count) * Math.PI);
    peaks.push(Math.max(0.12, Math.min(0.95, 0.18 + n * 0.72 * (0.45 + 0.55 * envelope))));
  }
  return peaks;
}

async function decodePeaksFromBlob(blob: Blob, filename: string, barCount = 160): Promise<number[] | null> {
  try {
    const audioBuf = await decodeAudioBlobCached(blob, filename);
    const ch = audioBuf.getChannelData(0);
    if (!ch || ch.length === 0) return null;
    const step = Math.max(1, Math.floor(ch.length / barCount));
    const peaks: number[] = [];
    let maxPeak = 0.001;
    for (let i = 0; i < barCount; i++) {
      const start = i * step;
      const end = Math.min(ch.length, start + step);
      let peak = 0;
      for (let j = start; j < end; j += Math.max(1, Math.floor((end - start) / 64))) {
        const abs = Math.abs(ch[j]);
        if (abs > peak) peak = abs;
      }
      peaks.push(peak);
      if (peak > maxPeak) maxPeak = peak;
    }
    return peaks.map((p) => Math.max(0.06, p / maxPeak));
  } catch {
    return null;
  }
}

export function WordClipAlignerModal({
  open,
  onClose,
  words,
  roots,
  transcripts,
  attestations = [],
  aiEnabled,
  initial,
  onSaved,
  onNotify,
}: WordClipAlignerModalProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const cutHandleRef = useRef<ActiveCutPlaybackHandle | null>(null);
  const audioBlobRef = useRef<{ blob: Blob; filename: string } | null>(null);
  const dragModeRef = useRef<'start' | 'end' | 'move' | 'scrub' | null>(null);
  const dragOffsetRef = useRef<number>(0);

  // Active existing attestation ID if editing an existing cut
  const [editingAttestationId, setEditingAttestationId] = useState<string | undefined>(undefined);

  // Audio source state
  const [recordingId, setRecordingId] = useState('');
  const [segmentId, setSegmentId] = useState<string | undefined>(undefined);
  const [audioFilename, setAudioFilename] = useState<string | undefined>(undefined);
  const [audioUrlRef, setAudioUrlRef] = useState<string | undefined>(undefined);
  const [driveFileId, setDriveFileId] = useState<string | undefined>(undefined);
  const [speaker, setSpeaker] = useState('Grandma');
  const [contextLd, setContextLd] = useState('');
  const [contextHe, setContextHe] = useState('');
  const [contextEn, setContextEn] = useState('');
  const [sourceSearch, setSourceSearch] = useState('');

  // Decoded audio & playback state
  const [playableUrl, setPlayableUrl] = useState<string | null>(null);
  const [audioMissing, setAudioMissing] = useState(false);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [peaksDecoded, setPeaksDecoded] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentSec, setCurrentSec] = useState(0);
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playingCutOnly, setPlayingCutOnly] = useState(false);
  const [loopCut, setLoopCut] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<1 | 0.75>(1);

  // AI boundary locator state
  const [targetWord, setTargetWord] = useState('');
  const [aiProvider, setAiProvider] = useState<'gemini' | 'groq'>('gemini');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiMatches, setAiMatches] = useState<WordBoundaryMatch[]>([]);
  const [aiTranscript, setAiTranscript] = useState('');
  const [activeMatchIdx, setActiveMatchIdx] = useState<number | null>(null);

  // Glossary entry & slot link state
  const [entrySearch, setEntrySearch] = useState('');
  const [selectedEntryType, setSelectedEntryType] = useState<'word' | 'root'>('word');
  const [selectedEntryId, setSelectedEntryId] = useState('');
  const [selectedSlotKey, setSelectedSlotKey] = useState('');
  const [customSurface, setCustomSurface] = useState('');
  const [saving, setSaving] = useState(false);

  // Build flat list of selectable audio clips from transcripts
  const audioOptions = useMemo<AudioSourceOption[]>(() => {
    const list: AudioSourceOption[] = [];
    for (const rec of transcripts) {
      const hasSegAudio = rec.segments?.some((s) => s.local_filename || s.audio_file || s.audio_url || s.driveFileId);
      if (hasSegAudio) {
        for (const seg of rec.segments || []) {
          const fname = seg.local_filename || seg.audio_file;
          if (!fname && !seg.audio_url && !seg.driveFileId) continue;
          list.push({
            key: `${rec.id}::${seg.id}`,
            label: fname || `${rec.title} · ${seg.id}`,
            sublabel: [seg.sender || rec.speaker, seg.date, seg.ld?.slice(0, 50)].filter(Boolean).join(' · '),
            recordingId: rec.id,
            segmentId: seg.id,
            audioFilename: fname,
            audioUrl: seg.audio_url,
            driveFileId: seg.driveFileId,
            speaker: seg.sender || rec.speaker || 'Grandma',
            contextLd: seg.ld || '',
            contextHe: seg.he || '',
            contextEn: seg.en || '',
          });
        }
      } else if (rec.local_filename || rec.audio_url || rec.driveFileId) {
        list.push({
          key: rec.id,
          label: rec.title || rec.local_filename || rec.id,
          sublabel: [rec.speaker, rec.local_filename, `${rec.segments?.length || 0} segs`].filter(Boolean).join(' · '),
          recordingId: rec.id,
          segmentId: rec.segments?.[0]?.id,
          audioFilename: rec.local_filename,
          audioUrl: rec.audio_url,
          driveFileId: rec.driveFileId,
          speaker: rec.speaker || 'Grandma',
          contextLd: rec.segments?.[0]?.ld || '',
          contextHe: rec.segments?.[0]?.he || '',
          contextEn: rec.segments?.[0]?.en || '',
        });
      }
    }
    return list;
  }, [transcripts]);

  const filteredAudioOptions = useMemo(() => {
    const q = sourceSearch.trim().toLowerCase();
    if (!q) return audioOptions.slice(0, 40);
    return audioOptions
      .filter(
        (o) =>
          o.label.toLowerCase().includes(q) ||
          o.sublabel.toLowerCase().includes(q) ||
          (o.contextLd || '').toLowerCase().includes(q),
      )
      .slice(0, 40);
  }, [audioOptions, sourceSearch]);

  // Initialize state whenever modal opens
  useEffect(() => {
    if (!open) return;
    const att = initial?.attestation;
    setEditingAttestationId(att?.id);
    const initRecId = att?.recordingId || initial?.recordingId || '';
    const initSegId = att?.segmentId || initial?.segmentId;
    const initFname = att?.audioFilename || initial?.audioFilename;
    const initUrl = att?.audioUrl || initial?.audioUrl;
    const initDrive = att?.driveFileId || initial?.driveFileId;
    const initWord = att?.target.surface || initial?.targetWord || '';

    setRecordingId(initRecId);
    setSegmentId(initSegId);
    setAudioFilename(initFname);
    setAudioUrlRef(initUrl);
    setDriveFileId(initDrive);
    setSpeaker(att?.speaker || initial?.speaker || 'Grandma');
    setContextLd(att?.contextLd || initial?.contextLd || '');
    setContextHe(att?.contextHe || initial?.contextHe || '');
    setContextEn(att?.contextEn || initial?.contextEn || '');

    const s0 = Number.isFinite(att?.startSec)
      ? Number(att!.startSec)
      : Number.isFinite(initial?.startSec)
        ? Number(initial!.startSec)
        : 0;
    const e0 = Number.isFinite(att?.endSec)
      ? Number(att!.endSec)
      : Number.isFinite(initial?.endSec)
        ? Number(initial!.endSec)
        : Math.max(s0 + 0.8, 1);

    setStartSec(Math.max(0, s0));
    setEndSec(Math.max(s0 + 0.1, e0));
    setCurrentSec(Math.max(0, s0));
    setTargetWord(initWord);
    setCustomSurface(initWord);
    setAiMatches([]);
    setAiTranscript('');
    setActiveMatchIdx(null);
    setIsPlaying(false);
    setPlayingCutOnly(false);

    // Pre-select Glossary entry
    const preEntryId = att?.target.entryId || initial?.entryId || '';
    if (preEntryId) {
      const isRoot = preEntryId.startsWith('r') || initial?.entryType === 'root';
      setSelectedEntryType(isRoot ? 'root' : 'word');
      setSelectedEntryId(preEntryId);
      setEntrySearch('');
    } else if (initWord) {
      // Auto-match by folded headword / form
      const folded = foldForSearch(initWord);
      const wordMatch = words.find((w) => foldForSearch(w.word) === folded);
      if (wordMatch) {
        setSelectedEntryType('word');
        setSelectedEntryId(wordMatch.id);
        setEntrySearch('');
      } else {
        const rootMatch = roots.find((r) => foldForSearch(r.root) === folded);
        if (rootMatch) {
          setSelectedEntryType('root');
          setSelectedEntryId(rootMatch.id);
          setEntrySearch('');
        } else {
          setSelectedEntryId('');
          setEntrySearch(initWord);
        }
      }
    } else {
      setSelectedEntryId('');
      setEntrySearch('');
    }
  }, [open, initial, words, roots]);

  // Resolve playable URL + decode waveform peaks whenever audio source changes
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setAudioMissing(false);
    setPlayableUrl(null);
    setPeaksDecoded(false);

    const hasRef = Boolean(audioUrlRef || audioFilename || driveFileId);
    if (!hasRef) {
      setPeaks([]);
      return;
    }

    setPeaks(generateFallbackPeaks(audioFilename || audioUrlRef || recordingId || 'clip'));

    void (async () => {
      const url = await resolvePlayableAudio({
        audioUrl: audioUrlRef,
        filename: audioFilename,
        driveFileId,
      });
      if (cancelled) return;
      if (!url) {
        setAudioMissing(true);
        return;
      }
      setPlayableUrl(url);

      const blobObj = await api.getAudioBlobByRef({
        audioUrl: audioUrlRef,
        filename: audioFilename,
        driveFileId,
      });
      if (cancelled || !blobObj) {
        audioBlobRef.current = null;
        return;
      }
      audioBlobRef.current = { blob: blobObj.blob, filename: blobObj.filename || audioFilename || recordingId || 'clip' };
      const decoded = await decodePeaksFromBlob(blobObj.blob, audioBlobRef.current.filename, 160);
      if (!cancelled && decoded) {
        setPeaks(decoded);
        setPeaksDecoded(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, audioUrlRef, audioFilename, driveFileId, recordingId]);

  // Keep playback rate synced for both full HTML <audio> and Web Audio precomputed cut player
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
    if (cutHandleRef.current) {
      cutHandleRef.current.setPlaybackRate(playbackRate);
    }
  }, [playbackRate, playableUrl]);

  // Live RAF playhead loop (used when playing full recording via <audio>, or fallback cut playback)
  useEffect(() => {
    if (!open || !isPlaying || cutHandleRef.current) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      return;
    }
    const tick = () => {
      const el = audioRef.current;
      if (!el || el.paused) {
        setIsPlaying(false);
        return;
      }
      const t = el.currentTime;
      setCurrentSec(t);
      if (playingCutOnly && t >= endSec - 0.015) {
        if (loopCut) {
          el.currentTime = startSec;
          setCurrentSec(startSec);
        } else {
          el.pause();
          el.currentTime = endSec;
          setCurrentSec(endSec);
          setIsPlaying(false);
          setPlayingCutOnly(false);
          return;
        }
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [open, isPlaying, playingCutOnly, loopCut, startSec, endSec]);

  // Stop audio when modal closes
  useEffect(() => {
    if (!open) {
      if (cutHandleRef.current) {
        cutHandleRef.current.stop();
        cutHandleRef.current = null;
      }
      if (audioRef.current) {
        audioRef.current.pause();
      }
    }
  }, [open]);

  // Compute progress 0..1 inside the selected word cut for the live word animation
  const cutDuration = Math.max(0.05, endSec - startSec);
  const cutProgress = useMemo(() => {
    if (!isPlaying) return 0;
    if (currentSec < startSec || currentSec > endSec) return 0;
    return Math.max(0, Math.min(1, (currentSec - startSec) / cutDuration));
  }, [isPlaying, currentSec, startSec, endSec, cutDuration]);

  // Render interactive waveform on <canvas>
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !open) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const W = rect.width;
    const H = rect.height;
    const isDark = document.documentElement.classList.contains('dark');
    const dur = Math.max(duration, endSec, 0.5);

    ctx.clearRect(0, 0, W, H);

    // Background
    ctx.fillStyle = isDark ? '#111418' : '#F8F7F2';
    ctx.fillRect(0, 0, W, H);

    // Subtle center axis
    ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, H / 2);
    ctx.lineTo(W, H / 2);
    ctx.stroke();

    // AI candidate occurrence highlights (behind main selection)
    for (let i = 0; i < aiMatches.length; i++) {
      const m = aiMatches[i];
      const mx1 = (m.startSec / dur) * W;
      const mx2 = (m.endSec / dur) * W;
      ctx.fillStyle =
        activeMatchIdx === i
          ? isDark
            ? 'rgba(56, 189, 248, 0.16)'
            : 'rgba(15, 92, 110, 0.14)'
          : isDark
            ? 'rgba(251, 191, 36, 0.14)'
            : 'rgba(217, 119, 6, 0.12)';
      ctx.fillRect(mx1, 0, Math.max(3, mx2 - mx1), H);
    }

    // Active word selection shaded region
    const x1 = (startSec / dur) * W;
    const x2 = (endSec / dur) * W;
    ctx.fillStyle = isDark ? 'rgba(56, 189, 248, 0.22)' : 'rgba(15, 92, 110, 0.18)';
    ctx.fillRect(x1, 0, Math.max(2, x2 - x1), H);

    // Animated swept progress fill inside selection during playback
    if (isPlaying && currentSec >= startSec && currentSec <= endSec) {
      const px = (currentSec / dur) * W;
      ctx.fillStyle = isDark ? 'rgba(56, 189, 248, 0.28)' : 'rgba(15, 92, 110, 0.24)';
      ctx.fillRect(x1, 0, Math.max(0, px - x1), H);
    }

    // Waveform amplitude bars
    const bars = peaks.length ? peaks : generateFallbackPeaks('empty', 160);
    const barW = W / bars.length;
    for (let i = 0; i < bars.length; i++) {
      const bx = i * barW;
      const barTime = ((i + 0.5) / bars.length) * dur;
      const inSelection = barTime >= startSec && barTime <= endSec;
      const passedPlayhead = isPlaying && inSelection && barTime <= currentSec;
      const amp = bars[i];
      const bh = Math.max(4, amp * (H - 18));
      const by = (H - bh) / 2;

      if (passedPlayhead) {
        ctx.fillStyle = isDark ? '#7DD3FC' : '#0A4756';
      } else if (inSelection) {
        ctx.fillStyle = isDark ? '#38BDF8' : '#0F5C6E';
      } else {
        ctx.fillStyle = isDark ? 'rgba(148, 163, 184, 0.34)' : 'rgba(108, 105, 96, 0.34)';
      }
      ctx.fillRect(bx + 0.5, by, Math.max(1.5, barW - 1.2), bh);
    }

    // Start & End handles
    const drawHandle = (x: number, label: string, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();

      // Handle pill cap at top
      const pillW = 24;
      const pillH = 15;
      const px = Math.max(1, Math.min(W - pillW - 1, x - pillW / 2));
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(px, 2, pillW, pillH, 3);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '600 9px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, px + pillW / 2, 2 + pillH / 2 + 0.5);
    };

    drawHandle(x1, 'IN', isDark ? '#38BDF8' : '#0F5C6E');
    drawHandle(x2, 'OUT', isDark ? '#F59E0B' : '#B45309');

    // Playhead needle
    const playX = (currentSec / dur) * W;
    ctx.strokeStyle = isDark ? '#F43F5E' : '#DC2626';
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.moveTo(playX, 0);
    ctx.lineTo(playX, H);
    ctx.stroke();
  }, [open, peaks, duration, startSec, endSec, currentSec, isPlaying, aiMatches, activeMatchIdx]);

  // Pointer interaction on waveform canvas (drag IN/OUT handles, drag selection, or scrub)
  const timeFromClientX = (clientX: number): number => {
    const canvas = canvasRef.current;
    if (!canvas) return 0;
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const dur = Math.max(duration, endSec, 0.5);
    return Number((ratio * dur).toFixed(2));
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const rect = canvas.getBoundingClientRect();
    const dur = Math.max(duration, endSec, 0.5);
    const px = e.clientX - rect.left;
    const x1 = (startSec / dur) * rect.width;
    const x2 = (endSec / dur) * rect.width;
    const t = timeFromClientX(e.clientX);

    if (Math.abs(px - x1) <= 14) {
      dragModeRef.current = 'start';
    } else if (Math.abs(px - x2) <= 14) {
      dragModeRef.current = 'end';
    } else if (px > x1 && px < x2 && e.shiftKey) {
      dragModeRef.current = 'move';
      dragOffsetRef.current = t - startSec;
    } else {
      dragModeRef.current = 'scrub';
      setCurrentSec(t);
      if (audioRef.current) audioRef.current.currentTime = t;
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragModeRef.current) return;
    const dur = Math.max(duration, endSec, 0.5);
    const t = timeFromClientX(e.clientX);
    if (dragModeRef.current === 'start') {
      const next = Math.max(0, Math.min(t, endSec - 0.05));
      setStartSec(Number(next.toFixed(2)));
    } else if (dragModeRef.current === 'end') {
      const next = Math.min(dur, Math.max(t, startSec + 0.05));
      setEndSec(Number(next.toFixed(2)));
    } else if (dragModeRef.current === 'move') {
      const span = endSec - startSec;
      const nextStart = Math.max(0, Math.min(dur - span, t - dragOffsetRef.current));
      setStartSec(Number(nextStart.toFixed(2)));
      setEndSec(Number((nextStart + span).toFixed(2)));
    } else if (dragModeRef.current === 'scrub') {
      setCurrentSec(t);
      if (audioRef.current) audioRef.current.currentTime = t;
    }
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (canvasRef.current?.hasPointerCapture(e.pointerId)) {
      canvasRef.current.releasePointerCapture(e.pointerId);
    }
    dragModeRef.current = null;
  };

  const stopPlayback = () => {
    if (cutHandleRef.current) {
      cutHandleRef.current.stop();
      cutHandleRef.current = null;
    }
    audioRef.current?.pause();
    setIsPlaying(false);
    setPlayingCutOnly(false);
  };

  const playRange = (cutOnly: boolean, customStart?: number, customEnd?: number) => {
    const s = Math.max(0, customStart ?? startSec);
    const e = Math.max(s + 0.05, customEnd ?? endSec);
    if (customStart !== undefined) setStartSec(s);
    if (customEnd !== undefined) setEndSec(e);

    // Stop any previous playback first
    if (cutHandleRef.current) {
      cutHandleRef.current.stop();
      cutHandleRef.current = null;
    }
    audioRef.current?.pause();

    // Primary zero-bleed path for word cuts: play precomputed exact trimmed AudioBuffer!
    if (cutOnly && audioBlobRef.current) {
      const { blob, filename } = audioBlobRef.current;
      setPlayingCutOnly(true);
      setCurrentSec(s);
      void playPrecomputedCut({
        blob,
        filename,
        startSec: s,
        endSec: e,
        playbackRate,
        loop: loopCut,
        onStart: ({ startSec: started }) => {
          setCurrentSec(started);
          setIsPlaying(true);
        },
        onProgress: ({ currentSec: cur }) => {
          setCurrentSec(cur);
        },
        onEnded: () => {
          cutHandleRef.current = null;
          setCurrentSec(e);
          setIsPlaying(false);
          setPlayingCutOnly(false);
        },
      })
        .then((handle) => {
          cutHandleRef.current = handle;
        })
        .catch(() => {
          // Fallback to <audio> element if Web Audio decoding fails
          const el = audioRef.current;
          if (!el || !playableUrl) return;
          el.playbackRate = playbackRate;
          el.currentTime = s;
          void el.play().then(() => setIsPlaying(true));
        });
      return;
    }

    const el = audioRef.current;
    if (!el || !playableUrl) return;
    el.playbackRate = playbackRate;
    el.currentTime = cutOnly ? s : Math.max(0, currentSec >= duration - 0.1 ? 0 : currentSec);
    setPlayingCutOnly(cutOnly);
    setCurrentSec(el.currentTime);
    void el.play().then(() => setIsPlaying(true));
  };

  const handleAiLocate = async () => {
    const wordToFind = targetWord.trim() || customSurface.trim();
    if (!wordToFind) {
      onNotify('Type the Naghada word to locate first.', 'error');
      return;
    }
    setAiBusy(true);
    try {
      const blobObj = await api.getAudioBlobByRef({
        audioUrl: audioUrlRef,
        filename: audioFilename,
        driveFileId,
      });
      if (!blobObj) {
        onNotify('Audio file not found locally — upload or attach your audio folder first.', 'error');
        return;
      }
      // If this clip comes from a known segment inside a longer recording, narrow AI search to that segment window!
      const rec = transcripts.find((t) => t.id === recordingId);
      const seg = segmentId ? rec?.segments?.find((s) => s.id === segmentId) : undefined;
      const hasSegBounds =
        seg &&
        typeof seg.start === 'number' &&
        typeof seg.end === 'number' &&
        seg.end > seg.start &&
        duration > 0 &&
        seg.end - seg.start < duration - 6;

      const res = await api.aiLocateWord({
        file: blobObj.blob,
        filename: blobObj.filename || audioFilename || 'clip.mp3',
        targetWord: wordToFind,
        contextText: contextLd || undefined,
        meaningHe: contextHe || undefined,
        meaningEn: contextEn || undefined,
        durationSec: duration > 0 ? duration : undefined,
        windowStartSec: hasSegBounds ? seg!.start : undefined,
        windowEndSec: hasSegBounds ? seg!.end : undefined,
        provider: aiProvider,
      });
      setAiMatches(res.matches || []);
      if (res.transcript) setAiTranscript(res.transcript);
      if (res.matches && res.matches.length > 0) {
        // Pick highest confidence match
        let bestIdx = 0;
        for (let i = 1; i < res.matches.length; i++) {
          if (res.matches[i].confidence > res.matches[bestIdx].confidence) bestIdx = i;
        }
        const best = res.matches[bestIdx];
        setActiveMatchIdx(bestIdx);
        setStartSec(best.startSec);
        setEndSec(best.endSec);
        if (best.spokenForm && !customSurface) setCustomSurface(best.spokenForm);
        onNotify(
          `AI found ${res.matches.length} occurrence(s) via ${res.provider} (${fmtSec(best.startSec)}–${fmtSec(best.endSec)})`,
        );
        // Auto-preview the detected word cut (zero-bleed precomputed buffer!)
        setTimeout(() => playRange(true, best.startSec, best.endSec), 60);
      } else {
        onNotify('AI did not detect that exact word in this clip — drag IN/OUT handles manually.', 'error');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'AI word locator failed', 'error');
    } finally {
      setAiBusy(false);
    }
  };

  const handleSnapToWord = async () => {
    const cached = audioBlobRef.current;
    if (!cached) {
      onNotify('Audio waveform is not loaded yet.', 'error');
      return;
    }
    try {
      const buf = await decodeAudioBlobCached(cached.blob, cached.filename);
      const refined = refineWordCutToAudioBuffer(buf, startSec, endSec);
      setStartSec(refined.startSec);
      setEndSec(refined.endSec);
      setCurrentSec(refined.startSec);
      onNotify(
        refined.adjusted
          ? `Snapped cut to word waveform (${fmtSec(refined.startSec)}–${fmtSec(refined.endSec)})`
          : 'Cut is already tightly aligned to the spoken word.',
      );
      setTimeout(() => playRange(true, refined.startSec, refined.endSec), 40);
    } catch {
      onNotify('Could not analyze waveform for this audio clip.', 'error');
    }
  };

  const handleUploadLocalClip = async (file: File) => {
    try {
      const saved = await api.uploadAudio(file, file.name);
      setAudioFilename(saved.filename);
      setAudioUrlRef(saved.audioUrl);
      setDriveFileId(undefined);
      if (!recordingId) setRecordingId(`clip_${saved.filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`);
      onNotify(`Attached "${file.name}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not attach audio file', 'error');
    }
  };

  // Glossary search results for linking
  const selectedWordObj = useMemo(
    () => (selectedEntryType === 'word' ? words.find((w) => w.id === selectedEntryId) : undefined),
    [words, selectedEntryType, selectedEntryId],
  );
  const selectedRootObj = useMemo(
    () => (selectedEntryType === 'root' ? roots.find((r) => r.id === selectedEntryId) : undefined),
    [roots, selectedEntryType, selectedEntryId],
  );

  const entrySearchResults = useMemo(() => {
    const q = entrySearch.trim();
    if (!q) return [];
    const ql = q.toLowerCase();
    const qf = foldForSearch(q);
    const out: Array<{ type: 'word' | 'root'; id: string; label: string; gloss: string }> = [];
    for (const w of words) {
      if (
        w.id.toLowerCase().includes(ql) ||
        w.word.toLowerCase().includes(ql) ||
        (qf && foldForSearch(w.word).includes(qf)) ||
        w.meanings.some((m) => (m.meaning_en || '').toLowerCase().includes(ql) || (m.meaning_he || '').includes(q))
      ) {
        out.push({
          type: 'word',
          id: w.id,
          label: w.word,
          gloss: w.meanings[0]?.meaning_en || w.meanings[0]?.meaning_he || '',
        });
      }
      if (out.length >= 25) break;
    }
    for (const r of roots) {
      if (
        r.id.toLowerCase().includes(ql) ||
        r.root.toLowerCase().includes(ql) ||
        (qf && foldForSearch(r.root).includes(qf)) ||
        r.stems.some((s) =>
          (s.meanings || []).some(
            (m) => (m.meaning_en || '').toLowerCase().includes(ql) || (m.meaning_he || '').includes(q),
          ),
        )
      ) {
        out.push({
          type: 'root',
          id: r.id,
          label: r.root,
          gloss: r.stems[0]?.meanings?.[0]?.meaning_en || r.stems[0]?.meanings?.[0]?.meaning_he || '',
        });
      }
      if (out.length >= 40) break;
    }
    return out;
  }, [entrySearch, words, roots]);

  // Build available TargetSlots for the chosen word or root
  const slotOptions = useMemo<SlotOption[]>(() => {
    const opts: SlotOption[] = [];
    if (selectedWordObj) {
      opts.push({
        key: `word_head:${selectedWordObj.word}`,
        label: `Headword: ${selectedWordObj.word}`,
        slot: {
          kind: 'word_head',
          entryId: selectedWordObj.id,
          surface: selectedWordObj.word,
        },
      });
      if (selectedWordObj.forms) {
        for (const [fKey, val] of Object.entries(selectedWordObj.forms)) {
          const vals = Array.isArray(val)
            ? val
            : typeof val === 'string' && val.trim()
              ? val.split(/[,/]+/).map((s) => s.trim()).filter(Boolean)
              : [];
          for (const v of vals) {
            const clean = v.trim();
            if (!clean) continue;
            opts.push({
              key: `word_form:${fKey}:${clean}`,
              label: `${fKey}: ${clean}`,
              slot: {
                kind: 'word_form',
                entryId: selectedWordObj.id,
                surface: clean,
                formKey: fKey,
              },
            });
          }
        }
      }
    } else if (selectedRootObj) {
      for (const st of selectedRootObj.stems || []) {
        if (st.bases) {
          for (const [bKey, val] of Object.entries(st.bases)) {
            if (typeof val === 'string' && val.trim()) {
              opts.push({
                key: `root_base:${st.id}:${bKey}:${val.trim()}`,
                label: `Stem ${st.stem} · ${bKey}: ${val.trim()}`,
                slot: {
                  kind: 'root_base',
                  entryId: selectedRootObj.id,
                  surface: val.trim(),
                  stemId: st.id,
                  baseKey: bKey,
                },
              });
            }
          }
        }
      }
      opts.push({
        key: `root_conjugated:custom`,
        label: `Conjugated form of ${selectedRootObj.root} (${customSurface || targetWord || 'custom'})`,
        slot: {
          kind: 'root_conjugated',
          entryId: selectedRootObj.id,
          surface: customSurface.trim() || targetWord.trim() || selectedRootObj.root,
          stemId: selectedRootObj.stems?.[0]?.id,
        },
      });
    }
    return opts;
  }, [selectedWordObj, selectedRootObj, customSurface, targetWord]);

  // Auto-pick best matching slot when entry or initial target changes (matching exact surface + formKey/stemId/baseKey)
  useEffect(() => {
    if (!slotOptions.length) {
      setSelectedSlotKey('');
      return;
    }
    const explicitTarget = foldForSearch(initial?.targetWord || '');
    const foldedTarget = explicitTarget || foldForSearch(targetWord);
    const att = initial?.attestation;
    if (att && att.target.entryId === selectedEntryId) {
      const attSurface = foldForSearch(att.target.surface);
      // If caller explicitly passed a different targetWord (e.g. clicking "axni" to fix an old "axnan" cut),
      // prefer the exact slot for the clicked targetWord so saving immediately fixes the slot!
      if (explicitTarget && explicitTarget !== attSurface) {
        const requestedWithForm = slotOptions.find(
          (o) =>
            (o.slot.formKey || '') === (initial?.formKey || att.target.formKey || '') &&
            foldForSearch(o.slot.surface) === explicitTarget,
        );
        if (requestedWithForm) {
          setSelectedSlotKey(requestedWithForm.key);
          return;
        }
        const requestedAny = slotOptions.find((o) => foldForSearch(o.slot.surface) === explicitTarget);
        if (requestedAny) {
          setSelectedSlotKey(requestedAny.key);
          return;
        }
      }
      const exactWithSurface = slotOptions.find(
        (o) =>
          o.slot.kind === att.target.kind &&
          (o.slot.formKey || '') === (att.target.formKey || '') &&
          (o.slot.stemId || '') === (att.target.stemId || '') &&
          (o.slot.baseKey || '') === (att.target.baseKey || '') &&
          foldForSearch(o.slot.surface) === attSurface,
      );
      if (exactWithSurface) {
        setSelectedSlotKey(exactWithSurface.key);
        return;
      }
      const exactNoSurface = slotOptions.find(
        (o) =>
          o.slot.kind === att.target.kind &&
          (o.slot.formKey || '') === (att.target.formKey || '') &&
          (o.slot.stemId || '') === (att.target.stemId || '') &&
          (o.slot.baseKey || '') === (att.target.baseKey || ''),
      );
      if (exactNoSurface) {
        setSelectedSlotKey(exactNoSurface.key);
        return;
      }
    }
    if (initial?.formKey) {
      const exactFormAndSurface = foldedTarget
        ? slotOptions.find(
            (o) =>
              o.slot.formKey === initial.formKey &&
              foldForSearch(o.slot.surface) === foldedTarget,
          )
        : undefined;
      if (exactFormAndSurface) {
        setSelectedSlotKey(exactFormAndSurface.key);
        return;
      }
      const byForm = slotOptions.find((o) => o.slot.formKey === initial.formKey);
      if (byForm) {
        setSelectedSlotKey(byForm.key);
        return;
      }
    }
    if (initial?.baseKey) {
      const exactBase = slotOptions.find(
        (o) =>
          o.slot.baseKey === initial.baseKey &&
          (!initial.stemId || o.slot.stemId === initial.stemId) &&
          (!foldedTarget || foldForSearch(o.slot.surface) === foldedTarget),
      );
      if (exactBase) {
        setSelectedSlotKey(exactBase.key);
        return;
      }
      const byBase = slotOptions.find(
        (o) => o.slot.baseKey === initial.baseKey && (!initial.stemId || o.slot.stemId === initial.stemId),
      );
      if (byBase) {
        setSelectedSlotKey(byBase.key);
        return;
      }
    }
    if (initial?.slotKind === 'word_head') {
      const byHead = slotOptions.find((o) => o.slot.kind === 'word_head');
      if (byHead) {
        setSelectedSlotKey(byHead.key);
        return;
      }
    }
    const bySurface = foldedTarget ? slotOptions.find((o) => foldForSearch(o.slot.surface) === foldedTarget) : undefined;
    setSelectedSlotKey(bySurface?.key || slotOptions[0].key);
  }, [slotOptions, selectedEntryId, initial]);

  const handleSaveLink = async () => {
    if (!selectedEntryId) {
      onNotify('Select a Glossary word or root to link this audio clip to.', 'error');
      return;
    }
    if (!audioFilename && !audioUrlRef && !driveFileId && !recordingId) {
      onNotify('Choose or upload an audio clip first.', 'error');
      return;
    }
    const chosenSlot =
      slotOptions.find((o) => o.key === selectedSlotKey)?.slot ||
      ({
        kind: selectedEntryType === 'root' ? 'root_conjugated' : 'word_head',
        entryId: selectedEntryId,
        surface: customSurface.trim() || targetWord.trim() || selectedWordObj?.word || selectedRootObj?.root || '',
      } as TargetSlot);

    const safeStart = Math.max(0, Number(startSec.toFixed(2)));
    const safeEnd = Math.max(safeStart + 0.05, Number(endSec.toFixed(2)));

    setSaving(true);
    try {
      const { attestation } = await api.saveAttestation({
        id: editingAttestationId,
        target: chosenSlot,
        recordingId: recordingId || `clip_${audioFilename || Date.now()}`,
        segmentId,
        audioFilename,
        audioUrl: audioUrlRef || (audioFilename ? `local_audio:${audioFilename}` : undefined),
        driveFileId,
        startSec: safeStart,
        endSec: safeEnd,
        speaker: speaker.trim() || 'Grandma',
        contextLd: contextLd.trim() || aiTranscript || undefined,
        contextHe: contextHe.trim() || undefined,
        contextEn: contextEn.trim() || undefined,
        verified: true,
      });
      onSaved(attestation);
      onNotify(
        `Linked "${chosenSlot.surface}" (${fmtSec(safeStart)}–${fmtSec(safeEnd)}) to ${selectedEntryId}`,
      );
      onClose();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not save word audio link', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const displayWord =
    slotOptions.find((o) => o.key === selectedSlotKey)?.slot.surface ||
    targetWord.trim() ||
    selectedWordObj?.word ||
    selectedRootObj?.root ||
    'word';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-3"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-lg border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#15181C] shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-4 py-2.5 border-b border-[#E4E1D8] dark:border-[#252A30] flex items-center justify-between gap-2 bg-white dark:bg-[#191D23] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Scissors className="w-4 h-4 text-[#0F5C6E] dark:text-[#38BDF8] shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-semibold text-[#171614] dark:text-white truncate">
                Word Utterance Boundary &amp; Link Studio
              </div>
              <div className="text-[11px] text-[#6C6960] dark:text-[#8E959E] truncate">
                Detect where a word starts &amp; ends with AI, fine-tune on the waveform, and link directly to the Glossary.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded text-[#6C6960] hover:text-[#171614] dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 text-xs">
          {/* Hidden audio element driven by RAF */}
          <audio
            ref={audioRef}
            src={playableUrl || undefined}
            preload="metadata"
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) {
                setDuration(d);
                setEndSec((prev) => {
                  if (prev <= startSec + 0.05 || prev > d) return Number(Math.min(d, Math.max(startSec + 0.8, d)).toFixed(2));
                  return prev;
                });
              }
            }}
            onEnded={() => {
              setIsPlaying(false);
              setPlayingCutOnly(false);
            }}
          />

          {/* Existing Saved Cuts Strip for this Glossary Entry (load to refine or start a fresh cut) */}
          {selectedEntryId && (() => {
            const entryCuts = attestations.filter((a) => a.target.entryId === selectedEntryId);
            if (entryCuts.length === 0) return null;
            return (
              <div className="p-2.5 rounded border border-[#0F5C6E]/35 bg-[#0F5C6E]/6 dark:bg-[#38BDF8]/8 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[11px] text-[#0F5C6E] dark:text-[#38BDF8]">
                    Existing Recording Cuts for {selectedWordObj?.word || selectedRootObj?.root || selectedEntryId} ({entryCuts.length})
                  </span>
                  {editingAttestationId && (
                    <button
                      type="button"
                      onClick={() => setEditingAttestationId(undefined)}
                      className="text-[10.5px] font-mono text-[#0F5C6E] dark:text-[#38BDF8] hover:underline cursor-pointer"
                    >
                      + Save as New Cut instead
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {entryCuts.map((c) => {
                    const isLoaded = editingAttestationId === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          stopPlayback();
                          setEditingAttestationId(c.id);
                          setRecordingId(c.recordingId);
                          setSegmentId(c.segmentId);
                          setAudioFilename(c.audioFilename);
                          setAudioUrlRef(c.audioUrl);
                          setDriveFileId(c.driveFileId);
                          setSpeaker(c.speaker || 'Grandma');
                          setContextLd(c.contextLd || '');
                          setContextHe(c.contextHe || '');
                          setContextEn(c.contextEn || '');
                          setStartSec(c.startSec);
                          setEndSec(c.endSec);
                          setCurrentSec(c.startSec);
                          setTargetWord(c.target.surface);
                          setCustomSurface(c.target.surface);
                        }}
                        className={`px-2 py-0.5 rounded border text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer transition-colors ${
                          isLoaded
                            ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white'
                            : 'border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D] hover:border-[#0F5C6E]'
                        }`}
                        title={`Load existing cut "${c.target.surface}" (${c.speaker}, ${fmtSec(c.startSec)}–${fmtSec(c.endSec)})`}
                      >
                        <Scissors className="w-2.5 h-2.5" />
                        <span className="font-sans font-medium">{c.target.surface}</span>
                        <span className="opacity-75">
                          {fmtSec(c.startSec)}–{fmtSec(c.endSec)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* Section 1: Audio Clip Selection */}
          <div className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#181B20] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Volume2 className="w-3.5 h-3.5 text-[#0F5C6E] dark:text-[#38BDF8] shrink-0" />
                <span className="font-semibold text-[#171614] dark:text-white">
                  1. Audio Clip
                </span>
                {audioFilename && (
                  <span className="px-1.5 py-0.5 rounded bg-[#EFECE3] dark:bg-[#22272E] font-mono text-[11px] truncate max-w-[260px]">
                    {audioFilename}
                  </span>
                )}
                {duration > 0 && (
                  <span className="font-mono text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                    ({fmtSec(duration)})
                  </span>
                )}
              </div>
              <label className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315] hover:border-[#0F5C6E] inline-flex items-center gap-1 cursor-pointer">
                <Upload className="w-3 h-3" /> Attach Audio File
                <input
                  type="file"
                  accept=".opus,.ogg,.mp3,.m4a,.wav,.webm,.aac,audio/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleUploadLocalClip(f);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>

            {(!playableUrl || audioMissing || !audioFilename) && audioOptions.length > 0 && (
              <div className="space-y-1.5">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-[#6C6960]" />
                  <input
                    value={sourceSearch}
                    onChange={(e) => setSourceSearch(e.target.value)}
                    placeholder="Pick a recording or WhatsApp voice note from your Audio library…"
                    className="w-full h-7 pl-7 pr-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
                  />
                </div>
                <div className="max-h-28 overflow-y-auto divide-y divide-[#ECEAE2] dark:divide-[#232830] border border-[#E4E1D8] dark:border-[#252A30] rounded">
                  {filteredAudioOptions.map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => {
                        setRecordingId(opt.recordingId);
                        setSegmentId(opt.segmentId);
                        setAudioFilename(opt.audioFilename);
                        setAudioUrlRef(opt.audioUrl);
                        setDriveFileId(opt.driveFileId);
                        setSpeaker(opt.speaker);
                        if (!contextLd && opt.contextLd) setContextLd(opt.contextLd);
                        if (!contextHe && opt.contextHe) setContextHe(opt.contextHe);
                        if (!contextEn && opt.contextEn) setContextEn(opt.contextEn);
                        setStartSec(0);
                        setEndSec(1);
                      }}
                      className={`w-full px-2.5 py-1.5 text-left hover:bg-[#0F5C6E]/8 flex items-center justify-between gap-2 cursor-pointer ${
                        opt.audioFilename && opt.audioFilename === audioFilename
                          ? 'bg-[#0F5C6E]/12 dark:bg-[#38BDF8]/12'
                          : ''
                      }`}
                    >
                      <span className="font-mono text-[11px] truncate">{opt.label}</span>
                      <span className="text-[10.5px] text-[#6C6960] dark:text-[#8E959E] truncate max-w-[55%]">
                        {opt.sublabel}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {audioMissing && (
              <div className="px-2.5 py-1.5 rounded bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/60 text-amber-800 dark:text-amber-300 text-[11px]">
                Audio clip <strong>{audioFilename || recordingId}</strong> is not cached locally yet. Use{' '}
                <strong>Attach Audio File</strong> above or import your WhatsApp audio folder.
              </div>
            )}
          </div>

          {/* Section 2: AI Word Boundary Detection + Interactive Waveform */}
          <div className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#181B20] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-[#171614] dark:text-white">
                2. Define Exact Word Start &amp; End
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  value={targetWord}
                  onChange={(e) => setTargetWord(e.target.value)}
                  placeholder="Word to locate (e.g. gərgōma)"
                  className="h-7 w-44 px-2 font-semibold rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
                />
                {aiEnabled && (
                  <>
                    <select
                      value={aiProvider}
                      onChange={(e) => setAiProvider(e.target.value as 'gemini' | 'groq')}
                      className="h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315] text-[11px]"
                    >
                      <option value="gemini">Gemini AI</option>
                      <option value="groq">Groq Whisper</option>
                    </select>
                    <button
                      type="button"
                      disabled={aiBusy || !playableUrl}
                      onClick={() => void handleAiLocate()}
                      className="h-7 px-2.5 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] disabled:opacity-45 text-white font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      {aiBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                      {aiBusy ? 'Locating…' : 'AI Locate Word'}
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* AI Detected Occurrences Strip */}
            {aiMatches.length > 0 && (
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-medium text-[#6C6960] dark:text-[#8E959E]">
                    AI detected ({aiMatches.length}):
                  </span>
                  {aiMatches.map((m, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => {
                        setActiveMatchIdx(i);
                        setStartSec(m.startSec);
                        setEndSec(m.endSec);
                        playRange(true, m.startSec, m.endSec);
                      }}
                      className={`px-2 py-0.5 rounded border text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer ${
                        activeMatchIdx === i
                          ? 'border-[#0F5C6E] bg-[#0F5C6E]/15 text-[#0F5C6E] dark:text-[#38BDF8] font-semibold'
                          : 'border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E]'
                      }`}
                    >
                      #{i + 1} · {fmtSec(m.startSec)}–{fmtSec(m.endSec)}
                      <span className="opacity-70">({Math.round(m.confidence * 100)}%)</span>
                      {m.spokenForm ? <span className="font-lang">"{m.spokenForm}"</span> : null}
                    </button>
                  ))}
                </div>
                {activeMatchIdx !== null && aiMatches[activeMatchIdx]?.note && (
                  <div className="text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                    AI note: {aiMatches[activeMatchIdx].note}
                  </div>
                )}
                {aiTranscript && (
                  <div dir="auto" className="font-lang text-xs text-[#57544C] dark:text-[#9CA3AF] bg-[#FAF9F5] dark:bg-[#111315] px-2 py-1 rounded border border-[#E4E1D8] dark:border-[#252A30]">
                    Heard: {aiTranscript}
                  </div>
                )}
              </div>
            )}

            {/* Live Animated Spoken Word Preview Banner */}
            <div
              className={`relative overflow-hidden rounded-md border px-3 py-2.5 flex items-center justify-between gap-3 transition-all ${
                isPlaying && currentSec >= startSec && currentSec <= endSec
                  ? 'border-[#0F5C6E] dark:border-[#38BDF8] bg-[#0F5C6E]/8 dark:bg-[#38BDF8]/10'
                  : 'border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]'
              }`}
            >
              {/* Sweeping karaoke highlight backdrop */}
              <div
                className="pointer-events-none absolute inset-y-0 left-0 bg-[#0F5C6E]/15 dark:bg-[#38BDF8]/18 transition-[width] duration-75"
                style={{ width: `${Math.round(cutProgress * 100)}%` }}
              />
              <div className="relative flex items-center gap-2.5 min-w-0">
                {/* 4-bar animated acoustic equalizer */}
                <div className="flex items-end gap-[2.5px] h-5 w-5 shrink-0">
                  <span
                    className={`w-[3px] rounded-full bg-[#0F5C6E] dark:bg-[#38BDF8] transition-all ${
                      isPlaying ? 'h-full animate-eq-bar-1' : 'h-1.5 opacity-45'
                    }`}
                  />
                  <span
                    className={`w-[3px] rounded-full bg-[#0F5C6E] dark:bg-[#38BDF8] transition-all ${
                      isPlaying ? 'h-full animate-eq-bar-2' : 'h-3 opacity-45'
                    }`}
                  />
                  <span
                    className={`w-[3px] rounded-full bg-[#0F5C6E] dark:bg-[#38BDF8] transition-all ${
                      isPlaying ? 'h-full animate-eq-bar-3' : 'h-2 opacity-45'
                    }`}
                  />
                  <span
                    className={`w-[3px] rounded-full bg-[#0F5C6E] dark:bg-[#38BDF8] transition-all ${
                      isPlaying ? 'h-full animate-eq-bar-4' : 'h-2.5 opacity-45'
                    }`}
                  />
                </div>
                <div className="min-w-0">
                  <div className="font-lang text-base font-bold tracking-tight text-[#171614] dark:text-white truncate">
                    {displayWord}
                  </div>
                  <div className="font-mono text-[10.5px] text-[#6C6960] dark:text-[#8E959E]">
                    Cut: {fmtSec(startSec)} → {fmtSec(endSec)} ({fmtSec(cutDuration)}) · Playhead: {fmtSec(currentSec)}
                  </div>
                </div>
              </div>

              <div className="relative flex items-center gap-1.5 shrink-0">
                {isPlaying ? (
                  <button
                    type="button"
                    onClick={stopPlayback}
                    className="h-8 px-3 rounded bg-red-600 text-white font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Pause className="w-3.5 h-3.5 fill-current" /> Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!playableUrl}
                    onClick={() => playRange(true)}
                    className="h-8 px-3 rounded bg-[#0F5C6E] disabled:opacity-40 text-white font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" /> Play Word Cut
                  </button>
                )}
                <button
                  type="button"
                  disabled={!playableUrl}
                  onClick={() => setLoopCut((v) => !v)}
                  title="Loop word cut"
                  className={`h-8 px-2 rounded border inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 ${
                    loopCut
                      ? 'border-[#0F5C6E] bg-[#0F5C6E]/15 text-[#0F5C6E] dark:text-[#38BDF8]'
                      : 'border-[#D8D4C8] dark:border-[#2C323B]'
                  }`}
                >
                  <Repeat className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={!playableUrl}
                  onClick={() => playRange(false)}
                  className="h-8 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] disabled:opacity-40 cursor-pointer"
                  title="Play full recording from playhead"
                >
                  Full
                </button>
                <button
                  type="button"
                  disabled={!playableUrl}
                  onClick={() => void handleSnapToWord()}
                  className="h-8 px-2 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 disabled:opacity-40 font-mono text-[11px] cursor-pointer"
                  title="Tightly snap IN/OUT boundaries to the spoken word's exact acoustic onset and offset"
                >
                  Snap
                </button>
                <button
                  type="button"
                  onClick={() => setPlaybackRate((r) => (r === 1 ? 0.75 : 1))}
                  className="h-8 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] font-mono text-[11px] cursor-pointer"
                  title="Toggle 0.75x slow speed for fine boundary check"
                >
                  {playbackRate}x
                </button>
              </div>
            </div>

            {/* Interactive Waveform Canvas */}
            <div className="space-y-1">
              <div className="relative rounded border border-[#D8D4C8] dark:border-[#2C323B] overflow-hidden select-none">
                <canvas
                  ref={canvasRef}
                  onPointerDown={handleCanvasPointerDown}
                  onPointerMove={handleCanvasPointerMove}
                  onPointerUp={handleCanvasPointerUp}
                  className="w-full h-24 block cursor-crosshair touch-none"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[#6C6960] dark:text-[#8E959E]">
                <span>
                  Drag <strong className="text-[#0F5C6E] dark:text-[#38BDF8]">IN</strong> /{' '}
                  <strong className="text-amber-700 dark:text-amber-400">OUT</strong> handles on the waveform · Click to
                  scrub · Shift+Drag to slide cut
                </span>
                <span className="font-mono">{peaksDecoded ? 'decoded waveform' : 'timeline preview'}</span>
              </div>
            </div>

            {/* Precision Numeric & Nudge Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="flex items-center gap-1.5 p-2 rounded bg-[#FAF9F5] dark:bg-[#111315] border border-[#E4E1D8] dark:border-[#252A30]">
                <span className="font-mono font-semibold text-[#0F5C6E] dark:text-[#38BDF8] w-10">START</span>
                <button
                  type="button"
                  onClick={() => setStartSec((s) => Math.max(0, Number((s - 0.05).toFixed(2))))}
                  className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] font-mono cursor-pointer"
                >
                  −.05
                </button>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={startSec}
                  onChange={(e) => {
                    const v = Math.max(0, Number(e.target.value) || 0);
                    setStartSec(Number(Math.min(v, endSec - 0.04).toFixed(2)));
                  }}
                  className="h-6 w-20 px-1.5 font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D]"
                />
                <button
                  type="button"
                  onClick={() => setStartSec((s) => Math.min(endSec - 0.05, Number((s + 0.05).toFixed(2))))}
                  className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] font-mono cursor-pointer"
                >
                  +.05
                </button>
                <button
                  type="button"
                  onClick={() => setStartSec(Number(Math.min(currentSec, endSec - 0.05).toFixed(2)))}
                  className="ml-auto h-6 px-2 rounded border border-[#0F5C6E]/40 text-[#0F5C6E] dark:text-[#38BDF8] text-[10.5px] cursor-pointer"
                  title="Set Start to current playhead"
                >
                  Here
                </button>
              </div>

              <div className="flex items-center gap-1.5 p-2 rounded bg-[#FAF9F5] dark:bg-[#111315] border border-[#E4E1D8] dark:border-[#252A30]">
                <span className="font-mono font-semibold text-amber-700 dark:text-amber-400 w-10">END</span>
                <button
                  type="button"
                  onClick={() => setEndSec((v) => Math.max(startSec + 0.05, Number((v - 0.05).toFixed(2))))}
                  className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] font-mono cursor-pointer"
                >
                  −.05
                </button>
                <input
                  type="number"
                  step="0.01"
                  min="0.05"
                  value={endSec}
                  onChange={(e) => {
                    const v = Math.max(startSec + 0.05, Number(e.target.value) || startSec + 0.2);
                    setEndSec(Number((duration > 0 ? Math.min(duration, v) : v).toFixed(2)));
                  }}
                  className="h-6 w-20 px-1.5 font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D]"
                />
                <button
                  type="button"
                  onClick={() =>
                    setEndSec((v) => {
                      const next = Number((v + 0.05).toFixed(2));
                      return duration > 0 ? Math.min(duration, next) : next;
                    })
                  }
                  className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] font-mono cursor-pointer"
                >
                  +.05
                </button>
                <button
                  type="button"
                  onClick={() => setEndSec(Number(Math.max(startSec + 0.05, currentSec).toFixed(2)))}
                  className="ml-auto h-6 px-2 rounded border border-amber-500/50 text-amber-700 dark:text-amber-400 text-[10.5px] cursor-pointer"
                  title="Set End to current playhead"
                >
                  Here
                </button>
              </div>
            </div>
          </div>

          {/* Section 3: Link to Glossary Word / Form / Root Base */}
          <div className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#181B20] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="font-semibold text-[#171614] dark:text-white flex items-center gap-1.5">
                <Link2 className="w-3.5 h-3.5 text-[#0F5C6E] dark:text-[#38BDF8]" />
                3. Link to Glossary Entry &amp; Exact Form
              </div>
              {selectedEntryId && (
                <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300 font-mono text-[11px]">
                  {selectedEntryId} · {selectedWordObj?.word || selectedRootObj?.root}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <div className="sm:col-span-6 space-y-1">
                <label className="block text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                  Search Glossary Word / Root
                </label>
                <input
                  value={entrySearch}
                  onChange={(e) => setEntrySearch(e.target.value)}
                  placeholder="Search word, root, English, or Hebrew…"
                  className="w-full h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
                />
                {entrySearchResults.length > 0 && (
                  <div className="max-h-32 overflow-y-auto divide-y divide-[#ECEAE2] dark:divide-[#232830] border border-[#E4E1D8] dark:border-[#252A30] rounded">
                    {entrySearchResults.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => {
                          setSelectedEntryType(r.type);
                          setSelectedEntryId(r.id);
                          setEntrySearch('');
                          if (!targetWord.trim()) setTargetWord(r.label);
                        }}
                        className="w-full px-2 py-1 text-left hover:bg-[#0F5C6E]/10 flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span>
                          <span className="font-mono text-[10px] opacity-65 mr-1.5">{r.id}</span>
                          <strong className="text-[#171614] dark:text-white">{r.label}</strong>
                        </span>
                        <span className="text-[11px] text-[#6C6960] dark:text-[#8E959E] truncate">{r.gloss}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="sm:col-span-6 space-y-1">
                <label className="block text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                  Exact Form / Base Slot
                </label>
                <select
                  value={selectedSlotKey}
                  disabled={!slotOptions.length}
                  onChange={(e) => setSelectedSlotKey(e.target.value)}
                  className="w-full h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315] disabled:opacity-45"
                >
                  {slotOptions.length === 0 ? (
                    <option value="">Select a glossary entry first…</option>
                  ) : (
                    slotOptions.map((o) => (
                      <option key={o.key} value={o.key}>
                        {o.label}
                      </option>
                    ))
                  )}
                </select>

                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  <input
                    value={speaker}
                    onChange={(e) => setSpeaker(e.target.value)}
                    placeholder="Speaker (e.g. Grandma)"
                    className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
                  />
                  <input
                    value={contextLd}
                    onChange={(e) => setContextLd(e.target.value)}
                    placeholder="Context phrase (optional)"
                    className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#191D23] flex items-center justify-between gap-2 shrink-0 text-xs">
          <div className="font-mono text-[11px] text-[#6C6960] dark:text-[#8E959E]">
            {selectedEntryId
              ? `${selectedEntryId} · "${displayWord}" · ${fmtSec(startSec)}–${fmtSec(endSec)}`
              : 'Choose a Glossary word or root to save link'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || !selectedEntryId}
              onClick={() => void handleSaveLink()}
              className="h-8 px-3.5 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] disabled:opacity-45 text-white font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              {editingAttestationId ? 'Update Word Clip' : 'Save & Link to Word'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
