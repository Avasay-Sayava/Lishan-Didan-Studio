import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  BookMarked,
  Check,
  CheckCircle2,
  Circle,
  CloudDownload,
  CloudUpload,
  Cpu,
  Diff,
  Download,
  ExternalLink,
  FileCode2,
  FolderUp,
  HardDrive,
  LogOut,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type {
  AccessTier,
  AILogEntry,
  BatchJobStatus,
  DriveSyncFileItem,
  DriveUserInfo,
  DriveVaultInfo,
  PrivacyStatus,
  SpeakerProfile,
  StudioMeta,
  TranscriptRecording,
} from '../../shared/types';
import { api } from '../lib/api';
import {
  DRIVE_VAULT_FOLDER_NAME,
  inspectDriveVault,
  type DriveSyncSnapshot,
} from '../lib/googleDrive';
import { isAudioFilename, isStagingContent, isWhatsAppChatText, localStore } from '../lib/localStore';
import { isAbortError, startTrackedOperation, throwIfAborted } from '../lib/requestTracker';
import { SegmentedToggle, ToggleFilterButton, WindowSearchInput } from './FilterToolbar';
import { GoogleSignInButton } from './GoogleSignInButton';
import { SyncDiffPanel } from './SyncDiffPanel';

interface SyncExportViewProps {
  meta: StudioMeta | null;
  transcripts: TranscriptRecording[];
  speakers: SpeakerProfile[];
  driveUser: DriveUserInfo | null;
  driveConnected: boolean;
  driveAuthBusy: boolean;
  drivePullBusy: boolean;
  syncBusy?: boolean;
  syncProgress?: string;
  syncFiles?: DriveSyncFileItem[];
  onClearSyncFiles?: () => void;
  onCancelDriveSync?: () => void;
  onCancelDrivePull?: () => void;
  aiEnabled?: boolean;
  jobs?: BatchJobStatus[];
  onOpenAiDrawer?: () => void;
  includeWorkbenchSync: boolean;
  onToggleIncludeWorkbench: (next: boolean) => void;
  onConnectDrive: () => void;
  onDisconnectDrive: () => void;
  onPullFromDrive: (includeWorkbench: boolean) => void;
  onRequestDriveSync: () => void;
  onRefreshBootstrap: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SyncExportView({
  meta,
  transcripts,
  speakers,
  driveUser,
  driveConnected,
  driveAuthBusy,
  drivePullBusy,
  syncBusy = false,
  syncProgress = '',
  syncFiles = [],
  onClearSyncFiles,
  onCancelDriveSync,
  onCancelDrivePull,
  aiEnabled = false,
  jobs = [],
  onOpenAiDrawer,
  includeWorkbenchSync,
  onToggleIncludeWorkbench,
  onConnectDrive,
  onDisconnectDrive,
  onPullFromDrive,
  onRequestDriveSync,
  onRefreshBootstrap,
  onNotify,
}: SyncExportViewProps) {
  const [privacy, setPrivacy] = useState<PrivacyStatus | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [wiping, setWiping] = useState(false);

  const [vaultInfo, setVaultInfo] = useState<DriveVaultInfo | null>(null);
  const [vaultChecking, setVaultChecking] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffSnapshot, setDiffSnapshot] = useState<DriveSyncSnapshot | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const importCancelRef = useRef<(() => void) | null>(null);
  const vaultCancelRef = useRef<(() => void) | null>(null);

  const [excludePrivate, setExcludePrivate] = useState(true);
  const [elanRecId, setElanRecId] = useState(transcripts[0]?.id || '');

  // One-step migration / folder import
  const [packBusy, setPackBusy] = useState(false);
  const [packProgress, setPackProgress] = useState('');
  const [packSummary, setPackSummary] = useState('');

  // Collapsible manual YAML paste
  const [wordsYaml, setWordsYaml] = useState('');
  const [rootsYaml, setRootsYaml] = useState('');
  const [importPreview, setImportPreview] = useState<{ wordsCount: number; rootsCount: number } | null>(null);

  // Speakers Registry form + inline edit state
  const [newSpeaker, setNewSpeaker] = useState<{
    name: string;
    initials: string;
    role: string;
    birthYear: string;
    originPlace: string;
    consentStatus: SpeakerProfile['consentStatus'];
    accessTier: AccessTier;
    notes: string;
  }>({
    name: '',
    initials: '',
    role: 'Elder / Primary Consultant',
    birthYear: '',
    originPlace: 'Naghada (Naqadeh / Solduz)',
    consentStatus: 'family_archive_only',
    accessTier: 'family_private',
    notes: '',
  });
  const [editingSpeakerId, setEditingSpeakerId] = useState<string | null>(null);
  const [editSpeaker, setEditSpeaker] = useState<{
    id: string;
    name: string;
    initials: string;
    role: string;
    birthYear: string;
    originPlace: string;
    consentStatus: SpeakerProfile['consentStatus'];
    accessTier: AccessTier;
    notes: string;
  } | null>(null);
  const [cleaningSpeakers, setCleaningSpeakers] = useState(false);
  const [confirmDeleteSpeakerId, setConfirmDeleteSpeakerId] = useState<string | null>(null);

