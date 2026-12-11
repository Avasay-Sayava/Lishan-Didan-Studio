import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines,
  Check,
  CheckCircle2,
  FolderOpen,
  Inbox,
  MessageSquare,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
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
} from '../../shared/types';
import { api, resolvePlayableAudio } from '../lib/api';
import {
  getSegmentAudioCandidates,
  getSegmentAudioRef,
  isAudioFilename,
  isWhatsAppChatText,
  localStore,
} from '../lib/localStore';

interface ChatViewProps {
  messages: WhatsAppMessage[];
  transcripts: TranscriptRecording[];
  stagingPendingCount: number;
  jobs: BatchJobStatus[];
  aiEnabled: boolean;
  onOpenRecording: (recordingId: string, segmentId?: string) => void;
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
  onOpenStaging,
  onRefreshBootstrap,
  onNotify,
}: ChatViewProps) {
  const [selectedMonth, setSelectedMonth] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'audio' | 'untranscribed' | 'unanalyzed'>('all');
  const [senderFilter, setSenderFilter] = useState<string>('all');
  const [visibleLimit, setVisibleLimit] = useState(150);

  // Import state
  const [importBusy, setImportBusy] = useState(false);
  const [importProgress, setImportProgress] = useState('');
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [confirmClearChat, setConfirmClearChat] = useState(false);

  // Month recording inline rename / delete
  const [renamingRecId, setRenamingRecId] = useState<string | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [confirmDeleteRecId, setConfirmDeleteRecId] = useState<string | null>(null);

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

  // Inline audio player state
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [audioSet, setAudioSet] = useState<Set<string>>(new Set());

  useEffect(() => {
    void api.getAudioFilenameSet().then(setAudioSet);
  }, [transcripts, messages.length]);

  useEffect(() => {
    setVisibleLimit(150);
  }, [selectedMonth, search, filterMode, senderFilter]);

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

  const filteredMessages = useMemo(() => {
    const q = search.trim().toLowerCase();
    return messages.filter((m) => {
      if (selectedMonth !== 'all' && (m.month || 'undated') !== selectedMonth) return false;
      if (senderFilter !== 'all' && m.sender !== senderFilter) return false;
      const linked = resolveLinkedAudio(m);
      if (filterMode === 'audio' && !m.audioFilename && !linked) return false;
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
  }, [messages, selectedMonth, senderFilter, filterMode, search, segmentIndex]);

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
    const src = await resolvePlayableAudio(ref);
    if (!src) {
      onNotify(`Audio file "${ref.filename || key}" not loaded locally — click Attach Audio or Import Folder.`, 'error');
      return;
    }
    try {
      el.src = src;
      await el.play();
      setPlayingKey(key);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Playback failed', 'error');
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
      onNotify(err instanceof Error ? err.message : 'Transcription failed', 'error');
    } finally {
      setTranscribingKey(null);
    }
  };

  const handleAttachAudioToMsg = async (msg: WhatsAppMessage, file: File) => {
    try {
      const linked = resolveLinkedAudio(msg);
      if (linked) {
        await api.linkAudioFileToSegment(linked.rec.id, linked.seg.id, file);
      } else {
        await api.importAudioFiles([file], { createUnmatched: true, source: 'whatsapp', speaker: msg.sender });
      }
      onRefreshBootstrap();
      onNotify(`Attached "${file.name}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not attach audio', 'error');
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
            return (
              <div
                key={row.month}
                className={`px-2.5 py-1.5 space-y-1 ${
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
                  <button
                    type="button"
                    onClick={() => setSelectedMonth(row.month)}
                    className="w-full text-left flex items-center justify-between gap-1.5 cursor-pointer"
                  >
                    <span
                      className={`truncate ${
                        active ? 'font-semibold text-[#0F5C6E] dark:text-[#38BDF8]' : 'font-medium'
                      }`}
                    >
                      {rec?.title || (row.month === 'undated' ? 'Undated' : row.month)}
                    </span>
                    <span className="font-mono text-[10px] text-[#6C6960] dark:text-[#8E959E] shrink-0 tabular-nums">
                      {row.msgCount > 0 ? `${row.msgCount}m` : ''}
                      {row.msgCount > 0 && row.clipTotal > 0 ? ' · ' : ''}
                      {row.clipTotal > 0 ? `${row.clipTranscribed}/${row.clipTotal}♪` : ''}
                    </span>
                  </button>
                )}

                {rec && !isRenaming && (
                  <div className="flex items-center gap-1 text-[10px]">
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
                        setConfirmDeleteRecId(null);
                      }}
                      className="px-1.5 py-0.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-0.5 cursor-pointer"
                    >
                      <Pencil className="w-2.5 h-2.5" /> Rename
                    </button>
                    {confirmDeleteRecId === rec.id ? (
                      <>
                        <button
                          type="button"
                          onClick={async () => {
                            await api.deleteTranscript(rec.id);
                            setConfirmDeleteRecId(null);
                            onRefreshBootstrap();
                            onNotify(`Deleted "${rec.title}" (⌘Z to undo)`);
                          }}
                          className="px-1.5 py-0.5 rounded bg-red-600 text-white cursor-pointer"
                        >
                          Del
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteRecId(null)}
                          className="px-1 py-0.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] cursor-pointer"
                        >
                          No
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteRecId(rec.id)}
                        className="px-1.5 py-0.5 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 cursor-pointer"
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
          </div>

          <button
            type="button"
            onClick={onOpenStaging}
            className="h-7 px-2.5 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 font-medium inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <Inbox className="w-3.5 h-3.5" /> Staging ({stagingPendingCount})
          </button>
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
                const hasAudioReady = linked
                  ? localStore.hasSegmentAudioInSet(linked.seg, audioSet)
                  : msg.audioFilename
                    ? audioSet.has(msg.audioFilename) ||
                      audioSet.has(msg.audioFilename.toLowerCase()) ||
                      Boolean(waTokenOf(msg.audioFilename) && audioSet.has(`wa:${waTokenOf(msg.audioFilename)}`))
                    : false;
                const playKey = linked ? `${linked.rec.id}::${linked.seg.id}` : msg.id;
                const isPlaying = playingKey === playKey;
                const isTranscribing = linked ? transcribingKey === `${linked.rec.id}::${linked.seg.id}` : false;
                const isQuickStaging = stagingMsgId === msg.id;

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
                          {msg.analyzed && (
                            <span
                              title="Analyzed by AI"
                              className="inline-flex items-center gap-0.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-400"
                            >
                              <CheckCircle2 className="w-3 h-3" /> Analyzed
                            </span>
                          )}
                        </div>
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
                      </div>

                      {/* Message Text */}
                      {msg.text && (
                        <div
                          dir="auto"
                          className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[#171614] dark:text-[#ECEEEB]"
                        >
                          {msg.text}
                        </div>
                      )}

                      {/* Inline Attached Voice Note / Recording Card */}
                      {(msg.audioFilename || linked) && audioRefObj && (
                        <div className="p-2 rounded border border-[#0F5C6E]/30 dark:border-[#38BDF8]/30 bg-[#FAF9F5] dark:bg-[#111315] space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <button
                                type="button"
                                onClick={() => void handleTogglePlay(playKey, audioRefObj)}
                                className={`h-7 px-2.5 rounded text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0 ${
                                  hasAudioReady
                                    ? 'bg-[#0F5C6E] hover:bg-[#0C4A59]'
                                    : 'bg-[#8A867C] hover:bg-[#6C6960]'
                                }`}
                              >
                                {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                                {isPlaying ? 'Pause' : 'Play'}
                              </button>
                              <span className="font-mono text-[11px] truncate text-[#171614] dark:text-[#ECEEEB]">
                                {audioRefObj.filename || msg.audioFilename}
                              </span>
                              {!hasAudioReady && (
                                <span className="font-mono text-[10px] text-[#B45309] dark:text-[#FBBF24]">
                                  (audio not attached)
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1 shrink-0">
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
                              {aiEnabled && linked && hasAudioReady && !linked.seg.ld?.trim() && (
                                <button
                                  type="button"
                                  disabled={isTranscribing}
                                  onClick={() => void handleTranscribeOne(linked.rec.id, linked.seg.id)}
                                  className="h-6 px-2 rounded bg-[#0F5C6E] text-white text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <Sparkles className="w-3 h-3" />
                                  {isTranscribing ? 'Transcribing…' : 'Transcribe'}
                                </button>
                              )}
                              {linked && (
                                <button
                                  type="button"
                                  onClick={() => onOpenRecording(linked.rec.id, linked.seg.id)}
                                  className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <AudioLines className="w-3 h-3" /> Open in Audio
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Inline Transcript of Voice Note */}
                          {linked?.seg.ld?.trim() && (
                            <div className="pt-1 border-t border-[#E4E1D8] dark:border-[#252A30] space-y-0.5 text-xs">
                              <div className="font-medium text-[#171614] dark:text-white">{linked.seg.ld}</div>
                              {linked.seg.he && (
                                <div dir="rtl" className="font-hebrew text-[#57544C] dark:text-[#9CA3AF]">
                                  {linked.seg.he}
                                </div>
                              )}
                              {linked.seg.en && (
                                <div className="text-[#57544C] dark:text-[#9CA3AF]">{linked.seg.en}</div>
                              )}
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
                            <div className="flex items-center gap-1 shrink-0">
                              {aiEnabled && hasAudioReady && !seg.ld?.trim() && (
                                <button
                                  type="button"
                                  disabled={isTranscribing}
                                  onClick={() => void handleTranscribeOne(rec.id, seg.id)}
                                  className="h-6 px-2 rounded bg-[#0F5C6E] text-white text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <Sparkles className="w-3 h-3" />
                                  {isTranscribing ? 'Transcribing…' : 'Transcribe'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => onOpenRecording(rec.id, seg.id)}
                                className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <AudioLines className="w-3 h-3" /> Open in Audio
                              </button>
                            </div>
                          </div>
                          {seg.ld?.trim() && (
                            <div className="pt-1 border-t border-[#ECEAE2] dark:border-[#232830] space-y-0.5">
                              <div className="font-medium text-[#171614] dark:text-white">{seg.ld}</div>
                              {seg.he && (
                                <div dir="rtl" className="font-hebrew text-[#57544C] dark:text-[#9CA3AF]">
                                  {seg.he}
                                </div>
                              )}
                              {seg.en && <div className="text-[#57544C] dark:text-[#9CA3AF]">{seg.en}</div>}
                            </div>
                          )}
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
