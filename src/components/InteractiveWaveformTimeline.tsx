import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines,
  Loader2,
  Lock,
  Maximize2,
  Pause,
  Play,
  Repeat,
  Scissors,
  Sparkles,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { TranscriptSegment, WordTiming } from '../../shared/types';
import { api } from '../lib/api';
import { decodeAudioBlobCached, extractWaveformPeaks } from '../lib/audioSlice';
import { useAudioCuts } from '../lib/audioCutContext';
import type { ResolvedWordStamp } from '../lib/wordStampSync';

export interface WaveformAudioRef {
  audioUrl?: string;
  filename?: string;
  driveFileId?: string;
}

export interface WaveformAiMatch {
  startSec: number;
  endSec: number;
  confidence?: number;
  spokenForm?: string;
}

export interface InteractiveWaveformTimelineProps {
  mode: 'segment' | 'recording' | 'cut';
  audioRef: WaveformAudioRef;
  /** Optional pre-decoded AudioBuffer from parent to avoid double-decoding */
  audioBufferOverride?: AudioBuffer | null;
  /** Notifies parent once the audio buffer is decoded */
  onAudioBufferDecoded?: (buf: AudioBuffer) => void;
  /** Visible base window for segment mode (undefined = full clip [0..duration]) */
  windowStartSec?: number;
  windowEndSec?: number;
  /** Active word stamps (editable in segment/recording mode; shown as context reference in cut mode) */
  words: ResolvedWordStamp[];
  /** Segments to show as draggable chunks in full-width recording mode */
  segments?: TranscriptSegment[];
  activeSegmentId?: string;
  onSelectSegment?: (seg: TranscriptSegment) => void;
  onSegmentRangeChange?: (segId: string, startSec: number, endSec: number) => void;
  /** Active cut IN/OUT selection (used in mode='cut') */
  cutRange?: { start: number; end: number; label?: string };
  onCutRangeChange?: (startSec: number, endSec: number) => void;
  /** AI candidate matches drawn softly behind active cut (used in mode='cut') */
  aiMatches?: WaveformAiMatch[];
  activeAiMatchIdx?: number | null;
  /** Trigger auto-zoom (with generous surrounding padding) around a [start..end] window */
  autoZoomTarget?: { start: number; end: number; nonce: number } | null;
  /** Live playback cursor in seconds (in full recording coordinates) */
  currentSec: number;
  isPlaying: boolean;
  playLabel?: string;
  onTogglePlay?: () => void;
  onPlayFull?: () => void;
  loop?: boolean;
  onToggleLoop?: () => void;
  playbackRate?: number;
  onTogglePlaybackRate?: () => void;
  onSnapCut?: () => void;
  onSeek?: (sec: number) => void;
  /** Play a single word (or jump if already playing) */
  onPlayWord?: (word: ResolvedWordStamp) => void;
  /** Called when user drags/resizes/stamps word timing on the waveform */
  onWordsChange?: (nextWords: WordTiming[]) => void;
  /** Open Word Clip Aligner modal for a word or saved cut */
  onOpenCutAligner?: (word: ResolvedWordStamp) => void;
  /** Optional AI Stamp action */
  onAiStamp?: () => void;
  aiBusy?: boolean;
  /** Optional audio attach callback when audio is missing */
  onAttachAudio?: (file: File) => void;
  /** Allow plain scroll wheel to zoom without modifier key (defaults true in cut mode) */
  directWheelZoom?: boolean;
  /** Compact height override */
  height?: number;
  title?: string;
  footerHint?: string;
}

function fmtSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00.00';
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(2)}`;
}

/**
 * Compute a comfortable padded zoom window around [start..end] inside [baseStart..baseEnd]
 * so the target word sits cleanly centered with surrounding acoustic context.
 */
export function computePaddedViewport(
  s: number,
  e: number,
  baseStart: number,
  baseEnd: number,
): { start: number; end: number } | null {
  const totalSpan = baseEnd - baseStart;
  if (!Number.isFinite(totalSpan) || totalSpan <= 0.4) return null;
  const safeS = Math.max(baseStart, Math.min(baseEnd, s));
  const safeE = Math.max(safeS + 0.05, Math.min(baseEnd, e));
  const span = Math.max(0.15, safeE - safeS);
  const pad = Math.max(0.65, Math.min(2.5, span * 1.4));
  let vs = Math.max(baseStart, safeS - pad);
  let ve = Math.min(baseEnd, safeE + pad);
  const minWindow = Math.min(totalSpan, Math.max(0.65, span + 1.0));
  if (ve - vs < minWindow) {
    const mid = (safeS + safeE) / 2;
    vs = Math.max(baseStart, mid - minWindow / 2);
    ve = Math.min(baseEnd, vs + minWindow);
    if (ve - vs < minWindow) vs = Math.max(baseStart, ve - minWindow);
  }
  if (vs <= baseStart + 0.04 && ve >= baseEnd - 0.04) return null;
  return { start: Number(vs.toFixed(3)), end: Number(ve.toFixed(3)) };
}

type DragAction =
  | {
      kind: 'word-start' | 'word-end' | 'word-move';
      wordIdx: number;
      origStart: number;
      origEnd: number;
      anchorSec: number;
      moved: boolean;
    }
  | {
      kind: 'cut-start' | 'cut-end' | 'cut-move';
      origStart: number;
      origEnd: number;
      anchorSec: number;
      moved: boolean;
    }
  | {
      kind: 'stamp-new';
      wordIdx: number;
      anchorSec: number;
      curSec: number;
    }
  | {
      kind: 'seg-start' | 'seg-end';
      segId: string;
      origStart: number;
      origEnd: number;
    }
  | {
      kind: 'scrub';
    };

export function InteractiveWaveformTimeline({
  mode,
  audioRef,
  audioBufferOverride,
  onAudioBufferDecoded,
  windowStartSec,
  windowEndSec,
  words,
  segments = [],
  activeSegmentId,
  onSelectSegment,
  onSegmentRangeChange,
  cutRange,
  onCutRangeChange,
  aiMatches = [],
  activeAiMatchIdx = null,
  autoZoomTarget = null,
  currentSec,
  isPlaying,
  playLabel,
  onTogglePlay,
  onPlayFull,
  loop = false,
  onToggleLoop,
  playbackRate,
  onTogglePlaybackRate,
  onSnapCut,
  onSeek,
  onPlayWord,
  onWordsChange,
  onOpenCutAligner,
  onAiStamp,
  aiBusy = false,
  onAttachAudio,
  directWheelZoom,
  height,
  title,
  footerHint,
}: InteractiveWaveformTimelineProps) {
  const { exactCutPlayback, setExactCutPlayback } = useAudioCuts();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [decodedBuffer, setDecodedBuffer] = useState<AudioBuffer | null>(null);
  const [loading, setLoading] = useState(false);
  const [missing, setMissing] = useState(false);
  const [canvasWidth, setCanvasWidth] = useState(640);

  const audioBuffer = audioBufferOverride ?? decodedBuffer;

  // Zoom & viewport pan state
  const [zoom, setZoom] = useState(1);
  const [panStartSec, setPanStartSec] = useState<number | null>(null);
  const pendingAutoZoomRef = useRef<{ start: number; end: number; nonce: number } | null>(null);
  const appliedAutoZoomNonceRef = useRef<number>(-1);

  // Interactive editing state
  const [selectedWordIdx, setSelectedWordIdx] = useState<number | null>(null);
  const [hoverWordIdx, setHoverWordIdx] = useState<number | null>(null);
  const [hoverCursor, setHoverCursor] = useState<'default' | 'ew-resize' | 'grab' | 'crosshair'>('default');
  const [draftWords, setDraftWords] = useState<ResolvedWordStamp[] | null>(null);
  const [draftCutRange, setDraftCutRange] = useState<{ start: number; end: number } | null>(null);
  const [draftSegRange, setDraftSegRange] = useState<{ segId: string; start: number; end: number } | null>(null);
  const [dragTooltip, setDragTooltip] = useState<{ x: number; text: string } | null>(null);
  const [stampTargetIdx, setStampTargetIdx] = useState<number | null>(null);

  const dragRef = useRef<DragAction | null>(null);
  const draftWordsRef = useRef<ResolvedWordStamp[] | null>(null);
  const draftCutRef = useRef<{ start: number; end: number } | null>(null);
  const draftSegRef = useRef<{ segId: string; start: number; end: number } | null>(null);

  const canvasHeight = height ?? (mode === 'recording' ? 148 : mode === 'cut' ? 132 : 118);
  const rulerHeight = 20;
  const segBandHeight = mode === 'recording' ? 22 : 0;
  const useDirectWheelZoom = directWheelZoom ?? mode === 'cut';

  // Load & decode AudioBuffer from IndexedDB / Drive cache (unless parent supplied audioBufferOverride)
  const audioKey = `${audioRef.filename || ''}|${audioRef.audioUrl || ''}|${audioRef.driveFileId || ''}`;
  useEffect(() => {
    if (audioBufferOverride) {
      setDecodedBuffer(audioBufferOverride);
      setLoading(false);
      setMissing(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setMissing(false);
    setDecodedBuffer(null);

    if (!audioRef.filename && !audioRef.audioUrl && !audioRef.driveFileId) {
      setLoading(false);
      setMissing(true);
      return;
    }

    void (async () => {
      try {
        const stored = await api.getAudioBlobByRef(audioRef);
        if (cancelled) return;
        if (!stored?.blob) {
          setMissing(true);
          setLoading(false);
          return;
        }
        const buf = await decodeAudioBlobCached(stored.blob, stored.filename || audioRef.filename || 'clip');
        if (cancelled) return;
        setDecodedBuffer(buf);
        onAudioBufferDecoded?.(buf);
        setLoading(false);
      } catch {
        if (!cancelled) {
          setMissing(true);
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [audioKey, audioBufferOverride]);

  // Track responsive container width
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const w = Math.max(240, Math.floor(el.clientWidth));
      setCanvasWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Compute full base bounds for this timeline
  const totalDuration = useMemo(() => {
    if (audioBuffer?.duration) return audioBuffer.duration;
    let maxEnd = 1;
    if (typeof windowEndSec === 'number' && Number.isFinite(windowEndSec)) maxEnd = Math.max(maxEnd, windowEndSec);
    if (cutRange && Number.isFinite(cutRange.end)) maxEnd = Math.max(maxEnd, cutRange.end);
    for (const w of words) if (Number.isFinite(w.end)) maxEnd = Math.max(maxEnd, w.end);
    for (const s of segments) if (Number.isFinite(s.end)) maxEnd = Math.max(maxEnd, s.end);
    return maxEnd;
  }, [audioBuffer, windowEndSec, cutRange, words, segments]);

  const baseStart = useMemo(() => {
    if (mode === 'recording' || mode === 'cut') return 0;
    if (
      typeof windowStartSec === 'number' &&
      Number.isFinite(windowStartSec) &&
      typeof windowEndSec === 'number' &&
      windowEndSec > windowStartSec + 0.05
    ) {
      return Math.max(0, windowStartSec - 0.35);
    }
    return 0;
  }, [mode, windowStartSec, windowEndSec]);

  const baseEnd = useMemo(() => {
    if (mode === 'recording' || mode === 'cut') return totalDuration;
    if (
      typeof windowStartSec === 'number' &&
      Number.isFinite(windowStartSec) &&
      typeof windowEndSec === 'number' &&
      windowEndSec > windowStartSec + 0.05
    ) {
      return Math.min(totalDuration, windowEndSec + 0.35);
    }
    return totalDuration;
  }, [mode, windowStartSec, windowEndSec, totalDuration]);

  const baseSpan = Math.max(0.2, baseEnd - baseStart);
  const maxZoom = Math.max(mode === 'recording' ? 32 : 24, Math.min(240, Math.ceil(baseSpan / 0.15)));
  const viewSpan = Math.max(0.15, baseSpan / zoom);
  const maxPanStart = Math.max(baseStart, baseEnd - viewSpan);
  const viewStart = Math.max(baseStart, Math.min(maxPanStart, panStartSec ?? baseStart));
  const viewEnd = Math.min(baseEnd, viewStart + viewSpan);
  const isZoomed = zoom > 1.03;

  const applyPaddedZoom = (s: number, e: number, bStart = baseStart, bEnd = baseEnd) => {
    const win = computePaddedViewport(s, e, bStart, bEnd);
    if (!win) {
      setZoom(1);
      setPanStartSec(bStart);
      return;
    }
    const span = Math.max(0.15, win.end - win.start);
    const full = Math.max(0.2, bEnd - bStart);
    const nextMaxZ = Math.max(24, Math.min(240, Math.ceil(full / 0.15)));
    const nextZ = Math.max(1, Math.min(nextMaxZ, Number((full / span).toFixed(3))));
    setZoom(nextZ);
    setPanStartSec(win.start);
  };

  // Auto-zoom padded around target whenever autoZoomTarget changes or once audioBuffer resolves
  useEffect(() => {
    if (!autoZoomTarget) return;
    if (appliedAutoZoomNonceRef.current !== autoZoomTarget.nonce) {
      pendingAutoZoomRef.current = autoZoomTarget;
      appliedAutoZoomNonceRef.current = autoZoomTarget.nonce;
      if (audioBuffer?.duration) {
        applyPaddedZoom(autoZoomTarget.start, autoZoomTarget.end, baseStart, baseEnd);
        pendingAutoZoomRef.current = null;
      } else if (baseEnd > baseStart + 0.5) {
        applyPaddedZoom(autoZoomTarget.start, autoZoomTarget.end, baseStart, baseEnd);
      }
    }
  }, [autoZoomTarget, audioBuffer?.duration, baseStart, baseEnd]);

  useEffect(() => {
    if (audioBuffer?.duration && pendingAutoZoomRef.current) {
      const p = pendingAutoZoomRef.current;
      pendingAutoZoomRef.current = null;
      applyPaddedZoom(p.start, p.end, baseStart, Math.max(baseStart + 0.2, audioBuffer.duration));
    }
  }, [audioBuffer?.duration, baseStart]);

  // Reset pan when base bounds or zoom return to 1x
  useEffect(() => {
    if (zoom <= 1) setPanStartSec(baseStart);
  }, [zoom, baseStart]);

  // Keep playhead in view while playing when zoomed
  useEffect(() => {
    if (!isPlaying || zoom <= 1) return;
    if (currentSec < viewStart || currentSec > viewEnd - viewSpan * 0.08) {
      if (currentSec >= baseStart && currentSec <= baseEnd) {
        setPanStartSec(Math.max(baseStart, Math.min(maxPanStart, currentSec - viewSpan * 0.15)));
      }
    }
  }, [currentSec, isPlaying, zoom, viewStart, viewEnd, viewSpan, baseStart, baseEnd, maxPanStart]);

  const zoomAround = (scaleFactor: number, anchorSec?: number) => {
    const nextZoom = Math.max(1, Math.min(maxZoom, Number((zoom * scaleFactor).toFixed(3))));
    if (nextZoom <= 1.02) {
      setZoom(1);
      setPanStartSec(baseStart);
      return;
    }
    const activeCut = draftCutRange ?? cutRange;
    const defaultAnchor =
      mode === 'cut' && activeCut
        ? (activeCut.start + activeCut.end) / 2
        : selectedWordIdx !== null && effectiveWords[selectedWordIdx]
          ? (effectiveWords[selectedWordIdx].start + effectiveWords[selectedWordIdx].end) / 2
          : viewStart + viewSpan / 2;
    const anchor = anchorSec !== undefined ? anchorSec : defaultAnchor;
    const rel = Math.max(0, Math.min(1, (anchor - viewStart) / Math.max(0.01, viewSpan)));
    const nextSpan = Math.max(0.15, baseSpan / nextZoom);
    const nextMaxPan = Math.max(baseStart, baseEnd - nextSpan);
    const nextPan = Math.max(baseStart, Math.min(nextMaxPan, anchor - rel * nextSpan));
    setZoom(nextZoom);
    setPanStartSec(nextPan);
  };

  // Smooth cursor-anchored mousewheel zoom & Shift/horizontal wheel pan
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      const wantsPan = isZoomed && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY));
      const wantsZoom = useDirectWheelZoom ? !wantsPan && e.deltaY !== 0 : e.ctrlKey || e.metaKey || e.altKey;
      if (!wantsZoom && !wantsPan) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0) return;

      if (wantsPan && !wantsZoom) {
        const deltaPx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        const deltaSec = (deltaPx / rect.width) * viewSpan * 0.85;
        setPanStartSec(Math.max(baseStart, Math.min(maxPanStart, viewStart + deltaSec)));
        return;
      }

      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const pointerSec = viewStart + ratio * viewSpan;
      const factor = e.deltaY < 0 ? 1.35 : 1 / 1.35;
      zoomAround(factor, pointerSec);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [zoom, isZoomed, maxZoom, viewStart, viewSpan, baseStart, baseEnd, baseSpan, maxPanStart, useDirectWheelZoom, cutRange, draftCutRange, selectedWordIdx]);

  const effectiveWords = draftWords ?? words;
  const effectiveCut = draftCutRange ?? cutRange;

  // Extract waveform peaks for current visible viewport
  const peaks = useMemo(() => {
    if (!audioBuffer) return null;
    const barCount = Math.max(90, Math.min(900, Math.floor(canvasWidth / 2)));
    return extractWaveformPeaks(audioBuffer, viewStart, viewEnd, barCount);
  }, [audioBuffer, viewStart, viewEnd, canvasWidth]);

  const timeToX = (sec: number) => ((sec - viewStart) / Math.max(0.001, viewEnd - viewStart)) * canvasWidth;
  const xToTime = (x: number) =>
    viewStart + (Math.max(0, Math.min(canvasWidth, x)) / Math.max(1, canvasWidth)) * (viewEnd - viewStart);

  // Draw crisp high-DPI canvas (shared across Audio tab, Transcripts, Chat, and Word Cut Studio!)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(canvasWidth * dpr);
    canvas.height = Math.floor(canvasHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isDark = document.documentElement.classList.contains('dark');
    const bg = isDark ? '#111418' : '#F8F7F2';
    const rulerBg = isDark ? '#161A20' : '#EFECE3';
    const gridColor = isDark ? 'rgba(148,163,184,0.14)' : 'rgba(15,23,42,0.09)';
    const textMuted = isDark ? '#8E959E' : '#6C6960';
    const waveBar = isDark ? '#4B5563' : '#94A3B8';
    const waveBarPlayed = isDark ? '#38BDF8' : '#0F5C6E';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    // 1. Top time ruler
    ctx.fillStyle = rulerBg;
    ctx.fillRect(0, 0, canvasWidth, rulerHeight);
    ctx.strokeStyle = gridColor;
    ctx.beginPath();
    ctx.moveTo(0, rulerHeight + 0.5);
    ctx.lineTo(canvasWidth, rulerHeight + 0.5);
    ctx.stroke();

    const span = Math.max(0.05, viewEnd - viewStart);
    const rawStep = span / Math.max(3, Math.floor(canvasWidth / 95));
    const niceSteps = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120];
    const step = niceSteps.find((s) => s >= rawStep) || 120;
    const firstTick = Math.ceil(viewStart / step) * step;

    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (let t = firstTick; t <= viewEnd + 0.001; t += step) {
      const x = Math.round(timeToX(t)) + 0.5;
      ctx.strokeStyle = gridColor;
      ctx.beginPath();
      ctx.moveTo(x, rulerHeight);
      ctx.lineTo(x, canvasHeight);
      ctx.stroke();

      ctx.fillStyle = textMuted;
      const label = step < 1 ? fmtSec(t) : `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
      if (x < canvasWidth - 36) {
        ctx.fillText(label, x + 3, rulerHeight / 2 + 0.5);
      }
    }

    // 2. Recording mode: segment chunk bands strip under ruler
    const waveTop = rulerHeight + segBandHeight;
    const waveHeight = Math.max(36, canvasHeight - waveTop);
    const waveMidY = waveTop + waveHeight / 2;

    if (mode === 'recording' && segments.length > 0) {
      ctx.fillStyle = isDark ? '#14181E' : '#F3F0E7';
      ctx.fillRect(0, rulerHeight, canvasWidth, segBandHeight);
      ctx.strokeStyle = gridColor;
      ctx.beginPath();
      ctx.moveTo(0, waveTop + 0.5);
      ctx.lineTo(canvasWidth, waveTop + 0.5);
      ctx.stroke();

      segments.forEach((seg, idx) => {
        const sStart = draftSegRange?.segId === seg.id ? draftSegRange.start : seg.start;
        const sEnd = draftSegRange?.segId === seg.id ? draftSegRange.end : seg.end;
        if (!Number.isFinite(sStart) || !Number.isFinite(sEnd) || sEnd <= sStart) return;
        if (sEnd < viewStart || sStart > viewEnd) return;
        const x0 = Math.max(0, timeToX(sStart));
        const x1 = Math.min(canvasWidth, timeToX(sEnd));
        const w = Math.max(2, x1 - x0);
        const isAct = seg.id === activeSegmentId;

        ctx.fillStyle = isAct
          ? isDark
            ? 'rgba(56,189,248,0.26)'
            : 'rgba(15,92,110,0.2)'
          : idx % 2 === 0
            ? isDark
              ? 'rgba(148,163,184,0.12)'
              : 'rgba(15,23,42,0.07)'
            : isDark
              ? 'rgba(148,163,184,0.06)'
              : 'rgba(15,23,42,0.035)';
        ctx.fillRect(x0, rulerHeight + 1, w, segBandHeight - 2);

        if (isAct) {
          ctx.strokeStyle = isDark ? '#38BDF8' : '#0F5C6E';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x0 + 0.5, rulerHeight + 1.5, Math.max(1, w - 1), segBandHeight - 3);
          ctx.lineWidth = 1;
          ctx.fillStyle = isDark ? '#38BDF8' : '#0F5C6E';
          ctx.fillRect(x0, rulerHeight + 1, 3, segBandHeight - 2);
          ctx.fillRect(Math.max(x0, x1 - 3), rulerHeight + 1, 3, segBandHeight - 2);
        }

        if (w >= 26) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(x0 + 4, rulerHeight, Math.max(0, w - 8), segBandHeight);
          ctx.clip();
          ctx.fillStyle = isAct ? (isDark ? '#E0F2FE' : '#0C4A59') : textMuted;
          ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillText(`#${idx + 1}`, x0 + 5, rulerHeight + segBandHeight / 2 + 0.5);
          ctx.restore();
        }
      });
    }

    // 3. AI candidate occurrence highlights (behind waveform & active cut in cut mode)
    if (mode === 'cut' && aiMatches.length > 0) {
      for (let i = 0; i < aiMatches.length; i++) {
        const m = aiMatches[i];
        if (m.endSec < viewStart || m.startSec > viewEnd) continue;
        const mx0 = Math.max(0, timeToX(m.startSec));
        const mx1 = Math.min(canvasWidth, timeToX(m.endSec));
        ctx.fillStyle =
          activeAiMatchIdx === i
            ? isDark
              ? 'rgba(56,189,248,0.16)'
              : 'rgba(15,92,110,0.13)'
            : isDark
              ? 'rgba(251,191,36,0.15)'
              : 'rgba(217,119,6,0.12)';
        ctx.fillRect(mx0, waveTop + 2, Math.max(3, mx1 - mx0), waveHeight - 4);
      }
    }

    // 4. Draw waveform amplitude bars
    ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.15)' : 'rgba(15,23,42,0.1)';
    ctx.beginPath();
    ctx.moveTo(0, Math.round(waveMidY) + 0.5);
    ctx.lineTo(canvasWidth, Math.round(waveMidY) + 0.5);
    ctx.stroke();

    if (peaks && peaks.length > 0) {
      const barStep = canvasWidth / peaks.length;
      const barW = Math.max(1, Math.min(2.5, barStep - 0.4));
      const maxHalf = (waveHeight - 26) / 2;
      const playX = timeToX(currentSec);

      for (let i = 0; i < peaks.length; i++) {
        const x = i * barStep;
        const h = Math.max(1.5, peaks[i] * maxHalf);
        if (mode === 'cut' && effectiveCut) {
          const barTime = viewStart + ((i + 0.5) / peaks.length) * (viewEnd - viewStart);
          const inCut = barTime >= effectiveCut.start && barTime <= effectiveCut.end;
          const passedInCut = isPlaying && inCut && barTime <= currentSec;
          if (passedInCut) {
            ctx.fillStyle = isDark ? '#7DD3FC' : '#0A4756';
            ctx.globalAlpha = 0.95;
          } else if (inCut) {
            ctx.fillStyle = waveBarPlayed;
            ctx.globalAlpha = 0.85;
          } else {
            ctx.fillStyle = waveBar;
            ctx.globalAlpha = 0.55;
          }
        } else {
          ctx.fillStyle = x <= playX && currentSec >= viewStart ? waveBarPlayed : waveBar;
          ctx.globalAlpha = x <= playX && currentSec >= viewStart ? 0.55 : 0.72;
        }
        ctx.fillRect(x, waveMidY - h, barW, h * 2);
      }
      ctx.globalAlpha = 1;
    }

    // 5. Draw word regions overlaid directly on the waveform
    //    (Editable in segment/recording mode; subtle neighbor context reference in cut mode)
    effectiveWords.forEach((w, idx) => {
      if (!Number.isFinite(w.start) || !Number.isFinite(w.end) || w.end <= w.start) return;
      if (w.end < viewStart || w.start > viewEnd) return;
      const x0 = Math.max(0, timeToX(w.start));
      const x1 = Math.min(canvasWidth, timeToX(w.end));
      const rw = Math.max(2, x1 - x0);
      const isCut = Boolean(w.lockedByCut);
      const isSel = selectedWordIdx === idx;
      const isHov = hoverWordIdx === idx;
      const isNow = currentSec >= w.start - 0.03 && currentSec <= w.end;

      if (mode === 'cut') {
        // Subtle context regions so user sees neighboring words right beside IN/OUT handles
        ctx.fillStyle = isCut
          ? isDark
            ? 'rgba(34,197,94,0.10)'
            : 'rgba(22,163,74,0.08)'
          : isDark
            ? 'rgba(148,163,184,0.06)'
            : 'rgba(15,23,42,0.035)';
        ctx.fillRect(x0, waveTop + 2, rw, waveHeight - 4);
        ctx.strokeStyle = isCut
          ? isDark
            ? 'rgba(74,222,128,0.45)'
            : 'rgba(22,163,74,0.4)'
          : isDark
            ? 'rgba(148,163,184,0.22)'
            : 'rgba(15,92,110,0.18)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x0 + 0.5, waveTop + 2.5, Math.max(1, rw - 1), waveHeight - 5);

        if (rw >= 22) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(x0 + 3, waveTop + waveHeight - 18, Math.max(0, rw - 6), 16);
          ctx.clip();
          ctx.font = '600 10.5px var(--font-lang-latin, "Charis", Georgia, serif)';
          ctx.fillStyle = isCut
            ? isDark
              ? 'rgba(134,239,172,0.85)'
              : 'rgba(21,128,61,0.85)'
            : isDark
              ? 'rgba(226,232,240,0.72)'
              : 'rgba(23,22,20,0.68)';
          ctx.fillText(isCut ? `✂ ${w.word}` : w.word, x0 + 4, waveTop + waveHeight - 10);
          ctx.restore();
        }
        return;
      }

      // Region fill (segment / recording modes)
      if (isCut) {
        ctx.fillStyle =
          isSel || isHov
            ? isDark
              ? 'rgba(34,197,94,0.28)'
              : 'rgba(22,163,74,0.22)'
            : isDark
              ? 'rgba(34,197,94,0.16)'
              : 'rgba(22,163,74,0.13)';
      } else if (isSel || isNow) {
        ctx.fillStyle = isDark ? 'rgba(56,189,248,0.24)' : 'rgba(15,92,110,0.18)';
      } else if (isHov) {
        ctx.fillStyle = isDark ? 'rgba(56,189,248,0.16)' : 'rgba(15,92,110,0.12)';
      } else {
        ctx.fillStyle =
          idx % 2 === 0
            ? isDark
              ? 'rgba(56,189,248,0.09)'
              : 'rgba(15,92,110,0.07)'
            : isDark
              ? 'rgba(148,163,184,0.08)'
              : 'rgba(15,23,42,0.045)';
      }
      ctx.fillRect(x0, waveTop + 2, rw, waveHeight - 4);

      const borderColor = isCut
        ? isDark
          ? '#4ADE80'
          : '#16A34A'
        : isSel || isHov || isNow
          ? isDark
            ? '#38BDF8'
            : '#0F5C6E'
          : isDark
            ? 'rgba(148,163,184,0.35)'
            : 'rgba(15,92,110,0.28)';

      ctx.strokeStyle = borderColor;
      ctx.lineWidth = isSel || isHov || isCut ? 1.5 : 1;
      ctx.strokeRect(x0 + 0.5, waveTop + 2.5, Math.max(1, rw - 1), waveHeight - 5);
      ctx.lineWidth = 1;

      if ((isSel || isHov) && !isCut && rw >= 8) {
        ctx.fillStyle = isDark ? '#38BDF8' : '#0F5C6E';
        ctx.fillRect(x0, waveTop + 2, 3, waveHeight - 4);
        ctx.fillRect(Math.max(x0, x1 - 3), waveTop + 2, 3, waveHeight - 4);
      }

      if (rw >= 18) {
        const labelY = waveTop + 12;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0 + 3, waveTop + 2, Math.max(0, rw - 6), 19);
        ctx.clip();
        ctx.font = '600 11px var(--font-lang-latin, "Charis", Georgia, serif)';
        ctx.fillStyle = isCut
          ? isDark
            ? '#86EFAC'
            : '#15803D'
          : isDark
            ? '#F3F4F6'
            : '#171614';
        ctx.fillText(isCut ? `✂ ${w.word}` : w.word, x0 + 5, labelY);
        ctx.restore();
      }
    });

    // 6. Active Cut IN/OUT Selection Overlay (mode === 'cut')
    if (mode === 'cut' && effectiveCut) {
      const x1 = timeToX(effectiveCut.start);
      const x2 = timeToX(effectiveCut.end);
      if (x2 >= 0 && x1 <= canvasWidth) {
        const rx1 = Math.max(0, x1);
        const rx2 = Math.min(canvasWidth, x2);
        const rw = Math.max(2, rx2 - rx1);

        ctx.fillStyle = isDark ? 'rgba(56,189,248,0.18)' : 'rgba(15,92,110,0.14)';
        ctx.fillRect(rx1, waveTop + 2, rw, waveHeight - 4);

        // Swept progress highlight inside active cut during playback
        if (isPlaying && currentSec >= effectiveCut.start && currentSec <= effectiveCut.end) {
          const px = Math.max(rx1, Math.min(rx2, timeToX(currentSec)));
          ctx.fillStyle = isDark ? 'rgba(56,189,248,0.22)' : 'rgba(15,92,110,0.18)';
          ctx.fillRect(rx1, waveTop + 2, Math.max(0, px - rx1), waveHeight - 4);
        }

        // Top & bottom subtle accent rails connecting IN and OUT
        ctx.strokeStyle = isDark ? 'rgba(56,189,248,0.55)' : 'rgba(15,92,110,0.5)';
        ctx.lineWidth = 1.25;
        ctx.strokeRect(rx1 + 0.5, waveTop + 2.5, Math.max(1, rw - 1), waveHeight - 5);
        ctx.lineWidth = 1;
      }

      const drawHandle = (x: number, label: string, color: string) => {
        if (x < -14 || x > canvasWidth + 14) return;
        const hx = Math.round(x) + 0.5;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(hx, waveTop);
        ctx.lineTo(hx, canvasHeight);
        ctx.stroke();
        ctx.lineWidth = 1;

        const capW = 26;
        const capH = 15;
        const px = Math.max(1, Math.min(canvasWidth - capW - 1, x - capW / 2));
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.roundRect(px, waveTop + 2, capW, capH, 3);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, px + capW / 2, waveTop + 2 + capH / 2 + 0.5);
        ctx.textAlign = 'left';
      };

      drawHandle(x1, 'IN', isDark ? '#38BDF8' : '#0F5C6E');
      drawHandle(x2, 'OUT', isDark ? '#F59E0B' : '#B45309');
    }

    // 7. Drag-to-stamp preview selection box
    if (dragRef.current?.kind === 'stamp-new') {
      const a = Math.min(dragRef.current.anchorSec, dragRef.current.curSec);
      const b = Math.max(dragRef.current.anchorSec, dragRef.current.curSec);
      const x0 = timeToX(a);
      const x1 = timeToX(b);
      ctx.fillStyle = isDark ? 'rgba(251,191,36,0.25)' : 'rgba(217,119,6,0.2)';
      ctx.fillRect(x0, waveTop + 2, Math.max(2, x1 - x0), waveHeight - 4);
      ctx.strokeStyle = '#D97706';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x0 + 0.5, waveTop + 2.5, Math.max(1, x1 - x0 - 1), waveHeight - 5);
      ctx.lineWidth = 1;
    }

    // 8. Unified Amber Playhead Needle + Ruler Triangle
    if (currentSec >= viewStart && currentSec <= viewEnd) {
      const px = Math.round(timeToX(currentSec)) + 0.5;
      ctx.strokeStyle = '#D97706';
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, canvasHeight);
      ctx.stroke();
      ctx.lineWidth = 1;

      ctx.fillStyle = '#D97706';
      ctx.beginPath();
      ctx.moveTo(px - 4.5, 0);
      ctx.lineTo(px + 4.5, 0);
      ctx.lineTo(px, 7);
      ctx.closePath();
      ctx.fill();
    }
  }, [
    canvasWidth,
    canvasHeight,
    peaks,
    effectiveWords,
    effectiveCut,
    aiMatches,
    activeAiMatchIdx,
    segments,
    activeSegmentId,
    draftSegRange,
    viewStart,
    viewEnd,
    currentSec,
    isPlaying,
    selectedWordIdx,
    hoverWordIdx,
    mode,
    segBandHeight,
  ]);

  // Hit-testing helper
  const hitTest = (x: number, y: number) => {
    if (mode === 'recording' && y >= rulerHeight && y <= rulerHeight + segBandHeight) {
      for (const seg of segments) {
        if (!Number.isFinite(seg.start) || !Number.isFinite(seg.end) || seg.end <= seg.start) continue;
        const x0 = timeToX(seg.start);
        const x1 = timeToX(seg.end);
        if (seg.id === activeSegmentId && onSegmentRangeChange) {
          if (Math.abs(x - x0) <= 6) return { kind: 'seg-start' as const, seg };
          if (Math.abs(x - x1) <= 6) return { kind: 'seg-end' as const, seg };
        }
        if (x >= x0 && x <= x1) return { kind: 'seg-body' as const, seg };
      }
      return { kind: 'ruler' as const };
    }

    if (y < rulerHeight) return { kind: 'ruler' as const };

    if (mode === 'cut' && effectiveCut && onCutRangeChange) {
      const x1 = timeToX(effectiveCut.start);
      const x2 = timeToX(effectiveCut.end);
      if (Math.abs(x - x1) <= 13) return { kind: 'cut-start' as const };
      if (Math.abs(x - x2) <= 13) return { kind: 'cut-end' as const };
      if (x > x1 && x < x2) return { kind: 'cut-body' as const };
      return { kind: 'empty' as const };
    }

    if (stampTargetIdx !== null) {
      return { kind: 'stamp-area' as const };
    }

    for (let i = 0; i < effectiveWords.length; i++) {
      const w = effectiveWords[i];
      if (!Number.isFinite(w.start) || !Number.isFinite(w.end) || w.end <= w.start) continue;
      const x0 = timeToX(w.start);
      const x1 = timeToX(w.end);
      if (!w.lockedByCut && onWordsChange) {
        if (Math.abs(x - x0) <= 6) return { kind: 'word-start' as const, idx: i, word: w };
        if (Math.abs(x - x1) <= 6) return { kind: 'word-end' as const, idx: i, word: w };
      }
    }
    for (let i = 0; i < effectiveWords.length; i++) {
      const w = effectiveWords[i];
      if (!Number.isFinite(w.start) || !Number.isFinite(w.end) || w.end <= w.start) continue;
      const x0 = timeToX(w.start);
      const x1 = timeToX(w.end);
      if (x >= x0 && x <= x1) return { kind: 'word-body' as const, idx: i, word: w };
    }

    return { kind: 'empty' as const };
  };

  const getLocalCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = getLocalCoords(e);
    const sec = xToTime(x);
    const hit = hitTest(x, y);

    e.currentTarget.setPointerCapture(e.pointerId);

    if (hit.kind === 'cut-start' || hit.kind === 'cut-end' || hit.kind === 'cut-body') {
      if (!effectiveCut) return;
      const next = { start: effectiveCut.start, end: effectiveCut.end };
      draftCutRef.current = next;
      setDraftCutRange(next);
      dragRef.current = {
        kind: hit.kind === 'cut-body' ? 'cut-move' : hit.kind,
        origStart: effectiveCut.start,
        origEnd: effectiveCut.end,
        anchorSec: sec,
        moved: false,
      };
      if (hit.kind !== 'cut-body') {
        setDragTooltip({
          x,
          text: `${hit.kind === 'cut-start' ? 'IN' : 'OUT'}: ${fmtSec(sec)} (${(effectiveCut.end - effectiveCut.start).toFixed(2)}s)`,
        });
      }
      return;
    }

    if (hit.kind === 'seg-start' || hit.kind === 'seg-end') {
      dragRef.current = {
        kind: hit.kind,
        segId: hit.seg.id,
        origStart: hit.seg.start,
        origEnd: hit.seg.end,
      };
      draftSegRef.current = { segId: hit.seg.id, start: hit.seg.start, end: hit.seg.end };
      setDraftSegRange(draftSegRef.current);
      setDragTooltip({ x, text: fmtSec(sec) });
      return;
    }

    if (hit.kind === 'seg-body') {
      onSelectSegment?.(hit.seg);
      onSeek?.(sec);
      return;
    }

    if (hit.kind === 'stamp-area' && stampTargetIdx !== null) {
      dragRef.current = {
        kind: 'stamp-new',
        wordIdx: stampTargetIdx,
        anchorSec: sec,
        curSec: sec,
      };
      setSelectedWordIdx(stampTargetIdx);
      setDragTooltip({ x, text: `Stamp "${effectiveWords[stampTargetIdx]?.word || ''}" · ${fmtSec(sec)}` });
      return;
    }

    if (hit.kind === 'word-start' || hit.kind === 'word-end') {
      setSelectedWordIdx(hit.idx);
      const copy = effectiveWords.map((w) => ({ ...w }));
      draftWordsRef.current = copy;
      setDraftWords(copy);
      dragRef.current = {
        kind: hit.kind,
        wordIdx: hit.idx,
        origStart: hit.word.start,
        origEnd: hit.word.end,
        anchorSec: sec,
        moved: false,
      };
      setDragTooltip({ x, text: fmtSec(sec) });
      return;
    }

    if (hit.kind === 'word-body') {
      setSelectedWordIdx(hit.idx);
      if (hit.word.lockedByCut || !onWordsChange) {
        onPlayWord?.(hit.word);
        return;
      }
      const copy = effectiveWords.map((w) => ({ ...w }));
      draftWordsRef.current = copy;
      setDraftWords(copy);
      dragRef.current = {
        kind: 'word-move',
        wordIdx: hit.idx,
        origStart: hit.word.start,
        origEnd: hit.word.end,
        anchorSec: sec,
        moved: false,
      };
      return;
    }

    // Ruler or empty wave area -> scrub playhead
    dragRef.current = { kind: 'scrub' };
    onSeek?.(Number(sec.toFixed(2)));
    setDragTooltip({ x, text: fmtSec(sec) });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = getLocalCoords(e);
    const sec = Math.max(0, Math.min(totalDuration, xToTime(x)));
    const drag = dragRef.current;

    if (!drag) {
      const hit = hitTest(x, y);
      if (hit.kind === 'stamp-area') {
        setHoverCursor('crosshair');
        setHoverWordIdx(null);
      } else if (
        hit.kind === 'cut-start' ||
        hit.kind === 'cut-end' ||
        hit.kind === 'word-start' ||
        hit.kind === 'word-end' ||
        hit.kind === 'seg-start' ||
        hit.kind === 'seg-end'
      ) {
        setHoverCursor('ew-resize');
        setHoverWordIdx(hit.kind === 'word-start' || hit.kind === 'word-end' ? hit.idx : null);
      } else if (hit.kind === 'cut-body') {
        setHoverCursor('grab');
        setHoverWordIdx(null);
      } else if (hit.kind === 'word-body') {
        setHoverCursor(hit.word.lockedByCut || !onWordsChange ? 'default' : 'grab');
        setHoverWordIdx(hit.idx);
      } else {
        setHoverCursor('default');
        setHoverWordIdx(null);
      }
      return;
    }

    if (drag.kind === 'scrub') {
      onSeek?.(Number(sec.toFixed(2)));
      setDragTooltip({ x, text: fmtSec(sec) });
      return;
    }

    if ((drag.kind === 'cut-start' || drag.kind === 'cut-end' || drag.kind === 'cut-move') && draftCutRef.current) {
      let ns = draftCutRef.current.start;
      let ne = draftCutRef.current.end;
      if (drag.kind === 'cut-start') {
        ns = Number(Math.max(0, Math.min(ne - 0.05, sec)).toFixed(2));
        if (Math.abs(ns - drag.origStart) >= 0.01) drag.moved = true;
        setDragTooltip({ x, text: `IN: ${fmtSec(ns)} (${(ne - ns).toFixed(2)}s)` });
      } else if (drag.kind === 'cut-end') {
        ne = Number(Math.min(totalDuration, Math.max(ns + 0.05, sec)).toFixed(2));
        if (Math.abs(ne - drag.origEnd) >= 0.01) drag.moved = true;
        setDragTooltip({ x, text: `OUT: ${fmtSec(ne)} (${(ne - ns).toFixed(2)}s)` });
      } else if (drag.kind === 'cut-move') {
        const delta = sec - drag.anchorSec;
        if (Math.abs(delta) >= 0.02) drag.moved = true;
        if (drag.moved) {
          const span = Math.max(0.05, drag.origEnd - drag.origStart);
          ns = Number(Math.max(0, Math.min(totalDuration - span, drag.origStart + delta)).toFixed(2));
          ne = Number((ns + span).toFixed(2));
          setDragTooltip({ x, text: `${fmtSec(ns)} – ${fmtSec(ne)}` });
        }
      }
      draftCutRef.current = { start: ns, end: ne };
      setDraftCutRange({ start: ns, end: ne });
      if (drag.moved) {
        onCutRangeChange?.(ns, ne);
      }
      return;
    }

    if (drag.kind === 'seg-start' || drag.kind === 'seg-end') {
      const nextStart =
        drag.kind === 'seg-start'
          ? Number(Math.max(0, Math.min(drag.origEnd - 0.1, sec)).toFixed(2))
          : drag.origStart;
      const nextEnd =
        drag.kind === 'seg-end'
          ? Number(Math.min(totalDuration, Math.max(drag.origStart + 0.1, sec)).toFixed(2))
          : drag.origEnd;
      draftSegRef.current = { segId: drag.segId, start: nextStart, end: nextEnd };
      setDraftSegRange(draftSegRef.current);
      setDragTooltip({ x, text: `${fmtSec(nextStart)} – ${fmtSec(nextEnd)}` });
      return;
    }

    if (drag.kind === 'stamp-new') {
      drag.curSec = sec;
      const a = Math.min(drag.anchorSec, sec);
      const b = Math.max(drag.anchorSec, sec);
      setDragTooltip({ x, text: `${fmtSec(a)} – ${fmtSec(b)} (${(b - a).toFixed(2)}s)` });
      setDraftWords((prev) => (prev ? [...prev] : effectiveWords.map((w) => ({ ...w }))));
      return;
    }

    if ((drag.kind === 'word-start' || drag.kind === 'word-end' || drag.kind === 'word-move') && draftWordsRef.current) {
      const next = draftWordsRef.current.map((w) => ({ ...w }));
      const target = next[drag.wordIdx];
      if (!target) return;

      if (drag.kind === 'word-start') {
        const clamped = Number(Math.max(0, Math.min(target.end - 0.05, sec)).toFixed(2));
        if (Math.abs(clamped - drag.origStart) >= 0.01) drag.moved = true;
        target.start = clamped;
        setDragTooltip({ x, text: `${target.word}: ${fmtSec(target.start)} – ${fmtSec(target.end)}` });
      } else if (drag.kind === 'word-end') {
        const clamped = Number(Math.min(totalDuration, Math.max(target.start + 0.05, sec)).toFixed(2));
        if (Math.abs(clamped - drag.origEnd) >= 0.01) drag.moved = true;
        target.end = clamped;
        setDragTooltip({ x, text: `${target.word}: ${fmtSec(target.start)} – ${fmtSec(target.end)}` });
      } else if (drag.kind === 'word-move') {
        const delta = sec - drag.anchorSec;
        if (Math.abs(delta) >= 0.02) drag.moved = true;
        if (drag.moved) {
          const dur = Math.max(0.05, drag.origEnd - drag.origStart);
          const ns = Number(Math.max(0, Math.min(totalDuration - dur, drag.origStart + delta)).toFixed(2));
          target.start = ns;
          target.end = Number((ns + dur).toFixed(2));
          setDragTooltip({ x, text: `${target.word}: ${fmtSec(target.start)} – ${fmtSec(target.end)}` });
        }
      }

      draftWordsRef.current = next;
      setDraftWords(next);
    }
  };

  const handlePointerUp = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragTooltip(null);
    if (!drag) return;

    if (drag.kind === 'cut-start' || drag.kind === 'cut-end' || drag.kind === 'cut-move') {
      const fin = draftCutRef.current;
      draftCutRef.current = null;
      setDraftCutRange(null);
      if (drag.moved && fin) {
        onCutRangeChange?.(fin.start, fin.end);
      } else if (!drag.moved && drag.kind === 'cut-move') {
        // Simple click inside active cut -> scrub playhead to that exact spot
        onSeek?.(Number(drag.anchorSec.toFixed(2)));
      }
      return;
    }

    if (drag.kind === 'seg-start' || drag.kind === 'seg-end') {
      const fin = draftSegRef.current;
      draftSegRef.current = null;
      setDraftSegRange(null);
      if (fin && onSegmentRangeChange) {
        onSegmentRangeChange(fin.segId, fin.start, fin.end);
      }
      return;
    }

    if (drag.kind === 'stamp-new') {
      const a = Number(Math.min(drag.anchorSec, drag.curSec).toFixed(2));
      const b = Number(Math.max(a + 0.08, Math.max(drag.anchorSec, drag.curSec)).toFixed(2));
      const next = words.map((w, i) =>
        i === drag.wordIdx ? { word: w.word, start: a, end: b } : { word: w.word, start: w.start, end: w.end },
      );
      draftWordsRef.current = null;
      setDraftWords(null);
      onWordsChange?.(next);
      const nextIdx = words.findIndex((w, i) => i > drag.wordIdx && !w.lockedByCut);
      setStampTargetIdx(nextIdx >= 0 ? nextIdx : null);
      return;
    }

    if (drag.kind === 'word-start' || drag.kind === 'word-end' || drag.kind === 'word-move') {
      const fin = draftWordsRef.current;
      draftWordsRef.current = null;
      setDraftWords(null);
      if (drag.moved && fin && onWordsChange) {
        onWordsChange(fin.map(({ word, start, end }) => ({ word, start, end })));
      } else if (!drag.moved && drag.kind === 'word-move') {
        const w = words[drag.wordIdx];
        if (w) onPlayWord?.(w);
      }
    }
  };

  const selectedWord = selectedWordIdx !== null ? effectiveWords[selectedWordIdx] : null;

  const handleFitView = () => {
    if (mode === 'cut' && effectiveCut) {
      applyPaddedZoom(effectiveCut.start, effectiveCut.end);
      return;
    }
    if (selectedWord) {
      applyPaddedZoom(selectedWord.start, selectedWord.end);
      return;
    }
    if (mode === 'recording' && activeSegmentId) {
      const seg = segments.find((s) => s.id === activeSegmentId);
      if (seg && Number.isFinite(seg.start) && Number.isFinite(seg.end) && seg.end > seg.start) {
        applyPaddedZoom(seg.start, seg.end);
        return;
      }
    }
    setZoom(1);
    setPanStartSec(baseStart);
  };

  const canFit =
    (mode === 'cut' && Boolean(effectiveCut)) ||
    Boolean(selectedWord) ||
    (mode === 'recording' && Boolean(activeSegmentId));

  const fitLabel =
    mode === 'cut' ? 'Fit Word' : selectedWord ? 'Fit Word' : mode === 'recording' ? 'Fit Seg' : 'Fit';

  return (
    <div
      className={`rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] overflow-hidden ${
        mode === 'recording' ? 'shadow-xs' : ''
      }`}
    >
      {/* Unified Control Strip across Audio Tab, Transcripts, Chat, and Word Cut Studio */}
      <div className="px-2.5 py-1.5 border-b border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#13161B] flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          {onTogglePlay && (
            <button
              type="button"
              onClick={onTogglePlay}
              disabled={missing || loading}
              className={`h-6 px-2 rounded disabled:opacity-40 text-white font-medium inline-flex items-center gap-1 cursor-pointer shrink-0 ${
                isPlaying && mode === 'cut'
                  ? 'bg-red-600 hover:bg-red-700'
                  : 'bg-[#0F5C6E] hover:bg-[#0C4A59]'
              }`}
            >
              {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
              <span>{isPlaying ? (mode === 'cut' ? 'Stop' : 'Pause') : playLabel || 'Play'}</span>
            </button>
          )}
          {onToggleLoop && (
            <button
              type="button"
              disabled={missing || loading}
              onClick={onToggleLoop}
              title="Loop cut playback"
              className={`h-6 px-1.5 rounded border inline-flex items-center justify-center cursor-pointer disabled:opacity-40 ${
                loop
                  ? 'border-[#0F5C6E] bg-[#0F5C6E]/15 text-[#0F5C6E] dark:text-[#38BDF8]'
                  : 'border-[#D8D4C8] dark:border-[#2C323B] text-[#57544C] dark:text-[#9CA3AF] hover:border-[#0F5C6E]'
              }`}
            >
              <Repeat className="w-3 h-3" />
            </button>
          )}
          {onPlayFull && (
            <button
              type="button"
              disabled={missing || loading}
              onClick={onPlayFull}
              title="Play full recording from playhead"
              className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[#171614] dark:text-[#E5E7EB] disabled:opacity-40 text-[10.5px] cursor-pointer shrink-0"
            >
              Full
            </button>
          )}
          <span className="font-mono text-[10.5px] text-[#57544C] dark:text-[#9CA3AF] tabular-nums shrink-0">
            {fmtSec(currentSec)} / {fmtSec(totalDuration)}
          </span>
          {title && (
            <span className="text-[#171614] dark:text-[#E5E7EB] font-medium truncate max-w-[200px]">
              {title}
            </span>
          )}
          {selectedWord && mode !== 'cut' && (
            <span className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1A1E24] font-mono text-[10px] tabular-nums">
              {selectedWord.lockedByCut && <Lock className="w-2.5 h-2.5 text-emerald-600 dark:text-emerald-400" />}
              <span className="font-lang font-semibold text-[#171614] dark:text-white">{selectedWord.word}</span>
              <span className="text-[#6C6960] dark:text-[#8E959E]">
                {selectedWord.start.toFixed(2)}–{selectedWord.end.toFixed(2)}s
              </span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1 shrink-0">
          {/* Drag-to-Stamp Mode Selector (segment & recording modes) */}
          {mode !== 'cut' && onWordsChange && effectiveWords.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (stampTargetIdx !== null) {
                  setStampTargetIdx(null);
                } else {
                  const firstUnlocked =
                    selectedWordIdx !== null && !effectiveWords[selectedWordIdx]?.lockedByCut
                      ? selectedWordIdx
                      : effectiveWords.findIndex((w) => !w.lockedByCut);
                  setStampTargetIdx(firstUnlocked >= 0 ? firstUnlocked : null);
                }
              }}
              title="Click and drag directly on the waveform to stamp each word in sequence"
              className={`h-6 px-2 rounded border text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                stampTargetIdx !== null
                  ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                  : 'border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[#171614] dark:text-[#E5E7EB]'
              }`}
            >
              <AudioLines className="w-3 h-3" />
              {stampTargetIdx !== null
                ? `Drag: "${effectiveWords[stampTargetIdx]?.word || ''}"`
                : 'Drag-to-Stamp'}
            </button>
          )}

          {/* Acoustic Snap (Cut Studio) */}
          {onSnapCut && (
            <button
              type="button"
              disabled={missing || loading}
              onClick={onSnapCut}
              title="Snap IN/OUT tightly to the spoken word's acoustic onset and offset"
              className="h-6 px-2 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 disabled:opacity-40 font-mono text-[10.5px] cursor-pointer whitespace-nowrap"
            >
              Snap
            </button>
          )}

          {/* Playback Speed Toggle */}
          {onTogglePlaybackRate && typeof playbackRate === 'number' && (
            <button
              type="button"
              onClick={onTogglePlaybackRate}
              title="Toggle 0.75x slow playback for fine boundary check"
              className={`h-6 px-2 rounded border font-mono text-[10px] cursor-pointer whitespace-nowrap ${
                playbackRate < 1
                  ? 'border-[#0F5C6E] bg-[#0F5C6E]/15 text-[#0F5C6E] dark:text-[#38BDF8] font-semibold'
                  : 'border-[#D8D4C8] dark:border-[#2C323B] text-[#57544C] dark:text-[#9CA3AF] hover:border-[#0F5C6E]'
              }`}
            >
              {playbackRate}x
            </button>
          )}

          {/* Global Exact vs Padded Cut Audition Quick Switch */}
          <button
            type="button"
            onClick={() => setExactCutPlayback(!exactCutPlayback)}
            title={
              exactCutPlayback
                ? 'Exact cut playback (0ms padding) — click to switch to Padded (+45/+65ms)'
                : 'Padded cut playback (+45ms/+65ms cushion) — click to switch to Exact (0ms) for manual cutting'
            }
            className={`h-6 px-2 rounded border font-mono text-[10px] cursor-pointer whitespace-nowrap ${
              exactCutPlayback
                ? 'border-amber-500/80 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-semibold'
                : 'border-[#D8D4C8] dark:border-[#2C323B] text-[#57544C] dark:text-[#9CA3AF] hover:border-[#0F5C6E]'
            }`}
          >
            {exactCutPlayback ? 'Exact 0ms' : 'Padded'}
          </button>

          {mode !== 'cut' && selectedWord && onOpenCutAligner && (
            <button
              type="button"
              onClick={() => onOpenCutAligner(selectedWord)}
              title="Open selected word in Word Clip Aligner to save/edit verified dictionary cut"
              className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[10.5px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <Scissors className="w-3 h-3" /> Cut
            </button>
          )}

          {onAiStamp && (
            <button
              type="button"
              disabled={aiBusy || missing}
              onClick={onAiStamp}
              title="Precompile audio in memory and run AI word stamping"
              className="h-6 px-2 rounded border border-[#0F5C6E]/50 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 disabled:opacity-40 text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              {aiBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
              AI Stamp
            </button>
          )}

          {/* Unified Zoom Controls */}
          <div className="inline-flex items-center rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D] overflow-hidden">
            <button
              type="button"
              onClick={() => zoomAround(1 / 1.6)}
              disabled={!isZoomed}
              title="Zoom out"
              className="h-6 w-6 inline-flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/5 disabled:opacity-35 cursor-pointer"
            >
              <ZoomOut className="w-3 h-3" />
            </button>
            <span className="px-1.5 font-mono text-[10px] text-[#6C6960] dark:text-[#8E959E] tabular-nums">
              {zoom >= 10 ? zoom.toFixed(0) : zoom.toFixed(1)}×
            </span>
            <button
              type="button"
              onClick={() => zoomAround(1.6)}
              disabled={viewSpan <= 0.16}
              title={useDirectWheelZoom ? 'Zoom in (or Scroll wheel)' : 'Zoom in (or Ctrl/Alt + Scroll wheel)'}
              className="h-6 w-6 inline-flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/5 disabled:opacity-35 cursor-pointer"
            >
              <ZoomIn className="w-3 h-3" />
            </button>
            {canFit && (
              <button
                type="button"
                onClick={handleFitView}
                title="Zoom tightly (with padding) around active word or segment"
                className="h-6 px-1.5 border-l border-[#D8D4C8] dark:border-[#2C323B] hover:bg-black/5 dark:hover:bg-white/5 inline-flex items-center gap-1 font-mono text-[10px] text-[#0F5C6E] dark:text-[#38BDF8] cursor-pointer whitespace-nowrap"
              >
                <Maximize2 className="w-2.5 h-2.5" />
                <span className="hidden sm:inline">{fitLabel}</span>
              </button>
            )}
            {isZoomed && (
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  setPanStartSec(baseStart);
                }}
                title="Reset zoom to full clip (1×)"
                className="h-6 px-1.5 border-l border-[#D8D4C8] dark:border-[#2C323B] hover:bg-black/5 dark:hover:bg-white/5 font-mono text-[10px] text-[#57544C] dark:text-[#9CA3AF] cursor-pointer"
              >
                1×
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Drag-to-Stamp Word Picker Strip (when active in segment/recording mode) */}
      {mode !== 'cut' && stampTargetIdx !== null && effectiveWords.length > 0 && (
        <div className="px-2.5 py-1 border-b border-amber-500/30 bg-amber-500/5 flex flex-wrap items-center gap-1 text-[11px]">
          <span className="font-mono text-[10px] text-amber-800 dark:text-amber-300 mr-1">
            Drag across wave for:
          </span>
          {effectiveWords.map((w, i) => (
            <button
              key={`${i}_${w.word}`}
              type="button"
              disabled={Boolean(w.lockedByCut)}
              onClick={() => setStampTargetIdx(i)}
              className={`px-1.5 py-0.5 rounded font-lang text-xs border transition-colors ${
                stampTargetIdx === i
                  ? 'border-amber-500 bg-amber-500 text-white font-semibold'
                  : w.lockedByCut
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 opacity-70 cursor-not-allowed'
                    : 'border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] cursor-pointer'
              }`}
            >
              {w.word}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setStampTargetIdx(null)}
            className="ml-auto font-mono text-[10px] text-[#6C6960] hover:text-[#171614] dark:hover:text-white cursor-pointer"
          >
            Done
          </button>
        </div>
      )}

      {/* Waveform Canvas Viewport */}
      <div ref={containerRef} className="relative w-full select-none">
        {loading ? (
          <div
            style={{ height: canvasHeight }}
            className="flex items-center justify-center gap-2 text-xs font-mono text-[#6C6960] dark:text-[#8E959E] bg-[#F8F7F2] dark:bg-[#111418]"
          >
            <Loader2 className="w-4 h-4 animate-spin text-[#0F5C6E] dark:text-[#38BDF8]" />
            Decoding audio waveform…
          </div>
        ) : missing ? (
          <div
            style={{ height: Math.min(92, canvasHeight) }}
            className="flex flex-wrap items-center justify-center gap-3 px-4 text-xs bg-[#F8F7F2] dark:bg-[#111418] text-[#6C6960] dark:text-[#8E959E]"
          >
            <span>Audio file not loaded locally for waveform view.</span>
            {onAttachAudio && (
              <label className="h-7 px-2.5 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer">
                <Upload className="w-3 h-3" /> Attach Audio
                <input
                  type="file"
                  accept="audio/*,.opus,.ogg,.oga,.mp3,.m4a,.mp4a,.wav,.webm,.aac,.flac,.wma,.amr,.3gp,.caf"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) onAttachAudio(f);
                    e.target.value = '';
                  }}
                />
              </label>
            )}
          </div>
        ) : (
          <>
            <canvas
              ref={canvasRef}
              style={{ width: canvasWidth, height: canvasHeight, cursor: hoverCursor }}
              className="block touch-none"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onPointerLeave={() => {
                if (!dragRef.current) {
                  setHoverWordIdx(null);
                  setHoverCursor('default');
                }
              }}
            />
            {dragTooltip && (
              <div
                style={{ left: Math.max(8, Math.min(canvasWidth - 165, dragTooltip.x + 10)) }}
                className="pointer-events-none absolute top-6 z-10 px-2 py-0.5 rounded bg-[#171614]/90 dark:bg-white/95 text-white dark:text-[#171614] font-mono text-[10px] tabular-nums shadow-sm whitespace-nowrap"
              >
                {dragTooltip.text}
              </div>
            )}
          </>
        )}
      </div>

      {/* Horizontal Pan Scrollbar when zoomed in */}
      {isZoomed && !missing && !loading && (
        <div className="px-2.5 py-1 border-t border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#13161B] flex items-center gap-2">
          <span className="font-mono text-[10px] text-[#6C6960] dark:text-[#8E959E] tabular-nums shrink-0">
            {fmtSec(viewStart)}
          </span>
          <input
            type="range"
            min={baseStart}
            max={Math.max(baseStart + 0.01, maxPanStart)}
            step={0.01}
            value={Math.min(viewStart, Math.max(baseStart, maxPanStart))}
            onChange={(e) => setPanStartSec(Number(e.target.value))}
            className="flex-1 h-1.5 accent-[#0F5C6E] dark:accent-[#38BDF8] cursor-pointer"
          />
          <span className="font-mono text-[10px] text-[#6C6960] dark:text-[#8E959E] tabular-nums shrink-0">
            {fmtSec(viewEnd)}
          </span>
        </div>
      )}

      {footerHint && !missing && !loading && (
        <div className="px-2.5 py-1 border-t border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#13161B] text-[10.5px] text-[#6C6960] dark:text-[#8E959E]">
          {footerHint}
        </div>
      )}
    </div>
  );
}
