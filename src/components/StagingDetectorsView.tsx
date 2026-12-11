import { useEffect, useMemo, useState } from 'react';
import {
  AudioLines,
  Check,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  GitMerge,
  Link2,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  BatchJobStatus,
  DetectorReport,
  RootEntry,
  StagingCandidate,
  TranscriptRecording,
  WordEntry,
} from '../../shared/types';
import { api } from '../lib/api';
import { isAudioFilename } from '../lib/localStore';
import type { EntityIndex } from '../lib/entityResolver';
import { EntityRefLink } from './EntityRefLink';

interface StagingDetectorsViewProps {
  words: WordEntry[];
  roots: RootEntry[];
  staging: StagingCandidate[];
  transcripts: TranscriptRecording[];
  resolver: EntityIndex;
  jobs: BatchJobStatus[];
  aiEnabled: boolean;
  onOpenEntry: (type: 'word' | 'root', id: string) => void;
  onOpenRecording: (recordingId: string) => void;
  onOpenChat?: () => void;
  onRefreshBootstrap: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const POS_OPTIONS = [
  '',
  'noun',
  'verb',
  'adjective',
  'adverb',
  'preposition',
  'pronoun',
  'particle',
  'conjunction',
  'numeral',
  'interjection',
  'expression',
];

export function StagingDetectorsView({
  words,
  roots,
  staging,
  transcripts,
  resolver,
  jobs,
  aiEnabled,
  onOpenEntry,
  onOpenRecording,
  onOpenChat,
  onRefreshBootstrap,
  onNotify,
}: StagingDetectorsViewProps) {
  const [subTab, setSubTab] = useState<'queue' | 'whatsapp' | 'detectors'>('queue');
  const [detectorTab, setDetectorTab] = useState<'duplicates' | 'roots' | 'cf' | 'schema' | 'unindexed' | 'dismissed'>('duplicates');
  const [report, setReport] = useState<DetectorReport | null>(null);
  const [dismissedList, setDismissedList] = useState<Array<{ key: string; category: string; created_at: string }>>([]);
  const [loadingDetectors, setLoadingDetectors] = useState(false);

  // Staging Queue state
  const [queueFilter, setQueueFilter] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showAddRow, setShowAddRow] = useState(false);
  const [newDraft, setNewDraft] = useState({
    word: '',
    entryType: 'word' as 'word' | 'root',
    pos: 'noun',
    gender: '',
    plural: '',
    rootGuess: '',
    meaning_en: '',
    meaning_he: '',
    notes: '',
  });

  // WhatsApp Folder state
  const [waChatFile, setWaChatFile] = useState<{ name: string; text: string } | null>(null);
  const [waPasteText, setWaPasteText] = useState('');
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [waAudioFiles, setWaAudioFiles] = useState<File[]>([]);
  const [waIgnoredCount, setWaIgnoredCount] = useState(0);
  const [minYear, setMinYear] = useState(2025);
  const [includeHebOnly, setIncludeHebOnly] = useState(false);
  const [importVoiceNotes, setImportVoiceNotes] = useState(true);
  const [waBusy, setWaBusy] = useState(false);
  const [waProgress, setWaProgress] = useState<{ done: number; total: number } | null>(null);
  const [waSummary, setWaSummary] = useState('');
  const [waVoiceFilter, setWaVoiceFilter] = useState<'untranscribed' | 'all'>('untranscribed');
  const [waProvider, setWaProvider] = useState<'gemini' | 'groq'>('gemini');
  const [autoStageOnTranscribe, setAutoStageOnTranscribe] = useState(true);
  const [renamingWaId, setRenamingWaId] = useState<string | null>(null);
  const [renameWaTitle, setRenameWaTitle] = useState('');
  const [confirmDeleteWaId, setConfirmDeleteWaId] = useState<string | null>(null);

  const loadDetectors = async () => {
    setLoadingDetectors(true);
    try {
      const [rep, dism] = await Promise.all([api.detectors(), api.dismissedList()]);
      setReport(rep);
      setDismissedList(dism);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Detector scan failed', 'error');
    } finally {
      setLoadingDetectors(false);
    }
  };

  useEffect(() => {
    if (subTab === 'detectors' && !report) {
      void loadDetectors();
    }
  }, [subTab]);

  useEffect(() => {
    if (report) void loadDetectors();
  }, [words.length, roots.length]);

