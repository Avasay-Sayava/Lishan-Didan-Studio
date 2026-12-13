import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines,
  Check,
  CheckCircle2,
  Clock,
  Eraser,
  FolderOpen,
  Inbox,
  Languages,
  Link2,
  MessageSquare,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Scissors,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  BatchJobStatus,
  TranscriptRecording,
  TranscriptSegment,
  WhatsAppMessage,
  WordTiming,
} from '../../shared/types';
import type { WordClipAlignerInitial } from './WordClipAlignerModal';
import { api, resolvePlayableAudio } from '../lib/api';
import { useAudioCuts } from '../lib/audioCutContext';
import { foldClientSearch } from '../lib/conjugator';
import {
  detectChatDateOrder,
  extractAudioIsoDate,
  getSegmentAudioCandidates,
  getSegmentAudioRef,
  isAudioFilename,
  isWhatsAppChatText,
  localStore,
  parseChatIsoDate,
  parseWhatsAppMessageMeta,
} from '../lib/localStore';
import {
  buildBidiDisplayRuns,
  computeWordKaraokeState,
  getLangSpanTheme,
  getTranscriptLanguageMeta,
  isHebrewDominant,
  type DisplayTokenGroup,
} from '../lib/transcriptTokens';
import { isAbortError } from '../lib/requestTracker';
import { reconcileWordStampsWithText, resolveSegmentWordStamps } from '../lib/wordStampSync';
import { AutoResizeTextarea } from './AutoResizeTextarea';
import { InteractiveWaveformTimeline } from './InteractiveWaveformTimeline';

interface ChatViewProps {
  messages: WhatsAppMessage[];
  transcripts: TranscriptRecording[];
  stagingPendingCount: number;
  jobs: BatchJobStatus[];
  aiEnabled: boolean;
  onOpenRecording: (recordingId: string, segmentId?: string) => void;
  onOpenWordClipAligner?: (init: WordClipAlignerInitial) => void;
  onOpenStaging: () => void;
  onRefreshBootstrap: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

function cleanBasename(s?: string): string {
  if (!s) return '';
  return s.replace(/^local_audio:/i, '').split(/[\\/]/).pop()?.toLowerCase().trim() || '';
}

function waTokenOf(s?: string): string {
  const m = /((?:PTT|AUD)-\d{8}-WA\d+)/i.exec(s || '');
  return m ? m[1].toUpperCase() : '';
}

export function ChatView({
  messages,
  transcripts,
  stagingPendingCount,
  jobs,
  aiEnabled,
  onOpenRecording,
  onOpenWordClipAligner,
  onOpenStaging,
  onRefreshBootstrap,
  onNotify,
}: ChatViewProps) {
  const [selectedMonth, setSelectedMonth] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'audio' | 'untranscribed' | 'unanalyzed'>('all');
  const [senderFilter, setSenderFilter] = useState<string>('all');
  const [showHiddenAttachments, setShowHiddenAttachments] = useState(false);
  const [expandedWaveKey, setExpandedWaveKey] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(150);

  // Import state
  const [importBusy, setImportBusy] = useState(false);
  const [importProgress, setImportProgress] = useState('');
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [confirmClearChat, setConfirmClearChat] = useState(false);

  // Month inline rename / delete
  const [renamingRecId, setRenamingRecId] = useState<string | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [confirmDeleteMonth, setConfirmDeleteMonth] = useState<string | null>(null);
  const [confirmDeleteActiveMonth, setConfirmDeleteActiveMonth] = useState(false);

  // Analysis & transcription controls
  const [includeVoiceInAnalysis, setIncludeVoiceInAnalysis] = useState(true);
  const [reanalyzeAll, setReanalyzeAll] = useState(false);
  const [waProvider, setWaProvider] = useState<'gemini' | 'groq'>('gemini');
  const [transcribingKey, setTranscribingKey] = useState<string | null>(null);
  const [offlineScanning, setOfflineScanning] = useState(false);

  // Quick manual staging from a message
  const [stagingMsgId, setStagingMsgId] = useState<string | null>(null);
  const [quickWord, setQuickWord] = useState('');
  const [quickEn, setQuickEn] = useState('');
  const [quickHe, setQuickHe] = useState('');

  // Inline edit/delete for chat messages & voice-note transcripts
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editMsgDraft, setEditMsgDraft] = useState<{ sender: string; text: string }>({ sender: '', text: '' });
  const [confirmDeleteMsgId, setConfirmDeleteMsgId] = useState<string | null>(null);

  const [editingSegKey, setEditingSegKey] = useState<string | null>(null);
  const [editSegDraft, setEditSegDraft] = useState<{ ld: string; en: string; he: string }>({ ld: '', en: '', he: '' });
  const [stampingKey, setStampingKey] = useState<string | null>(null);
  const [confirmClearSegKey, setConfirmClearSegKey] = useState<string | null>(null);
  const [confirmDeleteSegKey, setConfirmDeleteSegKey] = useState<string | null>(null);

  const {
    activePlayback,
    playAttestation,
    playSlice,
    stopPlayback,
    getCutsForSegment,
    deleteAttestation,
  } = useAudioCuts();

  // Inline audio player state with 60fps karaoke clock & smart click-to-jump
  const audioRef = useRef<HTMLAudioElement>(null);
  const pendingChatSeekRef = useRef<{ sec: number; autoplay: boolean } | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [chatCurTime, setChatCurTime] = useState(0);
  const [chatDuration, setChatDuration] = useState(0);
  const [audioSet, setAudioSet] = useState<Set<string>>(new Set());
  const [pickingAudioMsgId, setPickingAudioMsgId] = useState<string | null>(null);
  const [relinkingAudio, setRelinkingAudio] = useState(false);
  const [translatingKey, setTranslatingKey] = useState<string | null>(null);
  const [selectedChatWordCut, setSelectedChatWordCut] = useState<{
    segKey: string;
    wordFold: string;
    wordLabel: string;
  } | null>(null);


  const fmtChatSec = (s: number) => {
    const n = Number.isFinite(s) && s >= 0 ? s : 0;
    const m = Math.floor(n / 60);
    const sec = Math.floor(n % 60);
    return `${m}:${String(sec).padStart(2, '0')}`;
  };

