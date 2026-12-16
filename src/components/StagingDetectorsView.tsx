import { useEffect, useMemo, useState } from 'react';
import {
  AudioLines,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FolderOpen,
  GitMerge,
  Link2,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Scissors,
  SkipForward,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
} from 'lucide-react';
import type {
  BatchJobStatus,
  DetectorReport,
  IdiomItem,
  RootEntry,
  RootStem,
  StagingCandidate,
  TranscriptRecording,
  WordEntry,
  WordForms,
  WordMeaning,
} from '../../shared/types';
import { api, resolvePlayableAudio } from '../lib/api';
import { useAudioCuts } from '../lib/audioCutContext';
import { isAudioFilename } from '../lib/localStore';
import type { EntityIndex } from '../lib/entityResolver';
import { EntityRefLink } from './EntityRefLink';
import { SegmentedToggle, ToggleFilterButton, WindowSearchInput } from './FilterToolbar';
import type { WordClipAlignerInitial } from './WordClipAlignerModal';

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
  onOpenWordClipAligner?: (init: WordClipAlignerInitial) => void;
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
  onOpenWordClipAligner,
  onOpenChat,
  onRefreshBootstrap,
  onNotify,
}: StagingDetectorsViewProps) {
  const { activePlayback, playAttestation, stopPlayback, getCutsForSurface } = useAudioCuts();
  const [subTab, setSubTab] = useState<'queue' | 'whatsapp' | 'detectors'>('queue');
  const [detectorTab, setDetectorTab] = useState<'duplicates' | 'roots' | 'cf' | 'schema' | 'unindexed' | 'dismissed'>('duplicates');
  const [report, setReport] = useState<DetectorReport | null>(null);
  const [dismissedList, setDismissedList] = useState<Array<{ key: string; category: string; created_at: string }>>([]);
  const [loadingDetectors, setLoadingDetectors] = useState(false);

  // Staging Queue state
  const [queueFilter, setQueueFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'pending' | 'approved' | 'skipped' | 'all'>('pending');
  const [kindFilter, setKindFilter] = useState<'all' | 'word' | 'root'>('all');
  const [sourceTypeFilter, setSourceTypeFilter] = useState<string>('all');
  const [facetFilter, setFacetFilter] = useState<'all' | 'needs_word' | 'with_audio' | 'not_in_glossary' | 'in_glossary'>('all');
  const [visibleLimit, setVisibleLimit] = useState(60);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [playingAudio, setPlayingAudio] = useState<{ itemId: string; filename: string; url: string } | null>(null);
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

  const handlePlayStagingAudio = async (itemId: string, filename: string) => {
    try {
      const url = await resolvePlayableAudio({ filename });
      if (!url) {
        onNotify(`Audio "${filename}" not found locally — import WhatsApp voice notes to play it.`, 'error');
        return;
      }
      setPlayingAudio({ itemId, filename, url });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not load audio', 'error');
    }
  };

  const handlePromoteStaging = async (item: StagingCandidate) => {
    if (!item.word.trim()) {
      onNotify('Enter a word or root before promoting to the glossary.', 'error');
      return;
    }
    try {
      const draft = item.draftEntry && typeof item.draftEntry === 'object' ? item.draftEntry : undefined;

      if (item.entryType === 'root') {
        const rawStems = Array.isArray(draft?.stems)
          ? (draft.stems as unknown as Array<Record<string, unknown>>)
          : [];
        const stems: RootStem[] =
          rawStems.length > 0
            ? rawStems.map((st, sIdx) => {
                const rawMeanings = Array.isArray(st.meanings)
                  ? (st.meanings as Array<Record<string, unknown>>)
                  : [];
                const cleanedBases: Record<string, string> = {};
                if (st.bases && typeof st.bases === 'object') {
                  for (const [bk, bv] of Object.entries(st.bases as Record<string, unknown>)) {
                    if (typeof bv === 'string' && bv.trim()) cleanedBases[bk] = bv.trim();
                  }
                }
                const meanings =
                  rawMeanings.length > 0
                    ? rawMeanings.map((m, mIdx) => ({
                        id: '',
                        transitivity: m.transitivity ? String(m.transitivity) : 'transitive',
                        telicity: m.telicity ? String(m.telicity) : undefined,
                        meaning_en:
                          sIdx === 0 && mIdx === 0 && rawMeanings.length === 1 && item.meaning_en
                            ? item.meaning_en
                            : m.meaning_en
                              ? String(m.meaning_en)
                              : sIdx === 0 && mIdx === 0
                                ? item.meaning_en || ''
                                : '',
                        meaning_he:
                          sIdx === 0 && mIdx === 0 && rawMeanings.length === 1 && item.meaning_he
                            ? item.meaning_he
                            : m.meaning_he
                              ? String(m.meaning_he)
                              : sIdx === 0 && mIdx === 0
                                ? item.meaning_he || ''
                                : '',
                        usage: m.usage as string | string[] | undefined,
                        cf: Array.isArray(m.cf) ? m.cf : undefined,
                      }))
                    : [
                        {
                          id: '',
                          transitivity: 'transitive',
                          meaning_en: sIdx === 0 ? item.meaning_en || '' : '',
                          meaning_he: sIdx === 0 ? item.meaning_he || '' : '',
                        },
                      ];
                return {
                  id: '',
                  stem: st.stem ? String(st.stem) : 'I',
                  class: st.class ? String(st.class) : undefined,
                  pretendant: st.pretendant ? String(st.pretendant) : undefined,
                  transitivity: st.transitivity ? String(st.transitivity) : undefined,
                  telicity: st.telicity ? String(st.telicity) : undefined,
                  bases: cleanedBases,
                  meanings,
                  cf: Array.isArray(st.cf) ? st.cf : undefined,
                  idioms: Array.isArray(st.idioms) ? (st.idioms as IdiomItem[]) : undefined,
                };
              })
            : [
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
              ];

        const { root } = await api.saveRoot({
          id: '',
          root: item.word,
          from: typeof draft?.from === 'string' && draft.from.trim() ? draft.from.trim() : undefined,
          cf: Array.isArray(draft?.cf) ? draft.cf : undefined,
          stems,
        });
        if (item.notes) {
          await api.saveEntryMeta(root.id, {
            dialectTags: [],
            semanticDomains: [],
            academicNote: item.notes,
          });
        }
        await api.saveStaging({ ...item, status: 'approved', alreadyInGlossary: true });
        onRefreshBootstrap();
        onNotify(`Promoted root ${root.root} (${root.id})`);
      } else {
        const draftForms =
          draft?.forms && typeof draft.forms === 'object' && !Array.isArray(draft.forms)
            ? ({ ...(draft.forms as WordForms) } as WordForms)
            : {};
        if (item.plural?.trim()) {
          draftForms.plural = item.plural.trim();
        }
        // Strip empty form strings
        const cleanedForms: WordForms = {};
        for (const [fk, fv] of Object.entries(draftForms)) {
          if (typeof fv === 'string' && fv.trim()) cleanedForms[fk] = fv.trim();
          else if (Array.isArray(fv) && fv.filter(Boolean).length > 0) cleanedForms[fk] = fv.filter(Boolean);
        }

        const rawMeanings = Array.isArray(draft?.meanings)
          ? (draft.meanings as unknown as Array<Record<string, unknown>>)
          : [];
        const meanings: WordMeaning[] =
          rawMeanings.length > 0
            ? rawMeanings.map((m, idx) => ({
                id: '',
                pos: m.pos ? String(m.pos) : undefined,
                gender: m.gender ? String(m.gender) : undefined,
                number: m.number ? String(m.number) : undefined,
                countability: m.countability ? String(m.countability) : undefined,
                usage: m.usage as string | string[] | undefined,
                meaning_en:
                  idx === 0 && rawMeanings.length === 1 && item.meaning_en
                    ? item.meaning_en
                    : m.meaning_en
                      ? String(m.meaning_en)
                      : idx === 0
                        ? item.meaning_en || ''
                        : '',
                meaning_he:
                  idx === 0 && rawMeanings.length === 1 && item.meaning_he
                    ? item.meaning_he
                    : m.meaning_he
                      ? String(m.meaning_he)
                      : idx === 0
                        ? item.meaning_he || ''
                        : '',
                cf: Array.isArray(m.cf) ? m.cf : undefined,
              }))
            : [{ id: '', meaning_en: item.meaning_en || '', meaning_he: item.meaning_he || '' }];

        const { word } = await api.saveWord({
          id: '',
          word: item.word,
          pos: item.pos || (typeof draft?.pos === 'string' && draft.pos) || 'noun',
          gender: item.gender || (typeof draft?.gender === 'string' && draft.gender.trim() ? draft.gender.trim() : undefined),
          number: typeof draft?.number === 'string' && draft.number.trim() ? draft.number.trim() : undefined,
          countability:
            typeof draft?.countability === 'string' && draft.countability.trim()
              ? draft.countability.trim()
              : undefined,
          pattern: typeof draft?.pattern === 'string' && draft.pattern.trim() ? draft.pattern.trim() : undefined,
          root: item.rootGuess || (typeof draft?.root === 'string' && draft.root.trim() ? draft.root.trim() : undefined),
          from: typeof draft?.from === 'string' && draft.from.trim() ? draft.from.trim() : undefined,
          forms: Object.keys(cleanedForms).length > 0 ? cleanedForms : undefined,
          meanings,
          idioms: Array.isArray(draft?.idioms) && draft.idioms.length > 0 ? (draft.idioms as IdiomItem[]) : undefined,
          cf: Array.isArray(draft?.cf) && draft.cf.length > 0 ? draft.cf : undefined,
        });
        if (item.notes) {
          await api.saveEntryMeta(word.id, {
            dialectTags: [],
            semanticDomains: [],
            academicNote: item.notes,
          });
        }
        await api.saveStaging({ ...item, status: 'approved', alreadyInGlossary: true });
        onRefreshBootstrap();
        onNotify(`Promoted ${word.word} (${word.id})`);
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
      let totalUpdated = 0;
      let totalParsed = 0;
      for (const f of Array.from(files)) {
        const text = await f.text();
        const res = await api.importStagingFile(text, f.name);
        totalAdded += res.added;
        totalUpdated += res.updated || 0;
        totalParsed += res.total;
      }
      onRefreshBootstrap();
      if (totalParsed === 0) {
        onNotify('No staging items were recognized in that file.', 'error');
      } else {
        const parts: string[] = [];
        if (totalAdded > 0) parts.push(`${totalAdded} added`);
        if (totalUpdated > 0) parts.push(`${totalUpdated} updated`);
        const unchanged = totalParsed - totalAdded - totalUpdated;
        if (unchanged > 0) parts.push(`${unchanged} already in queue`);
        onNotify(`Staging import (${totalParsed} parsed): ${parts.join(' · ')}`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Staging import failed', 'error');
    }
  };

  const handleExportStagingYaml = () => {
    try {
      const text = api.exportStagingYaml();
      const blob = new Blob([text], { type: 'text/yaml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'staging.yaml';
      a.click();
      URL.revokeObjectURL(url);
      onNotify(`Exported ${staging.length} staging items to staging.yaml`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Export failed', 'error');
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

  const statusCounts = useMemo(() => {
    let pending = 0;
    let approved = 0;
    let skipped = 0;
    for (const s of staging) {
      if (s.status === 'pending') pending++;
      else if (s.status === 'approved') approved++;
      else skipped++;
    }
    return { pending, approved, skipped, all: staging.length };
  }, [staging]);

  const availableSourceTypes = useMemo(() => {
    const set = new Set<string>();
    for (const s of staging) {
      if (s.sourceType) set.add(s.sourceType);
    }
    return Array.from(set).sort();
  }, [staging]);

  const filteredStaging = useMemo(() => {
    const q = queueFilter.trim().toLowerCase();
    return staging.filter((s) => {
      if (statusFilter === 'pending' && s.status !== 'pending') return false;
      if (statusFilter === 'approved' && s.status !== 'approved') return false;
      if (statusFilter === 'skipped' && s.status !== 'skipped' && s.status !== 'dismissed') return false;
      if (kindFilter !== 'all' && s.entryType !== kindFilter) return false;
      if (sourceTypeFilter !== 'all' && (s.sourceType || '') !== sourceTypeFilter) return false;
      if (facetFilter === 'needs_word' && s.word.trim().length > 0) return false;
      if (facetFilter === 'with_audio' && !(s.audios && s.audios.length > 0)) return false;
      if (facetFilter === 'in_glossary' && !s.alreadyInGlossary) return false;
      if (facetFilter === 'not_in_glossary' && s.alreadyInGlossary) return false;
      if (!q) return true;
      return (
        s.word.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        (s.rawLine || '').toLowerCase().includes(q) ||
        (s.meaning_en || '').toLowerCase().includes(q) ||
        (s.meaning_he || '').includes(q) ||
        (s.sourceMeta || '').toLowerCase().includes(q) ||
        (s.sender || '').toLowerCase().includes(q) ||
        (s.rootGuess || '').toLowerCase().includes(q) ||
        (s.context || []).some((c) => c.toLowerCase().includes(q))
      );
    });
  }, [staging, queueFilter, statusFilter, kindFilter, sourceTypeFilter, facetFilter]);

  const visibleStaging = useMemo(
    () => filteredStaging.slice(0, visibleLimit),
    [filteredStaging, visibleLimit],
  );

  const totalPending = statusCounts.pending;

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
  const visibleWaRecs = useMemo(() => {
    const base = waVoiceFilter === 'untranscribed' ? waRecsWithUntranscribed : waRecordings;
    const q = queueFilter.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q) ||
        (r.month || '').toLowerCase().includes(q) ||
        (r.segments || []).some(
          (s) =>
            (s.ld || '').toLowerCase().includes(q) ||
            (s.en || '').toLowerCase().includes(q) ||
            (s.he || '').includes(q) ||
            (s.sender || '').toLowerCase().includes(q),
        ),
    );
  }, [waVoiceFilter, waRecsWithUntranscribed, waRecordings, queueFilter]);

  const activeJobs = jobs.filter(
    (j) =>
      (j.kind === 'enrich_staging' || j.kind === 'transcribe_whatsapp') &&
      (j.status === 'running' || j.status === 'paused'),
  );

  const detectorQuery = queueFilter.trim().toLowerCase();
  const filteredDuplicates = useMemo(() => {
    if (!report) return [];
    if (!detectorQuery) return report.duplicates;
    return report.duplicates.filter(
      (d) =>
        d.entryA.label.toLowerCase().includes(detectorQuery) ||
        d.entryB.label.toLowerCase().includes(detectorQuery) ||
        d.entryA.id.toLowerCase().includes(detectorQuery) ||
        d.entryB.id.toLowerCase().includes(detectorQuery) ||
        d.reason.toLowerCase().includes(detectorQuery),
    );
  }, [report, detectorQuery]);

  const filteredRootMatches = useMemo(() => {
    if (!report) return [];
    if (!detectorQuery) return report.rootMatches;
    return report.rootMatches.filter(
      (rm) =>
        rm.wordId.toLowerCase().includes(detectorQuery) ||
        rm.skeleton.toLowerCase().includes(detectorQuery) ||
        rm.candidates.some((c) => c.rootId.toLowerCase().includes(detectorQuery)),
    );
  }, [report, detectorQuery]);

  const filteredCfGaps = useMemo(() => {
    if (!report) return [];
    if (!detectorQuery) return report.cfGaps;
    return report.cfGaps.filter(
      (g) =>
        g.sourceId.toLowerCase().includes(detectorQuery) ||
        g.targetId.toLowerCase().includes(detectorQuery) ||
        g.kind.toLowerCase().includes(detectorQuery) ||
        (g.relation || '').toLowerCase().includes(detectorQuery),
    );
  }, [report, detectorQuery]);

  const filteredSchemaIssues = useMemo(() => {
    if (!report) return [];
    if (!detectorQuery) return report.schemaIssues;
    return report.schemaIssues.filter(
      (iss) =>
        iss.entryId.toLowerCase().includes(detectorQuery) ||
        iss.message.toLowerCase().includes(detectorQuery),
    );
  }, [report, detectorQuery]);

  const filteredUnindexed = useMemo(() => {
    if (!report) return [];
    if (!detectorQuery) return report.unindexedTokens;
    return report.unindexedTokens.filter(
      (tok) =>
        tok.token.toLowerCase().includes(detectorQuery) ||
        tok.sampleContext.toLowerCase().includes(detectorQuery),
    );
  }, [report, detectorQuery]);

  const filteredDismissed = useMemo(() => {
    if (!detectorQuery) return dismissedList;
    return dismissedList.filter(
      (d) =>
        d.key.toLowerCase().includes(detectorQuery) ||
        d.category.toLowerCase().includes(detectorQuery),
    );
  }, [dismissedList, detectorQuery]);

  const detectorTotal = report
    ? report.duplicates.length +
      report.rootMatches.length +
      report.cfGaps.length +
      report.schemaIssues.length +
      report.unindexedTokens.length
    : 0;

  const activeDetectorCount =
    detectorTab === 'duplicates'
      ? filteredDuplicates.length
      : detectorTab === 'roots'
        ? filteredRootMatches.length
        : detectorTab === 'cf'
          ? filteredCfGaps.length
          : detectorTab === 'schema'
            ? filteredSchemaIssues.length
            : detectorTab === 'unindexed'
              ? filteredUnindexed.length
              : filteredDismissed.length;

  const hasQueueFilters =
    Boolean(queueFilter.trim()) ||
    kindFilter !== 'all' ||
    sourceTypeFilter !== 'all' ||
    facetFilter !== 'all';

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#F6F5F0] dark:bg-[#111315] overflow-hidden">
      {/* Top Bar */}
      <div className="px-3 py-2 border-b border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#15181C] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <SegmentedToggle
            size="sm"
            value={subTab}
            onChange={setSubTab}
            options={[
              { value: 'queue', label: 'Queue', count: totalPending },
              { value: 'whatsapp', label: 'WhatsApp Folder', count: waRecordings.length },
              { value: 'detectors', label: 'Detectors', count: detectorTotal },
            ]}
          />
          <WindowSearchInput
            value={queueFilter}
            onChange={(v) => {
              setQueueFilter(v);
              setVisibleLimit(60);
            }}
            placeholder={
              subTab === 'queue'
                ? 'Search queue, gloss, sender, root…'
                : subTab === 'whatsapp'
                  ? 'Search WhatsApp months or clips…'
                  : 'Search detector flags, IDs, tokens…'
            }
            primaryShortcut={true}
            resultCount={
              subTab === 'queue'
                ? filteredStaging.length
                : subTab === 'whatsapp'
                  ? visibleWaRecs.length
                  : activeDetectorCount
            }
            className="w-56 sm:w-72"
          />
        </div>

        {/* Contextual Actions */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {subTab === 'queue' && (
            <>
              <button
                type="button"
                onClick={() => setShowAddRow((v) => !v)}
                className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add
              </button>
              <label className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] hover:border-[#0F5C6E] inline-flex items-center gap-1 cursor-pointer">
                <Upload className="w-3.5 h-3.5" /> Import Staging
                <input
                  type="file"
                  accept=".json,.yaml,.yml,.txt"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) void handleImportStagingFile(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
              {staging.length > 0 && (
                <button
                  type="button"
                  onClick={handleExportStagingYaml}
                  className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] hover:border-[#0F5C6E] inline-flex items-center gap-1 cursor-pointer"
                  title="Download staging queue as staging.yaml"
                >
                  <Download className="w-3.5 h-3.5" /> Export YAML
                </button>
              )}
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

          {/* Status & Toggle Filter Strip */}
          {staging.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <SegmentedToggle
                  value={statusFilter}
                  onChange={(next) => {
                    setStatusFilter(next);
                    setVisibleLimit(60);
                  }}
                  options={[
                    { value: 'pending', label: 'Pending', count: statusCounts.pending },
                    { value: 'approved', label: 'Approved', count: statusCounts.approved },
                    { value: 'skipped', label: 'Skipped', count: statusCounts.skipped },
                    { value: 'all', label: 'All', count: statusCounts.all },
                  ]}
                />

                <span className="h-4 w-px bg-[#E4E1D8] dark:bg-[#252A30]" />

                <ToggleFilterButton
                  active={kindFilter === 'word'}
                  onClick={() => {
                    setKindFilter(kindFilter === 'word' ? 'all' : 'word');
                    setVisibleLimit(60);
                  }}
                >
                  Words
                </ToggleFilterButton>
                <ToggleFilterButton
                  active={kindFilter === 'root'}
                  onClick={() => {
                    setKindFilter(kindFilter === 'root' ? 'all' : 'root');
                    setVisibleLimit(60);
                  }}
                >
                  Roots
                </ToggleFilterButton>

                <span className="h-4 w-px bg-[#E4E1D8] dark:bg-[#252A30]" />

                {(
                  [
                    ['not_in_glossary', 'New'],
                    ['in_glossary', 'In glossary'],
                    ['with_audio', 'With audio'],
                    ['needs_word', 'Empty word'],
                  ] as const
                ).map(([fk, flabel]) => (
                  <ToggleFilterButton
                    key={fk}
                    active={facetFilter === fk}
                    onClick={() => {
                      setFacetFilter(facetFilter === fk ? 'all' : fk);
                      setVisibleLimit(60);
                    }}
                  >
                    {flabel}
                  </ToggleFilterButton>
                ))}

                {availableSourceTypes.length > 0 && (
                  <>
                    <span className="h-4 w-px bg-[#E4E1D8] dark:bg-[#252A30]" />
                    {availableSourceTypes.map((st) => (
                      <ToggleFilterButton
                        key={st}
                        active={sourceTypeFilter === st}
                        onClick={() => {
                          setSourceTypeFilter(sourceTypeFilter === st ? 'all' : st);
                          setVisibleLimit(60);
                        }}
                      >
                        {st}
                      </ToggleFilterButton>
                    ))}
                  </>
                )}

                {hasQueueFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setQueueFilter('');
                      setKindFilter('all');
                      setSourceTypeFilter('all');
                      setFacetFilter('all');
                      setVisibleLimit(60);
                    }}
                    className="h-6 px-1.5 text-[11px] font-medium text-[#0F5C6E] dark:text-[#38BDF8] hover:underline cursor-pointer"
                  >
                    Reset
                  </button>
                )}
              </div>

              <span className="font-mono text-[11px] text-[#6C6960] dark:text-[#8E959E] tabular-nums">
                Showing {visibleStaging.length}/{filteredStaging.length}
              </span>
            </div>
          )}

          {filteredStaging.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#6C6960] border border-dashed border-[#D8D4C8] dark:border-[#2C323B] rounded">
              {staging.length === 0 ? (
                <>
                  Staging queue is empty. Import <code className="font-mono">staging.yaml</code> /{' '}
                  <code className="font-mono">.json</code> / <code className="font-mono">.txt</code>, extract a
                  WhatsApp folder, or stage tokens from Audio.
                </>
              ) : (
                <>No staging items match the current filters ({staging.length} total in queue).</>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="border border-[#E4E1D8] dark:border-[#252A30] rounded bg-white dark:bg-[#16191D] divide-y divide-[#ECEAE2] dark:divide-[#232830]">
                {visibleStaging.map((item) => {
                  const isExpanded = expandedId === item.id;
                  const draft = item.draftEntry as Record<string, unknown> | undefined;
                  const draftForms =
                    draft?.forms && typeof draft.forms === 'object' && !Array.isArray(draft.forms)
                      ? Object.entries(draft.forms as Record<string, unknown>).filter(
                          ([, v]) => (typeof v === 'string' && v.trim()) || (Array.isArray(v) && v.length > 0),
                        )
                      : [];
                  const draftMeanings = Array.isArray(draft?.meanings)
                    ? (draft.meanings as Array<Record<string, unknown>>)
                    : [];
                  const draftIdioms = Array.isArray(draft?.idioms)
                    ? (draft.idioms as Array<Record<string, unknown>>)
                    : [];
                  const draftStems = Array.isArray(draft?.stems)
                    ? (draft.stems as Array<Record<string, unknown>>)
                    : [];
                  const isMissingWord = !item.word.trim();
                  const wordCuts = item.word.trim() ? getCutsForSurface(item.word) : [];
                  const itemAudioSet = new Set((item.audios || []).map((a) => a.split(/[\\/]/).pop()?.toLowerCase() || ''));
                  const bestCut =
                    wordCuts.find((c) => {
                      const bn = (c.audioFilename || c.audioUrl || '').replace(/^local_audio:/i, '').split(/[\\/]/).pop()?.toLowerCase() || '';
                      return Boolean(bn && itemAudioSet.has(bn));
                    }) || wordCuts[0];
                  const isBestCutPlaying = Boolean(bestCut && activePlayback?.attestation.id === bestCut.id);

                  return (
                    <div key={item.id} className="px-2.5 py-2 space-y-1.5 text-xs">
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center">
                        <div className="sm:col-span-3 flex items-center gap-1">
                          <input
                            value={item.word}
                            onChange={(e) =>
                              void api.saveStaging({ ...item, word: e.target.value }).then(onRefreshBootstrap)
                            }
                            placeholder={item.entryType === 'root' ? 'Type root (e.g. k-t-b)…' : 'Type word…'}
                            className={`w-full h-7 px-2 font-semibold rounded border bg-white dark:bg-[#111315] ${
                              isMissingWord
                                ? 'border-amber-400 dark:border-amber-600/80 placeholder:text-amber-600/80 dark:placeholder:text-amber-400/80'
                                : 'border-[#D8D4C8] dark:border-[#2C323B]'
                            }`}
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
                            title="Inspect draft entry, audio clips, WhatsApp context & edit fields"
                          >
                            {isExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                            Details
                          </button>
                          {item.status !== 'approved' && (
                            <button
                              type="button"
                              onClick={() => void handlePromoteStaging(item)}
                              disabled={isMissingWord}
                              title={isMissingWord ? 'Enter a word or root first to promote' : 'Promote to Glossary'}
                              className="h-7 px-2 rounded bg-[#0F5C6E] disabled:opacity-40 text-white font-medium inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" /> Promote
                            </button>
                          )}
                          {item.status === 'pending' ? (
                            <button
                              type="button"
                              onClick={() =>
                                void api.saveStaging({ ...item, status: 'skipped' }).then(onRefreshBootstrap)
                              }
                              className="h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[#6C6960] dark:text-[#9CA3AF] hover:border-amber-500 inline-flex items-center gap-0.5 cursor-pointer"
                              title="Mark as skipped"
                            >
                              <SkipForward className="w-3 h-3" /> Skip
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                void api.saveStaging({ ...item, status: 'pending' }).then(onRefreshBootstrap)
                              }
                              className="h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[#0F5C6E] dark:text-[#38BDF8] hover:border-[#0F5C6E] inline-flex items-center gap-0.5 cursor-pointer"
                              title="Move back to pending"
                            >
                              <RotateCcw className="w-3 h-3" /> Reopen
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void api.deleteStaging(item.id).then(onRefreshBootstrap)}
                            className="h-7 px-1.5 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center cursor-pointer"
                            title="Delete candidate"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {/* Metadata & Raw Line Summary */}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                        {statusFilter === 'all' && (
                          <span
                            className={`px-1.5 py-0.2 rounded font-mono text-[10px] ${
                              item.status === 'approved'
                                ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300'
                                : item.status === 'skipped' || item.status === 'dismissed'
                                  ? 'bg-neutral-200 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300'
                                  : 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300'
                            }`}
                          >
                            {item.status}
                          </span>
                        )}
                        {item.sourceType && (
                          <span className="px-1.5 rounded bg-[#EFECE3] dark:bg-[#22272E] font-mono text-[10px]">
                            {item.sourceType}
                          </span>
                        )}
                        {item.alreadyInGlossary && (
                          <span className="px-1.5 rounded bg-sky-100 dark:bg-sky-900/40 text-sky-800 dark:text-sky-300 font-mono text-[10px]">
                            in glossary
                          </span>
                        )}
                        {bestCut && (
                          <button
                            type="button"
                            onClick={() => (isBestCutPlaying ? stopPlayback() : playAttestation(bestCut))}
                            className={`px-1.5 rounded font-mono text-[10px] inline-flex items-center gap-1 cursor-pointer transition-colors ${
                              isBestCutPlaying
                                ? 'bg-[#0F5C6E] text-white'
                                : 'bg-emerald-100/90 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-200/80 dark:hover:bg-emerald-900/60'
                            }`}
                            title={`Play saved cut "${bestCut.target.surface}" (${bestCut.startSec.toFixed(2)}s–${bestCut.endSec.toFixed(2)}s)`}
                          >
                            {isBestCutPlaying ? (
                              <span className="inline-flex items-end gap-[1.5px] h-2.5 w-2.5 shrink-0">
                                <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-1" />
                                <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-2" />
                                <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-3" />
                              </span>
                            ) : (
                              <Play className="w-2.5 h-2.5 fill-current" />
                            )}
                            Cut {bestCut.startSec.toFixed(1)}–{bestCut.endSec.toFixed(1)}s
                          </button>
                        )}
                        {item.audios && item.audios.length > 0 && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handlePlayStagingAudio(item.id, item.audios![0])}
                              className="px-1.5 rounded bg-[#0F5C6E]/12 dark:bg-[#38BDF8]/15 text-[#0F5C6E] dark:text-[#38BDF8] font-mono text-[10px] inline-flex items-center gap-0.5 cursor-pointer hover:underline"
                              title={`Play full clip ${item.audios[0]}`}
                            >
                              <Volume2 className="w-3 h-3" /> {item.audios.length} audio
                            </button>
                            {onOpenWordClipAligner && (
                              <button
                                type="button"
                                onClick={() => {
                                  const af0 = item.audios![0];
                                  const matchCut = wordCuts.find((c) => {
                                    const bn = (c.audioFilename || c.audioUrl || '').replace(/^local_audio:/i, '').split(/[\\/]/).pop()?.toLowerCase() || '';
                                    return bn === (af0.split(/[\\/]/).pop()?.toLowerCase() || '');
                                  });
                                  onOpenWordClipAligner({
                                    attestation: matchCut,
                                    targetWord: item.word,
                                    entryType: matchCut
                                      ? matchCut.target.kind === 'root_base' || matchCut.target.entryId.startsWith('r')
                                        ? 'root'
                                        : 'word'
                                      : item.entryType,
                                    entryId: matchCut?.target.entryId,
                                    audioFilename: af0,
                                    speaker: matchCut?.speaker || item.sender || 'Grandma',
                                    startSec: matchCut?.startSec,
                                    endSec: matchCut?.endSec,
                                    contextLd: item.rawLine || item.context?.[0],
                                    contextHe: item.meaning_he,
                                    contextEn: item.meaning_en,
                                  });
                                }}
                                className="px-1.5 rounded border border-[#0F5C6E]/35 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 font-mono text-[10px] inline-flex items-center gap-0.5 cursor-pointer"
                                title="Define where this word starts & ends in the voice note (AI) and link to Glossary"
                              >
                                <Scissors className="w-2.5 h-2.5" /> {bestCut ? 'Edit Cut (AI)' : 'Clip Word (AI)'}
                              </button>
                            )}
                          </>
                        )}
                        {draftForms.length > 0 && (
                          <span className="font-mono text-[10px] opacity-80">{draftForms.length} forms</span>
                        )}
                        {draftStems.length > 0 && (
                          <span className="font-mono text-[10px] opacity-80">{draftStems.length} stems</span>
                        )}
                        {draftIdioms.length > 0 && (
                          <span className="font-mono text-[10px] opacity-80">{draftIdioms.length} idioms</span>
                        )}
                        {(item.date || item.time) && (
                          <span className="font-mono text-[10px] opacity-75">
                            {[item.date, item.time].filter(Boolean).join(' ')}
                          </span>
                        )}
                        {(item.rawLine || item.context?.[0]) && (
                          <span dir="auto" className="font-lang truncate max-w-2xl text-[#3F3D37] dark:text-[#C5CAD1]">
                            {item.rawLine || item.context?.[0]}
                          </span>
                        )}
                      </div>

                      {/* Inline audio player if playing for this item */}
                      {playingAudio && playingAudio.itemId === item.id && (
                        <div className="flex items-center gap-2 px-2 py-1 rounded bg-[#FAF9F5] dark:bg-[#111315] border border-[#E4E1D8] dark:border-[#252A30]">
                          <span className="font-mono text-[11px] truncate">{playingAudio.filename}</span>
                          <audio src={playingAudio.url} controls autoPlay className="h-7 flex-1" />
                          <button
                            type="button"
                            onClick={() => setPlayingAudio(null)}
                            className="text-[11px] text-[#6C6960] hover:text-red-600 cursor-pointer"
                          >
                            Close
                          </button>
                        </div>
                      )}

                      {isExpanded && (
                        <div className="pt-2 mt-1 border-t border-[#ECEAE2] dark:border-[#232830] space-y-2.5">
                          {/* Editable extra fields */}
                          <div className="grid grid-cols-2 sm:grid-cols-12 gap-1.5">
                            <select
                              value={item.gender || ''}
                              onChange={(e) =>
                                void api.saveStaging({ ...item, gender: e.target.value }).then(onRefreshBootstrap)
                              }
                              className="sm:col-span-2 h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
                            >
                              <option value="">gender</option>
                              <option value="masculine">masculine</option>
                              <option value="feminine">feminine</option>
                              <option value="common">common</option>
                            </select>
                            <input
                              value={item.plural || ''}
                              onChange={(e) =>
                                void api.saveStaging({ ...item, plural: e.target.value }).then(onRefreshBootstrap)
                              }
                              placeholder="Plural form"
                              className="sm:col-span-3 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
                            />
                            <input
                              value={item.rootGuess || ''}
                              onChange={(e) =>
                                void api.saveStaging({ ...item, rootGuess: e.target.value }).then(onRefreshBootstrap)
                              }
                              placeholder="Root (e.g. k-t-b or r0012)"
                              className="sm:col-span-2 h-7 px-2 font-lang rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
                            />
                            <input
                              value={item.notes || ''}
                              onChange={(e) =>
                                void api.saveStaging({ ...item, notes: e.target.value }).then(onRefreshBootstrap)
                              }
                              placeholder="Notes / etymology"
                              className="col-span-2 sm:col-span-5 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
                            />
                          </div>

                          {/* Audio Chips */}
                          {item.audios && item.audios.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[11px] font-medium text-[#6C6960] dark:text-[#8E959E]">
                                Voice notes:
                              </span>
                              {item.audios.map((af) => {
                                const afBase = af.split(/[\\/]/).pop()?.toLowerCase() || '';
                                const afCut = wordCuts.find((c) => {
                                  const bn = (c.audioFilename || c.audioUrl || '').replace(/^local_audio:/i, '').split(/[\\/]/).pop()?.toLowerCase() || '';
                                  return Boolean(bn && bn === afBase);
                                });
                                const playingAfCut = Boolean(afCut && activePlayback?.attestation.id === afCut.id);
                                return (
                                  <div key={af} className="inline-flex items-center gap-0.5">
                                    {afCut && (
                                      <button
                                        type="button"
                                        onClick={() => (playingAfCut ? stopPlayback() : playAttestation(afCut))}
                                        title={`Play saved cut (${afCut.startSec.toFixed(2)}s–${afCut.endSec.toFixed(2)}s)`}
                                        className={`px-1.5 py-0.5 rounded-l border border-r-0 font-mono text-[10.5px] inline-flex items-center gap-1 cursor-pointer ${
                                          playingAfCut
                                            ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white'
                                            : 'border-emerald-500/45 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                                        }`}
                                      >
                                        <Play className="w-2.5 h-2.5 fill-current" /> Cut
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => void handlePlayStagingAudio(item.id, af)}
                                      className={`px-2 py-0.5 ${afCut ? '' : 'rounded-l'} border border-[#0F5C6E]/35 bg-[#0F5C6E]/8 dark:bg-[#38BDF8]/12 text-[#0F5C6E] dark:text-[#38BDF8] font-mono text-[11px] inline-flex items-center gap-1 cursor-pointer hover:bg-[#0F5C6E]/15`}
                                    >
                                      <Play className="w-3 h-3" /> {af}
                                    </button>
                                    {onOpenWordClipAligner && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onOpenWordClipAligner({
                                            attestation: afCut,
                                            targetWord: item.word,
                                            entryType: afCut
                                              ? afCut.target.kind === 'root_base' || afCut.target.entryId.startsWith('r')
                                                ? 'root'
                                                : 'word'
                                              : item.entryType,
                                            entryId: afCut?.target.entryId,
                                            audioFilename: af,
                                            speaker: afCut?.speaker || item.sender || 'Grandma',
                                            startSec: afCut?.startSec,
                                            endSec: afCut?.endSec,
                                            contextLd: item.rawLine || item.context?.[0],
                                            contextHe: item.meaning_he,
                                            contextEn: item.meaning_en,
                                          })
                                        }
                                        title={`Define word start/end in ${af} (AI) & link to Glossary`}
                                        className="px-1.5 py-0.5 rounded-r border border-l-0 border-[#0F5C6E]/35 bg-white dark:bg-[#1A1E24] text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 font-mono text-[10.5px] inline-flex items-center gap-0.5 cursor-pointer"
                                      >
                                        <Scissors className="w-3 h-3" /> {afCut ? 'Edit' : 'Clip'}
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          {/* Structured Draft Entry Preview */}
                          {(draftForms.length > 0 ||
                            draftMeanings.length > 1 ||
                            draftStems.length > 0 ||
                            draftIdioms.length > 0 ||
                            Boolean(draft?.pattern) ||
                            Boolean(draft?.number) ||
                            Boolean(draft?.countability)) && (
                            <div className="p-2 rounded bg-[#FAF9F5] dark:bg-[#111315] border border-[#E4E1D8] dark:border-[#252A30] space-y-1.5 text-[11px]">
                              <div className="flex flex-wrap items-center gap-2 text-[#6C6960] dark:text-[#8E959E]">
                                <span className="font-semibold text-[#171614] dark:text-white">Draft Entry</span>
                                <span className="font-mono text-[10px]">id: {item.id}</span>
                                {Boolean(draft?.pattern) && (
                                  <span className="font-mono">pattern: {String(draft?.pattern)}</span>
                                )}
                                {Boolean(draft?.number) && (
                                  <span className="font-mono">number: {String(draft?.number)}</span>
                                )}
                                {Boolean(draft?.countability) && (
                                  <span className="font-mono">count: {String(draft?.countability)}</span>
                                )}
                              </div>

                              {draftForms.length > 0 && (
                                <div className="flex flex-wrap gap-1.5">
                                  {draftForms.map(([fk, fv]) => (
                                    <span
                                      key={fk}
                                      className="px-1.5 py-0.5 rounded bg-white dark:bg-[#1A1E24] border border-[#E4E1D8] dark:border-[#2C323B]"
                                    >
                                      <span className="text-[#6C6960] dark:text-[#8E959E]">{fk}:</span>{' '}
                                      <span className="font-lang font-medium">
                                        {Array.isArray(fv) ? fv.join(', ') : String(fv)}
                                      </span>
                                    </span>
                                  ))}
                                </div>
                              )}

                              {draftMeanings.length > 1 && (
                                <ol className="list-decimal pl-4 space-y-0.5">
                                  {draftMeanings.map((m, idx) => (
                                    <li key={idx}>
                                      {m.pos ? <span className="font-mono opacity-75">[{String(m.pos)}] </span> : null}
                                      <span>{String(m.meaning_en || '')}</span>
                                      {m.meaning_he ? (
                                        <span dir="rtl" className="font-hebrew text-[#6C6960] dark:text-[#9CA3AF]">
                                          {' '}
                                          · {String(m.meaning_he)}
                                        </span>
                                      ) : null}
                                    </li>
                                  ))}
                                </ol>
                              )}

                              {draftStems.length > 0 && (
                                <div className="space-y-1">
                                  {draftStems.map((st, idx) => {
                                    const bases =
                                      st.bases && typeof st.bases === 'object'
                                        ? Object.entries(st.bases as Record<string, unknown>).filter(
                                            ([, v]) => typeof v === 'string' && v.trim(),
                                          )
                                        : [];
                                    const stMeanings = Array.isArray(st.meanings)
                                      ? (st.meanings as Array<Record<string, unknown>>)
                                      : [];
                                    return (
                                      <div
                                        key={idx}
                                        className="p-1.5 rounded bg-white dark:bg-[#1A1E24] border border-[#E4E1D8] dark:border-[#2C323B] space-y-0.5"
                                      >
                                        <div className="flex flex-wrap items-center gap-2">
                                          <span className="font-mono font-semibold text-[#0F5C6E] dark:text-[#38BDF8]">
                                            Stem {String(st.stem || 'I')}
                                          </span>
                                          {st.pretendant ? (
                                            <span className="font-mono text-[10px] text-[#6C6960]">
                                              pretendant: {String(st.pretendant)}
                                            </span>
                                          ) : null}
                                          {bases.map(([bk, bv]) => (
                                            <span key={bk} className="font-mono text-[10px]">
                                              {bk}: <strong className="font-lang text-[11.5px]">{String(bv)}</strong>
                                            </span>
                                          ))}
                                        </div>
                                        {stMeanings.map((m, mi) => (
                                          <div key={mi} className="pl-2">
                                            {m.transitivity ? (
                                              <span className="font-mono text-[10px] opacity-70">
                                                [{String(m.transitivity)}
                                                {m.telicity ? `/${String(m.telicity)}` : ''}]{' '}
                                              </span>
                                            ) : null}
                                            <span>{String(m.meaning_en || '')}</span>
                                            {m.meaning_he ? (
                                              <span dir="rtl" className="font-hebrew text-[#6C6960] dark:text-[#9CA3AF]">
                                                {' '}
                                                · {String(m.meaning_he)}
                                              </span>
                                            ) : null}
                                          </div>
                                        ))}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}

                              {draftIdioms.length > 0 && (
                                <div className="space-y-0.5">
                                  <div className="font-medium text-[#6C6960] dark:text-[#8E959E]">Idioms:</div>
                                  {draftIdioms.map((idObj, idx) => {
                                    const im = Array.isArray(idObj.meanings)
                                      ? (idObj.meanings as Array<Record<string, unknown>>)[0]
                                      : idObj;
                                    return (
                                      <div key={idx} className="pl-2">
                                        <span className="font-lang font-semibold">{String(idObj.lishan_didan || '')}</span>
                                        {im?.meaning_en ? ` — ${String(im.meaning_en)}` : ''}
                                        {im?.meaning_he ? (
                                          <span dir="rtl" className="font-hebrew text-[#6C6960]">
                                            {' '}
                                            · {String(im.meaning_he)}
                                          </span>
                                        ) : null}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          )}

                          {/* WhatsApp Context Thread */}
                          {item.contextMessages && item.contextMessages.length > 0 && (
                            <div className="p-2 rounded bg-[#FAF9F5] dark:bg-[#111315] border border-[#E4E1D8] dark:border-[#252A30] space-y-1 text-[11px]">
                              <div className="font-semibold text-[#6C6960] dark:text-[#8E959E]">
                                Chat Context ({item.contextMessages.length} msgs)
                              </div>
                              <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
                                {item.contextMessages.map((cm, idx) => (
                                  <div
                                    key={idx}
                                    className={`px-2 py-1 rounded ${
                                      cm.is_target
                                        ? 'bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-700/60'
                                        : 'bg-white/80 dark:bg-[#16191D]'
                                    }`}
                                  >
                                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[#6C6960] dark:text-[#8E959E]">
                                      {cm.sender && <span className="font-semibold">{cm.sender}</span>}
                                      {(cm.date || cm.time) && (
                                        <span className="font-mono">
                                          {[cm.date, cm.time].filter(Boolean).join(' ')}
                                        </span>
                                      )}
                                      {cm.is_target && (
                                        <span className="px-1 rounded bg-amber-200 dark:bg-amber-800/60 text-amber-950 dark:text-amber-200 font-mono">
                                          target
                                        </span>
                                      )}
                                      {cm.audios?.map((af) => (
                                        <button
                                          key={af}
                                          type="button"
                                          onClick={() => void handlePlayStagingAudio(item.id, af)}
                                          className="text-[#0F5C6E] dark:text-[#38BDF8] font-mono hover:underline cursor-pointer"
                                        >
                                          ▶ {af}
                                        </button>
                                      ))}
                                    </div>
                                    {cm.body && (
                                      <div dir="auto" className="font-lang text-[#171614] dark:text-[#E5E7EB] whitespace-pre-wrap">
                                        {cm.body}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {filteredStaging.length > visibleLimit && (
                <div className="flex items-center justify-center gap-2 py-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((n) => n + 60)}
                    className="h-7 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D] hover:border-[#0F5C6E] cursor-pointer"
                  >
                    Show 60 more ({filteredStaging.length - visibleLimit} remaining)
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibleLimit(filteredStaging.length)}
                    className="h-7 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D] hover:border-[#0F5C6E] cursor-pointer"
                  >
                    Show all ({filteredStaging.length})
                  </button>
                </div>
              )}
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
                <SegmentedToggle
                  value={waVoiceFilter}
                  onChange={setWaVoiceFilter}
                  options={[
                    { value: 'untranscribed', label: 'Untranscribed', count: waRecsWithUntranscribed.length },
                    { value: 'all', label: 'All Months', count: waRecordings.length },
                  ]}
                />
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
                  <SegmentedToggle
                    value={waProvider}
                    onChange={setWaProvider}
                    options={[
                      { value: 'gemini', label: 'Gemini' },
                      { value: 'groq', label: 'Groq' },
                    ]}
                  />
                  <ToggleFilterButton
                    active={autoStageOnTranscribe}
                    onClick={() => setAutoStageOnTranscribe((v) => !v)}
                    title="Automatically stage new words found during transcription"
                  >
                    Auto-stage
                  </ToggleFilterButton>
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
                ['duplicates', 'Duplicates', filteredDuplicates.length],
                ['roots', 'Multi-Root', filteredRootMatches.length],
                ['cf', 'cf & Antonyms', filteredCfGaps.length],
                ['schema', 'Schema', filteredSchemaIssues.length],
                ['unindexed', 'Unindexed', filteredUnindexed.length],
                ['dismissed', 'Dismissed', filteredDismissed.length],
              ] as const
            ).map(([k, lbl, cnt]) => (
              <ToggleFilterButton
                key={k}
                size="sm"
                active={detectorTab === k}
                onClick={() => setDetectorTab(k)}
                count={cnt}
              >
                {lbl}
              </ToggleFilterButton>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-3 max-w-6xl w-full mx-auto space-y-1.5">
            {!report ? (
              <div className="text-xs text-[#6C6960] py-8 text-center">Scanning lexicon…</div>
            ) : detectorTab === 'duplicates' ? (
              filteredDuplicates.length === 0 ? (
                <div className="text-xs text-[#6C6960] py-8 text-center">
                  {detectorQuery ? 'No duplicates match your search.' : 'No duplicates found.'}
                </div>
              ) : (
                filteredDuplicates.map((d) => (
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
              filteredRootMatches.length === 0 ? (
                <div className="text-xs text-[#6C6960] py-8 text-center">No matching root candidates.</div>
              ) : (
                filteredRootMatches.map((rm) => (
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
              )
            ) : detectorTab === 'cf' ? (
              filteredCfGaps.length === 0 ? (
                <div className="text-xs text-[#6C6960] py-8 text-center">No matching cross-reference gaps.</div>
              ) : (
                filteredCfGaps.map((g) => (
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
              )
            ) : detectorTab === 'schema' ? (
              filteredSchemaIssues.length === 0 ? (
                <div className="text-xs text-[#6C6960] py-8 text-center">No matching schema issues.</div>
              ) : (
                filteredSchemaIssues.map((iss) => (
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
              )
            ) : detectorTab === 'unindexed' ? (
              filteredUnindexed.length === 0 ? (
                <div className="text-xs text-[#6C6960] py-8 text-center">No matching unindexed tokens.</div>
              ) : (
                filteredUnindexed.map((tok) => (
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
              )
            ) : filteredDismissed.length === 0 ? (
              <div className="text-xs text-[#6C6960] py-8 text-center">No matching dismissed items.</div>
            ) : (
              filteredDismissed.map((d) => {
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