  const handleMerge = async (entryType: 'word' | 'root', keepId: string, dropId: string) => {
    try {
      await api.mergeEntries(entryType, keepId, dropId);
      onRefreshBootstrap();
      await loadDetectors();
      onNotify(`Merged ${dropId} into ${keepId}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Merge failed', 'error');
    }
  };

  const handleLinkRoot = async (wordId: string, rootId: string, stem?: string) => {
    const w = words.find((x) => x.id === wordId);
    if (!w) return;
    try {
      const ref = stem ? `${stem} ${rootId}` : rootId;
      await api.saveWord({ ...w, root: ref });
      onRefreshBootstrap();
      await loadDetectors();
      onNotify(`Linked ${w.word} → ${ref}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Link failed', 'error');
    }
  };

  const handleFixCfGap = async (sourceId: string, targetId: string, relation?: string) => {
    const sw = words.find((x) => x.id === sourceId);
    const sr = roots.find((x) => x.id === sourceId);
    const item = relation ? { id: targetId, relation } : targetId;
    try {
      if (sw) {
        await api.saveWord({ ...sw, cf: [...(sw.cf || []), item] });
      } else if (sr) {
        await api.saveRoot({ ...sr, cf: [...(sr.cf || []), item] });
      }
      onRefreshBootstrap();
      await loadDetectors();
      onNotify(`Linked ${sourceId} ↔ ${targetId}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Link failed', 'error');
    }
  };

  const handlePromoteStaging = async (item: StagingCandidate) => {
    try {
      if (item.entryType === 'root') {
        const { root } = await api.saveRoot({
          id: '',
          root: item.word,
          stems: [
            {
              id: '',
              stem: 'I',
              bases: {},
              meanings: [
                {
                  id: '',
                  transitivity: 'transitive',
                  meaning_en: item.meaning_en || '',
                  meaning_he: item.meaning_he || '',
                },
              ],
            },
          ],
        });
        await api.saveStaging({ ...item, status: 'approved' });
        onRefreshBootstrap();
        onNotify(`Promoted root ${root.root}`);
      } else {
        const { word } = await api.saveWord({
          id: '',
          word: item.word,
          pos: item.pos || 'noun',
          gender: item.gender || undefined,
          root: item.rootGuess || undefined,
          forms: item.plural ? { plural: item.plural } : undefined,
          meanings: [{ id: '', meaning_en: item.meaning_en || '', meaning_he: item.meaning_he || '' }],
        });
        if (item.notes) {
          await api.saveEntryMeta(word.id, {
            dialectTags: [],
            semanticDomains: [],
            academicNote: item.notes,
          });
        }
        await api.saveStaging({ ...item, status: 'approved' });
        onRefreshBootstrap();
        onNotify(`Promoted ${word.word}`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Promote failed', 'error');
    }
  };

  const handleAddManualStaging = async () => {
    if (!newDraft.word.trim()) return;
    try {
      await api.saveStaging({
        ...newDraft,
        source: 'manual',
        status: 'pending',
      });
      setNewDraft({
        word: '',
        entryType: 'word',
        pos: 'noun',
        gender: '',
        plural: '',
        rootGuess: '',
        meaning_en: '',
        meaning_he: '',
        notes: '',
      });
      setShowAddRow(false);
      onRefreshBootstrap();
      onNotify('Added to Staging');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Add failed', 'error');
    }
  };

  const handleImportStagingFile = async (files: FileList) => {
    try {
      let totalAdded = 0;
      let totalParsed = 0;
      for (const f of Array.from(files)) {
        const text = await f.text();
        const res = await api.importStagingFile(text, f.name);
        totalAdded += res.added;
        totalParsed += res.total;
      }
      onRefreshBootstrap();
      onNotify(
        `Imported ${totalAdded} staging item(s)${
          totalParsed > totalAdded ? ` (${totalParsed - totalAdded} already in queue)` : ''
        }`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Staging import failed', 'error');
    }
  };

  const handleImportDismissedFile = async (files: FileList) => {
    try {
      let totalAdded = 0;
      let totalParsed = 0;
      for (const f of Array.from(files)) {
        const text = await f.text();
        const res = await api.importDismissedFile(text, f.name);
        totalAdded += res.added;
        totalParsed += res.total;
      }
      onRefreshBootstrap();
      await loadDetectors();
      onNotify(
        `Imported ${totalAdded} dismissed flag(s)${
          totalParsed > totalAdded ? ` (${totalParsed - totalAdded} already dismissed)` : ''
        }`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Dismissed import failed', 'error');
    }
  };

  const handleSelectWhatsAppFiles = async (fileList: FileList) => {
    const files = Array.from(fileList);
    const audios: File[] = [];
    let chatCandidate: File | null = null;
    let ignored = 0;

    for (const f of files) {
      const lower = f.name.toLowerCase();
      if (isAudioFilename(f.name)) {
        audios.push(f);
      } else if (lower.endsWith('.txt') && lower !== 'tree.txt') {
        // Prefer WhatsApp Chat*.txt or _chat.txt over random .txt files
        if (!chatCandidate || /whatsapp|_chat/i.test(f.name)) {
          chatCandidate = f;
        }
      } else {
        ignored++;
      }
    }

    if (chatCandidate) {
      const text = await chatCandidate.text();
      setWaChatFile({ name: chatCandidate.name, text });
    }
    setWaAudioFiles(audios);
    setWaIgnoredCount(ignored);
    setWaSummary('');
  };

  const handleRunWhatsAppImport = async () => {
    const text = waChatFile?.text || waPasteText;
    if (!text.trim() && waAudioFiles.length === 0) return;
    setWaBusy(true);
    setWaProgress(waAudioFiles.length ? { done: 0, total: waAudioFiles.length } : null);
    try {
      const res = await api.importWhatsAppFolder({
        text,
        audioFiles: waAudioFiles,
        minYear,
        includeHebrewOnly: includeHebOnly,
        saveToStaging: true,
        importVoiceNotes,
        onProgress: (done, total) => setWaProgress({ done, total }),
      });
      const parts: string[] = [];
      if (res.totalMessages > 0) {
        parts.push(`${res.candidatesAdded} staged from ${res.filteredMessages} msgs (${res.skippedExisting} already in glossary)`);
      }
      if (res.voiceNotesImported > 0 || res.voiceNotesLinkedToChat > 0) {
        parts.push(`${res.voiceNotesImported} new voice notes (${res.voiceNotesLinkedToChat} matched to chat sender/context)`);
      }
      setWaSummary(parts.join(' · ') || 'Import finished.');
      setWaPasteText('');
      setWaAudioFiles([]);
      setWaChatFile(null);
      onRefreshBootstrap();
      onNotify(parts.join(' · ') || 'WhatsApp import complete');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'WhatsApp import failed', 'error');
    } finally {
      setWaBusy(false);
      setWaProgress(null);
    }
  };

  const pendingStaging = useMemo(() => {
    const q = queueFilter.trim().toLowerCase();
    return staging.filter((s) => {
      if (s.status !== 'pending') return false;
      if (!q) return true;
      return (
        s.word.toLowerCase().includes(q) ||
        (s.meaning_en || '').toLowerCase().includes(q) ||
        (s.meaning_he || '').includes(q) ||
        (s.sourceMeta || '').toLowerCase().includes(q)
      );
    });
  }, [staging, queueFilter]);

  const totalPending = useMemo(() => staging.filter((s) => s.status === 'pending').length, [staging]);

  const waRecordings = useMemo(() => {
    return transcripts
      .filter((t) => t.source === 'whatsapp' || Boolean(t.month) || /^(?:wa_|ptt-|aud-)/i.test(t.id))
      .sort((a, b) => (b.month || b.title).localeCompare(a.month || a.title));
  }, [transcripts]);

  const legacySingleWaCount = useMemo(
    () =>
      waRecordings.filter(
        (t) => !t.month && /(?:PTT|AUD)-\d{8}-WA\d+/i.test(`${t.id} ${t.local_filename || ''} ${t.title || ''}`),
      ).length,
    [waRecordings],
  );

  const countUntranscribedInRec = (t: TranscriptRecording): number => {
    if ((t.segments || []).length === 0) return 1;
    return t.segments.filter((s) => !s.ld?.trim()).length;
  };

  const countClipsInRec = (t: TranscriptRecording): number => Math.max(1, (t.segments || []).length);

  const waTotalClips = useMemo(
    () => waRecordings.reduce((acc, r) => acc + countClipsInRec(r), 0),
    [waRecordings],
  );
  const waUntranscribedClips = useMemo(
    () => waRecordings.reduce((acc, r) => acc + countUntranscribedInRec(r), 0),
    [waRecordings],
  );
  const waRecsWithUntranscribed = useMemo(
    () => waRecordings.filter((r) => countUntranscribedInRec(r) > 0),
    [waRecordings],
  );
  const visibleWaRecs = waVoiceFilter === 'untranscribed' ? waRecsWithUntranscribed : waRecordings;

  const activeJobs = jobs.filter(
    (j) =>
      (j.kind === 'enrich_staging' || j.kind === 'transcribe_whatsapp') &&
      (j.status === 'running' || j.status === 'paused'),
  );

  const detectorTotal = report
    ? report.duplicates.length +
      report.rootMatches.length +
      report.cfGaps.length +
      report.schemaIssues.length +
      report.unindexedTokens.length
    : 0;

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#F6F5F0] dark:bg-[#111315] overflow-hidden">
      {/* Top Bar */}
      <div className="px-3 py-1.5 border-b border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#15181C] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="inline-flex rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#EFECE3] dark:bg-[#1C2026] p-0.5 text-xs">
          {(
            [
              ['queue', 'Queue', totalPending],
              ['whatsapp', 'WhatsApp Folder', waRecordings.length],
              ['detectors', 'Detectors', detectorTotal],
            ] as const
          ).map(([k, lbl, cnt]) => (
            <button
              key={k}
              type="button"
              onClick={() => setSubTab(k)}
              className={`px-2.5 py-1 rounded-sm font-medium cursor-pointer ${
                subTab === k
                  ? 'bg-white dark:bg-[#272D35] text-[#171614] dark:text-white shadow-xs'
                  : 'text-[#6C6960] dark:text-[#8E959E]'
              }`}
            >
              {lbl} <span className="font-mono text-[11px] opacity-75">{cnt}</span>
            </button>
          ))}
        </div>

        {/* Contextual Actions */}
        <div className="flex items-center gap-1.5 text-xs">
          {subTab === 'queue' && (
            <>
              <input
                value={queueFilter}
                onChange={(e) => setQueueFilter(e.target.value)}
                placeholder="Filter queue…"
                className="h-7 w-36 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315] text-xs"
              />
              <button
                type="button"
                onClick={() => setShowAddRow((v) => !v)}
                className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add
              </button>
              <label className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] inline-flex items-center gap-1 cursor-pointer">
                <Upload className="w-3.5 h-3.5" /> Import JSON/YAML
                <input
                  type="file"
                  accept=".json,.yaml,.yml"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) void handleImportStagingFile(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
              {aiEnabled && (
                <button
                  type="button"
                  disabled={totalPending === 0}
                  onClick={async () => {
                    await api.startEnrichStagingJob();
                    onRefreshBootstrap();
                    onNotify('Started AI staging enrichment');
                  }}
                  className="h-7 px-2.5 rounded bg-[#0F5C6E] disabled:opacity-45 text-white font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" /> AI Enrich
                </button>
              )}
              {staging.length > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await api.clearStaging();
                    onRefreshBootstrap();
                    onNotify(`Cleared ${res.cleared} staged item(s)`);
                  }}
                  className="h-7 px-2 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Clear
                </button>
              )}
            </>
          )}
          {subTab === 'whatsapp' && onOpenChat && (
            <button
              type="button"
              onClick={onOpenChat}
              className="h-7 px-2.5 rounded bg-[#0F5C6E] text-white font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              <MessageSquare className="w-3.5 h-3.5" /> Open Full Chat &amp; AI Analyzer
            </button>
          )}
          {subTab === 'detectors' && (
            <>
              <label className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] hover:border-[#0F5C6E] inline-flex items-center gap-1 cursor-pointer">
                <Upload className="w-3.5 h-3.5" /> Import Dismissed
                <input
                  type="file"
                  accept=".json,.yaml,.yml"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) void handleImportDismissedFile(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
              <button
                type="button"
                onClick={() => void loadDetectors()}
                disabled={loadingDetectors}
                className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingDetectors ? 'animate-spin' : ''}`} /> Rescan
              </button>
            </>
          )}
        </div>
      </div>

      {/* Live Batch Job Bar (AI Enrich / WhatsApp Transcribe) */}
      {activeJobs.length > 0 && (
        <div className="px-3 py-1.5 border-b border-[#E4E1D8] dark:border-[#252A30] bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/12 space-y-1 shrink-0">
          {activeJobs.map((job) => (
            <div key={job.id} className="flex items-center justify-between gap-2 text-xs">
              <span className="font-mono truncate">
                {job.kind === 'transcribe_whatsapp' ? 'Transcribe WA' : 'AI Enrich'} ({job.status}):{' '}
                {job.completed}/{job.total}
                {job.failed > 0 ? ` · ${job.failed} err` : ''} · {job.currentLabel}
              </span>
              <div className="flex gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => api.controlJob(job.id, job.status === 'running' ? 'pause' : 'resume').then(onRefreshBootstrap)}
                  className="px-2 py-0.5 rounded border border-current cursor-pointer"
                >
                  {job.status === 'running' ? 'Pause' : 'Resume'}
                </button>
                <button
                  type="button"
                  onClick={() => api.controlJob(job.id, 'cancel').then(onRefreshBootstrap)}
                  className="px-2 py-0.5 rounded border border-current cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Sub-tab 1: Staging Queue */}
      {subTab === 'queue' && (
        <div className="flex-1 overflow-y-auto p-3 max-w-6xl w-full mx-auto space-y-1.5">
          {showAddRow && (
            <div className="p-2.5 rounded border border-[#0F5C6E] bg-white dark:bg-[#16191D] space-y-1.5 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-12 gap-1.5">
                <input
                  value={newDraft.word}
                  onChange={(e) => setNewDraft({ ...newDraft, word: e.target.value })}
                  placeholder="Word or root (e.g. bēsa / k-t-b)"
                  className="col-span-2 sm:col-span-3 h-7 px-2 font-semibold rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                />
                <select
                  value={newDraft.entryType}
                  onChange={(e) => setNewDraft({ ...newDraft, entryType: e.target.value as 'word' | 'root' })}
                  className="sm:col-span-1 h-7 px-1 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                >
                  <option value="word">word</option>
                  <option value="root">root</option>
                </select>
                <select
                  value={newDraft.pos}
                  onChange={(e) => setNewDraft({ ...newDraft, pos: e.target.value })}
                  className="sm:col-span-2 h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                >
                  {POS_OPTIONS.map((p) => (
                    <option key={p} value={p}>
                      {p || 'pos'}
                    </option>
                  ))}
                </select>
                <input
                  value={newDraft.meaning_en}
                  onChange={(e) => setNewDraft({ ...newDraft, meaning_en: e.target.value })}
                  placeholder="English gloss"
                  className="col-span-2 sm:col-span-3 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                />
                <input
                  dir="rtl"
                  value={newDraft.meaning_he}
                  onChange={(e) => setNewDraft({ ...newDraft, meaning_he: e.target.value })}
                  placeholder="פירוש"
                  className="col-span-2 sm:col-span-2 h-7 px-2 font-hebrew rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                />
                <button
                  type="button"
                  onClick={handleAddManualStaging}
                  className="sm:col-span-1 h-7 px-2 rounded bg-[#0F5C6E] text-white font-medium cursor-pointer"
                >
                  Add
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-12 gap-1.5">
                <select
                  value={newDraft.gender}
                  onChange={(e) => setNewDraft({ ...newDraft, gender: e.target.value })}
                  className="sm:col-span-2 h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                >
                  <option value="">gender</option>
                  <option value="masculine">masculine</option>
                  <option value="feminine">feminine</option>
                  <option value="common">common</option>
                </select>
                <input
                  value={newDraft.plural}
                  onChange={(e) => setNewDraft({ ...newDraft, plural: e.target.value })}
                  placeholder="Plural form"
                  className="sm:col-span-3 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                />
                <input
                  value={newDraft.rootGuess}
                  onChange={(e) => setNewDraft({ ...newDraft, rootGuess: e.target.value })}
                  placeholder="Root ref (e.g. r0012)"
                  className="sm:col-span-2 h-7 px-2 font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                />
                <input
                  value={newDraft.notes}
                  onChange={(e) => setNewDraft({ ...newDraft, notes: e.target.value })}
                  placeholder="Notes"
                  className="col-span-2 sm:col-span-5 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                />
              </div>
            </div>
          )}

          {pendingStaging.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#6C6960] border border-dashed border-[#D8D4C8] dark:border-[#2C323B] rounded">
              Staging queue is empty. Import <code className="font-mono">staging.json</code> / YAML, extract a WhatsApp folder, or stage tokens from Audio.
            </div>
          ) : (
            <div className="border border-[#E4E1D8] dark:border-[#252A30] rounded bg-white dark:bg-[#16191D] divide-y divide-[#ECEAE2] dark:divide-[#232830]">
              {pendingStaging.map((item) => {
                const isExpanded = expandedId === item.id;
                return (
                  <div key={item.id} className="px-2.5 py-2 space-y-1.5 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center">
                      <div className="sm:col-span-3 flex items-center gap-1">
                        <input
                          value={item.word}
                          onChange={(e) => void api.saveStaging({ ...item, word: e.target.value }).then(onRefreshBootstrap)}
                          className="w-full h-7 px-2 font-semibold rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                        />
                      </div>
                      <select
                        value={item.entryType}
                        onChange={(e) =>
                          void api
                            .saveStaging({ ...item, entryType: e.target.value as 'word' | 'root' })
                            .then(onRefreshBootstrap)
                        }
                        className="sm:col-span-1 h-7 px-1 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                      >
                        <option value="word">word</option>
                        <option value="root">root</option>
                      </select>
                      <select
                        value={item.pos || ''}
                        onChange={(e) => void api.saveStaging({ ...item, pos: e.target.value }).then(onRefreshBootstrap)}
                        className="sm:col-span-1 h-7 px-1 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                      >
                        {POS_OPTIONS.map((p) => (
                          <option key={p} value={p}>
                            {p || 'pos'}
                          </option>
                        ))}
                      </select>
                      <input
                        value={item.meaning_en || ''}
                        onChange={(e) =>
                          void api.saveStaging({ ...item, meaning_en: e.target.value }).then(onRefreshBootstrap)
                        }
                        placeholder="English"
                        className="sm:col-span-2 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                      />
                      <input
                        dir="rtl"
                        value={item.meaning_he || ''}
                        onChange={(e) =>
                          void api.saveStaging({ ...item, meaning_he: e.target.value }).then(onRefreshBootstrap)
                        }
                        placeholder="עברית"
                        className="sm:col-span-2 h-7 px-2 font-hebrew rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                      />
                      <div className="sm:col-span-3 flex flex-wrap items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : item.id)}
                          className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-0.5 cursor-pointer"
                          title="Edit plural, root, gender, notes"
                        >
                          {isExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                          More
                        </button>
                        <button
                          type="button"
                          onClick={() => void handlePromoteStaging(item)}
                          className="h-7 px-2 rounded bg-[#0F5C6E] text-white font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" /> Promote
                        </button>
                        <button
                          type="button"
                          onClick={() => void api.deleteStaging(item.id).then(onRefreshBootstrap)}
                          className="h-7 px-2 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center gap-1 cursor-pointer"
                          title="Delete candidate"
                        >
                          <Trash2 className="w-3 h-3" /> Delete
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="pl-5 grid grid-cols-2 sm:grid-cols-12 gap-1.5 pt-1">
                        <select
                          value={item.gender || ''}
                          onChange={(e) => void api.saveStaging({ ...item, gender: e.target.value }).then(onRefreshBootstrap)}
                          className="sm:col-span-2 h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
                        >
                          <option value="">gender</option>
                          <option value="masculine">masculine</option>
                          <option value="feminine">feminine</option>
                          <option value="common">common</option>
                        </select>
                        <input
                          value={item.plural || ''}
                          onChange={(e) => void api.saveStaging({ ...item, plural: e.target.value }).then(onRefreshBootstrap)}
                          placeholder="Plural form"
                          className="sm:col-span-3 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
                        />
                        <input
                          value={item.rootGuess || ''}
                          onChange={(e) => void api.saveStaging({ ...item, rootGuess: e.target.value }).then(onRefreshBootstrap)}
                          placeholder="Root (e.g. k-t-b or r0012)"
                          className="sm:col-span-2 h-7 px-2 font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
                        />
                        <input
                          value={item.notes || ''}
                          onChange={(e) => void api.saveStaging({ ...item, notes: e.target.value }).then(onRefreshBootstrap)}
                          placeholder="Notes / etymology"
                          className="col-span-2 sm:col-span-5 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
                        />
                      </div>
                    )}

                    {(item.sourceMeta || item.context?.length) && (
                      <div className="pl-5 text-[11px] text-[#6C6960] dark:text-[#8E959E] truncate">
                        <span className="font-mono">{item.source}</span>
                        {item.sourceMeta ? ` · ${item.sourceMeta}` : ''}
                        {item.context?.[0] ? ` — ${item.context[0]}` : ''}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 2: WhatsApp Folder Importer + Voice Notes Batch Queue */}
      {subTab === 'whatsapp' && (
        <div className="flex-1 overflow-y-auto p-3 max-w-6xl w-full mx-auto space-y-3">
          {/* Folder Import Strip */}
          <div className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-[#171614] dark:text-white">
                WhatsApp Export Folder (.txt + PTT/AUD Voice Notes)
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <label className="h-7 px-2.5 rounded bg-[#0F5C6E] text-white font-medium inline-flex items-center gap-1 cursor-pointer">
                  <FolderOpen className="w-3.5 h-3.5" /> Select Folder
                  <input
                    type="file"
                    multiple
                    {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) void handleSelectWhatsAppFiles(e.target.files);
                      e.target.value = '';
                    }}
                  />
                </label>
                <label className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] inline-flex items-center gap-1 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" /> Select Files
                  <input
                    type="file"
                    accept=".txt,.opus,.ogg,.mp3,.m4a,.wav,.webm,.aac,.wma"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) void handleSelectWhatsAppFiles(e.target.files);
                      e.target.value = '';
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => setShowPasteBox((v) => !v)}
                  className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] cursor-pointer"
                >
                  {showPasteBox ? 'Hide Paste' : 'Paste .txt'}
                </button>
              </div>
            </div>

            {(waChatFile || waAudioFiles.length > 0) && (
              <div className="px-2.5 py-1.5 rounded bg-[#FAF9F5] dark:bg-[#111315] border border-[#E4E1D8] dark:border-[#252A30] flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                <span>
                  {waChatFile ? `Chat: ${waChatFile.name}` : 'No .txt selected'} · {waAudioFiles.length} audio file(s)
                  {waIgnoredCount > 0 ? ` (${waIgnoredCount} images/stickers skipped)` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setWaChatFile(null);
                    setWaAudioFiles([]);
                    setWaIgnoredCount(0);
                  }}
                  className="text-[#8A867C] hover:text-red-600 cursor-pointer"
                >
                  Clear
                </button>
              </div>
            )}

            {showPasteBox && (
              <textarea
                rows={4}
                value={waPasteText}
                onChange={(e) => setWaPasteText(e.target.value)}
                placeholder="Paste WhatsApp chat lines…"
                className="w-full p-2 font-mono text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
              />
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1">
                  From year:
                  <input
                    type="number"
                    value={minYear}
                    onChange={(e) => setMinYear(Number(e.target.value))}
                    className="w-16 h-7 px-1.5 font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                  />
                </label>
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={importVoiceNotes}
                    onChange={(e) => setImportVoiceNotes(e.target.checked)}
                  />
                  Import voice notes to Audio
                </label>
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeHebOnly}
                    onChange={(e) => setIncludeHebOnly(e.target.checked)}
                  />
                  Hebrew-only Q&amp;A
                </label>
              </div>

              <button
                type="button"
                disabled={waBusy || (!waChatFile && !waPasteText.trim() && waAudioFiles.length === 0)}
                onClick={handleRunWhatsAppImport}
                className="h-7 px-3 rounded bg-[#0F5C6E] disabled:opacity-45 text-white font-medium cursor-pointer"
              >
                {waBusy
                  ? waProgress
                    ? `Saving ${waProgress.done}/${waProgress.total}…`
                    : 'Importing…'
                  : 'Run Import'}
              </button>
            </div>

            {waSummary && <div className="font-mono text-[11px] text-[#0F5C6E] dark:text-[#38BDF8]">{waSummary}</div>}
          </div>

          {/* WhatsApp Monthly Voice Notes + Local Batch Transcription */}
          <div className="rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] overflow-hidden">
            <div className="px-3 py-2 border-b border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#14171A] flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <AudioLines className="w-3.5 h-3.5 text-[#0F5C6E] dark:text-[#38BDF8]" />
                <span className="font-semibold">WhatsApp Voice Notes (By Month)</span>
                <span className="font-mono text-[11px] text-[#6C6960] dark:text-[#8E959E] tabular-nums">
                  {waUntranscribedClips} untranscribed / {waTotalClips} clips ({waRecordings.length} mo)
                </span>
                <div className="inline-flex rounded border border-[#D8D4C8] dark:border-[#2C323B] overflow-hidden text-[11px]">
                  <button
                    type="button"
                    onClick={() => setWaVoiceFilter('untranscribed')}
                    className={`px-2 py-0.5 cursor-pointer ${
                      waVoiceFilter === 'untranscribed' ? 'bg-[#0F5C6E] text-white' : ''
                    }`}
                  >
                    Untranscribed
                  </button>
                  <button
                    type="button"
                    onClick={() => setWaVoiceFilter('all')}
                    className={`px-2 py-0.5 cursor-pointer ${waVoiceFilter === 'all' ? 'bg-[#0F5C6E] text-white' : ''}`}
                  >
                    All Months
                  </button>
                </div>
                {legacySingleWaCount > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await api.groupSingleWhatsAppRecordingsByMonth();
                      onRefreshBootstrap();
                      onNotify(`Grouped ${res.mergedCount} voice notes into ${res.monthCount} monthly transcript(s)`);
                    }}
                    className="h-6 px-2 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-[11px] font-medium cursor-pointer"
                  >
                    Group {legacySingleWaCount} Single Clips by Month
                  </button>
                )}
              </div>

              {aiEnabled && waUntranscribedClips > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    value={waProvider}
                    onChange={(e) => setWaProvider(e.target.value as 'gemini' | 'groq')}
                    className="h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315] text-[11px]"
                  >
                    <option value="gemini">Gemini</option>
                    <option value="groq">Groq Whisper</option>
                  </select>
                  <label className="inline-flex items-center gap-1 text-[11px] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoStageOnTranscribe}
                      onChange={(e) => setAutoStageOnTranscribe(e.target.checked)}
                    />
                    Auto-stage words
                  </label>
                  <button
                    type="button"
                    onClick={async () => {
                      const monthIds = waRecsWithUntranscribed.map((r) => r.id);
                      await api.startTranscribeWhatsAppJob(monthIds, waProvider, autoStageOnTranscribe, 25);
                      onRefreshBootstrap();
                      onNotify(`Started transcribing next ${Math.min(25, waUntranscribedClips)} voice note(s)`);
                    }}
                    className="h-7 px-2.5 rounded bg-[#0F5C6E] text-white font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" /> Transcribe Next {Math.min(25, waUntranscribedClips)}
                  </button>
                </div>
              )}
            </div>

            {visibleWaRecs.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#6C6960]">
                No WhatsApp voice notes here yet. Select your WhatsApp folder above to group `.opus`/`.mp3` clips by month with chat context.
              </div>
            ) : (
              <div className="max-h-[420px] overflow-y-auto divide-y divide-[#ECEAE2] dark:divide-[#232830]">
                {visibleWaRecs.map((rec) => {
                  const total = countClipsInRec(rec);
                  const pending = countUntranscribedInRec(rec);
                  const transcribed = total - pending;
                  const isRenaming = renamingWaId === rec.id;
                  return (
                    <div
                      key={rec.id}
                      className="px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs hover:bg-[#FAF9F5] dark:hover:bg-[#1C2026]"
                    >
                      <div className="min-w-0 flex-1">
                        {isRenaming ? (
                          <div className="flex items-center gap-1.5 max-w-md">
                            <input
                              value={renameWaTitle}
                              onChange={(e) => setRenameWaTitle(e.target.value)}
                              onKeyDown={async (e) => {
                                if (e.key === 'Enter' && renameWaTitle.trim()) {
                                  await api.renameTranscript(rec.id, { title: renameWaTitle });
                                  setRenamingWaId(null);
                                  onRefreshBootstrap();
                                  onNotify(`Renamed to "${renameWaTitle.trim()}"`);
                                }
                                if (e.key === 'Escape') setRenamingWaId(null);
                              }}
                              autoFocus
                              className="flex-1 h-6 px-2 rounded border border-[#0F5C6E] bg-white dark:bg-[#111315] text-xs font-medium"
                            />
                            <button
                              type="button"
                              disabled={!renameWaTitle.trim()}
                              onClick={async () => {
                                await api.renameTranscript(rec.id, { title: renameWaTitle });
                                setRenamingWaId(null);
                                onRefreshBootstrap();
                                onNotify(`Renamed to "${renameWaTitle.trim()}"`);
                              }}
                              className="h-6 px-2 rounded bg-[#0F5C6E] text-white font-medium cursor-pointer"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setRenamingWaId(null)}
                              className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <>
                            <div className="font-medium truncate text-[#171614] dark:text-white">{rec.title}</div>
                            <div className="text-[11px] font-mono text-[#6C6960] dark:text-[#8E959E] tabular-nums">
                              {transcribed}/{total} transcribed{pending > 0 ? ` · ${pending} pending` : ' · done'}
                            </div>
                          </>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {aiEnabled && pending > 0 && (
                          <button
                            type="button"
                            onClick={async () => {
                              await api.startTranscribeWhatsAppJob([rec.id], waProvider, autoStageOnTranscribe, 25);
                              onRefreshBootstrap();
                              onNotify(`Transcribing ${Math.min(25, pending)} clip(s) in ${rec.title}`);
                            }}
                            className="h-6 px-2 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Sparkles className="w-3 h-3" /> Transcribe {Math.min(25, pending)}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenRecording(rec.id)}
                          className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] inline-flex items-center gap-1 cursor-pointer hover:border-[#0F5C6E]"
                        >
                          <Play className="w-3 h-3" /> Open
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingWaId(rec.id);
                            setRenameWaTitle(rec.title);
                            setConfirmDeleteWaId(null);
                          }}
                          className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] inline-flex items-center gap-1 cursor-pointer hover:border-[#0F5C6E]"
                        >
                          <Pencil className="w-3 h-3" /> Rename
                        </button>
                        {confirmDeleteWaId === rec.id ? (
                          <span className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={async () => {
                                await api.deleteTranscript(rec.id);
                                setConfirmDeleteWaId(null);
                                onRefreshBootstrap();
                                onNotify(`Deleted "${rec.title}" (⌘Z to undo)`);
                              }}
                              className="h-6 px-2 rounded bg-red-600 text-white font-medium cursor-pointer"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteWaId(null)}
                              className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteWaId(rec.id)}
                            className="h-6 px-2 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" /> Delete
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Sub-tab 3: Detectors */}
      {subTab === 'detectors' && (
        <>
          <div className="px-3 py-1.5 border-b border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#13161A] flex items-center gap-1.5 overflow-x-auto shrink-0 text-xs">
            {(
              [
                ['duplicates', 'Duplicates', report?.duplicates.length ?? 0],
                ['roots', 'Multi-Root', report?.rootMatches.length ?? 0],
                ['cf', 'cf & Antonyms', report?.cfGaps.length ?? 0],
                ['schema', 'Schema', report?.schemaIssues.length ?? 0],
                ['unindexed', 'Unindexed', report?.unindexedTokens.length ?? 0],
                ['dismissed', 'Dismissed', dismissedList.length],
              ] as const
            ).map(([k, lbl, cnt]) => (
              <button
                key={k}
                type="button"
                onClick={() => setDetectorTab(k)}
                className={`h-7 px-2.5 rounded border whitespace-nowrap shrink-0 cursor-pointer ${
                  detectorTab === k
                    ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white font-medium'
                    : 'border-[#D8D4C8] dark:border-[#2C323B] text-[#57544C] dark:text-[#9CA3AF] hover:border-[#0F5C6E]'
                }`}
              >
                {lbl} <span className="font-mono text-[10.5px] opacity-80">{cnt}</span>
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-3 max-w-6xl w-full mx-auto space-y-1.5">
            {!report ? (
              <div className="text-xs text-[#6C6960] py-8 text-center">Scanning lexicon…</div>
            ) : detectorTab === 'duplicates' ? (
              report.duplicates.length === 0 ? (
                <div className="text-xs text-[#6C6960] py-8 text-center">No duplicates found.</div>
              ) : (
                report.duplicates.map((d) => (
                  <div
                    key={d.key}
                    className="p-2.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#57544C] dark:text-[#9CA3AF]">
                        {d.reason} · <span className="font-mono">{Math.round(d.similarity * 100)}%</span>
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          await api.dismissFlag(d.key, 'duplicates');
                          await loadDetectors();
                        }}
                        className="text-[#8A867C] hover:text-[#171614] cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      <div className="p-1.5 rounded border border-[#ECEAE2] dark:border-[#232830] flex items-center justify-between gap-2">
                        <EntityRefLink id={d.entryA.id} resolver={resolver} onJump={(t, id) => onOpenEntry(t, id)} />
                        <button
                          type="button"
                          onClick={() => void handleMerge(d.entryType, d.entryA.id, d.entryB.id)}
                          className="h-6 px-2 rounded bg-[#0F5C6E] text-white text-[11px] inline-flex items-center gap-1 shrink-0 cursor-pointer"
                        >
                          <GitMerge className="w-3 h-3" /> Keep {d.entryA.label}
                        </button>
                      </div>
                      <div className="p-1.5 rounded border border-[#ECEAE2] dark:border-[#232830] flex items-center justify-between gap-2">
                        <EntityRefLink id={d.entryB.id} resolver={resolver} onJump={(t, id) => onOpenEntry(t, id)} />
                        <button
                          type="button"
                          onClick={() => void handleMerge(d.entryType, d.entryB.id, d.entryA.id)}
                          className="h-6 px-2 rounded border border-[#0F5C6E]/40 text-[#0F5C6E] dark:text-[#38BDF8] text-[11px] inline-flex items-center gap-1 shrink-0 cursor-pointer"
                        >
                          <GitMerge className="w-3 h-3" /> Keep {d.entryB.label}
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )
            ) : detectorTab === 'roots' ? (
              report.rootMatches.map((rm) => (
                <div
                  key={rm.key}
                  className="p-2.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <EntityRefLink id={rm.wordId} resolver={resolver} onJump={(t, id) => onOpenEntry(t, id)} />
                      <span className="font-mono text-[11px] text-[#6C6960]">{rm.skeleton}</span>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.dismissFlag(rm.key, 'rootMatches');
                        await loadDetectors();
                      }}
                      className="text-[#8A867C] hover:text-[#171614] cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {rm.candidates.map((c) => (
                      <div key={c.rootId} className="inline-flex items-center gap-1">
                        <EntityRefLink id={c.rootId} resolver={resolver} compact onJump={(t, id) => onOpenEntry(t, id)} />
                        <button
                          type="button"
                          onClick={() => void handleLinkRoot(rm.wordId, c.rootId, c.stems[0])}
                          className="h-6 px-2 rounded bg-[#0F5C6E] text-white text-[10.5px] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Link2 className="w-3 h-3" /> {Math.round(c.score * 100)}%
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            ) : detectorTab === 'cf' ? (
              report.cfGaps.map((g) => (
                <div
                  key={g.key}
                  className="px-2.5 py-1.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0 flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[10px] uppercase text-[#0F5C6E] dark:text-[#38BDF8] font-semibold">
                      {g.kind.replace('_', ' ')}
                    </span>
                    <EntityRefLink id={g.sourceId} resolver={resolver} compact onJump={(t, id) => onOpenEntry(t, id)} />
                    <span className="text-[#6C6960]">↔</span>
                    <EntityRefLink
                      id={g.targetId}
                      relation={g.relation}
                      resolver={resolver}
                      compact
                      onJump={(t, id) => onOpenEntry(t, id)}
                    />
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {g.kind !== 'broken_ref' && (
                      <button
                        type="button"
                        onClick={() => void handleFixCfGap(g.sourceId, g.targetId, g.relation)}
                        className="h-6 px-2 rounded bg-[#0F5C6E] text-white text-[11px] cursor-pointer"
                      >
                        Link Both
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        await api.dismissFlag(g.key, 'cfGaps');
                        await loadDetectors();
                      }}
                      className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ))
            ) : detectorTab === 'schema' ? (
              report.schemaIssues.map((iss) => (
                <div
                  key={iss.key}
                  className="px-2.5 py-1.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <EntityRefLink id={iss.entryId} resolver={resolver} compact onJump={(t, id) => onOpenEntry(t, id)} />
                    <span className="text-[#57544C] dark:text-[#9CA3AF]">{iss.message}</span>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.dismissFlag(iss.key, 'schema');
                      await loadDetectors();
                    }}
                    className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] shrink-0 cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              ))
            ) : detectorTab === 'unindexed' ? (
              report.unindexedTokens.map((tok) => (
                <div
                  key={tok.key}
                  className="px-2.5 py-1.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <span className="font-semibold mr-2">{tok.token}</span>
                    <span className="font-mono text-[11px] text-[#6C6960] mr-2">×{tok.count}</span>
                    <span className="text-[11px] text-[#6C6960] truncate">{tok.sampleContext}</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={async () => {
                        await api.saveStaging({
                          word: tok.token,
                          entryType: 'word',
                          source: 'transcript',
                          sourceMeta: tok.recordings.join(', '),
                          context: [tok.sampleContext],
                          status: 'pending',
                        });
                        await api.dismissFlag(tok.key, 'unindexed');
                        onRefreshBootstrap();
                        await loadDetectors();
                        onNotify(`Staged "${tok.token}"`);
                      }}
                      className="h-6 px-2 rounded bg-[#0F5C6E] text-white text-[11px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" /> Stage
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.dismissFlag(tok.key, 'unindexed');
                        await loadDetectors();
                      }}
                      className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ))
            ) : (
              dismissedList.map((d) => {
                const embeddedIds = Array.from(new Set(d.key.match(/\b[wrsm]\d{4}\b/g) || []));
                return (
                  <div
                    key={d.key}
                    className="px-2.5 py-1.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span className="font-mono text-[10.5px] opacity-65">({d.category})</span>
                      {embeddedIds.length > 0 ? (
                        embeddedIds.map((eid) => (
                          <EntityRefLink
                            key={eid}
                            id={eid}
                            resolver={resolver}
                            compact
                            onJump={(t, id) => onOpenEntry(t, id)}
                          />
                        ))
                      ) : (
                        <span className="font-mono text-[11px] truncate">{d.key}</span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.restoreDismissed(d.key);
                        await loadDetectors();
                      }}
                      className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] inline-flex items-center gap-1 text-[11px] cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" /> Restore
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
    </div>
  );
}