  useEffect(() => {
    if (!playingKey) return;
    let rafId = 0;
    const tick = () => {
      const a = audioRef.current;
      if (a && !a.paused) {
        setChatCurTime(a.currentTime);
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [playingKey]);

  useEffect(() => {
    void api.getAudioFilenameSet().then(setAudioSet);
  }, [transcripts, messages.length]);

  useEffect(() => {
    setVisibleLimit(150);
    setConfirmDeleteActiveMonth(false);
  }, [selectedMonth, search, filterMode, senderFilter]);

  const handleDeleteMonth = async (month: string, displayLabel?: string) => {
    try {
      const res = await api.deleteWhatsAppMonth(month);
      setConfirmDeleteMonth(null);
      setConfirmDeleteActiveMonth(false);
      if (selectedMonth === month) {
        setSelectedMonth('all');
      }
      onRefreshBootstrap();
      const parts: string[] = [];
      if (res.deletedMessages > 0) parts.push(`${res.deletedMessages} message${res.deletedMessages === 1 ? '' : 's'}`);
      if (res.deletedRecordings > 0) {
        parts.push(`${res.deletedRecordings} recording${res.deletedRecordings === 1 ? '' : 's'}`);
      }
      const label = displayLabel || (month === 'undated' ? 'Undated' : month);
      onNotify(`Deleted ${label}${parts.length ? ` (${parts.join(', ')})` : ''} · ⌘Z to undo`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to delete month', 'error');
    }
  };

  // All WhatsApp monthly/legacy recordings
  const waRecordings = useMemo(
    () =>
      transcripts
        .filter((t) => t.source === 'whatsapp' || Boolean(t.month) || /^(?:wa_|ptt-|aud-)/i.test(t.id))
        .sort((a, b) => (b.month || b.title).localeCompare(a.month || a.title)),
    [transcripts],
  );

  const legacySingleWaCount = useMemo(
    () =>
      waRecordings.filter(
        (t) => !t.month && /(?:PTT|AUD)-\d{8}-WA\d+/i.test(`${t.id} ${t.local_filename || ''} ${t.title || ''}`),
      ).length,
    [waRecordings],
  );

  // Fast lookup map from filename / WA token -> { rec, seg }
  const segmentIndex = useMemo(() => {
    const byId = new Map<string, { rec: TranscriptRecording; seg: TranscriptSegment }>();
    const byFile = new Map<string, { rec: TranscriptRecording; seg: TranscriptSegment }>();
    const byWa = new Map<string, { rec: TranscriptRecording; seg: TranscriptSegment }>();

    for (const rec of transcripts) {
      for (const seg of rec.segments || []) {
        const entry = { rec, seg };
        byId.set(`${rec.id}::${seg.id}`, entry);
        for (const cand of getSegmentAudioCandidates(seg)) {
          const b = cleanBasename(cand);
          if (b && !byFile.has(b)) byFile.set(b, entry);
          const tok = waTokenOf(cand);
          if (tok && !byWa.has(tok)) byWa.set(tok, entry);
        }
      }
      if ((rec.segments || []).length === 0 && (rec.local_filename || rec.audio_url)) {
        const synth: TranscriptSegment = {
          id: rec.id,
          start: 0,
          end: 0,
          sender: rec.speaker,
          audio_file: rec.local_filename,
          local_filename: rec.local_filename,
          audio_url: rec.audio_url,
          driveFileId: rec.driveFileId,
          ld: '',
          notes: rec.notes,
        };
        const entry = { rec, seg: synth };
        const b = cleanBasename(rec.local_filename || rec.audio_url);
        if (b && !byFile.has(b)) byFile.set(b, entry);
        const tok = waTokenOf(rec.local_filename || rec.id);
        if (tok && !byWa.has(tok)) byWa.set(tok, entry);
      }
    }
    return { byId, byFile, byWa };
  }, [transcripts]);

  const resolveLinkedAudio = (msg: WhatsAppMessage): { rec: TranscriptRecording; seg: TranscriptSegment } | null => {
    if (msg.recordingId && msg.segmentId) {
      const hit = segmentIndex.byId.get(`${msg.recordingId}::${msg.segmentId}`);
      if (hit) return hit;
    }
    if (msg.audioFilename) {
      const b = cleanBasename(msg.audioFilename);
      if (b && segmentIndex.byFile.has(b)) return segmentIndex.byFile.get(b)!;
      const tok = waTokenOf(msg.audioFilename);
      if (tok && segmentIndex.byWa.has(tok)) return segmentIndex.byWa.get(tok)!;
    }
    return null;
  };

  // Track which recording segments are already shown inline inside chat messages
  const linkedSegmentKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const m of messages) {
      const hit = resolveLinkedAudio(m);
      if (hit) keys.add(`${hit.rec.id}::${hit.seg.id}`);
    }
    return keys;
  }, [messages, segmentIndex]);

  // Consistent MDY vs DMY date order & same-day clip catalog for swapping/picking audio on `<Media omitted>`
  const chatDateOrder = useMemo(() => {
    const audioHints: string[] = [];
    for (const rec of waRecordings) {
      for (const seg of rec.segments || []) {
        const ref = getSegmentAudioRef(seg, rec);
        if (ref.filename) audioHints.push(ref.filename);
      }
    }
    return detectChatDateOrder(
      messages.map((m) => m.date),
      audioHints,
    );
  }, [messages, waRecordings]);

  const clipsByIsoDay = useMemo(() => {
    const map = new Map<string, Array<{ rec: TranscriptRecording; seg: TranscriptSegment; filename: string }>>();
    for (const rec of waRecordings) {
      for (const seg of rec.segments || []) {
        const ref = getSegmentAudioRef(seg, rec);
        if (!ref.filename) continue;
        const iso = extractAudioIsoDate(ref.filename)?.isoDate || parseChatIsoDate(seg.date, chatDateOrder)?.isoDate;
        if (!iso) continue;
        const arr = map.get(iso) || [];
        arr.push({ rec, seg, filename: ref.filename });
        map.set(iso, arr);
      }
    }
    return map;
  }, [waRecordings, chatDateOrder]);

  const unlinkedOmittedCount = useMemo(
    () =>
      messages.filter((m) => !m.audioFilename && !resolveLinkedAudio(m) && parseWhatsAppMessageMeta(m.text).isMediaOmitted)
        .length,
    [messages, segmentIndex],
  );

  // Build unified Month list from BOTH chat messages AND WhatsApp recordings
  const monthRows = useMemo(() => {
    const map = new Map<
      string,
      {
        month: string;
        msgCount: number;
        analyzedCount: number;
        audioMsgCount: number;
        rec?: TranscriptRecording;
        clipTotal: number;
        clipTranscribed: number;
      }
    >();

    const ensure = (mo: string) => {
      const k = mo || 'undated';
      let r = map.get(k);
      if (!r) {
        r = { month: k, msgCount: 0, analyzedCount: 0, audioMsgCount: 0, clipTotal: 0, clipTranscribed: 0 };
        map.set(k, r);
      }
      return r;
    };

    for (const m of messages) {
      const r = ensure(m.month || 'undated');
      r.msgCount++;
      if (m.analyzed) r.analyzedCount++;
      if (m.audioFilename) r.audioMsgCount++;
    }

    for (const rec of waRecordings) {
      const mo = rec.month || 'undated';
      const r = ensure(mo);
      if (!r.rec) r.rec = rec;
      const segs = rec.segments || [];
      r.clipTotal += segs.length > 0 ? segs.length : 1;
      r.clipTranscribed += segs.filter((s) => Boolean(s.ld?.trim())).length;
    }

    return [...map.values()].sort((a, b) => {
      if (a.month === 'undated') return 1;
      if (b.month === 'undated') return -1;
      return b.month.localeCompare(a.month);
    });
  }, [messages, waRecordings]);

  const senders = useMemo(() => {
    const set = new Set<string>();
    for (const m of messages) {
      if (m.sender) set.add(m.sender);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [messages]);

  const { filteredMessages, hiddenAttachmentCount } = useMemo(() => {
    const q = search.trim().toLowerCase();
    let hiddenCount = 0;
    const list = messages.filter((m) => {
      if (selectedMonth !== 'all' && (m.month || 'undated') !== selectedMonth) return false;
      if (senderFilter !== 'all' && m.sender !== senderFilter) return false;
      const linked = resolveLinkedAudio(m);
      const meta = parseWhatsAppMessageMeta(m.text, Boolean(m.audioFilename || linked));
      // Hide sticker & non-audio attachment-only messages by default
      if (meta.isNonAudioAttachment && !meta.displayText && !m.audioFilename && !linked) {
        hiddenCount += 1;
        if (!showHiddenAttachments) return false;
      }
      if (filterMode === 'audio' && !m.audioFilename && !linked && !meta.isMediaOmitted) return false;
      if (filterMode === 'untranscribed') {
        if (!m.audioFilename && !linked) return false;
        if (linked?.seg.ld?.trim()) return false;
      }
      if (filterMode === 'unanalyzed' && m.analyzed) return false;
      if (q) {
        const hay = [
          m.sender,
          m.date,
          m.text,
          m.audioFilename || '',
          linked?.seg.ld || '',
          linked?.seg.en || '',
          linked?.seg.he || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return { filteredMessages: list, hiddenAttachmentCount: hiddenCount };
  }, [messages, selectedMonth, senderFilter, filterMode, search, segmentIndex, showHiddenAttachments]);

  // Unlinked/orphan voice notes for the selected month (e.g. voice notes imported without .txt or not referenced in .txt)
  const unlinkedVoiceNotes = useMemo(() => {
    const q = search.trim().toLowerCase();
    const out: Array<{ rec: TranscriptRecording; seg: TranscriptSegment }> = [];
    for (const rec of waRecordings) {
      const mo = rec.month || 'undated';
      if (selectedMonth !== 'all' && mo !== selectedMonth) continue;
      for (const seg of rec.segments || []) {
        if (linkedSegmentKeys.has(`${rec.id}::${seg.id}`)) continue;
        if (filterMode === 'untranscribed' && seg.ld?.trim()) continue;
        if (senderFilter !== 'all' && seg.sender !== senderFilter) continue;
        if (q) {
          const hay = `${seg.audio_file || ''} ${seg.sender || ''} ${seg.ld || ''} ${seg.en || ''} ${seg.he || ''} ${seg.notes || ''}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        out.push({ rec, seg });
      }
    }
    return out;
  }, [waRecordings, selectedMonth, linkedSegmentKeys, filterMode, senderFilter, search]);

  // Stats for current scope
  const scopeStats = useMemo(() => {
    const inScope =
      selectedMonth === 'all' ? messages : messages.filter((m) => (m.month || 'undated') === selectedMonth);
    const analyzed = inScope.filter((m) => m.analyzed).length;
    const unanalyzed = inScope.length - analyzed;

    const recsInScope =
      selectedMonth === 'all'
        ? waRecordings
        : waRecordings.filter((r) => (r.month || 'undated') === selectedMonth);
    let totalClips = 0;
    let untranscribedClips = 0;
    const untranscribedRecIds: string[] = [];
    for (const r of recsInScope) {
      const segs = r.segments || [];
      if (segs.length === 0) {
        totalClips += 1;
        untranscribedClips += 1;
        untranscribedRecIds.push(r.id);
      } else {
        totalClips += segs.length;
        const u = segs.filter((s) => !s.ld?.trim()).length;
        untranscribedClips += u;
        if (u > 0) untranscribedRecIds.push(r.id);
      }
    }
    return {
      totalMsgs: inScope.length,
      analyzed,
      unanalyzed,
      totalClips,
      untranscribedClips,
      untranscribedRecIds,
    };
  }, [messages, waRecordings, selectedMonth]);

  const activeJobs = jobs.filter(
    (j) =>
      (j.kind === 'analyze_chat' || j.kind === 'transcribe_whatsapp') &&
      (j.status === 'running' || j.status === 'paused'),
  );

  const handleImportFiles = async (fileList: FileList) => {
    setImportBusy(true);
    setImportProgress('Reading files…');
    try {
      const files = Array.from(fileList);
      const audios: File[] = [];
      const textParts: string[] = [];

      for (const f of files) {
        const lower = f.name.toLowerCase();
        if (isAudioFilename(f.name)) {
          audios.push(f);
        } else if (lower.endsWith('.txt') && lower !== 'tree.txt') {
          const txt = await f.text();
          if (isWhatsAppChatText(txt) || /whatsapp|_chat|chat/i.test(f.name)) {
            textParts.push(txt);
          }
        }
      }

      if (!textParts.length && !audios.length) {
        onNotify('No WhatsApp .txt chat or audio files found in selection.', 'error');
        return;
      }

      const res = await api.importWhatsAppFolder({
        text: textParts.join('\n') || undefined,
        audioFiles: audios,
        minYear: 2000,
        saveToStaging: true,
        importVoiceNotes: true,
        onProgress: (done, total) => setImportProgress(`Saving audio ${done}/${total}…`),
      });

      const parts: string[] = [];
      if (res.chatMessagesImported) parts.push(`${res.chatMessagesImported} chat msgs`);
      else if (res.totalMessages) parts.push(`${res.totalMessages} msgs verified`);
      if (res.voiceNotesImported) parts.push(`${res.voiceNotesImported} voice notes`);
      if (res.voiceNotesLinkedToChat) parts.push(`${res.voiceNotesLinkedToChat} linked to chat`);
      if (res.candidatesAdded) parts.push(`${res.candidatesAdded} quick-staged`);
      onRefreshBootstrap();
      onNotify(parts.length ? `Imported: ${parts.join(' · ')}` : 'WhatsApp import complete');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'WhatsApp import failed', 'error');
    } finally {
      setImportBusy(false);
      setImportProgress('');
    }
  };

  const handleImportPasted = async () => {
    if (!pasteText.trim()) return;
    setImportBusy(true);
    try {
      const res = await api.importWhatsAppFolder({
        text: pasteText,
        minYear: 2000,
        saveToStaging: true,
        importVoiceNotes: false,
      });
      setPasteText('');
      setShowPasteBox(false);
      onRefreshBootstrap();
      onNotify(
        `Imported ${res.chatMessagesImported} chat msg(s)${
          res.candidatesAdded ? ` · ${res.candidatesAdded} quick-staged` : ''
        }`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Paste import failed', 'error');
    } finally {
      setImportBusy(false);
    }
  };

  const handleTogglePlay = async (
    key: string,
    ref: { audioUrl?: string; filename?: string; driveFileId?: string },
  ) => {
    const el = audioRef.current;
    if (!el) return;
    if (playingKey === key && !el.paused) {
      el.pause();
      setPlayingKey(null);
      return;
    }
    if (loadedKey === key && el.src) {
      try {
        await el.play();
        setPlayingKey(key);
        return;
      } catch {
        // fall through to reload
      }
    }
    const src = await resolvePlayableAudio(ref);
    if (!src) {
      onNotify(`Audio file "${ref.filename || key}" not loaded locally — click Attach Audio or Import Folder.`, 'error');
      return;
    }
    try {
      pendingChatSeekRef.current = null;
      el.src = src;
      setLoadedKey(key);
      setChatCurTime(0);
      setChatDuration(0);
      await el.play();
      setPlayingKey(key);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Playback failed', 'error');
    }
  };

  // Smart word jump inside Chat voice note: NEVER auto-plays if paused; jumps & continues if already playing!
  const handleChatWordJump = async (
    key: string,
    ref: { audioUrl?: string; filename?: string; driveFileId?: string },
    targetSec: number,
  ) => {
    const el = audioRef.current;
    if (!el) return;
    const safeSec = Math.max(0, Number.isFinite(targetSec) ? targetSec : 0);
    const wasPlaying = playingKey === key && !el.paused && !el.ended;
    if (loadedKey === key && el.src) {
      el.currentTime = safeSec;
      setChatCurTime(safeSec);
      if (wasPlaying) {
        void el.play().catch(() => {});
      }
      return;
    }
    const src = await resolvePlayableAudio(ref);
    if (!src) return;
    pendingChatSeekRef.current = { sec: safeSec, autoplay: wasPlaying };
    el.src = src;
    setLoadedKey(key);
    setChatCurTime(safeSec);
    if (!wasPlaying) setPlayingKey(null);
  };

  // Context-aware word playback inside Chat voice notes:
  // - If this voice note is ALREADY playing -> jump to word start and KEEP playing.
  // - If paused/stopped -> play ONLY that word (respecting global Exact vs Padded) and STOP at word end.
  const handleChatPlayWordSmart = async (
    key: string,
    rec: TranscriptRecording,
    seg: TranscriptSegment,
    ref: { audioUrl?: string; filename?: string; driveFileId?: string },
    startSec: number,
    endSec: number,
    wordLabel: string,
  ) => {
    const el = audioRef.current;
    const safeStart = Math.max(0, Number.isFinite(startSec) ? startSec : 0);
    const safeEnd = Number.isFinite(endSec) ? endSec : safeStart;
    const isPlayingThisClip = Boolean(playingKey === key && el && !el.paused && !el.ended);

    if (isPlayingThisClip && el) {
      el.currentTime = safeStart;
      setChatCurTime(safeStart);
      void el.play().catch(() => {});
      return;
    }

    if (safeEnd > safeStart + 0.02) {
      void handleChatWordJump(key, ref, safeStart);
      playSlice({
        label: wordLabel || seg.id,
        recordingId: rec.id,
        segmentId: seg.id,
        audioFilename: ref.filename,
        audioUrl: ref.audioUrl,
        driveFileId: ref.driveFileId,
        speaker: seg.sender || rec.speaker || 'Grandma',
        startSec: safeStart,
        endSec: safeEnd,
        contextLd: seg.ld,
        contextHe: seg.he,
        contextEn: seg.en,
      });
      return;
    }

    await handleChatWordJump(key, ref, safeStart);
  };

  const handleSaveChatWaveformWords = async (
    rec: TranscriptRecording,
    seg: TranscriptSegment,
    nextWords: WordTiming[],
  ) => {
    try {
      const ref = getSegmentAudioRef(seg, rec);
      const segCuts = getCutsForSegment(rec.id, seg.id, ref.filename);
      const resolved = resolveSegmentWordStamps({ ...seg, words: nextWords }, segCuts);
      const cleanWords: WordTiming[] = resolved.map((w) => ({
        word: w.word,
        start: w.start,
        end: w.end,
      }));
      await api.saveTranscript({
        ...rec,
        segments: rec.segments.map((s) =>
          s.id === seg.id ? { ...s, words: cleanWords.length ? cleanWords : undefined } : s,
        ),
      });
      onRefreshBootstrap();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not save waveform stamps', 'error');
    }
  };

  const handleTranscribeOne = async (recId: string, segId: string) => {
    const key = `${recId}::${segId}`;
    setTranscribingKey(key);
    try {
      const res = await api.transcribeSingleWhatsAppSegment(recId, segId, waProvider);
      onRefreshBootstrap();
      onNotify(`Transcribed (${res.result.provider}): ${res.result.ld.slice(0, 50) || 'done'}`);
    } catch (err) {
      if (isAbortError(err)) {
        onNotify('Transcription cancelled');
      } else {
        onNotify(err instanceof Error ? err.message : 'Transcription failed', 'error');
      }
    } finally {
      setTranscribingKey(null);
    }
  };

  const handleAiStampVoiceNote = async (rec: TranscriptRecording, seg: TranscriptSegment) => {
    if (!seg.ld?.trim()) {
      onNotify('Add or transcribe voice-note text before timestamping.', 'error');
      return;
    }
    const key = `${rec.id}::${seg.id}`;
    setStampingKey(key);
    try {
      const ref = getSegmentAudioRef(seg, rec);
      const stored = await api.getAudioBlobByRef(ref);
      if (!stored) throw new Error(`Audio missing for ${ref.filename || seg.id}`);
      const segCuts = getCutsForSegment(rec.id, seg.id, ref.filename || stored.filename);
      const anchors = segCuts
        .filter((c) => c.target?.surface?.trim() && c.endSec > c.startSec + 0.02)
        .map((c) => ({
          word: c.target.surface.trim(),
          start: c.startSec,
          end: c.endSec,
        }));
      const res = await api.aiTimestampTranscript({
        file: stored.blob,
        filename: stored.filename,
        segments: [{ id: seg.id, ld: seg.ld, anchors }],
        provider: waProvider,
      });
      const aligned = res.segments[0];
      if (!aligned) throw new Error('AI returned no timestamps');
      const resolved = resolveSegmentWordStamps(
        { ...seg, start: aligned.start, end: aligned.end, words: aligned.words },
        segCuts,
      );
      const finalWords: WordTiming[] = resolved.map((w) => ({
        word: w.word,
        start: w.start,
        end: w.end,
      }));
      await api.saveTranscript({
        ...rec,
        segments: rec.segments.map((s) =>
          s.id === seg.id ? { ...s, start: aligned.start, end: aligned.end, words: finalWords } : s,
        ),
      });
      onRefreshBootstrap();
      onNotify(
        `Stamped ${finalWords.length} word(s) on ${stored.filename}${
          anchors.length > 0 ? ` using ${anchors.length} cut anchor${anchors.length === 1 ? '' : 's'}` : ''
        }`,
      );
    } catch (err) {
      if (isAbortError(err)) {
        onNotify('AI timestamping cancelled');
      } else {
        onNotify(err instanceof Error ? err.message : 'AI timestamping failed', 'error');
      }
    } finally {
      setStampingKey(null);
    }
  };

  const handleSaveSegTranscriptEdit = async (rec: TranscriptRecording, seg: TranscriptSegment) => {
    try {
      const nextLd = editSegDraft.ld.trim();
      const ref = getSegmentAudioRef(seg, rec);
      const segCuts = getCutsForSegment(rec.id, seg.id, ref.filename);
      const hadStampsOrCuts = Boolean((seg.words && seg.words.length > 0) || segCuts.length > 0);
      let nextWords: WordTiming[] | undefined = seg.words;
      if (!nextLd) {
        nextWords = undefined;
      } else if (hadStampsOrCuts) {
        const resolved = reconcileWordStampsWithText(nextLd, seg.words, {
          segStart: seg.start,
          segEnd: seg.end,
          savedCuts: segCuts,
        });
        nextWords = resolved.length
          ? resolved.map((w) => ({ word: w.word, start: w.start, end: w.end }))
          : undefined;
      }
      await api.saveTranscript({
        ...rec,
        segments: rec.segments.map((s) =>
          s.id === seg.id
            ? { ...s, ld: nextLd, en: editSegDraft.en.trim(), he: editSegDraft.he.trim(), words: nextWords }
            : s,
        ),
      });
      setEditingSegKey(null);
      onRefreshBootstrap();
      onNotify(`Updated voice-note transcript (${seg.id})`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not save transcript', 'error');
    }
  };

  const handleTranslateChatSeg = async (rec: TranscriptRecording, seg: TranscriptSegment) => {
    if (!seg.ld?.trim()) return;
    const key = `${rec.id}::${seg.id}`;
    setTranslatingKey(key);
    try {
      const res = await api.aiTranslateSegment({ ld: seg.ld, en: seg.en, he: seg.he });
      await api.saveTranscript({
        ...rec,
        segments: rec.segments.map((s) =>
          s.id === seg.id
            ? { ...s, en: res.data.en || s.en || '', he: res.data.he || s.he || '' }
            : s,
        ),
      });
      onRefreshBootstrap();
      onNotify(`Generated translation via ${res.provider}/${res.model}`);
    } catch (err) {
      if (isAbortError(err)) {
        onNotify('Translation cancelled');
      } else {
        onNotify(err instanceof Error ? err.message : 'Translation failed', 'error');
      }
    } finally {
      setTranslatingKey(null);
    }
  };

  const handleDeleteChatTranslation = async (
    rec: TranscriptRecording,
    seg: TranscriptSegment,
    lang: 'en' | 'he',
  ) => {
    try {
      await api.saveTranscript({
        ...rec,
        segments: rec.segments.map((s) => (s.id === seg.id ? { ...s, [lang]: '' } : s)),
      });
      onRefreshBootstrap();
      onNotify(`Deleted ${lang === 'he' ? 'Hebrew' : 'English'} translation`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete translation', 'error');
    }
  };

  const handleClearSegTranscript = async (rec: TranscriptRecording, seg: TranscriptSegment) => {
    try {
      await api.saveTranscript({
        ...rec,
        segments: rec.segments.map((s) =>
          s.id === seg.id ? { ...s, ld: '', en: '', he: '', words: undefined } : s,
        ),
      });
      setConfirmClearSegKey(null);
      onRefreshBootstrap();
      onNotify(`Cleared transcript & timestamps on ${seg.audio_file || seg.id}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not clear transcript', 'error');
    }
  };

  const handleDeleteSegFromRec = async (rec: TranscriptRecording, seg: TranscriptSegment) => {
    try {
      await api.saveTranscript({
        ...rec,
        segments: rec.segments.filter((s) => s.id !== seg.id),
      });
      setConfirmDeleteSegKey(null);
      onRefreshBootstrap();
      onNotify(`Deleted voice note ${seg.audio_file || seg.id} (⌘Z to undo)`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete voice note', 'error');
    }
  };

  const handleSaveMsgEdit = async (msgId: string) => {
    try {
      await api.updateWhatsAppMessage(msgId, editMsgDraft);
      setEditingMsgId(null);
      onRefreshBootstrap();
      onNotify('Updated chat message');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update message', 'error');
    }
  };

  const handleDeleteMsg = async (msgId: string) => {
    try {
      await api.deleteWhatsAppMessage(msgId);
      setConfirmDeleteMsgId(null);
      onRefreshBootstrap();
      onNotify('Deleted chat message (⌘Z to undo)');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete message', 'error');
    }
  };

  const handleAttachAudioToMsg = async (msg: WhatsAppMessage, file: File) => {
    try {
      const linked = resolveLinkedAudio(msg);
      if (linked) {
        await api.linkAudioFileToSegment(linked.rec.id, linked.seg.id, file);
      } else {
        await api.importAudioFiles([file], { createUnmatched: true, source: 'whatsapp', speaker: msg.sender });
        await api.linkAudioToWhatsAppMessage(msg.id, file.name);
      }
      onRefreshBootstrap();
      onNotify(`Attached "${file.name}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not attach audio', 'error');
    }
  };

  const handleRelinkAudio = async () => {
    setRelinkingAudio(true);
    try {
      const res = await api.relinkWhatsAppAudio();
      onRefreshBootstrap();
      onNotify(
        res.linkedChanges > 0
          ? `Auto-linked ${res.linkedChanges} audio/date match(es) in chat`
          : 'All matching chat voice notes are already linked',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Auto-link failed', 'error');
    } finally {
      setRelinkingAudio(false);
    }
  };

  const handleQuickStageSave = async (msg: WhatsAppMessage, linked?: { rec: TranscriptRecording; seg: TranscriptSegment } | null) => {
    if (!quickWord.trim()) return;
    try {
      const ctx = [
        `${msg.sender}: ${msg.text.slice(0, 180)}`,
        linked?.seg.ld ? `Voice LD: ${linked.seg.ld}` : '',
      ].filter(Boolean);
      await api.saveStaging({
        word: quickWord.trim(),
        entryType: quickWord.includes('-') && quickWord.split('-').length >= 3 ? 'root' : 'word',
        meaning_en: quickEn.trim() || undefined,
        meaning_he: quickHe.trim() || undefined,
        source: 'whatsapp',
        sourceMeta: `${msg.date} · ${msg.sender}`,
        context: ctx,
        status: 'pending',
      });
      setStagingMsgId(null);
      setQuickWord('');
      setQuickEn('');
      setQuickHe('');
      onRefreshBootstrap();
      onNotify(`Staged "${quickWord.trim()}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not stage candidate', 'error');
    }
  };

  const handleStartFullAnalysis = async () => {
    try {
      const onlyUnanalyzed = !reanalyzeAll && scopeStats.unanalyzed > 0;
      const job = await api.startAnalyzeChatJob({
        month: selectedMonth,
        onlyUnanalyzed,
        includeVoiceTranscripts: includeVoiceInAnalysis,
      });
      onRefreshBootstrap();
      if (job.total === 0) {
        onNotify('No messages to analyze in current filter.');
      } else {
        onNotify(`Started full AI chat analysis (${job.total} chunk${job.total === 1 ? '' : 's'}) → Staging`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not start analysis', 'error');
    }
  };

  const handleOfflineScan = async () => {
    setOfflineScanning(true);
    try {
      const res = await api.runOfflineChatScan({ month: selectedMonth });
      onRefreshBootstrap();
      onNotify(
        `Offline scan: +${res.candidates.length} staged from ${res.filteredMessages} msgs (${res.skippedExisting} already known)`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Offline scan failed', 'error');
    } finally {
      setOfflineScanning(false);
    }
  };

  const shownMessages = filteredMessages.slice(0, visibleLimit);

  return (
    <div className="flex-1 min-h-0 flex flex-col md:flex-row bg-[#F6F5F0] dark:bg-[#111315] overflow-hidden">
      <audio
        ref={audioRef}
        className="hidden"
        onLoadedMetadata={() => {
          const pending = pendingChatSeekRef.current;
          const el = audioRef.current;
          if (el && Number.isFinite(el.duration) && el.duration > 0) {
            setChatDuration(el.duration);
          }
          if (pending && el) {
            pendingChatSeekRef.current = null;
            el.currentTime = pending.sec;
            setChatCurTime(pending.sec);
            if (pending.autoplay) {
              void el.play().catch(() => {});
            }
          }
        }}
        onDurationChange={() => {
          const el = audioRef.current;
          if (el && Number.isFinite(el.duration) && el.duration > 0) {
            setChatDuration(el.duration);
          }
        }}
        onTimeUpdate={() => {
          if (audioRef.current) setChatCurTime(audioRef.current.currentTime);
        }}
        onEnded={() => setPlayingKey(null)}
        onPause={() => setPlayingKey(null)}
      />

      {/* Left Compact Sidebar: Import + Months */}
      <aside className="w-full md:w-64 border-b md:border-b-0 md:border-r border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] flex flex-col shrink-0 max-h-56 md:max-h-none overflow-hidden">
        <div className="p-2.5 border-b border-[#E4E1D8] dark:border-[#252A30] space-y-2 shrink-0">
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-[#171614] dark:text-white">
              <MessageSquare className="w-3.5 h-3.5 text-[#0F5C6E] dark:text-[#38BDF8]" />
              <span>WhatsApp Chat</span>
            </div>
            <span className="font-mono text-[10.5px] text-[#6C6960] dark:text-[#8E959E] tabular-nums">
              {messages.length}m · {scopeStats.totalClips}rec
            </span>
          </div>

          <div className="flex flex-wrap gap-1 text-[11px]">
            <label className="flex-1 h-7 px-2 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white font-medium inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap">
              <FolderOpen className="w-3 h-3" />
              {importBusy ? importProgress || 'Importing…' : 'Folder'}
              <input
                type="file"
                multiple
                {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) void handleImportFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
            <label className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap">
              <Upload className="w-3 h-3" /> Files
              <input
                type="file"
                multiple
                accept=".txt,.opus,.ogg,.mp3,.m4a,.wav,.webm,.aac,.flac,.wma,audio/*"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) void handleImportFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
            <button
              type="button"
              onClick={() => setShowPasteBox((v) => !v)}
              className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] cursor-pointer"
            >
              Paste
            </button>
          </div>

          {showPasteBox && (
            <div className="space-y-1">
              <textarea
                rows={3}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder="Paste WhatsApp .txt lines…"
                className="w-full p-1.5 font-mono text-[11px] rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
              />
              <div className="flex justify-end gap-1">
                <button
                  type="button"
                  onClick={() => setShowPasteBox(false)}
                  className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!pasteText.trim() || importBusy}
                  onClick={() => void handleImportPasted()}
                  className="h-6 px-2 rounded bg-[#0F5C6E] text-white text-[11px] font-medium disabled:opacity-45 cursor-pointer"
                >
                  Import Text
                </button>
              </div>
            </div>
          )}

          {legacySingleWaCount > 0 && (
            <button
              type="button"
              onClick={async () => {
                const res = await api.groupSingleWhatsAppRecordingsByMonth();
                onRefreshBootstrap();
                onNotify(`Grouped ${res.mergedCount} voice notes into ${res.monthCount} monthly transcript(s)`);
              }}
              className="w-full h-6 px-2 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-[10.5px] font-medium cursor-pointer"
            >
              Group {legacySingleWaCount} Single Clips by Month
            </button>
          )}
        </div>

        {/* Month Navigation List */}
        <div className="flex-1 overflow-y-auto divide-y divide-[#ECEAE2] dark:divide-[#20252C] text-xs">
          <button
            type="button"
            onClick={() => setSelectedMonth('all')}
            className={`w-full px-2.5 py-2 text-left flex items-center justify-between gap-2 cursor-pointer ${
              selectedMonth === 'all'
                ? 'bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/12 text-[#0F5C6E] dark:text-[#38BDF8] font-semibold'
                : 'hover:bg-[#FAF9F5] dark:hover:bg-[#1B1F25]'
            }`}
          >
            <span>All Months</span>
            <span className="font-mono text-[10.5px] opacity-75 tabular-nums">{messages.length}</span>
          </button>

          {monthRows.map((row) => {
            const active = selectedMonth === row.month;
            const rec = row.rec;
            const isRenaming = rec && renamingRecId === rec.id;
            const monthLabel = rec?.title || (row.month === 'undated' ? 'Undated' : row.month);
            const isConfirmingDel = confirmDeleteMonth === row.month;
            return (
              <div
                key={row.month}
                className={`px-2.5 py-1.5 space-y-1 group ${
                  active ? 'bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/12' : 'hover:bg-[#FAF9F5] dark:hover:bg-[#1B1F25]'
                }`}
              >
                {isRenaming ? (
                  <div className="flex items-center gap-1">
                    <input
                      value={renameTitle}
                      onChange={(e) => setRenameTitle(e.target.value)}
                      onKeyDown={async (e) => {
                        if (e.key === 'Enter' && renameTitle.trim()) {
                          await api.renameTranscript(rec.id, { title: renameTitle });
                          setRenamingRecId(null);
                          onRefreshBootstrap();
                        }
                        if (e.key === 'Escape') setRenamingRecId(null);
                      }}
                      autoFocus
                      className="flex-1 h-6 px-1.5 rounded border border-[#0F5C6E] bg-white dark:bg-[#111315] text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        if (!renameTitle.trim()) return;
                        await api.renameTranscript(rec.id, { title: renameTitle });
                        setRenamingRecId(null);
                        onRefreshBootstrap();
                      }}
                      className="h-6 px-1.5 rounded bg-[#0F5C6E] text-white text-[10.5px] cursor-pointer"
                    >
                      Save
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSelectedMonth(row.month)}
                      className="flex-1 min-w-0 text-left flex items-center justify-between gap-1.5 cursor-pointer"
                    >
                      <span
                        className={`truncate ${
                          active ? 'font-semibold text-[#0F5C6E] dark:text-[#38BDF8]' : 'font-medium'
                        }`}
                      >
                        {monthLabel}
                      </span>
                      <span className="font-mono text-[10px] text-[#6C6960] dark:text-[#8E959E] shrink-0 tabular-nums">
                        {row.msgCount > 0 ? `${row.msgCount}m` : ''}
                        {row.msgCount > 0 && row.clipTotal > 0 ? ' · ' : ''}
                        {row.clipTotal > 0 ? `${row.clipTranscribed}/${row.clipTotal}♪` : ''}
                      </span>
                    </button>
                    {!rec && !isConfirmingDel && (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteMonth(row.month)}
                        title={`Delete month ${monthLabel}`}
                        className="p-0.5 rounded text-red-700/75 dark:text-red-400/80 hover:text-red-700 dark:hover:text-red-300 hover:bg-red-500/10 opacity-65 group-hover:opacity-100 shrink-0 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                )}

                {!isRenaming && (rec || isConfirmingDel) && (
                  <div className="flex items-center gap-1 text-[10px]">
                    {rec && (
                      <>
                        <button
                          type="button"
                          onClick={() => onOpenRecording(rec.id)}
                          className="px-1.5 py-0.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-0.5 cursor-pointer"
                        >
                          <AudioLines className="w-2.5 h-2.5" /> Audio
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingRecId(rec.id);
                            setRenameTitle(rec.title);
                            setConfirmDeleteMonth(null);
                          }}
                          className="px-1.5 py-0.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-0.5 cursor-pointer"
                        >
                          <Pencil className="w-2.5 h-2.5" /> Rename
                        </button>
                      </>
                    )}
                    {isConfirmingDel ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleDeleteMonth(row.month, monthLabel)}
                          className="px-1.5 py-0.5 rounded bg-red-600 text-white font-medium cursor-pointer"
                        >
                          Del Month
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteMonth(null)}
                          className="px-1.5 py-0.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] cursor-pointer"
                        >
                          No
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteMonth(row.month)}
                        title={`Delete entire month ${monthLabel} (messages & audio)`}
                        className="px-1.5 py-0.5 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-500/10 cursor-pointer"
                      >
                        <Trash2 className="w-2.5 h-2.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Footer Clear Chat */}
        {messages.length > 0 && (
          <div className="p-2 border-t border-[#E4E1D8] dark:border-[#252A30] flex items-center justify-between text-[11px] shrink-0">
            {!confirmClearChat ? (
              <button
                type="button"
                onClick={() => setConfirmClearChat(true)}
                className="text-red-700 dark:text-red-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" /> Clear Chat Text
              </button>
            ) : (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={async () => {
                    const res = await api.clearWhatsAppChat();
                    setConfirmClearChat(false);
                    onRefreshBootstrap();
                    onNotify(`Cleared ${res.cleared} chat message(s)`);
                  }}
                  className="px-2 py-0.5 rounded bg-red-600 text-white font-medium cursor-pointer"
                >
                  Confirm Clear
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearChat(false)}
                  className="px-2 py-0.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}
      </aside>

      {/* Main Chat + Recordings + Full Analysis Pane */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        {/* Top Filter Bar */}
        <div className="px-3 py-1.5 border-b border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#15181C] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-0">
            <div className="relative flex-1 min-w-[160px] max-w-xs">
              <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-[#8A867C]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search chat, sender, voice transcript…"
                className="w-full h-7 pl-7 pr-6 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315] text-xs"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[#8A867C] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            <div className="inline-flex rounded border border-[#D8D4C8] dark:border-[#2C323B] overflow-hidden text-[11px] bg-white dark:bg-[#111315]">
              {(
                [
                  ['all', 'All'],
                  ['audio', 'Recordings'],
                  ['untranscribed', 'Untranscribed'],
                  ['unanalyzed', 'Unanalyzed'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setFilterMode(k)}
                  className={`px-2 py-1 cursor-pointer ${
                    filterMode === k ? 'bg-[#0F5C6E] text-white font-medium' : ''
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            {senders.length > 1 && (
              <select
                value={senderFilter}
                onChange={(e) => setSenderFilter(e.target.value)}
                className="h-7 px-2 max-w-[140px] rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315] text-[11px]"
              >
                <option value="all">All speakers ({senders.length})</option>
                {senders.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            )}
            {hiddenAttachmentCount > 0 && (
              <button
                type="button"
                onClick={() => setShowHiddenAttachments((v) => !v)}
                title="Toggle visibility of WhatsApp stickers and non-audio attached files"
                className={`h-7 px-2 rounded border text-[11px] font-mono cursor-pointer transition-colors ${
                  showHiddenAttachments
                    ? 'border-[#0F5C6E] bg-[#0F5C6E]/12 text-[#0F5C6E] dark:text-[#38BDF8]'
                    : 'border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315] text-[#6C6960] dark:text-[#8E959E] hover:border-[#0F5C6E]'
                }`}
              >
                {showHiddenAttachments
                  ? `Hide stickers/files (${hiddenAttachmentCount})`
                  : `+ ${hiddenAttachmentCount} stickers/files`}
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {messages.length > 0 && (unlinkedOmittedCount > 0 || unlinkedVoiceNotes.length > 0) && (
              <button
                type="button"
                disabled={relinkingAudio}
                onClick={() => void handleRelinkAudio()}
                title="Match <Media omitted> chat lines to voice notes from the same date/time"
                className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[#0F5C6E] dark:text-[#38BDF8] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <Link2 className={`w-3.5 h-3.5 ${relinkingAudio ? 'animate-spin' : ''}`} />
                {relinkingAudio ? 'Linking…' : 'Link Audio'}
              </button>
            )}
            <button
              type="button"
              onClick={onOpenStaging}
              className="h-7 px-2.5 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              <Inbox className="w-3.5 h-3.5" /> Staging ({stagingPendingCount})
            </button>
          </div>
        </div>

        {/* Full Chat Analysis & Voice Transcription Bar */}
        <div className="px-3 py-2 border-b border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] text-[#57544C] dark:text-[#9CA3AF] tabular-nums">
              {selectedMonth === 'all' ? 'Full Chat' : selectedMonth}:{' '}
              <strong className="text-[#171614] dark:text-white">{scopeStats.analyzed}/{scopeStats.totalMsgs}</strong> analyzed
              {scopeStats.totalClips > 0 && (
                <>
                  {' · '}
                  <strong className="text-[#171614] dark:text-white">
                    {scopeStats.totalClips - scopeStats.untranscribedClips}/{scopeStats.totalClips}
                  </strong>{' '}
                  voice notes transcribed
                </>
              )}
            </span>

            {aiEnabled && scopeStats.totalMsgs > 0 && (
              <>
                <label className="inline-flex items-center gap-1 text-[11px] text-[#57544C] dark:text-[#9CA3AF] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeVoiceInAnalysis}
                    onChange={(e) => setIncludeVoiceInAnalysis(e.target.checked)}
                    className="accent-[#0F5C6E]"
                  />
                  + Voice transcripts
                </label>
                {scopeStats.analyzed > 0 && (
                  <label className="inline-flex items-center gap-1 text-[11px] text-[#57544C] dark:text-[#9CA3AF] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={reanalyzeAll}
                      onChange={(e) => setReanalyzeAll(e.target.checked)}
                      className="accent-[#0F5C6E]"
                    />
                    Re-analyze all
                  </label>
                )}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {aiEnabled && scopeStats.untranscribedClips > 0 && (
              <>
                <select
                  value={waProvider}
                  onChange={(e) => setWaProvider(e.target.value as 'gemini' | 'groq')}
                  className="h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315] text-[11px]"
                >
                  <option value="gemini">Gemini</option>
                  <option value="groq">Groq Whisper</option>
                </select>
                <button
                  type="button"
                  onClick={async () => {
                    await api.startTranscribeWhatsAppJob(scopeStats.untranscribedRecIds, waProvider, true, 25);
                    onRefreshBootstrap();
                    onNotify(`Transcribing next ${Math.min(25, scopeStats.untranscribedClips)} voice note(s)`);
                  }}
                  className="h-7 px-2.5 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <AudioLines className="w-3.5 h-3.5" /> Transcribe {Math.min(25, scopeStats.untranscribedClips)} Audio
                </button>
              </>
            )}

            {scopeStats.totalMsgs > 0 && (
              <button
                type="button"
                disabled={offlineScanning}
                onClick={() => void handleOfflineScan()}
                className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                title="Fast rule-based extraction of word=gloss pairs into Staging"
              >
                {offlineScanning ? 'Scanning…' : 'Quick Scan'}
              </button>
            )}

            {aiEnabled && scopeStats.totalMsgs > 0 && (
              <button
                type="button"
                onClick={() => void handleStartFullAnalysis()}
                className="h-7 px-3 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {reanalyzeAll || scopeStats.unanalyzed === 0
                  ? `Analyze Full Chat → Staging`
                  : `Analyze ${scopeStats.unanalyzed} Unanalyzed → Staging`}
              </button>
            )}

            {scopeStats.analyzed > 0 && (
              <button
                type="button"
                onClick={async () => {
                  await api.resetWhatsAppAnalysis(selectedMonth);
                  onRefreshBootstrap();
                  onNotify('Reset analyzed flags for selected scope');
                }}
                title="Reset analyzed status"
                className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            )}

            {selectedMonth !== 'all' && (
              confirmDeleteActiveMonth ? (
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleDeleteMonth(selectedMonth)}
                    className="h-7 px-2 rounded bg-red-600 hover:bg-red-700 text-white text-[11px] font-medium cursor-pointer"
                  >
                    Confirm Delete {selectedMonth === 'undated' ? 'Undated' : selectedMonth}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteActiveMonth(false)}
                    className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteActiveMonth(true)}
                  title={`Delete all chat messages & voice notes in ${selectedMonth === 'undated' ? 'Undated' : selectedMonth}`}
                  className="h-7 px-2 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-500/10 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" /> Delete Month
                </button>
              )
            )}
          </div>
        </div>

        {/* Live Batch Job Bar (Analyze Chat / Transcribe Audio) */}
        {activeJobs.length > 0 && (
          <div className="px-3 py-1.5 border-b border-[#E4E1D8] dark:border-[#252A30] bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/12 space-y-1.5 shrink-0">
            {activeJobs.map((job) => {
              const pct = Math.round((job.completed / Math.max(1, job.total)) * 100);
              return (
                <div key={job.id} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono truncate flex items-center gap-1.5">
                      <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${job.status === 'running' ? 'animate-spin' : ''}`} />
                      <strong>{job.kind === 'analyze_chat' ? 'Analyzing Chat' : 'Transcribing Audio'}</strong> (
                      {job.completed}/{job.total} · {pct}%)
                      {job.failed > 0 ? ` · ${job.failed} err` : ''} · {job.currentLabel}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          api.controlJob(job.id, job.status === 'running' ? 'pause' : 'resume').then(onRefreshBootstrap)
                        }
                        className="h-6 px-2 rounded border border-current text-[11px] cursor-pointer"
                      >
                        {job.status === 'running' ? 'Pause' : 'Resume'}
                      </button>
                      <button
                        type="button"
                        onClick={() => api.controlJob(job.id, 'cancel').then(onRefreshBootstrap)}
                        className="h-6 px-2 rounded border border-current text-[11px] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                  <div className="h-1.5 rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-[#0F5C6E] dark:bg-[#38BDF8] transition-all duration-200"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Chat Thread & Inline Recordings Feed */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2">
          {messages.length === 0 && waRecordings.length === 0 ? (
            <div className="max-w-lg mx-auto my-12 p-5 rounded border border-dashed border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D] text-center space-y-3 text-xs">
              <MessageSquare className="w-7 h-7 mx-auto text-[#0F5C6E] dark:text-[#38BDF8]" />
              <div className="space-y-1">
                <div className="font-semibold text-sm text-[#171614] dark:text-white">
                  Import Your WhatsApp Chat &amp; Voice Notes
                </div>
                <p className="text-[#57544C] dark:text-[#9CA3AF]">
                  Select your exported WhatsApp folder (containing <code className="font-mono">.txt</code> chat +{' '}
                  <code className="font-mono">.opus/.mp3/.m4a</code> voice notes). Messages and recordings appear here together, and you can analyze the full chat directly into Staging.
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                <label className="h-8 px-3 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white font-medium inline-flex items-center gap-1.5 cursor-pointer">
                  <FolderOpen className="w-3.5 h-3.5" /> Import WhatsApp Folder
                  <input
                    type="file"
                    multiple
                    {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) void handleImportFiles(e.target.files);
                      e.target.value = '';
                    }}
                  />
                </label>
                <label className="h-8 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] font-medium inline-flex items-center gap-1.5 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" /> Select Chat .txt / Audio
                  <input
                    type="file"
                    multiple
                    accept=".txt,.opus,.ogg,.mp3,.m4a,.wav,.webm,.aac,.flac,.wma,audio/*"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) void handleImportFiles(e.target.files);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            </div>
          ) : (
            <div className="max-w-4xl mx-auto space-y-2">
              {/* Apparent Chat Messages with Inline Voice Notes */}
              {shownMessages.map((msg, idx) => {
                const prevDate = idx > 0 ? shownMessages[idx - 1].date : null;
                const showDateHeader = msg.date && msg.date !== prevDate;
                const linked = resolveLinkedAudio(msg);
                const audioRefObj = linked
                  ? getSegmentAudioRef(linked.seg, linked.rec)
                  : msg.audioFilename
                    ? { audioUrl: `local_audio:${msg.audioFilename}`, filename: msg.audioFilename, isSegmentOwn: true }
                    : null;
                const hasAudioCard = Boolean((msg.audioFilename || linked) && audioRefObj);
                const msgMeta = parseWhatsAppMessageMeta(msg.text, hasAudioCard);
                const msgIsoDay = parseChatIsoDate(msg.date, chatDateOrder)?.isoDate;
                const sameDayClips = msgIsoDay ? clipsByIsoDay.get(msgIsoDay) || [] : [];
                const hasAudioReady = linked
                  ? localStore.hasSegmentAudioInSet(linked.seg, audioSet)
                  : msg.audioFilename
                    ? audioSet.has(msg.audioFilename) ||
                      audioSet.has(msg.audioFilename.toLowerCase()) ||
                      Boolean(waTokenOf(msg.audioFilename) && audioSet.has(`wa:${waTokenOf(msg.audioFilename)}`))
                    : false;
                const playKey = linked ? `${linked.rec.id}::${linked.seg.id}` : msg.id;
                const isPlaying = playingKey === playKey;
                const isLoaded = loadedKey === playKey;
                const isTranscribing = linked ? transcribingKey === `${linked.rec.id}::${linked.seg.id}` : false;
                const isQuickStaging = stagingMsgId === msg.id;
                const segCuts = linked
                  ? getCutsForSegment(linked.rec.id, linked.seg.id, audioRefObj?.filename)
                  : audioRefObj?.filename
                    ? getCutsForSegment('', undefined, audioRefObj.filename)
                    : [];

                return (
                  <div key={msg.id} className="space-y-1.5">
                    {showDateHeader && (
                      <div className="flex items-center gap-2 pt-2 pb-0.5">
                        <div className="h-px flex-1 bg-[#E4E1D8] dark:bg-[#252A30]" />
                        <span className="font-mono text-[10.5px] text-[#6C6960] dark:text-[#8E959E] px-2 py-0.5 rounded bg-[#EFECE3] dark:bg-[#1C2026]">
                          {msg.date}
                        </span>
                        <div className="h-px flex-1 bg-[#E4E1D8] dark:bg-[#252A30]" />
                      </div>
                    )}

                    <div className="px-3 py-2 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-1.5 text-xs">
                      {/* Message Header */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-semibold text-[#0F5C6E] dark:text-[#38BDF8] truncate">
                            {msg.sender}
                          </span>
                          <span className="font-mono text-[10.5px] text-[#8A867C] tabular-nums">
                            {msg.time}
                          </span>
                          {msgMeta.edited && (
                            <span
                              title="This WhatsApp message was edited"
                              className="font-mono text-[10px] italic text-[#8A867C]"
                            >
                              edited
                            </span>
                          )}
                          {msg.analyzed && (
                            <span
                              title="Analyzed by AI"
                              className="inline-flex items-center gap-0.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-400"
                            >
                              <CheckCircle2 className="w-3 h-3" /> Analyzed
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              if (isQuickStaging) {
                                setStagingMsgId(null);
                              } else {
                                setStagingMsgId(msg.id);
                                setQuickWord('');
                                setQuickEn('');
                                setQuickHe('');
                              }
                            }}
                            className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Plus className="w-3 h-3" /> Stage
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingMsgId(msg.id);
                              setEditMsgDraft({ sender: msg.sender, text: msg.text });
                              setConfirmDeleteMsgId(null);
                            }}
                            title="Edit chat message"
                            className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" /> Edit
                          </button>
                          {confirmDeleteMsgId === msg.id ? (
                            <span className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void handleDeleteMsg(msg.id)}
                                className="h-6 px-2 rounded bg-red-600 text-white text-[11px] font-medium cursor-pointer"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteMsgId(null)}
                                className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteMsgId(msg.id)}
                              title="Delete chat message"
                              className="h-6 px-1.5 rounded border border-red-300/80 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-[11px] inline-flex items-center cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Message Text or Inline Message Editor */}
                      {editingMsgId === msg.id ? (
                        <div className="space-y-1.5 p-2 rounded border border-[#0F5C6E]/45 bg-[#FAF9F5] dark:bg-[#111315]">
                          <input
                            value={editMsgDraft.sender}
                            onChange={(e) => setEditMsgDraft((p) => ({ ...p, sender: e.target.value }))}
                            placeholder="Sender"
                            className="h-7 px-2 w-48 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D] text-xs font-medium"
                          />
                          <textarea
                            rows={2}
                            dir="auto"
                            value={editMsgDraft.text}
                            onChange={(e) => setEditMsgDraft((p) => ({ ...p, text: e.target.value }))}
                            className="w-full p-2 rounded border border-[#0F5C6E] bg-white dark:bg-[#16191D] text-xs"
                          />
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleSaveMsgEdit(msg.id)}
                              className="h-6 px-2.5 rounded bg-[#0F5C6E] text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Check className="w-3 h-3" /> Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingMsgId(null)}
                              className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          {msgMeta.displayText && (
                            <div
                              dir="auto"
                              className="font-lang-scaled whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-[#171614] dark:text-[#ECEEEB]"
                            >
                              {msgMeta.displayText}
                            </div>
                          )}
                          {msgMeta.isDeleted && (
                            <div className="text-[11px] italic text-[#8A867C]">Deleted message</div>
                          )}
                          {msgMeta.systemNotice && !hasAudioCard && !msgMeta.isMediaOmitted && (
                            <div className="text-[11px] italic text-[#8A867C]">{msgMeta.systemNotice}</div>
                          )}
                        </>
                      )}

                      {/* Unlinked `<Media omitted>` Placeholder with 1-Click Audio Picker / Attach */}
                      {msgMeta.isMediaOmitted && !hasAudioCard && (
                        <div className="px-2 py-1.5 rounded border border-dashed border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315] space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span className="inline-flex items-center gap-1.5 text-[#6C6960] dark:text-[#8E959E] italic">
                              <AudioLines className="w-3.5 h-3.5 opacity-70" />
                              {msgMeta.omittedKind && msgMeta.omittedKind !== 'media'
                                ? `${msgMeta.omittedKind} omitted`
                                : 'Media omitted'}
                              {sameDayClips.length > 0 && (
                                <span className="not-italic font-mono text-[10px] text-[#0F5C6E] dark:text-[#38BDF8]">
                                  ({sameDayClips.length} clip{sameDayClips.length === 1 ? '' : 's'} from {msg.date})
                                </span>
                              )}
                            </span>
                            <div className="flex items-center gap-1">
                              {sameDayClips.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPickingAudioMsgId(pickingAudioMsgId === msg.id ? null : msg.id)
                                  }
                                  className="h-6 px-2 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Link2 className="w-3 h-3" /> Pick Audio
                                </button>
                              )}
                              <label className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] inline-flex items-center gap-1 cursor-pointer">
                                <Paperclip className="w-3 h-3" /> Attach Audio
                                <input
                                  type="file"
                                  accept=".opus,.ogg,.mp3,.m4a,.wav,.webm,.aac,.flac,.wma,audio/*"
                                  className="hidden"
                                  onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    if (f) void handleAttachAudioToMsg(msg, f);
                                    e.target.value = '';
                                  }}
                                />
                              </label>
                            </div>
                          </div>
                          {pickingAudioMsgId === msg.id && sameDayClips.length > 0 && (
                            <div className="pt-1 border-t border-[#E4E1D8] dark:border-[#252A30] flex flex-wrap gap-1">
                              {sameDayClips.map((c) => (
                                <button
                                  key={`${c.rec.id}::${c.seg.id}`}
                                  type="button"
                                  onClick={async () => {
                                    await api.linkAudioToWhatsAppMessage(msg.id, c.filename, c.rec.id, c.seg.id);
                                    setPickingAudioMsgId(null);
                                    onRefreshBootstrap();
                                    onNotify(`Linked ${c.filename} to message`);
                                  }}
                                  className="h-6 px-2 rounded border border-[#0F5C6E]/35 bg-white dark:bg-[#16191D] hover:bg-[#0F5C6E]/10 font-mono text-[10.5px] text-[#0F5C6E] dark:text-[#38BDF8] cursor-pointer"
                                >
                                  {c.filename}
                                  {c.seg.ld ? ` — ${c.seg.ld.slice(0, 24)}` : ''}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Inline Attached Voice Note / Recording Card */}
                      {hasAudioCard && audioRefObj && (
                        <div className="p-2 rounded border border-[#0F5C6E]/30 dark:border-[#38BDF8]/30 bg-[#FAF9F5] dark:bg-[#111315] space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <button
                                type="button"
                                onClick={() => void handleTogglePlay(playKey, audioRefObj)}
                                className={`h-7 px-2.5 rounded text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0 ${
                                  hasAudioReady
                                    ? 'bg-[#0F5C6E] hover:bg-[#0C4A59]'
                                    : 'bg-[#8A867C] hover:bg-[#6C6960]'
                                }`}
                              >
                                {isPlaying ? (
                                  <>
                                    <span className="inline-flex items-end gap-[1.5px] h-3 w-3">
                                      <span className="w-[2px] h-full rounded-full bg-white animate-eq-bar-1" />
                                      <span className="w-[2px] h-full rounded-full bg-white animate-eq-bar-2" />
                                      <span className="w-[2px] h-full rounded-full bg-white animate-eq-bar-3" />
                                    </span>
                                    Pause
                                  </>
                                ) : (
                                  <>
                                    <Play className="w-3 h-3" />
                                    Play
                                  </>
                                )}
                              </button>
                              <span className="font-mono text-[11px] truncate text-[#171614] dark:text-[#ECEEEB]">
                                {audioRefObj.filename || msg.audioFilename}
                              </span>
                              {isLoaded && chatDuration > 0 && (
                                <div className="hidden sm:flex items-center gap-1.5 min-w-[110px] max-w-[180px] flex-1">
                                  <input
                                    type="range"
                                    min={0}
                                    max={chatDuration}
                                    step={0.05}
                                    value={Math.min(chatCurTime, chatDuration)}
                                    onChange={(e) => {
                                      const sec = Number(e.target.value);
                                      if (audioRef.current) audioRef.current.currentTime = sec;
                                      setChatCurTime(sec);
                                    }}
                                    className="w-full h-1 accent-[#0F5C6E] cursor-pointer"
                                  />
                                  <span className="font-mono text-[10px] text-[#6C6960] dark:text-[#8E959E] tabular-nums shrink-0">
                                    {fmtChatSec(chatCurTime)}/{fmtChatSec(chatDuration)}
                                  </span>
                                </div>
                              )}
                              {linked?.seg.words?.length ? (
                                <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400 shrink-0">
                                  ({linked.seg.words.length} stamped)
                                </span>
                              ) : null}
                              {!hasAudioReady && (
                                <span className="font-mono text-[10px] text-[#B45309] dark:text-[#FBBF24] shrink-0">
                                  (audio not attached)
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1 shrink-0">
                              {msgMeta.isMediaOmitted && sameDayClips.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPickingAudioMsgId(pickingAudioMsgId === msg.id ? null : msg.id)
                                  }
                                  title="Swap which voice note from this date is linked to this message"
                                  className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[10.5px] inline-flex items-center gap-0.5 cursor-pointer"
                                >
                                  <Link2 className="w-3 h-3" /> Swap
                                </button>
                              )}
                              {!hasAudioReady && (
                                <label className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] inline-flex items-center gap-1 cursor-pointer">
                                  <Paperclip className="w-3 h-3" /> Attach Audio
                                  <input
                                    type="file"
                                    accept=".opus,.ogg,.mp3,.m4a,.wav,.webm,.aac,.flac,.wma,audio/*"
                                    className="hidden"
                                    onChange={(e) => {
                                      const f = e.target.files?.[0];
                                      if (f) void handleAttachAudioToMsg(msg, f);
                                      e.target.value = '';
                                    }}
                                  />
                                </label>
                              )}
                              {aiEnabled && linked && hasAudioReady && (
                                <button
                                  type="button"
                                  disabled={isTranscribing}
                                  onClick={() => void handleTranscribeOne(linked.rec.id, linked.seg.id)}
                                  className={`h-6 px-2 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                                    linked.seg.ld?.trim()
                                      ? 'border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10'
                                      : 'bg-[#0F5C6E] text-white'
                                  }`}
                                >
                                  <Sparkles className="w-3 h-3" />
                                  {isTranscribing ? 'Transcribing…' : linked.seg.ld?.trim() ? 'Re-AI' : 'Transcribe'}
                                </button>
                              )}
                              {aiEnabled && linked && hasAudioReady && linked.seg.ld?.trim() && (
                                <button
                                  type="button"
                                  disabled={stampingKey === playKey}
                                  onClick={() => void handleAiStampVoiceNote(linked.rec, linked.seg)}
                                  title="AI timestamp existing voice-note transcript without changing text"
                                  className="h-6 px-2 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <Clock className="w-3 h-3" />
                                  {stampingKey === playKey ? 'Stamping…' : 'AI Stamp'}
                                </button>
                              )}
                              {aiEnabled && linked && linked.seg.ld?.trim() && (
                                <button
                                  type="button"
                                  disabled={translatingKey === playKey}
                                  onClick={() => void handleTranslateChatSeg(linked.rec, linked.seg)}
                                  title="Generate English & Hebrew translation on demand"
                                  className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <Languages className="w-3 h-3" />
                                  {translatingKey === playKey ? 'Translating…' : 'Translate'}
                                </button>
                              )}
                              {linked && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedWaveKey((cur) => (cur === playKey ? null : playKey))
                                  }
                                  title="Expand audio waveform & drag-to-stamp words"
                                  className={`h-6 px-2 rounded border text-[11px] inline-flex items-center gap-1 cursor-pointer ${
                                    expandedWaveKey === playKey
                                      ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white'
                                      : 'border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E]'
                                  }`}
                                >
                                  <AudioLines className="w-3 h-3" /> Wave
                                </button>
                              )}
                              {linked && onOpenWordClipAligner && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenWordClipAligner({
                                      targetWord: '',
                                      recordingId: linked.rec.id,
                                      segmentId: linked.seg.id,
                                      audioFilename: audioRefObj.filename,
                                      audioUrl: audioRefObj.audioUrl,
                                      driveFileId: audioRefObj.driveFileId,
                                      speaker: linked.seg.sender || msg.sender || 'Grandma',
                                      contextLd: linked.seg.ld || msgMeta.displayText,
                                      contextHe: linked.seg.he,
                                      contextEn: linked.seg.en,
                                    })
                                  }
                                  title="Define word boundary (AI/Waveform) & link to Glossary"
                                  className="h-6 px-2 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Scissors className="w-3 h-3" /> Clip
                                </button>
                              )}
                              {linked && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingSegKey(playKey);
                                    setEditSegDraft({
                                      ld: linked.seg.ld || '',
                                      en: linked.seg.en || '',
                                      he: linked.seg.he || '',
                                    });
                                  }}
                                  title="Edit voice-note transcript"
                                  className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Pencil className="w-3 h-3" /> Edit
                                </button>
                              )}
                              {linked && (linked.seg.ld?.trim() || (linked.seg.words?.length ?? 0) > 0) &&
                                (confirmClearSegKey === playKey ? (
                                  <span className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => void handleClearSegTranscript(linked.rec, linked.seg)}
                                      className="h-6 px-1.5 rounded bg-amber-600 text-white text-[10.5px] font-medium cursor-pointer"
                                    >
                                      Clear Text
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmClearSegKey(null)}
                                      className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[10.5px] cursor-pointer"
                                    >
                                      Cancel
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmClearSegKey(playKey)}
                                    title="Clear transcription text & stamps (keeps voice note)"
                                    className="h-6 px-1.5 rounded border border-amber-400/70 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-[11px] inline-flex items-center cursor-pointer"
                                  >
                                    <Eraser className="w-3 h-3" />
                                  </button>
                                ))}
                              {linked && (
                                <button
                                  type="button"
                                  onClick={() => onOpenRecording(linked.rec.id, linked.seg.id)}
                                  className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <AudioLines className="w-3 h-3" /> Audio
                                </button>
                              )}
                              {linked &&
                                (confirmDeleteSegKey === playKey ? (
                                  <span className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteSegFromRec(linked.rec, linked.seg)}
                                      className="h-6 px-1.5 rounded bg-red-600 text-white text-[10.5px] font-medium cursor-pointer"
                                    >
                                      Delete Clip
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteSegKey(null)}
                                      className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[10.5px] cursor-pointer"
                                    >
                                      Cancel
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteSegKey(playKey)}
                                    title="Delete voice note from recording"
                                    className="h-6 px-1.5 rounded border border-red-300/80 dark:border-red-900/60 text-red-700 dark:text-red-400 text-[11px] inline-flex items-center cursor-pointer"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                ))}
                            </div>
                          </div>

                          {/* Swap audio clip picker when multiple clips exist on the same date */}
                          {pickingAudioMsgId === msg.id && sameDayClips.length > 0 && (
                            <div className="pt-1 border-t border-[#E4E1D8] dark:border-[#252A30] flex flex-wrap items-center gap-1 text-[10.5px]">
                              <span className="text-[#6C6960] dark:text-[#8E959E]">Clips on {msg.date}:</span>
                              {sameDayClips.map((c) => {
                                const isCurrent = c.filename.toLowerCase() === (audioRefObj.filename || '').toLowerCase();
                                return (
                                  <button
                                    key={`${c.rec.id}::${c.seg.id}`}
                                    type="button"
                                    onClick={async () => {
                                      await api.linkAudioToWhatsAppMessage(msg.id, c.filename, c.rec.id, c.seg.id);
                                      setPickingAudioMsgId(null);
                                      onRefreshBootstrap();
                                      onNotify(`Linked ${c.filename} to message`);
                                    }}
                                    className={`h-6 px-2 rounded border font-mono cursor-pointer ${
                                      isCurrent
                                        ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white'
                                        : 'border-[#0F5C6E]/35 bg-white dark:bg-[#16191D] text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10'
                                    }`}
                                  >
                                    {c.filename}
                                  </button>
                                );
                              })}
                              <button
                                type="button"
                                onClick={async () => {
                                  await api.linkAudioToWhatsAppMessage(msg.id, '', undefined, undefined);
                                  setPickingAudioMsgId(null);
                                  onRefreshBootstrap();
                                }}
                                className="h-6 px-2 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 cursor-pointer"
                              >
                                Unlink
                              </button>
                            </div>
                          )}

                          {/* Inline Transcript Editor (transcription only, full wrapped height) OR Animated Karaoke Transcript */}
                          {linked && editingSegKey === playKey ? (
                            <div className="pt-1.5 border-t border-[#E4E1D8] dark:border-[#252A30] space-y-1.5">
                              <AutoResizeTextarea
                                dir={isHebrewDominant(editSegDraft.ld) ? 'rtl' : 'ltr'}
                                value={editSegDraft.ld}
                                onChange={(e) => setEditSegDraft((p) => ({ ...p, ld: e.target.value }))}
                                onKeyDown={(e) => {
                                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                    e.preventDefault();
                                    void handleSaveSegTranscriptEdit(linked.rec, linked.seg);
                                  }
                                  if (e.key === 'Escape') setEditingSegKey(null);
                                }}
                                autoFocus
                                placeholder="Naghada Lishan Didan transcript…"
                                className={`w-full px-2 py-1.5 rounded border border-[#0F5C6E] bg-white dark:bg-[#16191D] text-xs leading-relaxed focus:outline-none ${
                                  isHebrewDominant(editSegDraft.ld) ? 'font-hebrew text-right' : ''
                                }`}
                              />
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleSaveSegTranscriptEdit(linked.rec, linked.seg)}
                                  className="h-6 px-2.5 rounded bg-[#0F5C6E] text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Check className="w-3 h-3" /> Save
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingSegKey(null)}
                                  className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : linked?.seg.ld?.trim() ? (() => {
                            const resolvedChatWords = resolveSegmentWordStamps(linked.seg, segCuts);
                            const chatWordsForDisplay =
                              (linked.seg.words && linked.seg.words.length > 0) || segCuts.length > 0
                                ? resolvedChatWords
                                : undefined;
                            const { baseDir: lineBaseDir, runs: bidiRuns } = buildBidiDisplayRuns(
                              playKey,
                              linked.seg.ld,
                              chatWordsForDisplay,
                            );
                            const isHebLine = lineBaseDir === 'rtl';
                            const selectedCutsForSeg =
                              selectedChatWordCut && selectedChatWordCut.segKey === playKey
                                ? segCuts.filter(
                                    (c) => foldClientSearch(c.target.surface) === selectedChatWordCut.wordFold,
                                  )
                                : [];
                            const activeChains = new Map<string, { maxActiveIdx: number; intensity: number }>();
                            const chainPlayRanges = new Map<string, WordTiming>();
                            for (const run of bidiRuns) {
                              for (const grp of run.groups) {
                                for (const sub of grp.subs) {
                                  if (!sub.chainId || typeof sub.chainIndex !== 'number') continue;
                                  const subFold = sub.clean ? foldClientSearch(sub.clean) : '';
                                  const chainFold = sub.chainRaw ? foldClientSearch(sub.chainRaw) : '';
                                  const matchedCut = subFold
                                    ? segCuts.find((c) => foldClientSearch(c.target.surface) === subFold)
                                    : undefined;
                                  const chainCut = chainFold
                                    ? segCuts.find((c) => foldClientSearch(c.target.surface) === chainFold)
                                    : undefined;
                                  const w = sub.timed;
                                  const candidateSpan: WordTiming | undefined = chainCut
                                    ? { word: sub.chainRaw || sub.display, start: chainCut.startSec, end: chainCut.endSec }
                                    : sub.chainTimed ||
                                      w ||
                                      (matchedCut
                                        ? { word: sub.display, start: matchedCut.startSec, end: matchedCut.endSec }
                                        : undefined);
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
                                    chatCurTime,
                                    w?.start,
                                    w?.end,
                                    Boolean(w) && loadedKey === playKey,
                                  );
                                  const cutPlaying = Boolean(
                                    ((matchedCut && activePlayback?.attestation.id === matchedCut.id) ||
                                      (chainCut && activePlayback?.attestation.id === chainCut.id)) &&
                                      activePlayback?.playing,
                                  );
                                  const inst = cutPlaying ? 1 : karaoke.active ? karaoke.intensity : 0;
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
                            const renderChatTokenGroup = (group: DisplayTokenGroup) => {
                              if (group.isAnnotation) {
                                const isQ = group.rawText === '[?]';
                                return (
                                  <span
                                    className={`inline-block align-baseline px-1 py-0 rounded font-sans italic text-[11.5px] select-none ${
                                      isQ
                                        ? 'bg-[#FEF3C7] dark:bg-[#451A03] text-[#92400E] dark:text-[#FDE68A]'
                                        : 'bg-[#EFECE3]/80 dark:bg-[#232830] text-[#6C6960] dark:text-[#9CA3AF]'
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
                              const groupDir = group.dir === 'neutral' ? lineBaseDir : group.dir;
                              const isSinglePlain =
                                group.subs.length === 1 &&
                                !group.subs[0].separatorBefore &&
                                !group.subs[0].separatorAfter;

                              const subStates = group.subs.map((sub) => {
                                const subFold = sub.clean ? foldClientSearch(sub.clean) : '';
                                const chainFold = sub.chainRaw ? foldClientSearch(sub.chainRaw) : '';
                                const matchedCut = subFold
                                  ? segCuts.find((c) => foldClientSearch(c.target.surface) === subFold)
                                  : undefined;
                                const chainCut = chainFold
                                  ? segCuts.find((c) => foldClientSearch(c.target.surface) === chainFold)
                                  : undefined;
                                const w = sub.timed;
                                const playTimed =
                                  (sub.chainId ? chainPlayRanges.get(sub.chainId) : undefined) ||
                                  sub.chainTimed ||
                                  w;
                                const karaoke = computeWordKaraokeState(
                                  chatCurTime,
                                  w?.start,
                                  w?.end,
                                  Boolean(w) && loadedKey === playKey,
                                );
                                const cutPlaying = Boolean(
                                  ((matchedCut && activePlayback?.attestation.id === matchedCut.id) ||
                                    (chainCut && activePlayback?.attestation.id === chainCut.id)) &&
                                    activePlayback?.playing,
                                );
                                const isSelectedWord =
                                  selectedChatWordCut?.segKey === playKey &&
                                  ((Boolean(subFold) && selectedChatWordCut?.wordFold === subFold) ||
                                    (Boolean(chainFold) && selectedChatWordCut?.wordFold === chainFold));
                                return { sub, subFold, chainFold, matchedCut, chainCut, w, playTimed, karaoke, cutPlaying, isSelectedWord };
                              });

                              const renderSub = (st: (typeof subStates)[number], sIdx: number) => {
                                const { sub, subFold, chainFold, matchedCut, chainCut, w, playTimed, karaoke, cutPlaying, isSelectedWord } = st;
                                const clickable = Boolean(playTimed || w || matchedCut || chainCut);
                                const chainInfo = sub.chainId ? activeChains.get(sub.chainId) : undefined;
                                const cIdx = typeof sub.chainIndex === 'number' ? sub.chainIndex : sIdx;
                                const isPriorInChain = Boolean(chainInfo && chainInfo.maxActiveIdx > cIdx);
                                const showGlow = isPriorInChain || karaoke.active || cutPlaying;
                                const glowIntensity = cutPlaying
                                  ? 1
                                  : isPriorInChain
                                    ? Math.max(chainInfo!.intensity, karaoke.intensity)
                                    : karaoke.intensity;
                                const sweepProgress = isPriorInChain
                                  ? 1
                                  : cutPlaying
                                    ? Math.max(0, Math.min(1, activePlayback?.progress ?? 1))
                                    : karaoke.progress;

                                if (!clickable && !showGlow) {
                                  return (
                                    <span dir={sub.dir} className={group.subs.length > 1 ? 'px-0.5' : ''}>
                                      {sub.display}
                                    </span>
                                  );
                                }
                                if (!clickable) {
                                  return (
                                    <span
                                      dir={sub.dir}
                                      className={`inline-block relative align-baseline ${
                                        group.subs.length > 1 ? 'px-0.5' : 'px-1'
                                      } rounded text-[#0A4A5A] dark:text-[#BAE6FD]`}
                                    >
                                      <span
                                        className="pointer-events-none absolute inset-0"
                                        style={{ opacity: glowIntensity }}
                                      >
                                        <span className="absolute bottom-0 inset-x-0 h-[2px] bg-[#0F5C6E] dark:bg-[#38BDF8] rounded-full" />
                                      </span>
                                      <span className="relative">{sub.display}</span>
                                    </span>
                                  );
                                }
                                return (
                                  <button
                                    type="button"
                                    dir={sub.dir}
                                    onClick={() => {
                                      const activeCut = sub.chainId ? chainCut || matchedCut : matchedCut;
                                      const activeFold = sub.chainId ? (chainCut ? chainFold : subFold) : subFold;
                                      if (activeCut && activeFold) {
                                        setSelectedChatWordCut({
                                          segKey: playKey,
                                          wordFold: activeFold,
                                          wordLabel: sub.clean || sub.display,
                                        });
                                      } else {
                                        setSelectedChatWordCut(null);
                                      }
                                      // If part of a hyphenated chain, ALWAYS play the full chain span
                                      if (sub.chainId && playTimed) {
                                        if (chainCut && !(playingKey === playKey && audioRef.current && !audioRef.current.paused)) {
                                          if (cutPlaying) stopPlayback();
                                          else playAttestation(chainCut);
                                        } else {
                                          void handleChatPlayWordSmart(
                                            playKey,
                                            linked.rec,
                                            linked.seg,
                                            audioRefObj,
                                            playTimed.start,
                                            playTimed.end,
                                            sub.chainRaw || sub.clean || sub.display,
                                          );
                                        }
                                      } else if (matchedCut && subFold) {
                                        if (playingKey === playKey && audioRef.current && !audioRef.current.paused) {
                                          void handleChatPlayWordSmart(
                                            playKey,
                                            linked.rec,
                                            linked.seg,
                                            audioRefObj,
                                            matchedCut.startSec,
                                            matchedCut.endSec,
                                            sub.clean || sub.display,
                                          );
                                        } else if (cutPlaying) {
                                          stopPlayback();
                                        } else {
                                          playAttestation(matchedCut);
                                        }
                                      } else if (w) {
                                        void handleChatPlayWordSmart(
                                          playKey,
                                          linked.rec,
                                          linked.seg,
                                          audioRefObj,
                                          w.start,
                                          w.end,
                                          sub.clean || sub.display,
                                        );
                                      }
                                    }}
                                    title={
                                      sub.chainRaw && playTimed
                                        ? `Play chain "${sub.chainRaw}" (${playTimed.start.toFixed(2)}s–${playTimed.end.toFixed(2)}s)`
                                        : matchedCut
                                          ? `Saved cut (${matchedCut.startSec.toFixed(2)}s–${matchedCut.endSec.toFixed(2)}s) · Click to play & view cuts`
                                          : w
                                            ? `${w.start.toFixed(2)}s–${w.end.toFixed(2)}s · Click to jump`
                                            : undefined
                                    }
                                    className={`inline-block relative align-baseline ${
                                      group.subs.length > 1 ? 'px-0.5' : 'px-1'
                                    } rounded transition-colors duration-150 cursor-pointer ${
                                      showGlow
                                        ? 'text-[#0A4A5A] dark:text-[#BAE6FD]'
                                        : isSelectedWord
                                          ? 'bg-[#0F5C6E]/15 dark:bg-[#38BDF8]/20 text-[#0A4A5A] dark:text-[#BAE6FD]'
                                          : matchedCut || chainCut
                                            ? 'underline decoration-dotted decoration-[#0F5C6E]/80 dark:decoration-[#38BDF8]/80 underline-offset-2 hover:bg-[#0F5C6E]/12 dark:hover:bg-[#38BDF8]/15'
                                            : 'hover:bg-[#0F5C6E]/12 dark:hover:bg-[#38BDF8]/15'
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
                                );
                              };
                              if (isSinglePlain) {
                                return (
                                  <span className={langFontCls}>
                                    {renderSub(subStates[0], 0)}
                                  </span>
                                );
                              }
                              return (
                                <span dir={groupDir} className={`inline-flex items-baseline whitespace-nowrap ${langFontCls}`}>
                                  {subStates.map((st, sIdx) => {
                                    const chainInfo = st.sub.chainId ? activeChains.get(st.sub.chainId) : undefined;
                                    const cIdx = typeof st.sub.chainIndex === 'number' ? st.sub.chainIndex : sIdx;
                                    const hyphenBeforeLit = Boolean(
                                      st.sub.separatorBefore && cIdx > 0 && chainInfo && chainInfo.maxActiveIdx >= cIdx,
                                    );
                                    const hyphenAfterLit = Boolean(
                                      st.sub.separatorAfter && chainInfo && chainInfo.maxActiveIdx > cIdx,
                                    );
                                    return (
                                      <span key={`${group.key}-${sIdx}`} className="inline-flex items-baseline">
                                        {st.sub.separatorBefore && (
                                          <span
                                            className={`relative select-none transition-colors duration-150 ${
                                              hyphenBeforeLit ? 'text-[#0A4A5A] dark:text-[#BAE6FD]' : 'text-[#8A867C]'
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
                                            <span className="relative">{st.sub.separatorBefore}</span>
                                          </span>
                                        )}
                                        {renderSub(st, sIdx)}
                                        {st.sub.separatorAfter && (
                                          <span
                                            className={`relative select-none transition-colors duration-150 ${
                                              hyphenAfterLit ? 'text-[#0A4A5A] dark:text-[#BAE6FD]' : 'text-[#8A867C]'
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
                                            <span className="relative">{st.sub.separatorAfter}</span>
                                          </span>
                                        )}
                                      </span>
                                    );
                                  })}
                                </span>
                              );
                            };
                            return (
                              <div className="pt-1 border-t border-[#E4E1D8] dark:border-[#252A30] space-y-1 text-xs">
                                <div
                                  dir={lineBaseDir}
                                  className={`font-lang-scaled text-[13px] text-[#171614] dark:text-white leading-[1.75] break-words ${
                                    isHebLine ? 'text-right' : 'text-left'
                                  }`}
                                >
                                  {bidiRuns.map((run) => {
                                    if (run.isLineBreak) {
                                      return <br key={run.key} />;
                                    }
                                    const runContent = run.groups.map((group, gIdx) => (
                                      <Fragment key={group.key}>
                                        {gIdx > 0 && !group.noSpaceBefore ? ' ' : null}
                                        {renderChatTokenGroup(group)}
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
                                                ? `Code-switch: ${runLangMeta.label}`
                                                : `Language span: ${run.langCode}`
                                            }
                                            className={`inline border rounded-[4px] py-[1px] px-0.5 [box-decoration-break:clone] ${theme.frameClass} ${runLangMeta?.fontClass || ''}`}
                                          >
                                            <span
                                              aria-hidden="true"
                                              className={`inline-block align-baseline px-1 py-0 me-1 border-e font-mono text-[9px] font-bold uppercase tracking-wider leading-[1.45] rounded-s-[3px] select-none ${theme.startTagClass}`}
                                            >
                                              {shortLabel}
                                            </span>
                                            {runContent}
                                            <span
                                              aria-hidden="true"
                                              className={`inline-block align-baseline px-1 ms-1 border-s font-mono text-[8.5px] font-semibold uppercase tracking-wider leading-[1.45] select-none ${theme.endCapClass}`}
                                            >
                                              /{shortLabel}
                                            </span>
                                          </bdi>
                                        </Fragment>
                                      );
                                    }
                                    if (run.dir !== lineBaseDir) {
                                      return (
                                        <Fragment key={run.key}>
                                          {run.spaceBefore ? ' ' : null}
                                          {run.leadingPunctBeforeRun || null}
                                          <bdi dir={run.dir} className="font-lang">
                                            {runContent}
                                          </bdi>
                                          {run.trailingPunctAfterRun || null}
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
                                {selectedCutsForSeg.length > 0 && (
                                  <div className="pt-1 flex flex-wrap items-center gap-1">
                                    <span className="text-[10px] font-mono text-[#0F5C6E] dark:text-[#38BDF8]">
                                      {selectedChatWordCut?.wordLabel}:
                                    </span>
                                    {selectedCutsForSeg.map((cut) => {
                                      const cutPlaying =
                                        activePlayback?.attestation.id === cut.id && activePlayback.playing;
                                      return (
                                        <span key={cut.id} className="inline-flex items-center">
                                          <button
                                            type="button"
                                            onClick={() => (cutPlaying ? stopPlayback() : playAttestation(cut))}
                                            className={`h-5 px-1.5 rounded-l border text-[10.5px] font-mono inline-flex items-center gap-1 cursor-pointer ${
                                              cutPlaying
                                                ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white'
                                                : 'border-[#0F5C6E]/35 bg-white dark:bg-[#16191D] text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10'
                                            }`}
                                          >
                                            <Play className="w-2.5 h-2.5 fill-current" />
                                            {cut.startSec.toFixed(2)}–{cut.endSec.toFixed(2)}s
                                          </button>
                                          {onOpenWordClipAligner && (
                                            <button
                                              type="button"
                                              onClick={() => onOpenWordClipAligner({ attestation: cut })}
                                              title="Trim or edit cut"
                                              className="h-5 px-1 border border-l-0 border-[#0F5C6E]/35 bg-white dark:bg-[#16191D] text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 inline-flex items-center cursor-pointer"
                                            >
                                              <Scissors className="w-2.5 h-2.5" />
                                            </button>
                                          )}
                                          {deleteAttestation && (
                                            <button
                                              type="button"
                                              onClick={() => void deleteAttestation(cut.id)}
                                              title="Delete cut"
                                              className="h-5 px-1 rounded-r border border-l-0 border-[#0F5C6E]/35 bg-white dark:bg-[#16191D] text-[#8A867C] hover:text-red-500 inline-flex items-center cursor-pointer"
                                            >
                                              <Trash2 className="w-2.5 h-2.5" />
                                            </button>
                                          )}
                                        </span>
                                      );
                                    })}
                                    <button
                                      type="button"
                                      onClick={() => setSelectedChatWordCut(null)}
                                      className="p-0.5 text-[#8A867C] hover:text-[#171614] dark:hover:text-white cursor-pointer"
                                      title="Close cuts"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  </div>
                                )}
                                {linked.seg.he && (
                                  <div className="flex items-start justify-between gap-1.5 group">
                                    <div dir="rtl" className="font-hebrew text-[#57544C] dark:text-[#9CA3AF] flex-1">
                                      {linked.seg.he}
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteChatTranslation(linked.rec, linked.seg, 'he')}
                                      title="Delete Hebrew translation"
                                      className="p-0.5 text-[#8A867C] hover:text-red-500 opacity-60 group-hover:opacity-100 cursor-pointer shrink-0"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  </div>
                                )}
                                {linked.seg.en && (
                                  <div className="flex items-start justify-between gap-1.5 group">
                                    <div className="text-[#57544C] dark:text-[#9CA3AF] flex-1">{linked.seg.en}</div>
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteChatTranslation(linked.rec, linked.seg, 'en')}
                                      title="Delete English translation"
                                      className="p-0.5 text-[#8A867C] hover:text-red-500 opacity-60 group-hover:opacity-100 cursor-pointer shrink-0"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })() : null}

                          {/* Expandable Inline Audio Waveform on Chat Voice Note */}
                          {linked && expandedWaveKey === playKey && (
                            <div className="pt-1.5 border-t border-[#E4E1D8] dark:border-[#252A30]">
                              <InteractiveWaveformTimeline
                                mode="segment"
                                audioRef={audioRefObj}
                                words={resolveSegmentWordStamps(linked.seg, segCuts)}
                                currentSec={loadedKey === playKey ? chatCurTime : 0}
                                isPlaying={playingKey === playKey}
                                onTogglePlay={() => void handleTogglePlay(playKey, audioRefObj)}
                                onSeek={(sec) => void handleChatWordJump(playKey, audioRefObj, sec)}
                                onPlayWord={(w) =>
                                  void handleChatPlayWordSmart(
                                    playKey,
                                    linked.rec,
                                    linked.seg,
                                    audioRefObj,
                                    w.start,
                                    w.end,
                                    w.word,
                                  )
                                }
                                onWordsChange={(nextWords) =>
                                  void handleSaveChatWaveformWords(linked.rec, linked.seg, nextWords)
                                }
                                onOpenCutAligner={
                                  onOpenWordClipAligner
                                    ? (w) =>
                                        onOpenWordClipAligner({
                                          targetWord: w.word,
                                          recordingId: linked.rec.id,
                                          segmentId: linked.seg.id,
                                          audioFilename: audioRefObj.filename,
                                          audioUrl: audioRefObj.audioUrl,
                                          driveFileId: audioRefObj.driveFileId,
                                          speaker: linked.seg.sender || msg.sender || 'Grandma',
                                          startSec: w.start,
                                          endSec: w.end,
                                          contextLd: linked.seg.ld || msgMeta.displayText,
                                          contextHe: linked.seg.he,
                                          contextEn: linked.seg.en,
                                          attestation: w.lockedByCut,
                                        })
                                    : undefined
                                }
                                onAiStamp={
                                  aiEnabled && hasAudioReady && linked.seg.ld?.trim()
                                    ? () => void handleAiStampVoiceNote(linked.rec, linked.seg)
                                    : undefined
                                }
                                aiBusy={stampingKey === playKey}
                                onAttachAudio={(file) => void handleAttachAudioToMsg(msg, file)}
                                height={120}
                              />
                            </div>
                          )}
                        </div>
                      )}

                      {/* Quick 1-line Manual Stage Form */}
                      {isQuickStaging && (
                        <div className="pt-1.5 border-t border-[#ECEAE2] dark:border-[#232830] flex flex-wrap items-center gap-1.5">
                          <input
                            value={quickWord}
                            onChange={(e) => setQuickWord(e.target.value)}
                            placeholder="LD word / root…"
                            autoFocus
                            className="h-7 px-2 w-36 rounded border border-[#0F5C6E] bg-white dark:bg-[#111315] font-semibold text-xs"
                          />
                          <input
                            value={quickEn}
                            onChange={(e) => setQuickEn(e.target.value)}
                            placeholder="English gloss"
                            className="h-7 px-2 flex-1 min-w-[120px] rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315] text-xs"
                          />
                          <input
                            dir="rtl"
                            value={quickHe}
                            onChange={(e) => setQuickHe(e.target.value)}
                            placeholder="עברית"
                            className="h-7 px-2 flex-1 min-w-[120px] font-hebrew rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315] text-xs"
                          />
                          <button
                            type="button"
                            disabled={!quickWord.trim()}
                            onClick={() => void handleQuickStageSave(msg, linked)}
                            className="h-7 px-2.5 rounded bg-[#0F5C6E] text-white font-medium inline-flex items-center gap-1 disabled:opacity-45 cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" /> Add
                          </button>
                          <button
                            type="button"
                            onClick={() => setStagingMsgId(null)}
                            className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {filteredMessages.length > shownMessages.length && (
                <div className="py-2 flex items-center justify-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((n) => n + 200)}
                    className="h-7 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D] hover:border-[#0F5C6E] cursor-pointer"
                  >
                    Load 200 more ({filteredMessages.length - shownMessages.length} remaining)
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibleLimit(filteredMessages.length)}
                    className="h-7 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D] hover:border-[#0F5C6E] cursor-pointer"
                  >
                    Show All ({filteredMessages.length})
                  </button>
                </div>
              )}

              {/* Additional Voice Notes in Selected Month not referenced inside .txt */}
              {unlinkedVoiceNotes.length > 0 && (
                <div className="pt-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-semibold text-[#57544C] dark:text-[#9CA3AF]">
                    <span className="inline-flex items-center gap-1.5">
                      <AudioLines className="w-3.5 h-3.5 text-[#0F5C6E] dark:text-[#38BDF8]" />
                      Additional Voice Notes ({unlinkedVoiceNotes.length})
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {unlinkedVoiceNotes.slice(0, 100).map(({ rec, seg }) => {
                      const audioObj = getSegmentAudioRef(seg, rec);
                      const hasAudioReady = localStore.hasSegmentAudioInSet(seg, audioSet);
                      const key = `${rec.id}::${seg.id}`;
                      const isPlaying = playingKey === key;
                      const isTranscribing = transcribingKey === key;
                      const uSegCuts = getCutsForSegment(rec.id, seg.id, audioObj.filename);
                      return (
                        <div
                          key={key}
                          className="p-2.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-1.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <button
                                type="button"
                                onClick={() => void handleTogglePlay(key, audioObj)}
                                className={`h-7 px-2.5 rounded text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0 ${
                                  hasAudioReady ? 'bg-[#0F5C6E]' : 'bg-[#8A867C]'
                                }`}
                              >
                                {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                                {isPlaying ? 'Pause' : 'Play'}
                              </button>
                              <div className="min-w-0">
                                <div className="font-mono text-[11px] truncate">
                                  {audioObj.filename || seg.id}
                                </div>
                                <div className="text-[10.5px] text-[#6C6960] dark:text-[#8E959E]">
                                  {rec.title}
                                  {seg.sender ? ` · ${seg.sender}` : ''}
                                  {seg.date ? ` · ${seg.date}` : ''}
                                </div>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-1 shrink-0">
                              {aiEnabled && hasAudioReady && (
                                <button
                                  type="button"
                                  disabled={isTranscribing}
                                  onClick={() => void handleTranscribeOne(rec.id, seg.id)}
                                  className={`h-6 px-2 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                                    seg.ld?.trim()
                                      ? 'border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10'
                                      : 'bg-[#0F5C6E] text-white'
                                  }`}
                                >
                                  <Sparkles className="w-3 h-3" />
                                  {isTranscribing ? 'Transcribing…' : seg.ld?.trim() ? 'Re-AI' : 'Transcribe'}
                                </button>
                              )}
                              {aiEnabled && hasAudioReady && seg.ld?.trim() && (
                                <button
                                  type="button"
                                  disabled={stampingKey === key}
                                  onClick={() => void handleAiStampVoiceNote(rec, seg)}
                                  title="AI timestamp existing voice-note transcript"
                                  className="h-6 px-2 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <Clock className="w-3 h-3" />
                                  {stampingKey === key ? 'Stamping…' : 'AI Stamp'}
                                </button>
                              )}
                              {aiEnabled && seg.ld?.trim() && (
                                <button
                                  type="button"
                                  disabled={translatingKey === key}
                                  onClick={() => void handleTranslateChatSeg(rec, seg)}
                                  title="Generate English & Hebrew translation on demand"
                                  className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <Languages className="w-3 h-3" />
                                  {translatingKey === key ? 'Translating…' : 'Translate'}
                                </button>
                              )}
                              {onOpenWordClipAligner && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenWordClipAligner({
                                      targetWord: '',
                                      recordingId: rec.id,
                                      segmentId: seg.id,
                                      audioFilename: audioObj.filename,
                                      audioUrl: audioObj.audioUrl,
                                      driveFileId: audioObj.driveFileId,
                                      speaker: seg.sender || rec.speaker || 'Grandma',
                                      contextLd: seg.ld,
                                      contextHe: seg.he,
                                      contextEn: seg.en,
                                    })
                                  }
                                  title="Define word boundary (AI/Waveform) & link to Glossary"
                                  className="h-6 px-2 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Scissors className="w-3 h-3" /> Clip
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingSegKey(key);
                                  setEditSegDraft({ ld: seg.ld || '', en: seg.en || '', he: seg.he || '' });
                                }}
                                title="Edit voice-note transcript"
                                className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" /> Edit
                              </button>
                              {(seg.ld?.trim() || (seg.words?.length ?? 0) > 0) &&
                                (confirmClearSegKey === key ? (
                                  <span className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => void handleClearSegTranscript(rec, seg)}
                                      className="h-6 px-1.5 rounded bg-amber-600 text-white text-[10.5px] font-medium cursor-pointer"
                                    >
                                      Clear Text
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmClearSegKey(null)}
                                      className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[10.5px] cursor-pointer"
                                    >
                                      Cancel
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmClearSegKey(key)}
                                    title="Clear transcription text & stamps"
                                    className="h-6 px-1.5 rounded border border-amber-400/70 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-[11px] inline-flex items-center cursor-pointer"
                                  >
                                    <Eraser className="w-3 h-3" />
                                  </button>
                                ))}
                              <button
                                type="button"
                                onClick={() => onOpenRecording(rec.id, seg.id)}
                                className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <AudioLines className="w-3 h-3" /> Audio
                              </button>
                              {confirmDeleteSegKey === key ? (
                                <span className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteSegFromRec(rec, seg)}
                                    className="h-6 px-1.5 rounded bg-red-600 text-white text-[10.5px] font-medium cursor-pointer"
                                  >
                                    Delete Clip
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteSegKey(null)}
                                    className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[10.5px] cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteSegKey(key)}
                                  title="Delete voice note"
                                  className="h-6 px-1.5 rounded border border-red-300/80 dark:border-red-900/60 text-red-700 dark:text-red-400 text-[11px] inline-flex items-center cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </div>
                          {editingSegKey === key ? (
                            <div className="pt-1.5 border-t border-[#ECEAE2] dark:border-[#232830] space-y-1.5">
                              <AutoResizeTextarea
                                dir={isHebrewDominant(editSegDraft.ld) ? 'rtl' : 'ltr'}
                                value={editSegDraft.ld}
                                onChange={(e) => setEditSegDraft((p) => ({ ...p, ld: e.target.value }))}
                                onKeyDown={(e) => {
                                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                    e.preventDefault();
                                    void handleSaveSegTranscriptEdit(rec, seg);
                                  }
                                  if (e.key === 'Escape') setEditingSegKey(null);
                                }}
                                autoFocus
                                placeholder="Naghada Lishan Didan transcript…"
                                className={`w-full px-2 py-1.5 rounded border border-[#0F5C6E] bg-white dark:bg-[#111315] text-xs leading-relaxed focus:outline-none ${
                                  isHebrewDominant(editSegDraft.ld) ? 'font-hebrew text-right' : ''
                                }`}
                              />
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleSaveSegTranscriptEdit(rec, seg)}
                                  className="h-6 px-2.5 rounded bg-[#0F5C6E] text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Check className="w-3 h-3" /> Save
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingSegKey(null)}
                                  className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : seg.ld?.trim() ? (() => {
                            const resolvedUWords = resolveSegmentWordStamps(seg, uSegCuts);
                            const uWordsForDisplay =
                              (seg.words && seg.words.length > 0) || uSegCuts.length > 0
                                ? resolvedUWords
                                : undefined;
                            const { baseDir: uBaseDir, runs: bidiRunsU } = buildBidiDisplayRuns(
                              key,
                              seg.ld,
                              uWordsForDisplay,
                            );
                            const isHebU = uBaseDir === 'rtl';
                            const selectedCutsForU =
                              selectedChatWordCut && selectedChatWordCut.segKey === key
                                ? uSegCuts.filter(
                                    (c) => foldClientSearch(c.target.surface) === selectedChatWordCut.wordFold,
                                  )
                                : [];
                            const activeChainsU = new Map<string, { maxActiveIdx: number; intensity: number }>();
                            const chainPlayRangesU = new Map<string, WordTiming>();
                            for (const run of bidiRunsU) {
                              for (const grp of run.groups) {
                                for (const sub of grp.subs) {
                                  if (!sub.chainId || typeof sub.chainIndex !== 'number') continue;
                                  const subFold = sub.clean ? foldClientSearch(sub.clean) : '';
                                  const chainFold = sub.chainRaw ? foldClientSearch(sub.chainRaw) : '';
                                  const matchedCut = subFold
                                    ? uSegCuts.find((c) => foldClientSearch(c.target.surface) === subFold)
                                    : undefined;
                                  const chainCut = chainFold
                                    ? uSegCuts.find((c) => foldClientSearch(c.target.surface) === chainFold)
                                    : undefined;
                                  const w = sub.timed;
                                  const candidateSpan: WordTiming | undefined = chainCut
                                    ? { word: sub.chainRaw || sub.display, start: chainCut.startSec, end: chainCut.endSec }
                                    : sub.chainTimed ||
                                      w ||
                                      (matchedCut
                                        ? { word: sub.display, start: matchedCut.startSec, end: matchedCut.endSec }
                                        : undefined);
                                  if (candidateSpan) {
                                    const prevSpan = chainPlayRangesU.get(sub.chainId);
                                    if (!prevSpan) {
                                      chainPlayRangesU.set(sub.chainId, { ...candidateSpan });
                                    } else {
                                      prevSpan.start = Math.min(prevSpan.start, candidateSpan.start);
                                      prevSpan.end = Math.max(prevSpan.end, candidateSpan.end);
                                    }
                                  }
                                  const karaoke = computeWordKaraokeState(
                                    chatCurTime,
                                    w?.start,
                                    w?.end,
                                    Boolean(w) && loadedKey === key,
                                  );
                                  const cutPlaying = Boolean(
                                    ((matchedCut && activePlayback?.attestation.id === matchedCut.id) ||
                                      (chainCut && activePlayback?.attestation.id === chainCut.id)) &&
                                      activePlayback?.playing,
                                  );
                                  const inst = cutPlaying ? 1 : karaoke.active ? karaoke.intensity : 0;
                                  if (inst > 0) {
                                    const prev = activeChainsU.get(sub.chainId);
                                    if (!prev || sub.chainIndex > prev.maxActiveIdx) {
                                      activeChainsU.set(sub.chainId, {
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
                            const renderUnlinkedTokenGroup = (group: DisplayTokenGroup) => {
                              if (group.isAnnotation) {
                                const isQ = group.rawText === '[?]';
                                return (
                                  <span
                                    className={`inline-block align-baseline px-1 py-0 rounded font-sans italic text-[11.5px] select-none ${
                                      isQ
                                        ? 'bg-[#FEF3C7] dark:bg-[#451A03] text-[#92400E] dark:text-[#FDE68A]'
                                        : 'bg-[#EFECE3]/80 dark:bg-[#232830] text-[#6C6960] dark:text-[#9CA3AF]'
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
                              const groupDir = group.dir === 'neutral' ? uBaseDir : group.dir;
                              const isSinglePlain =
                                group.subs.length === 1 &&
                                !group.subs[0].separatorBefore &&
                                !group.subs[0].separatorAfter;

                              const subStates = group.subs.map((sub) => {
                                const subFold = sub.clean ? foldClientSearch(sub.clean) : '';
                                const chainFold = sub.chainRaw ? foldClientSearch(sub.chainRaw) : '';
                                const matchedCut = subFold
                                  ? uSegCuts.find((c) => foldClientSearch(c.target.surface) === subFold)
                                  : undefined;
                                const chainCut = chainFold
                                  ? uSegCuts.find((c) => foldClientSearch(c.target.surface) === chainFold)
                                  : undefined;
                                const w = sub.timed;
                                const playTimed =
                                  (sub.chainId ? chainPlayRangesU.get(sub.chainId) : undefined) ||
                                  sub.chainTimed ||
                                  w;
                                const karaoke = computeWordKaraokeState(
                                  chatCurTime,
                                  w?.start,
                                  w?.end,
                                  Boolean(w) && loadedKey === key,
                                );
                                const cutPlaying = Boolean(
                                  ((matchedCut && activePlayback?.attestation.id === matchedCut.id) ||
                                    (chainCut && activePlayback?.attestation.id === chainCut.id)) &&
                                    activePlayback?.playing,
                                );
                                const isSelectedWord =
                                  selectedChatWordCut?.segKey === key &&
                                  ((Boolean(subFold) && selectedChatWordCut?.wordFold === subFold) ||
                                    (Boolean(chainFold) && selectedChatWordCut?.wordFold === chainFold));
                                return { sub, subFold, chainFold, matchedCut, chainCut, w, playTimed, karaoke, cutPlaying, isSelectedWord };
                              });

                              const renderSub = (st: (typeof subStates)[number], sIdx: number) => {
                                const { sub, subFold, chainFold, matchedCut, chainCut, w, playTimed, karaoke, cutPlaying, isSelectedWord } = st;
                                const clickable = Boolean(playTimed || w || matchedCut || chainCut);
                                const chainInfo = sub.chainId ? activeChainsU.get(sub.chainId) : undefined;
                                const cIdx = typeof sub.chainIndex === 'number' ? sub.chainIndex : sIdx;
                                const isPriorInChain = Boolean(chainInfo && chainInfo.maxActiveIdx > cIdx);
                                const showGlow = isPriorInChain || karaoke.active || cutPlaying;
                                const glowIntensity = cutPlaying
                                  ? 1
                                  : isPriorInChain
                                    ? Math.max(chainInfo!.intensity, karaoke.intensity)
                                    : karaoke.intensity;
                                const sweepProgress = isPriorInChain
                                  ? 1
                                  : cutPlaying
                                    ? Math.max(0, Math.min(1, activePlayback?.progress ?? 1))
                                    : karaoke.progress;

                                if (!clickable && !showGlow) {
                                  return (
                                    <span dir={sub.dir} className={group.subs.length > 1 ? 'px-0.5' : ''}>
                                      {sub.display}
                                    </span>
                                  );
                                }
                                if (!clickable) {
                                  return (
                                    <span
                                      dir={sub.dir}
                                      className={`inline-block relative align-baseline ${
                                        group.subs.length > 1 ? 'px-0.5' : 'px-1'
                                      } rounded text-[#0A4A5A] dark:text-[#BAE6FD]`}
                                    >
                                      <span
                                        className="pointer-events-none absolute inset-0"
                                        style={{ opacity: glowIntensity }}
                                      >
                                        <span className="absolute bottom-0 inset-x-0 h-[2px] bg-[#0F5C6E] dark:bg-[#38BDF8] rounded-full" />
                                      </span>
                                      <span className="relative">{sub.display}</span>
                                    </span>
                                  );
                                }
                                return (
                                  <button
                                    type="button"
                                    dir={sub.dir}
                                    onClick={() => {
                                      const activeCut = sub.chainId ? chainCut || matchedCut : matchedCut;
                                      const activeFold = sub.chainId ? (chainCut ? chainFold : subFold) : subFold;
                                      if (activeCut && activeFold) {
                                        setSelectedChatWordCut({
                                          segKey: key,
                                          wordFold: activeFold,
                                          wordLabel: sub.clean || sub.display,
                                        });
                                      } else {
                                        setSelectedChatWordCut(null);
                                      }
                                      if (sub.chainId && playTimed) {
                                        if (chainCut && !(playingKey === key && audioRef.current && !audioRef.current.paused)) {
                                          if (cutPlaying) stopPlayback();
                                          else playAttestation(chainCut);
                                        } else {
                                          void handleChatPlayWordSmart(
                                            key,
                                            rec,
                                            seg,
                                            audioObj,
                                            playTimed.start,
                                            playTimed.end,
                                            sub.chainRaw || sub.clean || sub.display,
                                          );
                                        }
                                      } else if (matchedCut && subFold) {
                                        if (playingKey === key && audioRef.current && !audioRef.current.paused) {
                                          void handleChatPlayWordSmart(
                                            key,
                                            rec,
                                            seg,
                                            audioObj,
                                            matchedCut.startSec,
                                            matchedCut.endSec,
                                            sub.clean || sub.display,
                                          );
                                        } else if (cutPlaying) {
                                          stopPlayback();
                                        } else {
                                          playAttestation(matchedCut);
                                        }
                                      } else if (w) {
                                        void handleChatPlayWordSmart(
                                          key,
                                          rec,
                                          seg,
                                          audioObj,
                                          w.start,
                                          w.end,
                                          sub.clean || sub.display,
                                        );
                                      }
                                    }}
                                    title={
                                      sub.chainRaw && playTimed
                                        ? `Play chain "${sub.chainRaw}" (${playTimed.start.toFixed(2)}s–${playTimed.end.toFixed(2)}s)`
                                        : matchedCut
                                          ? `Saved cut (${matchedCut.startSec.toFixed(2)}s–${matchedCut.endSec.toFixed(2)}s) · Click to play & view cuts`
                                          : w
                                            ? `${w.start.toFixed(2)}s–${w.end.toFixed(2)}s · Click to jump`
                                            : undefined
                                    }
                                    className={`inline-block relative align-baseline ${
                                      group.subs.length > 1 ? 'px-0.5' : 'px-1'
                                    } rounded transition-colors duration-150 cursor-pointer ${
                                      showGlow
                                        ? 'text-[#0A4A5A] dark:text-[#BAE6FD]'
                                        : isSelectedWord
                                          ? 'bg-[#0F5C6E]/15 dark:bg-[#38BDF8]/20 text-[#0A4A5A] dark:text-[#BAE6FD]'
                                          : matchedCut || chainCut
                                            ? 'underline decoration-dotted decoration-[#0F5C6E]/80 dark:decoration-[#38BDF8]/80 underline-offset-2 hover:bg-[#0F5C6E]/12 dark:hover:bg-[#38BDF8]/15'
                                            : 'hover:bg-[#0F5C6E]/12 dark:hover:bg-[#38BDF8]/15'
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
                                );
                              };
                              if (isSinglePlain) {
                                return (
                                  <span className={langFontCls}>
                                    {renderSub(subStates[0], 0)}
                                  </span>
                                );
                              }
                              return (
                                <span dir={groupDir} className={`inline-flex items-baseline whitespace-nowrap ${langFontCls}`}>
                                  {subStates.map((st, sIdx) => {
                                    const chainInfo = st.sub.chainId ? activeChainsU.get(st.sub.chainId) : undefined;
                                    const cIdx = typeof st.sub.chainIndex === 'number' ? st.sub.chainIndex : sIdx;
                                    const hyphenBeforeLit = Boolean(
                                      st.sub.separatorBefore && cIdx > 0 && chainInfo && chainInfo.maxActiveIdx >= cIdx,
                                    );
                                    const hyphenAfterLit = Boolean(
                                      st.sub.separatorAfter && chainInfo && chainInfo.maxActiveIdx > cIdx,
                                    );
                                    return (
                                      <span key={`${group.key}-u-${sIdx}`} className="inline-flex items-baseline">
                                        {st.sub.separatorBefore && (
                                          <span
                                            className={`relative select-none transition-colors duration-150 ${
                                              hyphenBeforeLit ? 'text-[#0A4A5A] dark:text-[#BAE6FD]' : 'text-[#8A867C]'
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
                                            <span className="relative">{st.sub.separatorBefore}</span>
                                          </span>
                                        )}
                                        {renderSub(st, sIdx)}
                                        {st.sub.separatorAfter && (
                                          <span
                                            className={`relative select-none transition-colors duration-150 ${
                                              hyphenAfterLit ? 'text-[#0A4A5A] dark:text-[#BAE6FD]' : 'text-[#8A867C]'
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
                                            <span className="relative">{st.sub.separatorAfter}</span>
                                          </span>
                                        )}
                                      </span>
                                    );
                                  })}
                                </span>
                              );
                            };
                            return (
                              <div className="pt-1 border-t border-[#ECEAE2] dark:border-[#232830] space-y-1">
                                <div
                                  dir={uBaseDir}
                                  className={`font-lang-scaled text-[13px] text-[#171614] dark:text-white leading-[1.75] break-words ${
                                    isHebU ? 'text-right' : 'text-left'
                                  }`}
                                >
                                  {bidiRunsU.map((run) => {
                                    if (run.isLineBreak) {
                                      return <br key={run.key} />;
                                    }
                                    const runContent = run.groups.map((group, gIdx) => (
                                      <Fragment key={group.key}>
                                        {gIdx > 0 && !group.noSpaceBefore ? ' ' : null}
                                        {renderUnlinkedTokenGroup(group)}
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
                                                ? `Code-switch: ${runLangMeta.label}`
                                                : `Language span: ${run.langCode}`
                                            }
                                            className={`inline border rounded-[4px] py-[1px] px-0.5 [box-decoration-break:clone] ${theme.frameClass} ${runLangMeta?.fontClass || ''}`}
                                          >
                                            <span
                                              aria-hidden="true"
                                              className={`inline-block align-baseline px-1 py-0 me-1 border-e font-mono text-[9px] font-bold uppercase tracking-wider leading-[1.45] rounded-s-[3px] select-none ${theme.startTagClass}`}
                                            >
                                              {shortLabel}
                                            </span>
                                            {runContent}
                                            <span
                                              aria-hidden="true"
                                              className={`inline-block align-baseline px-1 ms-1 border-s font-mono text-[8.5px] font-semibold uppercase tracking-wider leading-[1.45] select-none ${theme.endCapClass}`}
                                            >
                                              /{shortLabel}
                                            </span>
                                          </bdi>
                                        </Fragment>
                                      );
                                    }
                                    if (run.dir !== uBaseDir) {
                                      return (
                                        <Fragment key={run.key}>
                                          {run.spaceBefore ? ' ' : null}
                                          {run.leadingPunctBeforeRun || null}
                                          <bdi dir={run.dir} className="font-lang">
                                            {runContent}
                                          </bdi>
                                          {run.trailingPunctAfterRun || null}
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
                                {selectedCutsForU.length > 0 && (
                                  <div className="pt-1 flex flex-wrap items-center gap-1">
                                    <span className="text-[10px] font-mono text-[#0F5C6E] dark:text-[#38BDF8]">
                                      {selectedChatWordCut?.wordLabel}:
                                    </span>
                                    {selectedCutsForU.map((cut) => {
                                      const cutPlaying =
                                        activePlayback?.attestation.id === cut.id && activePlayback.playing;
                                      return (
                                        <span key={cut.id} className="inline-flex items-center">
                                          <button
                                            type="button"
                                            onClick={() => (cutPlaying ? stopPlayback() : playAttestation(cut))}
                                            className={`h-5 px-1.5 rounded-l border text-[10.5px] font-mono inline-flex items-center gap-1 cursor-pointer ${
                                              cutPlaying
                                                ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white'
                                                : 'border-[#0F5C6E]/35 bg-[#FAF9F5] dark:bg-[#111315] text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10'
                                            }`}
                                          >
                                            <Play className="w-2.5 h-2.5 fill-current" />
                                            {cut.startSec.toFixed(2)}–{cut.endSec.toFixed(2)}s
                                          </button>
                                          {onOpenWordClipAligner && (
                                            <button
                                              type="button"
                                              onClick={() => onOpenWordClipAligner({ attestation: cut })}
                                              title="Trim or edit cut"
                                              className="h-5 px-1 border border-l-0 border-[#0F5C6E]/35 bg-[#FAF9F5] dark:bg-[#111315] text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 inline-flex items-center cursor-pointer"
                                            >
                                              <Scissors className="w-2.5 h-2.5" />
                                            </button>
                                          )}
                                          {deleteAttestation && (
                                            <button
                                              type="button"
                                              onClick={() => void deleteAttestation(cut.id)}
                                              title="Delete cut"
                                              className="h-5 px-1 rounded-r border border-l-0 border-[#0F5C6E]/35 bg-[#FAF9F5] dark:bg-[#111315] text-[#8A867C] hover:text-red-500 inline-flex items-center cursor-pointer"
                                            >
                                              <Trash2 className="w-2.5 h-2.5" />
                                            </button>
                                          )}
                                        </span>
                                      );
                                    })}
                                    <button
                                      type="button"
                                      onClick={() => setSelectedChatWordCut(null)}
                                      className="p-0.5 text-[#8A867C] hover:text-[#171614] dark:hover:text-white cursor-pointer"
                                      title="Close cuts"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  </div>
                                )}
                                {seg.he && (
                                  <div className="flex items-start justify-between gap-1.5 group">
                                    <div dir="rtl" className="font-hebrew text-[#57544C] dark:text-[#9CA3AF] flex-1">
                                      {seg.he}
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteChatTranslation(rec, seg, 'he')}
                                      title="Delete Hebrew translation"
                                      className="p-0.5 text-[#8A867C] hover:text-red-500 opacity-60 group-hover:opacity-100 cursor-pointer shrink-0"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  </div>
                                )}
                                {seg.en && (
                                  <div className="flex items-start justify-between gap-1.5 group">
                                    <div className="text-[#57544C] dark:text-[#9CA3AF] flex-1">{seg.en}</div>
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteChatTranslation(rec, seg, 'en')}
                                      title="Delete English translation"
                                      className="p-0.5 text-[#8A867C] hover:text-red-500 opacity-60 group-hover:opacity-100 cursor-pointer shrink-0"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })() : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {shownMessages.length === 0 && unlinkedVoiceNotes.length === 0 && (
                <div className="py-10 text-center text-xs text-[#6C6960]">
                  No messages or recordings match the current filter.
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