  // Sync file list filter & live AI logs
  const [syncFileFilter, setSyncFileFilter] = useState<'all' | 'remaining' | 'done' | 'error'>('all');
  const [aiLogs, setAiLogs] = useState<AILogEntry[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [autoPollLogs, setAutoPollLogs] = useState(true);

  const loadAiLogs = async (silent = false) => {
    if (!aiEnabled) return;
    if (!silent) setLogsLoading(true);
    try {
      const res = await api.aiLogs();
      setAiLogs(res.logs || []);
    } catch {
      // ignore
    } finally {
      if (!silent) setLogsLoading(false);
    }
  };

  useEffect(() => {
    if (!aiEnabled) return;
    void loadAiLogs(true);
    if (!autoPollLogs) return;
    const t = window.setInterval(() => void loadAiLogs(true), 2500);
    return () => window.clearInterval(t);
  }, [aiEnabled, autoPollLogs]);

  const speakersNeedCleanup = (() => {
    const seen = new Set<string>();
    for (const sp of speakers) {
      if (/[()[\]{}&/\\,.:;]/.test(sp.initials || '')) return true;
      if (/[(&+]/.test(sp.name)) return true;
      const base = sp.name.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
      if (seen.has(base)) return true;
      seen.add(base);
    }
    return false;
  })();

  const refreshPrivacy = async () => {
    try {
      setPrivacy(await api.privacyStatus());
    } catch {
      // ignore
    }
  };

  const refreshDriveVault = async () => {
    if (!driveConnected) {
      setVaultInfo(null);
      return;
    }
    vaultCancelRef.current?.();
    const op = startTrackedOperation('Check Google Drive vault', 'sync');
    vaultCancelRef.current = op.cancel;
    setVaultChecking(true);
    try {
      setVaultInfo(await inspectDriveVault(op.signal));
    } catch (err) {
      if (!isAbortError(err)) {
        onNotify(err instanceof Error ? err.message : 'Could not inspect Google Drive', 'error');
      }
    } finally {
      vaultCancelRef.current = null;
      op.finish();
      setVaultChecking(false);
    }
  };

  const refreshDiffSnapshot = async () => {
    setDiffLoading(true);
    try {
      setDiffSnapshot(await localStore.buildDriveSnapshot());
    } finally {
      setDiffLoading(false);
    }
  };

  useEffect(() => {
    if (!diffOpen) return;
    void refreshDiffSnapshot();
  }, [diffOpen, meta?.github.dirtyCount, meta?.wordCount, meta?.rootCount, meta?.transcriptCount, meta?.attestationCount, includeWorkbenchSync]);

  useEffect(() => {
    void refreshPrivacy();
  }, []);

  useEffect(() => {
    void refreshPrivacy();
    void refreshDriveVault();
  }, [driveConnected]);

  useEffect(() => {
    if (!elanRecId && transcripts[0]?.id) setElanRecId(transcripts[0].id);
  }, [transcripts, elanRecId]);

  const handleWipeLocalCache = async () => {
    setWiping(true);
    try {
      const res = await api.wipeLocalCache();
      setConfirmWipe(false);
      onRefreshBootstrap();
      await refreshPrivacy();
      onNotify(`Cleared local cache (${res.clearedAudioFiles} audio clips)`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Clear cache failed', 'error');
    } finally {
      setWiping(false);
    }
  };

  const handleMigrateFiles = async (fileList: FileList) => {
    const op = startTrackedOperation(`Import ${fileList.length} file${fileList.length === 1 ? '' : 's'}`, 'import');
    importCancelRef.current = op.cancel;
    setPackBusy(true);
    setPackProgress('Scanning files…');
    setPackSummary('');
    try {
      const payload: Parameters<typeof api.importDataPack>[0] = {};
      const audioFiles: File[] = [];
      const stagingFiles: Array<{ name: string; text: string }> = [];
      const dismissedFiles: Array<{ name: string; text: string }> = [];
      const whatsappTextParts: string[] = [];

      for (const f of Array.from(fileList)) {
        throwIfAborted(op.signal);
        const lower = f.name.toLowerCase();
        if (isAudioFilename(f.name)) {
          audioFiles.push(f);
          continue;
        }
        if (
          lower.endsWith('.jpg') ||
          lower.endsWith('.jpeg') ||
          lower.endsWith('.png') ||
          lower.endsWith('.webp') ||
          lower.endsWith('.mp4') ||
          lower.endsWith('.mov') ||
          lower.endsWith('.vcf') ||
          lower.endsWith('.pdf')
        ) {
          continue;
        }
        if (
          (lower.includes('stag') || lower.includes('queue') || lower.includes('candidate')) &&
          (lower.endsWith('.json') || lower.endsWith('.yaml') || lower.endsWith('.yml') || lower.endsWith('.txt'))
        ) {
          const text = await f.text();
          if (isStagingContent(text, f.name) || !lower.endsWith('.txt')) {
            stagingFiles.push({ name: f.name, text });
          } else if (isWhatsAppChatText(text)) {
            whatsappTextParts.push(text);
          }
        } else if (
          lower.includes('dismiss') &&
          (lower.endsWith('.json') || lower.endsWith('.yaml') || lower.endsWith('.yml') || lower.endsWith('.txt'))
        ) {
          dismissedFiles.push({ name: f.name, text: await f.text() });
        } else if (lower.includes('words') && (lower.endsWith('.yaml') || lower.endsWith('.yml'))) {
          payload.wordsYaml = await f.text();
        } else if (lower.includes('roots') && (lower.endsWith('.yaml') || lower.endsWith('.yml'))) {
          payload.rootsYaml = await f.text();
        } else if (lower.includes('whatsapp_chat') && lower.endsWith('.json')) {
          payload.whatsappChatJson = await f.text();
        } else if (lower.includes('transcript') && lower.endsWith('.json')) {
          payload.transcriptsJson = await f.text();
        } else if (lower.includes('attest') && lower.endsWith('.json')) {
          payload.attestationsJson = await f.text();
        } else if (lower.includes('speaker') && lower.endsWith('.json')) {
          payload.speakersJson = await f.text();
        } else if (lower.includes('igt') && lower.endsWith('.json')) {
          payload.igtJson = await f.text();
        } else if ((lower.includes('academic_meta') || lower.includes('entry_meta')) && lower.endsWith('.json')) {
          payload.entryMetaJson = await f.text();
        } else if (lower.includes('archive') && lower.endsWith('.json')) {
          payload.archiveJson = await f.text();
        } else if (
          (lower.endsWith('.yaml') || lower.endsWith('.yml') || lower.endsWith('.json') || lower.endsWith('.txt')) &&
          !lower.includes('tree')
        ) {
          const text = await f.text();
          if (isStagingContent(text, f.name)) {
            stagingFiles.push({ name: f.name, text });
          } else if (lower.endsWith('.txt') && (isWhatsAppChatText(text) || lower.includes('whatsapp') || lower.includes('chat'))) {
            whatsappTextParts.push(text);
          }
        }
      }

      if (stagingFiles.length > 0) payload.stagingFiles = stagingFiles;
      if (dismissedFiles.length > 0) payload.dismissedFiles = dismissedFiles;
      if (whatsappTextParts.length > 0) {
        payload.whatsappText = whatsappTextParts.join('\n');
      }
      throwIfAborted(op.signal);
      if (audioFiles.length > 0) {
        payload.audioFiles = audioFiles;
        payload.onProgress = (done, total) => {
          setPackProgress(`Saving audio ${done}/${total}…`);
          op.update(`Importing audio ${done}/${total}`);
        };
      }

      const hasAny =
        payload.wordsYaml ||
        payload.rootsYaml ||
        payload.transcriptsJson ||
        stagingFiles.length > 0 ||
        dismissedFiles.length > 0 ||
        payload.whatsappChatJson ||
        payload.attestationsJson ||
        payload.speakersJson ||
        payload.igtJson ||
        payload.entryMetaJson ||
        payload.archiveJson ||
        payload.whatsappText ||
        (payload.audioFiles && payload.audioFiles.length > 0);

      if (!hasAny) {
        onNotify('No recognized lexicon, staging, dismissed, transcript, WhatsApp .txt, or audio files found.', 'error');
        return;
      }

      const res = await api.importDataPack(payload);
      onRefreshBootstrap();
      await refreshPrivacy();

      const parts: string[] = [];
      if (res.importedWords) parts.push(`${res.importedWords} words`);
      if (res.importedRoots) parts.push(`${res.importedRoots} roots`);
      if (res.importedTranscripts) parts.push(`${res.importedTranscripts} transcripts`);
      if (res.importedChatMessages) parts.push(`${res.importedChatMessages} chat msgs`);
      if (res.importedStaging) parts.push(`${res.importedStaging} staged`);
      if (res.importedDismissed) parts.push(`${res.importedDismissed} dismissed`);
      if (res.matchedAudio) parts.push(`${res.matchedAudio} audio matched`);
      if (res.createdAudio) parts.push(`${res.createdAudio} new audio clips`);
      const summary = parts.length > 0 ? `Imported: ${parts.join(' · ')}` : 'Import complete';
      setPackSummary(summary);
      onNotify(summary);
    } catch (err) {
      if (isAbortError(err)) {
        onNotify('Import cancelled');
      } else {
        onNotify(err instanceof Error ? err.message : 'Migration import failed', 'error');
      }
    } finally {
      importCancelRef.current = null;
      op.finish();
      setPackBusy(false);
      setPackProgress('');
    }
  };

  const handleAddSpeaker = async () => {
    if (!newSpeaker.name.trim()) return;
    try {
      await api.saveSpeaker({
        ...newSpeaker,
        name: newSpeaker.name.trim(),
        initials: newSpeaker.initials.trim() || undefined,
        birthYear: newSpeaker.birthYear.trim() || undefined,
        originPlace: newSpeaker.originPlace.trim() || 'Naghada (Naqadeh / Solduz)',
        notes: newSpeaker.notes.trim() || undefined,
      });
      setNewSpeaker({
        name: '',
        initials: '',
        role: 'Community Speaker',
        birthYear: '',
        originPlace: 'Naghada (Naqadeh / Solduz)',
        consentStatus: 'family_archive_only',
        accessTier: 'family_private',
        notes: '',
      });
      onRefreshBootstrap();
      onNotify('Speaker saved');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not save speaker', 'error');
    }
  };

  const handleStartEditSpeaker = (sp: SpeakerProfile) => {
    setEditingSpeakerId(sp.id);
    setEditSpeaker({
      id: sp.id,
      name: sp.name,
      initials: sp.initials || '',
      role: sp.role || 'Community Speaker',
      birthYear: sp.birthYear || '',
      originPlace: sp.originPlace || 'Naghada (Naqadeh / Solduz)',
      consentStatus: sp.consentStatus || 'family_archive_only',
      accessTier: sp.accessTier || 'family_private',
      notes: sp.notes || '',
    });
  };

  const handleSaveEditSpeaker = async () => {
    if (!editSpeaker || !editSpeaker.name.trim()) return;
    try {
      await api.saveSpeaker({
        id: editSpeaker.id,
        name: editSpeaker.name.trim(),
        initials: editSpeaker.initials.trim() || undefined,
        role: editSpeaker.role.trim() || 'Community Speaker',
        birthYear: editSpeaker.birthYear.trim() || undefined,
        originPlace: editSpeaker.originPlace.trim() || 'Naghada (Naqadeh / Solduz)',
        consentStatus: editSpeaker.consentStatus,
        accessTier: editSpeaker.accessTier,
        notes: editSpeaker.notes.trim() || undefined,
      });
      setEditingSpeakerId(null);
      setEditSpeaker(null);
      onRefreshBootstrap();
      onNotify('Speaker updated');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update speaker', 'error');
    }
  };

  const handleCleanSpeakers = async () => {
    setCleaningSpeakers(true);
    try {
      const res = await api.cleanSpeakers();
      setEditingSpeakerId(null);
      setEditSpeaker(null);
      onRefreshBootstrap();
      onNotify(`Speakers cleaned (${res.beforeCount} → ${res.afterCount})`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not clean speakers', 'error');
    } finally {
      setCleaningSpeakers(false);
    }
  };

  const runCuratedExport = (
    kind: 'words_yaml' | 'roots_yaml' | 'latex' | 'lift' | 'bibtex' | 'citation_cff' | 'archive_json' | 'elan',
  ) => {
    try {
      localStore.downloadCuratedExport(kind, { excludePrivate, recordingId: elanRecId });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Export failed', 'error');
    }
  };

  const [windowSearch, setWindowSearch] = useState('');
  const [sectionFilter, setSectionFilter] = useState<'all' | 'drive' | 'import' | 'exports' | 'speakers' | 'logs'>('all');
  const [speakerTierFilter, setSpeakerTierFilter] = useState<'all' | AccessTier>('all');
  const [logStatusFilter, setLogStatusFilter] = useState<'all' | 'ok' | 'retry' | 'error'>('all');

  const syncQuery = windowSearch.trim().toLowerCase();

  const filteredSpeakers = useMemo(() => {
    return speakers.filter((sp) => {
      if (speakerTierFilter !== 'all' && sp.accessTier !== speakerTierFilter) return false;
      if (!syncQuery) return true;
      return (
        sp.name.toLowerCase().includes(syncQuery) ||
        sp.initials.toLowerCase().includes(syncQuery) ||
        (sp.role || '').toLowerCase().includes(syncQuery) ||
        (sp.originPlace || '').toLowerCase().includes(syncQuery) ||
        (sp.notes || '').toLowerCase().includes(syncQuery) ||
        sp.accessTier.toLowerCase().includes(syncQuery)
      );
    });
  }, [speakers, speakerTierFilter, syncQuery]);

  const filteredElanTranscripts = useMemo(() => {
    if (!syncQuery) return transcripts;
    return transcripts.filter(
      (t) => t.title.toLowerCase().includes(syncQuery) || t.id.toLowerCase().includes(syncQuery),
    );
  }, [transcripts, syncQuery]);

  const filteredAiLogs = useMemo(() => {
    return aiLogs.filter((log) => {
      if (logStatusFilter !== 'all' && log.status !== logStatusFilter) return false;
      if (!syncQuery) return true;
      return (
        log.task.toLowerCase().includes(syncQuery) ||
        log.provider.toLowerCase().includes(syncQuery) ||
        (log.model || '').toLowerCase().includes(syncQuery) ||
        (log.label || '').toLowerCase().includes(syncQuery) ||
        (log.detail || '').toLowerCase().includes(syncQuery) ||
        log.status.toLowerCase().includes(syncQuery)
      );
    });
  }, [aiLogs, logStatusFilter, syncQuery]);

  const showSection = (sec: 'drive' | 'import' | 'exports' | 'speakers' | 'logs') =>
    sectionFilter === 'all' || sectionFilter === sec;

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#F6F5F0] dark:bg-[#111315] overflow-hidden">
      {/* Per-Window Search & Section Toggle Strip */}
      <div className="px-3 md:px-4 py-2 border-b border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#15181C] shrink-0">
        <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-2">
          <WindowSearchInput
            value={windowSearch}
            onChange={setWindowSearch}
            placeholder="Search sync files, speakers, ELAN clips, logs…"
            primaryShortcut={true}
            className="w-full sm:w-72"
          />
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['all', 'All'],
                ['drive', 'Drive'],
                ['import', 'Import'],
                ['exports', 'Exports'],
                ['speakers', 'Speakers'],
                ['logs', 'Logs'],
              ] as const
            ).map(([k, lbl]) => (
              <ToggleFilterButton
                key={k}
                size="sm"
                active={sectionFilter === k}
                onClick={() => setSectionFilter(k === sectionFilter && k !== 'all' ? 'all' : k)}
                count={
                  k === 'speakers'
                    ? filteredSpeakers.length
                    : k === 'logs'
                      ? filteredAiLogs.length
                      : undefined
                }
              >
                {lbl}
              </ToggleFilterButton>
            ))}
            {(syncQuery || sectionFilter !== 'all' || speakerTierFilter !== 'all' || logStatusFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setWindowSearch('');
                  setSectionFilter('all');
                  setSpeakerTierFilter('all');
                  setLogStatusFilter('all');
                }}
                className="h-7 px-1.5 text-[11px] font-medium text-[#0F5C6E] dark:text-[#38BDF8] hover:underline cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-3 md:p-4">
        <div className="max-w-5xl mx-auto space-y-3">
        {/* 1. Google Drive Sync */}
        {showSection('drive') && (
        <section className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-[#0F5C6E] dark:text-[#38BDF8]" />
              <h2 className="text-sm font-semibold">Google Drive Sync</h2>
              <span className="font-mono text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                {DRIVE_VAULT_FOLDER_NAME}/
              </span>
            </div>

            {meta && (
              <div className="font-mono text-[11px] text-[#57544C] dark:text-[#9CA3AF] tabular-nums">
                {meta.wordCount}w · {meta.rootCount}r · {meta.transcriptCount} clips · {meta.attestationCount} cuts ·{' '}
                <span className={meta.github.dirtyCount ? 'text-[#B45309] dark:text-[#FBBF24] font-semibold' : ''}>
                  {meta.github.dirtyCount} unsynced
                </span>
              </div>
            )}
          </div>

          {!driveConnected ? (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#ECEAE2] dark:border-[#232830]">
              <span className="text-[#57544C] dark:text-[#9CA3AF]">
                Optional sync between local computer &amp; phone via private Drive folder.
              </span>
              <GoogleSignInButton
                compact
                loading={driveAuthBusy}
                label="Connect Google Drive"
                onClick={onConnectDrive}
              />
            </div>
          ) : (
            <div className="space-y-2 pt-1.5 border-t border-[#ECEAE2] dark:border-[#232830]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                  <span className="font-sans font-medium text-xs">{driveUser?.email || driveUser?.displayName}</span>
                  {vaultInfo?.folderUrl && (
                    <a
                      href={vaultInfo.folderUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[#0F5C6E] dark:text-[#38BDF8] hover:underline inline-flex items-center gap-0.5 font-sans"
                    >
                      Open <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  <span className="text-[#6C6960] dark:text-[#8E959E]">
                    {vaultChecking
                      ? 'Checking…'
                      : vaultInfo?.exists
                        ? `${vaultInfo.curatedFileCount} files · ${vaultInfo.audioFileCount} audio${
                            vaultInfo.modifiedTime ? ` · ${new Date(vaultInfo.modifiedTime).toLocaleDateString()}` : ''
                          }`
                        : 'New vault'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setDiffOpen((v) => !v)}
                    className={`h-7 px-2.5 rounded border font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                      diffOpen
                        ? 'border-[#0F5C6E] bg-[#0F5C6E]/10 text-[#0F5C6E] dark:text-[#38BDF8]'
                        : 'border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E]'
                    }`}
                  >
                    <Diff className="w-3.5 h-3.5" />
                    {diffOpen ? 'Hide Diff' : 'Show Diff'}
                  </button>
                  <button
                    type="button"
                    disabled={drivePullBusy}
                    onClick={() => onPullFromDrive(includeWorkbenchSync)}
                    className="h-7 px-2.5 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    <CloudDownload className="w-3.5 h-3.5" />
                    {drivePullBusy ? 'Pulling…' : 'Pull'}
                  </button>
                  {drivePullBusy && onCancelDrivePull && (
                    <button
                      type="button"
                      onClick={onCancelDrivePull}
                      className="h-7 px-2 rounded border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <X className="w-3 h-3" /> Cancel Pull
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onRequestDriveSync}
                    className="h-7 px-2.5 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    {syncBusy ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CloudUpload className="w-3.5 h-3.5" />
                    )}
                    {syncBusy ? 'Syncing…' : `Sync${meta?.github.dirtyCount ? ` (${meta.github.dirtyCount})` : ''}`}
                  </button>
                  {syncBusy && onCancelDriveSync && (
                    <button
                      type="button"
                      onClick={onCancelDriveSync}
                      className="h-7 px-2 rounded border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <X className="w-3 h-3" /> Cancel Sync
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => (vaultChecking ? vaultCancelRef.current?.() : void refreshDriveVault())}
                    title={vaultChecking ? 'Cancel Drive check' : 'Refresh Drive status'}
                    className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${vaultChecking ? 'animate-spin' : ''}`} />
                    {vaultChecking ? 'Cancel' : 'Refresh'}
                  </button>
                  <button
                    type="button"
                    onClick={onDisconnectDrive}
                    title="Sign out"
                    className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-red-500 hover:text-red-600 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Sign out
                  </button>
                </div>
              </div>

              {diffOpen && (
                <div className="p-2.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]">
                  {diffLoading && !diffSnapshot ? (
                    <div className="text-[11px] font-mono text-[#6C6960]">Building diff…</div>
                  ) : (
                    <SyncDiffPanel
                      snapshot={diffSnapshot}
                      isNewVault={!vaultInfo?.exists}
                      includeWorkbench={includeWorkbenchSync}
                      driveConnected={driveConnected}
                      maxListHeightClass="max-h-80"
                      onNotify={onNotify}
                    />
                  )}
                </div>
              )}

              {syncBusy && syncFiles.length === 0 && (
                <div className="px-2.5 py-1.5 rounded bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/12 text-[#0F5C6E] dark:text-[#38BDF8] font-mono text-[11px] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                    <span className="truncate">Background sync: {syncProgress || 'Uploading to Google Drive…'}</span>
                  </div>
                  {onCancelDriveSync && (
                    <button
                      type="button"
                      onClick={onCancelDriveSync}
                      className="h-5 px-2 rounded border border-red-400/70 text-red-700 dark:text-red-300 font-sans text-[10.5px] font-medium inline-flex items-center gap-0.5 shrink-0 cursor-pointer"
                    >
                      <X className="w-2.5 h-2.5" /> Cancel
                    </button>
                  )}
                </div>
              )}

              {syncFiles.length > 0 &&
                (() => {
                  const doneCount = syncFiles.filter((f) => f.status === 'done').length;
                  const errCount = syncFiles.filter((f) => f.status === 'error').length;
                  const activeCount = syncFiles.filter((f) => f.status === 'uploading').length;
                  const pct = Math.round((doneCount / Math.max(1, syncFiles.length)) * 100);
                  const visibleFiles = syncFiles.filter((f) => {
                    if (syncFileFilter === 'remaining' && f.status !== 'pending' && f.status !== 'uploading') return false;
                    if (syncFileFilter === 'done' && f.status !== 'done') return false;
                    if (syncFileFilter === 'error' && f.status !== 'error') return false;
                    if (!syncQuery) return true;
                    return (
                      f.label.toLowerCase().includes(syncQuery) ||
                      (f.error || '').toLowerCase().includes(syncQuery)
                    );
                  });
                  return (
                    <div className="rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] overflow-hidden">
                      <div className="px-2.5 py-1.5 border-b border-[#E4E1D8] dark:border-[#252A30] space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {syncBusy ? (
                              <RefreshCw className="w-3.5 h-3.5 text-[#0F5C6E] dark:text-[#38BDF8] animate-spin shrink-0" />
                            ) : errCount > 0 ? (
                              <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                            )}
                            <span className="font-semibold text-[#171614] dark:text-white tabular-nums">
                              {doneCount}/{syncFiles.length} files ({pct}%)
                            </span>
                            {activeCount > 0 && (
                              <span className="text-[#0F5C6E] dark:text-[#38BDF8]">· {activeCount} uploading</span>
                            )}
                            {errCount > 0 && <span className="text-red-600">· {errCount} error</span>}
                            {syncBusy && syncProgress && (
                              <span className="text-[#6C6960] dark:text-[#8E959E] truncate hidden sm:inline">
                                · {syncProgress}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1">
                            {syncFiles.length > 4 && (
                              <SegmentedToggle
                                value={syncFileFilter}
                                onChange={setSyncFileFilter}
                                options={[
                                  { value: 'all', label: 'All' },
                                  { value: 'remaining', label: 'Left' },
                                  { value: 'done', label: 'Done' },
                                  { value: 'error', label: 'Err' },
                                ]}
                              />
                            )}
                            {syncBusy && onCancelDriveSync && (
                              <button
                                type="button"
                                onClick={onCancelDriveSync}
                                className="h-5 px-1.5 rounded border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 font-sans text-[10px] font-medium inline-flex items-center gap-0.5 cursor-pointer"
                              >
                                <X className="w-2.5 h-2.5" /> Cancel
                              </button>
                            )}
                            {!syncBusy && onClearSyncFiles && (
                              <button
                                type="button"
                                onClick={onClearSyncFiles}
                                className="h-5 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[10px] cursor-pointer"
                              >
                                Hide
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="h-1.5 rounded-full bg-[#E4E1D8] dark:bg-[#252A30] overflow-hidden">
                          <div
                            className={`h-full transition-all duration-200 ${
                              errCount > 0 ? 'bg-red-500' : 'bg-[#0F5C6E] dark:bg-[#38BDF8]'
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>

                      <div className="max-h-52 overflow-y-auto divide-y divide-[#ECEAE2] dark:divide-[#1F242B] font-mono text-[11px]">
                        {visibleFiles.map((f) => (
                          <div
                            key={f.key}
                            className={`px-2.5 py-1 flex items-center justify-between gap-2 ${
                              f.status === 'uploading' ? 'bg-[#0F5C6E]/8 dark:bg-[#38BDF8]/10' : ''
                            }`}
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              {f.status === 'done' ? (
                                <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              ) : f.status === 'uploading' ? (
                                <RefreshCw className="w-3 h-3 text-[#0F5C6E] dark:text-[#38BDF8] animate-spin shrink-0" />
                              ) : f.status === 'error' ? (
                                <AlertCircle className="w-3 h-3 text-red-600 shrink-0" />
                              ) : (
                                <Circle className="w-2.5 h-2.5 text-[#A8A399] shrink-0" />
                              )}
                              <span className="truncate text-[#171614] dark:text-[#ECEEEB]">{f.label}</span>
                              {f.bytes ? (
                                <span className="text-[10px] text-[#8A867C] shrink-0">{fmtBytes(f.bytes)}</span>
                              ) : null}
                            </div>
                            <div className="shrink-0 text-[10px]">
                              {f.status === 'done' ? (
                                <span className="text-emerald-700 dark:text-emerald-400">Synced</span>
                              ) : f.status === 'uploading' ? (
                                <span className="text-[#0F5C6E] dark:text-[#38BDF8] font-medium">Uploading…</span>
                              ) : f.status === 'error' ? (
                                <span className="text-red-600 truncate max-w-[200px] inline-block" title={f.error}>
                                  {f.error || 'Error'}
                                </span>
                              ) : (
                                <span className="text-[#8A867C]">Queued</span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}

              <label className="inline-flex items-center gap-1.5 text-[11px] text-[#57544C] dark:text-[#9CA3AF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeWorkbenchSync}
                  onChange={(e) => onToggleIncludeWorkbench(e.target.checked)}
                  className="accent-[#0F5C6E]"
                />
                Include <code className="font-mono">workbench/</code> (staging, dismissed &amp; chat)
              </label>
            </div>
          )}
        </section>
        )}

        {/* 2. One-Step Migrate & Import */}
        {showSection('import') && (
        <section className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FolderUp className="w-4 h-4 text-[#0F5C6E] dark:text-[#38BDF8]" />
              <h2 className="text-sm font-semibold">Migrate &amp; Import</h2>
              <span className="text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                YAML, JSON, staging, dismissed, WhatsApp .txt &amp; audio folders
              </span>
            </div>
            <div className="font-mono text-[11px] text-[#6C6960] dark:text-[#8E959E] tabular-nums">
              Cache: {privacy?.localCache.audioFileCount ?? 0} audio ({fmtBytes(privacy?.localCache.audioBytes ?? 0)})
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <label className="h-7 px-2.5 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white font-medium inline-flex items-center gap-1.5 cursor-pointer">
                <FolderUp className="w-3.5 h-3.5" />
                {packBusy ? packProgress || 'Importing…' : 'Import Folder'}
                <input
                  type="file"
                  multiple
                  webkitdirectory=""
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) void handleMigrateFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>

              <label className="h-7 px-2.5 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 font-medium inline-flex items-center gap-1.5 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                Select Files
                <input
                  type="file"
                  multiple
                  accept=".yaml,.yml,.json,.txt,.opus,.ogg,.mp3,.m4a,.wav,.webm,.aac,.flac,.wma,audio/*"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) void handleMigrateFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>

              {packBusy && (
                <button
                  type="button"
                  onClick={() => importCancelRef.current?.()}
                  className="h-7 px-2 rounded border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <X className="w-3 h-3" /> Cancel Import
                </button>
              )}

              {packSummary && (
                <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400">{packSummary}</span>
              )}
            </div>

            {!confirmWipe ? (
              <button
                type="button"
                onClick={() => setConfirmWipe(true)}
                className="h-7 px-2 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" /> Clear Cache
              </button>
            ) : (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  disabled={wiping}
                  onClick={() => void handleWipeLocalCache()}
                  className="h-7 px-2 rounded bg-red-600 text-white font-medium cursor-pointer disabled:opacity-50"
                >
                  {wiping ? 'Clearing…' : 'Confirm Clear'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmWipe(false)}
                  className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>

          <details className="pt-1 border-t border-[#ECEAE2] dark:border-[#232830]">
            <summary className="cursor-pointer text-[11px] font-medium text-[#57544C] dark:text-[#9CA3AF] hover:text-[#171614] dark:hover:text-white">
              Paste raw words.yaml / roots.yaml
            </summary>
            <div className="mt-2 space-y-2">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                <textarea
                  rows={4}
                  value={wordsYaml}
                  onChange={(e) => setWordsYaml(e.target.value)}
                  placeholder="Paste words.yaml…"
                  className="w-full p-2 font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
                />
                <textarea
                  rows={4}
                  value={rootsYaml}
                  onChange={(e) => setRootsYaml(e.target.value)}
                  placeholder="Paste roots.yaml…"
                  className="w-full p-2 font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-[#0F5C6E] dark:text-[#38BDF8]">
                  {importPreview ? `${importPreview.wordsCount} words · ${importPreview.rootsCount} roots valid` : ''}
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    disabled={!wordsYaml.trim() && !rootsYaml.trim()}
                    onClick={async () => {
                      try {
                        const res = await api.importYaml({
                          wordsYaml: wordsYaml || undefined,
                          rootsYaml: rootsYaml || undefined,
                          apply: false,
                        });
                        setImportPreview({ wordsCount: res.wordsCount, rootsCount: res.rootsCount });
                      } catch (err) {
                        onNotify(err instanceof Error ? err.message : 'YAML parse error', 'error');
                      }
                    }}
                    className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] disabled:opacity-40 cursor-pointer"
                  >
                    Validate
                  </button>
                  <button
                    type="button"
                    disabled={!wordsYaml.trim() && !rootsYaml.trim()}
                    onClick={async () => {
                      try {
                        const res = await api.importYaml({
                          wordsYaml: wordsYaml || undefined,
                          rootsYaml: rootsYaml || undefined,
                          apply: true,
                        });
                        setWordsYaml('');
                        setRootsYaml('');
                        setImportPreview(null);
                        onRefreshBootstrap();
                        await refreshPrivacy();
                        onNotify(`Imported ${res.wordsCount}w · ${res.rootsCount}r`);
                      } catch (err) {
                        onNotify(err instanceof Error ? err.message : 'Import failed', 'error');
                      }
                    }}
                    className="h-7 px-2.5 rounded bg-[#0F5C6E] text-white font-medium disabled:opacity-40 cursor-pointer"
                  >
                    Apply
                  </button>
                </div>
              </div>
            </div>
          </details>
        </section>
        )}

        {/* 3. Dictionary Book & Exports */}
        {showSection('exports') && (
        <section className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Dictionary Book &amp; Exports</h2>
            <label className="inline-flex items-center gap-1.5 text-[11px] text-[#57544C] dark:text-[#9CA3AF] cursor-pointer">
              <input
                type="checkbox"
                checked={excludePrivate}
                onChange={(e) => setExcludePrivate(e.target.checked)}
                className="accent-[#0F5C6E]"
              />
              Exclude <code className="font-mono">family_private</code>
            </label>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => runCuratedExport('latex')}
              className="h-7 px-2.5 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white inline-flex items-center gap-1.5 font-medium cursor-pointer"
            >
              <FileCode2 className="w-3.5 h-3.5" /> Full XeLaTeX Book (.tex)
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="h-7 px-2.5 rounded bg-[#171614] dark:bg-white text-white dark:text-[#171614] inline-flex items-center gap-1.5 font-medium cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" /> Print / Save PDF
            </button>
            <button
              type="button"
              onClick={() => runCuratedExport('words_yaml')}
              className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3 h-3" /> words.yaml
            </button>
            <button
              type="button"
              onClick={() => runCuratedExport('roots_yaml')}
              className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3 h-3" /> roots.yaml
            </button>
            <button
              type="button"
              onClick={() => runCuratedExport('lift')}
              className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1 cursor-pointer"
            >
              <BookMarked className="w-3 h-3" /> LIFT (.lift)
            </button>
            <button
              type="button"
              onClick={() => runCuratedExport('archive_json')}
              className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1 cursor-pointer"
            >
              <Archive className="w-3 h-3" /> CLDF Archive (.json)
            </button>
            <button
              type="button"
              onClick={() => runCuratedExport('bibtex')}
              className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3 h-3" /> BibTeX
            </button>
            <button
              type="button"
              onClick={() => runCuratedExport('citation_cff')}
              className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3 h-3" /> CITATION.cff
            </button>
          </div>

          {filteredElanTranscripts.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#ECEAE2] dark:border-[#232830]">
              <span className="text-[11px] text-[#57544C] dark:text-[#9CA3AF]">ELAN (.eaf):</span>
              <select
                value={filteredElanTranscripts.some((t) => t.id === elanRecId) ? elanRecId : filteredElanTranscripts[0].id}
                onChange={(e) => setElanRecId(e.target.value)}
                className="h-7 px-2 max-w-xs truncate rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
              >
                {filteredElanTranscripts.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => runCuratedExport('elan')}
                className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3 h-3" /> Download .eaf
              </button>
            </div>
          )}
        </section>
        )}

        {/* 4. Speakers Registry */}
        {showSection('speakers') && (
        <section className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Users className="w-4 h-4 text-[#0F5C6E] dark:text-[#38BDF8]" />
              <h2 className="text-sm font-semibold">Speakers</h2>
              <span className="font-mono text-[11px] text-[#6C6960] tabular-nums">
                {filteredSpeakers.length}/{speakers.length}
              </span>
              {speakers.length > 0 && (
                <div className="flex items-center gap-1">
                  {(
                    [
                      ['family_private', 'Private'],
                      ['academic', 'Academic'],
                      ['public', 'Public'],
                    ] as const
                  ).map(([tier, lbl]) => (
                    <ToggleFilterButton
                      key={tier}
                      active={speakerTierFilter === tier}
                      onClick={() => setSpeakerTierFilter(speakerTierFilter === tier ? 'all' : tier)}
                    >
                      {lbl}
                    </ToggleFilterButton>
                  ))}
                </div>
              )}
            </div>
            {speakersNeedCleanup && (
              <button
                type="button"
                disabled={cleaningSpeakers}
                onClick={() => void handleCleanSpeakers()}
                className="h-7 px-2 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="w-3 h-3" />
                {cleaningSpeakers ? 'Cleaning…' : 'Clean Duplicates & Initials'}
              </button>
            )}
          </div>

          {filteredSpeakers.length > 0 && (
            <div className="divide-y divide-[#ECEAE2] dark:divide-[#232830] border border-[#E4E1D8] dark:border-[#252A30] rounded">
              {filteredSpeakers.map((sp) => {
                const isEditing = editingSpeakerId === sp.id && editSpeaker;
                if (isEditing) {
                  return (
                    <div key={sp.id} className="p-2.5 bg-[#FAF9F5] dark:bg-[#111315] space-y-1.5">
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5">
                        <input
                          value={editSpeaker.name}
                          onChange={(e) => setEditSpeaker((p) => (p ? { ...p, name: e.target.value } : p))}
                          placeholder="Speaker name"
                          className="sm:col-span-4 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D]"
                        />
                        <input
                          value={editSpeaker.initials}
                          onChange={(e) => setEditSpeaker((p) => (p ? { ...p, initials: e.target.value } : p))}
                          placeholder="Initials"
                          maxLength={6}
                          className="sm:col-span-2 h-7 px-2 font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D]"
                        />
                        <input
                          value={editSpeaker.role}
                          onChange={(e) => setEditSpeaker((p) => (p ? { ...p, role: e.target.value } : p))}
                          placeholder="Role"
                          className="sm:col-span-3 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D]"
                        />
                        <input
                          value={editSpeaker.birthYear}
                          onChange={(e) => setEditSpeaker((p) => (p ? { ...p, birthYear: e.target.value } : p))}
                          placeholder="Birth yr"
                          className="sm:col-span-3 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D]"
                        />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5">
                        <input
                          value={editSpeaker.originPlace}
                          onChange={(e) => setEditSpeaker((p) => (p ? { ...p, originPlace: e.target.value } : p))}
                          placeholder="Origin place"
                          className="sm:col-span-4 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D]"
                        />
                        <select
                          value={editSpeaker.consentStatus}
                          onChange={(e) =>
                            setEditSpeaker((p) =>
                              p ? { ...p, consentStatus: e.target.value as SpeakerProfile['consentStatus'] } : p,
                            )
                          }
                          className="sm:col-span-3 h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D] font-mono text-[11px]"
                        >
                          <option value="family_archive_only">family_archive_only</option>
                          <option value="recorded_verbal">recorded_verbal</option>
                          <option value="written">written</option>
                          <option value="pending">pending</option>
                        </select>
                        <select
                          value={editSpeaker.accessTier}
                          onChange={(e) =>
                            setEditSpeaker((p) => (p ? { ...p, accessTier: e.target.value as AccessTier } : p))
                          }
                          className="sm:col-span-2 h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D] font-mono text-[11px]"
                        >
                          <option value="family_private">family_private</option>
                          <option value="academic">academic</option>
                          <option value="public">public</option>
                        </select>
                        <input
                          value={editSpeaker.notes}
                          onChange={(e) => setEditSpeaker((p) => (p ? { ...p, notes: e.target.value } : p))}
                          placeholder="Notes"
                          className="sm:col-span-3 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D]"
                        />
                      </div>
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingSpeakerId(null);
                            setEditSpeaker(null);
                          }}
                          className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <X className="w-3 h-3" /> Cancel
                        </button>
                        <button
                          type="button"
                          disabled={!editSpeaker.name.trim()}
                          onClick={() => void handleSaveEditSpeaker()}
                          className="h-6 px-2.5 rounded bg-[#0F5C6E] disabled:opacity-45 text-white font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Check className="w-3 h-3" /> Save
                        </button>
                      </div>
                    </div>
                  );
                }

                return (
                  <div key={sp.id} className="px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-semibold">{sp.name}</span>{' '}
                      <span className="font-mono text-[10.5px] text-[#6C6960]">({sp.initials})</span>
                      <span className="text-[#57544C] dark:text-[#9CA3AF] ml-2">
                        {sp.role} · {sp.originPlace}
                        {sp.birthYear ? ` · b. ${sp.birthYear}` : ''}
                      </span>
                      {sp.notes && <span className="text-[#8A867C] ml-2">— {sp.notes}</span>}
                    </div>
                    <div className="flex items-center gap-1">
                      <SegmentedToggle
                        value={sp.accessTier}
                        onChange={async (nextTier) => {
                          await api.saveSpeaker({ ...sp, accessTier: nextTier });
                          onRefreshBootstrap();
                        }}
                        options={[
                          { value: 'family_private', label: 'Private' },
                          { value: 'academic', label: 'Academic' },
                          { value: 'public', label: 'Public' },
                        ]}
                      />
                      <button
                        type="button"
                        onClick={() => handleStartEditSpeaker(sp)}
                        className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[#171614] dark:text-[#ECEEEB] inline-flex items-center gap-1 cursor-pointer"
                        title="Rename or edit speaker"
                      >
                        <Pencil className="w-3 h-3" /> Edit
                      </button>
                      {confirmDeleteSpeakerId === sp.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deleteSpeaker(sp.id);
                              setConfirmDeleteSpeakerId(null);
                              onRefreshBootstrap();
                              onNotify(`Deleted speaker "${sp.name}"`);
                            }}
                            className="h-6 px-2 rounded bg-red-600 text-white font-medium cursor-pointer"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteSpeakerId(null)}
                            className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSpeakerId(sp.id)}
                          className="h-6 px-2 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center gap-1 cursor-pointer"
                          title="Delete speaker"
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

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 pt-0.5">
            <input
              value={newSpeaker.name}
              onChange={(e) => setNewSpeaker((p) => ({ ...p, name: e.target.value }))}
              placeholder="Name"
              className="sm:col-span-3 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
            />
            <input
              value={newSpeaker.initials}
              onChange={(e) => setNewSpeaker((p) => ({ ...p, initials: e.target.value }))}
              placeholder="Initials"
              maxLength={6}
              className="sm:col-span-1 h-7 px-2 font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
            />
            <input
              value={newSpeaker.originPlace}
              onChange={(e) => setNewSpeaker((p) => ({ ...p, originPlace: e.target.value }))}
              placeholder="Origin place"
              className="sm:col-span-3 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
            />
            <input
              value={newSpeaker.notes}
              onChange={(e) => setNewSpeaker((p) => ({ ...p, notes: e.target.value }))}
              placeholder="Notes"
              className="sm:col-span-2 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
            />
            <select
              value={newSpeaker.accessTier}
              onChange={(e) => setNewSpeaker((p) => ({ ...p, accessTier: e.target.value as AccessTier }))}
              className="sm:col-span-1 h-7 px-1 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315] font-mono text-[11px]"
            >
              <option value="family_private">private</option>
              <option value="academic">academic</option>
              <option value="public">public</option>
            </select>
            <button
              type="button"
              disabled={!newSpeaker.name.trim()}
              onClick={() => void handleAddSpeaker()}
              className="sm:col-span-2 h-7 px-2 rounded bg-[#0F5C6E] disabled:opacity-45 text-white font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          </div>
        </section>
        )}

        {/* 5. AI & Batch Activity Logs */}
        {showSection('logs') && (aiEnabled || jobs.length > 0) && (
          <section className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Terminal className="w-4 h-4 text-[#0F5C6E] dark:text-[#38BDF8]" />
                <h2 className="text-sm font-semibold">AI &amp; Batch Logs</h2>
                <span className="font-mono text-[11px] text-[#6C6960] tabular-nums">
                  {filteredAiLogs.length}/{aiLogs.length} calls
                </span>
                {aiLogs.length > 0 && (
                  <div className="flex items-center gap-1">
                    {(['ok', 'retry', 'error'] as const).map((st) => (
                      <ToggleFilterButton
                        key={st}
                        active={logStatusFilter === st}
                        onClick={() => setLogStatusFilter(logStatusFilter === st ? 'all' : st)}
                      >
                        {st}
                      </ToggleFilterButton>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {aiEnabled && (
                  <>
                    <label className="inline-flex items-center gap-1 text-[11px] text-[#57544C] dark:text-[#9CA3AF] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoPollLogs}
                        onChange={(e) => setAutoPollLogs(e.target.checked)}
                        className="accent-[#0F5C6E]"
                      />
                      Live
                    </label>
                    <button
                      type="button"
                      disabled={logsLoading}
                      onClick={() => void loadAiLogs()}
                      className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className={`w-3 h-3 ${logsLoading ? 'animate-spin' : ''}`} /> Refresh
                    </button>
                    <button
                      type="button"
                      disabled={aiLogs.length === 0}
                      onClick={async () => {
                        await api.clearAiLogs();
                        setAiLogs([]);
                      }}
                      className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] disabled:opacity-40 cursor-pointer"
                    >
                      Clear
                    </button>
                    {onOpenAiDrawer && (
                      <button
                        type="button"
                        onClick={onOpenAiDrawer}
                        className="h-6 px-2 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Cpu className="w-3 h-3" /> Providers
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            {jobs.length > 0 && (
              <div className="space-y-1">
                {jobs.slice(0, 6).map((job) => {
                  const pct = job.total > 0 ? Math.round(((job.completed + job.failed) / job.total) * 100) : 100;
                  return (
                    <div
                      key={job.id}
                      className="px-2.5 py-1.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] space-y-1 font-mono text-[11px]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="truncate">
                          <strong>{job.kind}</strong> · {job.status} · {job.completed}/{job.total}
                          {job.failed ? ` (${job.failed} failed)` : ''}
                          {job.currentLabel ? ` · ${job.currentLabel}` : ''}
                        </span>
                        {(job.status === 'running' || job.status === 'paused') && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                void api
                                  .controlJob(job.id, job.status === 'running' ? 'pause' : 'resume')
                                  .then(onRefreshBootstrap)
                              }
                              className="h-5 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] cursor-pointer"
                            >
                              {job.status === 'running' ? 'Pause' : 'Resume'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void api.controlJob(job.id, 'cancel').then(onRefreshBootstrap)}
                              className="h-5 px-1.5 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="h-1 rounded-full bg-[#E4E1D8] dark:bg-[#252A30] overflow-hidden">
                        <div className="h-full bg-[#0F5C6E] dark:bg-[#38BDF8]" style={{ width: `${pct}%` }} />
                      </div>
                      {job.error && <div className="text-[10.5px] text-red-600 truncate">{job.error}</div>}
                    </div>
                  );
                })}
              </div>
            )}

            {aiEnabled && (
              <div className="rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] max-h-60 overflow-y-auto divide-y divide-[#ECEAE2] dark:divide-[#1F242B] font-mono text-[11px]">
                {filteredAiLogs.length === 0 ? (
                  <div className="px-3 py-4 text-center text-[#8A867C]">
                    {aiLogs.length === 0
                      ? 'No AI calls recorded yet. Transcribe, translate, gloss, or auto-fill to see live calls, key rotations, and errors here.'
                      : 'No AI logs match the current filter.'}
                  </div>
                ) : (
                  filteredAiLogs.map((log) => (
                    <div key={log.id} className="px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className="text-[#8A867C] tabular-nums">
                          {new Date(log.ts).toLocaleTimeString([], { hour12: false })}
                        </span>
                        <span
                          className={`px-1 rounded text-[10px] font-semibold uppercase ${
                            log.status === 'ok'
                              ? 'bg-emerald-600/15 text-emerald-700 dark:text-emerald-400'
                              : log.status === 'retry'
                                ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                                : 'bg-red-600/15 text-red-700 dark:text-red-400'
                          }`}
                        >
                          {log.status}
                        </span>
                        <span className="font-semibold text-[#171614] dark:text-white">{log.task}</span>
                        <span className="text-[#0F5C6E] dark:text-[#38BDF8]">
                          {log.provider}
                          {log.model ? `/${log.model}` : ''}
                        </span>
                        {log.keySlot && <span className="text-[#6C6960] dark:text-[#8E959E]">[{log.keySlot}]</span>}
                        {log.label && <span className="text-[#57544C] dark:text-[#CBD5E1] truncate max-w-[200px]">{log.label}</span>}
                      </div>
                      <div className="flex items-center gap-2 shrink-0 text-[10.5px]">
                        {log.durationMs !== undefined && (
                          <span className="text-[#8A867C] tabular-nums">{(log.durationMs / 1000).toFixed(2)}s</span>
                        )}
                      </div>
                      {log.detail && (
                        <div className="w-full text-[10.5px] text-red-700 dark:text-red-400 break-words">
                          {log.detail}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}
          </section>
        )}
        </div>
      </div>
    </div>
  );
}
