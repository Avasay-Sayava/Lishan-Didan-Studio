import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BookMarked,
  Check,
  CloudDownload,
  CloudUpload,
  Copy,
  Database,
  Download,
  ExternalLink,
  FileCode2,
  FolderLock,
  FolderUp,
  GitBranch,
  GitPullRequest,
  HardDrive,
  KeyRound,
  Laptop,
  Layers,
  LogOut,
  Plus,
  Printer,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import type {
  AccessTier,
  DriveUserInfo,
  DriveVaultInfo,
  GitHubSyncStatus,
  PrivacyStatus,
  SpeakerProfile,
  StudioMeta,
  TranscriptRecording,
} from '../../shared/types';
import { api } from '../lib/api';
import { DRIVE_VAULT_FOLDER_NAME, inspectDriveVault } from '../lib/googleDrive';
import { localStore } from '../lib/localStore';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { GoogleSignInButton } from './GoogleSignInButton';

interface SyncExportViewProps {
  meta: StudioMeta | null;
  transcripts: TranscriptRecording[];
  speakers: SpeakerProfile[];
  driveUser: DriveUserInfo | null;
  driveConnected: boolean;
  driveAuthBusy: boolean;
  drivePullBusy: boolean;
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
  const [copiedFedoraCmd, setCopiedFedoraCmd] = useState(false);
  const isOnline = useOnlineStatus();
  const pwa = usePWAInstall();

  // Google Drive Vault inspection state
  const [vaultInfo, setVaultInfo] = useState<DriveVaultInfo | null>(null);
  const [vaultChecking, setVaultChecking] = useState(false);

  // Optional Secondary Private GitHub Backup state
  const [ghStatus, setGhStatus] = useState<(GitHubSyncStatus & { isPrivate: boolean | null; privacyError?: string }) | null>(null);
  const [patchedBuildYml, setPatchedBuildYml] = useState('');
  const [repoInput, setRepoInput] = useState(meta?.github.repo || '');
  const [branchInput, setBranchInput] = useState(meta?.github.branch || 'main');
  const [commitMsg, setCommitMsg] = useState('');
  const [pullPreview, setPullPreview] = useState<{
    remoteCommitSha: string;
    remoteWordsCount: number;
    remoteRootsCount: number;
    addedWords: string[];
    changedWords: string[];
    addedRoots: string[];
    changedRoots: string[];
    isEmptyRepo?: boolean;
  } | null>(null);
  const [ghBusy, setGhBusy] = useState(false);
  const [copiedYml, setCopiedYml] = useState(false);

  // Privacy-filtered export toggle
  const [excludePrivate, setExcludePrivate] = useState(true);
  const [elanRecId, setElanRecId] = useState(transcripts[0]?.id || '');

  // Local Data Pack import
  const [packBusy, setPackBusy] = useState(false);

  // Manual YAML import
  const [wordsYaml, setWordsYaml] = useState('');
  const [rootsYaml, setRootsYaml] = useState('');
  const [importPreview, setImportPreview] = useState<{ wordsCount: number; rootsCount: number } | null>(null);

  // Speakers Registry form
  const [newSpeaker, setNewSpeaker] = useState<{
    name: string;
    initials: string;
    role: string;
    birthYear: string;
    originPlace: string;
    consentStatus: SpeakerProfile['consentStatus'];
    accessTier: AccessTier;
  }>({
    name: '',
    initials: '',
    role: 'Elder / Primary Consultant',
    birthYear: '',
    originPlace: 'Naghada (Naqadeh / Solduz)',
    consentStatus: 'family_archive_only',
    accessTier: 'family_private',
  });

  const refreshPrivacy = async () => {
    try {
      const p = await api.privacyStatus();
      setPrivacy(p);
    } catch {
      // ignore
    }
  };

  const refreshDriveVault = async () => {
    if (!driveConnected) {
      setVaultInfo(null);
      return;
    }
    setVaultChecking(true);
    try {
      const info = await inspectDriveVault();
      setVaultInfo(info);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not inspect Google Drive Vault', 'error');
    } finally {
      setVaultChecking(false);
    }
  };

  useEffect(() => {
    void refreshPrivacy();
    void api.githubStatus().then((res) => {
      setGhStatus(res.status);
      setRepoInput(res.status.repo);
      setBranchInput(res.status.branch);
      setPatchedBuildYml(res.patchedBuildYml);
    }).catch(() => {});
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
      onNotify(`Cleared local browser workspace and ${res.clearedAudioFiles} cached audio clip(s). Your Google Drive Vault is untouched.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Cache clear failed', 'error');
    } finally {
      setWiping(false);
    }
  };

  const handleDataPackFiles = async (files: FileList) => {
    setPackBusy(true);
    try {
      const payload: Parameters<typeof api.importDataPack>[0] = {};
      for (const f of Array.from(files)) {
        const lower = f.name.toLowerCase();
        const text = await f.text();
        if (lower.includes('words') && (lower.endsWith('.yaml') || lower.endsWith('.yml'))) {
          payload.wordsYaml = text;
        } else if (lower.includes('roots') && (lower.endsWith('.yaml') || lower.endsWith('.yml'))) {
          payload.rootsYaml = text;
        } else if (lower.includes('transcript')) {
          payload.transcriptsJson = text;
        } else if (lower.includes('dismiss')) {
          payload.dismissedJson = text;
        } else if (lower.includes('attest')) {
          payload.attestationsJson = text;
        } else if (lower.includes('speaker')) {
          payload.speakersJson = text;
        } else if (lower.includes('igt')) {
          payload.igtJson = text;
        } else if (lower.includes('academic_meta') || lower.includes('entry_meta')) {
          payload.entryMetaJson = text;
        } else if (lower.includes('archive') && lower.endsWith('.json')) {
          payload.archiveJson = text;
        }
      }

      if (Object.keys(payload).length === 0) {
        onNotify(
          'Select words.yaml, roots.yaml, transcripts.json, dismissed.json, or naghada-forever-archive.json.',
          'error',
        );
        return;
      }

      const res = await api.importDataPack(payload);
      onRefreshBootstrap();
      await refreshPrivacy();
      onNotify(
        `Loaded into your private browser workspace (${res.importedWords} words, ${res.importedRoots} roots, ${res.importedTranscripts} recordings)`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Data Pack import failed', 'error');
    } finally {
      setPackBusy(false);
    }
  };

  const handlePullPreview = async () => {
    setGhBusy(true);
    try {
      const p = await api.githubPullPreview();
      setPullPreview(p);
      onNotify(
        p.isEmptyRepo
          ? `${p.repo} is currently empty — ready for your initial private backup push.`
          : `Fetched remote diff from ${p.repo}@${p.remoteCommitSha.slice(0, 7)}`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'GitHub pull preview failed', 'error');
    } finally {
      setGhBusy(false);
    }
  };

  const handleApplyPull = async () => {
    setGhBusy(true);
    try {
      const res = await api.githubPull();
      setPullPreview(null);
      onRefreshBootstrap();
      await refreshPrivacy();
      onNotify(`Loaded ${res.words} words & ${res.roots} roots from private GitHub (${res.sha.slice(0, 7)})`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'GitHub pull failed', 'error');
    } finally {
      setGhBusy(false);
    }
  };

  const handlePushGitHub = async () => {
    setGhBusy(true);
    try {
      const res = await api.githubPush({ message: commitMsg || undefined, includeStudioData: true });
      setCommitMsg('');
      onRefreshBootstrap();
      await refreshPrivacy();
      onNotify(`Committed ${res.filesCommitted.length} curated archival files (${res.commitSha.slice(0, 7)}) to private repo`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'GitHub push failed', 'error');
    } finally {
      setGhBusy(false);
    }
  };

  const handleAddSpeaker = async () => {
    if (!newSpeaker.name.trim()) return;
    try {
      await api.saveSpeaker({
        ...newSpeaker,
        name: newSpeaker.name.trim(),
        birthYear: newSpeaker.birthYear.trim() || undefined,
      });
      setNewSpeaker({
        name: '',
        initials: '',
        role: 'Community Speaker',
        birthYear: '',
        originPlace: 'Naghada (Naqadeh / Solduz)',
        consentStatus: 'family_archive_only',
        accessTier: 'family_private',
      });
      onRefreshBootstrap();
      onNotify('Saved speaker profile to ELDP/CARE registry');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not save speaker', 'error');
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

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-4 md:p-5 bg-[#F6F5F0] dark:bg-[#111315]">
      <div className="max-w-5xl mx-auto space-y-4">
        {/* Privacy Shield — Two-Stage Isolation (Public Tool / Private Google Drive Vault) */}
        <div className="p-4 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <h2 className="text-sm font-semibold">Privacy Shield — Two-Stage Tool / Data Separation</h2>
            </div>
            <button
              type="button"
              onClick={() => void refreshPrivacy()}
              className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-xs inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" /> Recheck
            </button>
          </div>

          {privacy && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
              <div
                className={`p-2.5 rounded border ${
                  privacy.publicBundleClean
                    ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20'
                    : 'border-red-300 bg-red-50 dark:bg-red-950/30'
                }`}
              >
                <div className="font-semibold flex items-center gap-1.5">
                  {privacy.publicBundleClean ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 text-red-600" />
                  )}
                  Stage 1: Public Tool Bundle
                </div>
                <p className="text-[11px] text-[#57544C] dark:text-[#9CA3AF] mt-1">
                  {privacy.publicBundleClean
                    ? 'Clean — 0 private files in public/, seed/, or data/. Safe to publish openly.'
                    : `Warning: ${privacy.unexpectedPublicFiles.join(', ')}`}
                </p>
              </div>

              <div className="p-2.5 rounded border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20">
                <div className="font-semibold flex items-center gap-1.5">
                  <Database className="w-3.5 h-3.5 text-emerald-600" />
                  100% Stateless Server
                </div>
                <p className="text-[11px] text-[#57544C] dark:text-[#9CA3AF] mt-1">
                  0 user records or audio stored on the shared server. Every visitor gets an isolated browser IndexedDB.
                </p>
              </div>

              <div
                className={`p-2.5 rounded border ${
                  driveConnected
                    ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20'
                    : 'border-amber-200 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/20'
                }`}
              >
                <div className="font-semibold flex items-center gap-1.5">
                  <FolderLock className="w-3.5 h-3.5" />
                  Stage 2: Private Google Drive Vault
                </div>
                <p className="text-[11px] text-[#57544C] dark:text-[#9CA3AF] mt-1">
                  {driveConnected
                    ? `Connected (${driveUser?.email || 'signed in'}) · drive.file least-privilege · in-memory token.`
                    : 'Not signed in — connect Google Drive below to sync across your phone & computer.'}
                </p>
              </div>
            </div>
          )}

          {/* Local Browser IndexedDB Stats + Load Data Pack / Clear Local Cache */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#ECEAE2] dark:border-[#232830] text-xs">
            <div className="text-[#57544C] dark:text-[#9CA3AF] font-mono text-[11px]">
              This device (IndexedDB): {privacy?.localCache.wordCount ?? meta?.wordCount ?? 0}w ·{' '}
              {privacy?.localCache.rootCount ?? meta?.rootCount ?? 0}r ·{' '}
              {privacy?.localCache.transcriptCount ?? meta?.transcriptCount ?? 0} clips ·{' '}
              {privacy?.localCache.stagingCount ?? meta?.stagingPendingCount ?? 0} staged ·{' '}
              {privacy?.localCache.audioFileCount ?? 0} audio ({fmtBytes(privacy?.localCache.audioBytes ?? 0)})
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="h-7 px-2.5 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 font-medium inline-flex items-center gap-1.5 cursor-pointer">
                <FolderUp className="w-3.5 h-3.5" />
                {packBusy ? 'Importing…' : 'Load Local Private Data Pack'}
                <input
                  type="file"
                  multiple
                  accept=".yaml,.yml,.json"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) void handleDataPackFiles(e.target.files);
                  }}
                />
              </label>

              {!confirmWipe ? (
                <button
                  type="button"
                  onClick={() => setConfirmWipe(true)}
                  className="h-7 px-2.5 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Clear Browser Cache
                </button>
              ) : (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={wiping}
                    onClick={() => void handleWipeLocalCache()}
                    className="h-7 px-2.5 rounded bg-red-600 text-white font-medium cursor-pointer disabled:opacity-50"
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
          </div>
        </div>

        {/* PRIMARY SYNC CARD: Private Google Drive Vault (Phone <-> Computer Sync) */}
        <div className="p-4 rounded border border-[#0F5C6E]/40 dark:border-[#38BDF8]/30 bg-white dark:bg-[#16191D] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-[#0F5C6E] dark:text-[#38BDF8]" />
              <h2 className="text-sm font-semibold">
                Private Google Drive Vault — Phone ↔ Computer Sync
              </h2>
            </div>
            <span className="font-mono text-[11px] text-[#0F5C6E] dark:text-[#38BDF8]">
              {DRIVE_VAULT_FOLDER_NAME}/
            </span>
          </div>

          {!driveConnected ? (
            <div className="p-3.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] space-y-3 text-xs">
              <p className="text-[#57544C] dark:text-[#9CA3AF] leading-relaxed">
                Sign in with your Google account to privately sync your Naghada lexicon, transcripts, voice recordings,
                and cross-device staging drafts inside a dedicated folder in <strong>your own Google Drive</strong>.
                This app requests least-privilege <code className="font-mono">drive.file</code> access — it can only see
                and update files it creates inside <code className="font-mono">{DRIVE_VAULT_FOLDER_NAME}/</code>, never
                the rest of your Drive.
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <GoogleSignInButton
                  loading={driveAuthBusy}
                  label="Sign in with Google to Connect Drive Vault"
                  onClick={onConnectDrive}
                />
                <span className="text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                  Your access token stays strictly in memory and clears on sign-out or page reload.
                </span>
              </div>
            </div>
          ) : (
            <div className="space-y-3 text-xs">
              <div className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  <div className="font-medium flex items-center gap-2">
                    <span>Connected as {driveUser?.email || driveUser?.displayName}</span>
                    {vaultInfo?.folderUrl && (
                      <a
                        href={vaultInfo.folderUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[#0F5C6E] dark:text-[#38BDF8] hover:underline inline-flex items-center gap-1 font-normal"
                      >
                        Open Folder in Drive <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                  <div className="font-mono text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                    {vaultChecking
                      ? 'Inspecting Google Drive Vault…'
                      : vaultInfo?.exists
                        ? `Vault found · ${vaultInfo.curatedFileCount} curated files · ${vaultInfo.audioFileCount} audio clip(s)${
                            vaultInfo.hasWorkbench ? ' · workbench/ staging present' : ''
                          }${vaultInfo.modifiedTime ? ` · updated ${new Date(vaultInfo.modifiedTime).toLocaleString()}` : ''}`
                        : 'Vault folder not created yet — click Sync to Google Drive to create it.'}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={vaultChecking}
                    onClick={() => void refreshDriveVault()}
                    className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${vaultChecking ? 'animate-spin' : ''}`} /> Check Vault
                  </button>
                  <button
                    type="button"
                    onClick={onDisconnectDrive}
                    className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-red-500 hover:text-red-600 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <LogOut className="w-3 h-3" /> Sign Out
                  </button>
                </div>
              </div>

              {/* Cross-Device Private Workbench Option */}
              <label className="p-2.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeWorkbenchSync}
                  onChange={(e) => onToggleIncludeWorkbench(e.target.checked)}
                  className="mt-0.5 accent-[#0F5C6E]"
                />
                <div className="space-y-0.5">
                  <div className="font-medium flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-[#0F5C6E] dark:text-[#38BDF8]" />
                    <span>
                      Sync private <code className="font-mono">workbench/</code> (staged drafts &amp; dismissed flags)
                      between phone and computer
                    </span>
                  </div>
                  <p className="text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                    Saved separately in <code className="font-mono">workbench/staging.json</code> &amp;{' '}
                    <code className="font-mono">workbench/dismissed.json</code> inside your private Drive folder so you
                    can edit staged data from anywhere — while staying <strong>strictly excluded</strong> from curated
                    exports, PDFs, CLDF archives, and GitHub backups.
                  </p>
                </div>
              </label>

              {/* Sync Actions */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={drivePullBusy}
                  onClick={() => onPullFromDrive(includeWorkbenchSync)}
                  className="h-8 px-3 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <CloudDownload className={`w-3.5 h-3.5 ${drivePullBusy ? 'animate-pulse' : ''}`} />
                  {drivePullBusy ? 'Pulling from Drive…' : 'Pull Latest from Google Drive'}
                </button>
                <button
                  type="button"
                  onClick={onRequestDriveSync}
                  className="h-8 px-3.5 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <CloudUpload className="w-3.5 h-3.5" />
                  Sync to Google Drive…
                  {meta?.github.dirtyCount ? ` (${meta.github.dirtyCount} local edits)` : ''}
                </button>
              </div>
              <p className="text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                Folder layout: <code className="font-mono">glossary/</code> (words.yaml, roots.yaml),{' '}
                <code className="font-mono">studio/</code> (transcripts, attestations, speakers, igt, academic_meta),{' '}
                <code className="font-mono">cldf/</code>, <code className="font-mono">audio/</code> (private voice clips),
                and <code className="font-mono">workbench/</code> (private cross-device staging). You will always review
                a confirmation summary before any Drive write.
              </p>
            </div>
          )}

          {/* Local Workspace Metrics */}
          {meta && (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1 font-mono text-xs">
              <div className="p-2 rounded bg-[#FAF9F5] dark:bg-[#111315] border border-[#ECEAE2] dark:border-[#232830]">
                <div className="text-[10px] text-[#6C6960]">WORDS</div>
                <div className="text-base font-semibold">{meta.wordCount}</div>
              </div>
              <div className="p-2 rounded bg-[#FAF9F5] dark:bg-[#111315] border border-[#ECEAE2] dark:border-[#232830]">
                <div className="text-[10px] text-[#6C6960]">ROOTS</div>
                <div className="text-base font-semibold">{meta.rootCount}</div>
              </div>
              <div className="p-2 rounded bg-[#FAF9F5] dark:bg-[#111315] border border-[#ECEAE2] dark:border-[#232830]">
                <div className="text-[10px] text-[#6C6960]">RECORDINGS</div>
                <div className="text-base font-semibold">{meta.transcriptCount}</div>
              </div>
              <div className="p-2 rounded bg-[#FAF9F5] dark:bg-[#111315] border border-[#ECEAE2] dark:border-[#232830]">
                <div className="text-[10px] text-[#6C6960]">AUDIO CUTS</div>
                <div className="text-base font-semibold">{meta.attestationCount}</div>
              </div>
              <div className="p-2 rounded bg-[#FAF9F5] dark:bg-[#111315] border border-[#ECEAE2] dark:border-[#232830]">
                <div className="text-[10px] text-[#6C6960]">UNSYNCED EDITS</div>
                <div className="text-base font-semibold text-[#B45309] dark:text-[#FBBF24]">
                  {meta.github.dirtyCount}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Speakers, Provenance & Privacy Registry (ELDP / OLAC / CARE) */}
        <div className="p-4 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-[#0F5C6E] dark:text-[#38BDF8]" />
              <h2 className="text-sm font-semibold">Speakers, Provenance &amp; Privacy Registry (ELDP / CARE)</h2>
            </div>
            <span className="text-[11px] text-[#6C6960] dark:text-[#8E959E]">
              Controls <code className="font-mono">family_private</code> redaction in curated exports &amp; CLDF contributors
            </span>
          </div>

          {speakers.length > 0 && (
            <div className="divide-y divide-[#ECEAE2] dark:divide-[#232830] border border-[#E4E1D8] dark:border-[#252A30] rounded text-xs">
              {speakers.map((sp) => (
                <div key={sp.id} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-semibold">{sp.name}</span>{' '}
                    <span className="font-mono text-[10.5px] text-[#6C6960]">({sp.initials})</span>
                    <span className="text-[#57544C] dark:text-[#9CA3AF] ml-2">
                      {sp.role} · {sp.originPlace}
                      {sp.birthYear ? ` · b. ${sp.birthYear}` : ''}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={sp.accessTier}
                      onChange={async (e) => {
                        await api.saveSpeaker({ ...sp, accessTier: e.target.value as AccessTier });
                        onRefreshBootstrap();
                      }}
                      className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315] text-[11px] font-mono"
                    >
                      <option value="family_private">family_private</option>
                      <option value="academic">academic</option>
                      <option value="public">public</option>
                    </select>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteSpeaker(sp.id);
                        onRefreshBootstrap();
                      }}
                      className="p-1 text-[#8A867C] hover:text-red-600 cursor-pointer"
                      title="Delete speaker"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 text-xs">
            <input
              value={newSpeaker.name}
              onChange={(e) => setNewSpeaker((p) => ({ ...p, name: e.target.value }))}
              placeholder="Speaker name (e.g. Grandma)"
              className="sm:col-span-3 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
            />
            <input
              value={newSpeaker.role}
              onChange={(e) => setNewSpeaker((p) => ({ ...p, role: e.target.value }))}
              placeholder="Role (Elder / Consultant)"
              className="sm:col-span-3 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
            />
            <input
              value={newSpeaker.birthYear}
              onChange={(e) => setNewSpeaker((p) => ({ ...p, birthYear: e.target.value }))}
              placeholder="Birth yr (1930s)"
              className="sm:col-span-2 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
            />
            <select
              value={newSpeaker.accessTier}
              onChange={(e) => setNewSpeaker((p) => ({ ...p, accessTier: e.target.value as AccessTier }))}
              className="sm:col-span-2 h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315] font-mono text-[11px]"
            >
              <option value="family_private">family_private</option>
              <option value="academic">academic</option>
              <option value="public">public</option>
            </select>
            <button
              type="button"
              disabled={!newSpeaker.name.trim()}
              onClick={() => void handleAddSpeaker()}
              className="sm:col-span-2 h-7 px-2.5 rounded bg-[#0F5C6E] disabled:opacity-45 text-white font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add Speaker
            </button>
          </div>
        </div>

        {/* Academic & Archival Exports (100% Client-Side, Strictly Curated Corpus — Never Staging!) */}
        <div className="p-4 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">Academic Exports &amp; Endangered-Language &quot;Forever Archive&quot;</h2>
              <p className="text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                Generated locally in your browser from curated entries only — <code className="font-mono">workbench/staging</code> and dismissed flags are never included.
              </p>
            </div>
            <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={excludePrivate}
                onChange={(e) => setExcludePrivate(e.target.checked)}
              />
              Exclude <code className="font-mono text-[11px]">family_private</code> speaker data in archive/ELAN exports
            </label>
          </div>

          <div className="flex flex-wrap gap-2 text-xs">
            <button
              type="button"
              onClick={() => runCuratedExport('words_yaml')}
              className="h-8 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1.5 font-medium cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> Sorted words.yaml
            </button>
            <button
              type="button"
              onClick={() => runCuratedExport('roots_yaml')}
              className="h-8 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1.5 font-medium cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> Sorted roots.yaml
            </button>
            <button
              type="button"
              onClick={() => runCuratedExport('latex')}
              className="h-8 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1.5 font-medium cursor-pointer"
            >
              <FileCode2 className="w-3.5 h-3.5" /> Readable XeLaTeX (.tex)
            </button>
            <button
              type="button"
              onClick={() => runCuratedExport('lift')}
              className="h-8 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1.5 font-medium cursor-pointer"
            >
              <BookMarked className="w-3.5 h-3.5" /> SIL FieldWorks LIFT (.lift)
            </button>
            <button
              type="button"
              onClick={() => runCuratedExport('bibtex')}
              className="h-8 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1.5 font-medium cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> BibTeX (.bib)
            </button>
            <button
              type="button"
              onClick={() => runCuratedExport('citation_cff')}
              className="h-8 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1.5 font-medium cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> CITATION.cff
            </button>
            <button
              type="button"
              onClick={() => runCuratedExport('archive_json')}
              className="h-8 px-3 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 inline-flex items-center gap-1.5 font-medium cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5" /> CLDF / JSON-LD Forever Archive
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="h-8 px-3 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white inline-flex items-center gap-1.5 font-medium cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" /> Print Readable PDF Dictionary
            </button>
          </div>

          {transcripts.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#ECEAE2] dark:border-[#232830] text-xs">
              <span className="text-[#57544C] dark:text-[#9CA3AF]">
                ELAN Archival Transcript (.eaf with Leipzig IGT tiers):
              </span>
              <select
                value={elanRecId}
                onChange={(e) => setElanRecId(e.target.value)}
                className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
              >
                {transcripts.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => runCuratedExport('elan')}
                className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3 h-3" /> Download .eaf
              </button>
            </div>
          )}
        </div>

        {/* Manual YAML Upload / Paste Import */}
        <div className="p-4 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-3">
          <h2 className="text-sm font-semibold">Import Local YAML Files (With Validation Preview)</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-mono">words.yaml</span>
                <label className="text-[#0F5C6E] dark:text-[#38BDF8] cursor-pointer inline-flex items-center gap-1">
                  <Upload className="w-3 h-3" /> Choose file
                  <input
                    type="file"
                    accept=".yaml,.yml,.txt"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) setWordsYaml(await f.text());
                    }}
                  />
                </label>
              </div>
              <textarea
                rows={4}
                value={wordsYaml}
                onChange={(e) => setWordsYaml(e.target.value)}
                placeholder="Paste or load words.yaml…"
                className="w-full p-2 font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-mono">roots.yaml</span>
                <label className="text-[#0F5C6E] dark:text-[#38BDF8] cursor-pointer inline-flex items-center gap-1">
                  <Upload className="w-3 h-3" /> Choose file
                  <input
                    type="file"
                    accept=".yaml,.yml,.txt"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) setRootsYaml(await f.text());
                    }}
                  />
                </label>
              </div>
              <textarea
                rows={4}
                value={rootsYaml}
                onChange={(e) => setRootsYaml(e.target.value)}
                placeholder="Paste or load roots.yaml…"
                className="w-full p-2 font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 text-xs">
            <div>
              {importPreview && (
                <span className="text-[#0F5C6E] dark:text-[#38BDF8] font-mono">
                  Validated: {importPreview.wordsCount} words, {importPreview.rootsCount} roots ready to import.
                </span>
              )}
            </div>
            <div className="flex gap-2">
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
                className="h-7 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] disabled:opacity-40 cursor-pointer"
              >
                Validate YAML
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
                    onNotify(`Imported ${res.wordsCount} words & ${res.rootsCount} roots (undoable)`);
                  } catch (err) {
                    onNotify(err instanceof Error ? err.message : 'Import failed', 'error');
                  }
                }}
                className="h-7 px-3 rounded bg-[#0F5C6E] text-white font-medium disabled:opacity-40 cursor-pointer"
              >
                Apply Import
              </button>
            </div>
          </div>
        </div>

        {/* Three-Pillar Setup & Cross-OS Install Guide (Data -> Drive · Keys -> Local · Studio -> GitHub) */}
        <details className="p-4 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D]">
          <summary className="cursor-pointer flex flex-wrap items-center justify-between gap-2 text-sm font-semibold">
            <span className="inline-flex items-center gap-2">
              <Laptop className="w-4 h-4 text-[#0F5C6E] dark:text-[#38BDF8]" />
              Three-Pillar Setup &amp; Cross-OS App Guide (Fedora Linux · Render · Vercel · Phone)
            </span>
            <span className="font-mono text-[11px] font-normal text-[#6C6960] dark:text-[#8E959E]">
              {pwa.isInstalled ? 'Installed App' : pwa.isInstallable ? 'Ready to Install' : 'Web App'} ·{' '}
              {isOnline ? 'Online' : 'Offline Mode'}
            </span>
          </summary>

          <div className="mt-3 pt-3 border-t border-[#ECEAE2] dark:border-[#232830] space-y-3 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <div className="p-2.5 rounded border border-[#ECEAE2] dark:border-[#232830] bg-[#FAF9F5] dark:bg-[#111315] space-y-1">
                <div className="font-semibold flex items-center gap-1.5 text-[#0F5C6E] dark:text-[#38BDF8]">
                  <HardDrive className="w-3.5 h-3.5" /> 1. Data → Google Drive
                </div>
                <p className="text-[11px] text-[#57544C] dark:text-[#9CA3AF]">
                  Your Naghada dictionary, transcripts, audio clips, and <code className="font-mono">workbench/</code>{' '}
                  staging live privately in IndexedDB + your Google Drive Vault—never in GitHub.
                </p>
              </div>
              <div className="p-2.5 rounded border border-[#ECEAE2] dark:border-[#232830] bg-[#FAF9F5] dark:bg-[#111315] space-y-1">
                <div className="font-semibold flex items-center gap-1.5 text-[#0F5C6E] dark:text-[#38BDF8]">
                  <KeyRound className="w-3.5 h-3.5" /> 2. API Keys → Strictly Local
                </div>
                <p className="text-[11px] text-[#57544C] dark:text-[#9CA3AF]">
                  Put <code className="font-mono">GEMINI_API_KEY</code> (and optional Groq/other keys) in your gitignored{' '}
                  <code className="font-mono">.env</code> on Fedora or Render/Vercel Environment Variables. Never in Git
                  or Drive.
                </p>
              </div>
              <div className="p-2.5 rounded border border-[#ECEAE2] dark:border-[#232830] bg-[#FAF9F5] dark:bg-[#111315] space-y-1">
                <div className="font-semibold flex items-center gap-1.5 text-[#0F5C6E] dark:text-[#38BDF8]">
                  <GitBranch className="w-3.5 h-3.5" /> 3. Studio → Public GitHub
                </div>
                <p className="text-[11px] text-[#57544C] dark:text-[#9CA3AF]">
                  Edit the studio code from Fedora, VS Code, or AI Studio. Push to <code className="font-mono">main</code>{' '}
                  to auto-update Render/Vercel and every installed device.
                </p>
              </div>
            </div>

            {/* Fedora Linux / Desktop Local Quickstart */}
            <div className="p-3 rounded border border-[#ECEAE2] dark:border-[#232830] bg-[#FAF9F5] dark:bg-[#111315] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold inline-flex items-center gap-1.5">
                  <Terminal className="w-3.5 h-3.5 text-[#0F5C6E] dark:text-[#38BDF8]" />
                  Run Locally on Fedora Linux (or macOS / Windows) with Local <code className="font-mono">.env</code>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(
                      'cp .env.example .env\n# Edit .env and add your GEMINI_API_KEY (never committed to Git)\nnpm install\nnpm run dev',
                    );
                    setCopiedFedoraCmd(true);
                    setTimeout(() => setCopiedFedoraCmd(false), 1800);
                  }}
                  className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedFedoraCmd ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                  {copiedFedoraCmd ? 'Copied' : 'Copy commands'}
                </button>
              </div>
              <pre className="p-2 rounded bg-white dark:bg-[#16191D] border border-[#E4E1D8] dark:border-[#252A30] overflow-x-auto font-mono text-[11px] leading-relaxed">
{`cp .env.example .env
# Edit .env with your GEMINI_API_KEY (gitignored — stays on your machine)
npm install
npm run dev`}
              </pre>
            </div>

            {/* Auto-Deploy + Cross-OS Install Notes */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <div className="p-3 rounded border border-[#ECEAE2] dark:border-[#232830] bg-[#FAF9F5] dark:bg-[#111315] space-y-1.5">
                <div className="font-semibold">Auto-Deploy from GitHub (Phone &amp; Any Computer)</div>
                <ul className="text-[11px] text-[#57544C] dark:text-[#9CA3AF] space-y-1 list-disc list-inside">
                  <li>
                    <strong>Render (Recommended)</strong>: New → Blueprint from your GitHub repo (uses{' '}
                    <code className="font-mono">render.yaml</code>; supports full 45 MB audio uploads).
                  </li>
                  <li>
                    <strong>Vercel</strong>: Import GitHub repo (uses <code className="font-mono">vercel.json</code> +{' '}
                    <code className="font-mono">api/index.ts</code>; ~4.5 MB serverless upload cap).
                  </li>
                  <li>
                    <strong>One-time Firebase step</strong>: Add your live Render/Vercel domain under{' '}
                    <em>Firebase Console → Authentication → Settings → Authorized domains</em> so Google Drive sign-in
                    works there (<code className="font-mono">localhost</code> is already allowed).
                  </li>
                </ul>
              </div>

              <div className="p-3 rounded border border-[#ECEAE2] dark:border-[#232830] bg-[#FAF9F5] dark:bg-[#111315] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">Install on Every OS (Offline PWA)</span>
                  {pwa.isInstallable && (
                    <button
                      type="button"
                      onClick={() => void pwa.install()}
                      className="h-6 px-2 rounded bg-[#0F5C6E] text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3 h-3" /> Install Now
                    </button>
                  )}
                </div>
                <ul className="text-[11px] text-[#57544C] dark:text-[#9CA3AF] space-y-1 list-disc list-inside">
                  <li>
                    <strong>Fedora Linux / macOS / Windows</strong>: Open in Chrome, Chromium, Brave, or Edge and click{' '}
                    <strong>Install</strong> in the top bar. Firefox works seamlessly in-browser with full offline
                    IndexedDB editing.
                  </li>
                  <li>
                    <strong>Android</strong>: Open in Chrome → tap <strong>Install</strong> in the top bar.
                  </li>
                  <li>
                    <strong>iOS (iPhone / iPad)</strong>: Open in Safari → tap <strong>Share → Add to Home Screen</strong>.
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </details>

        {/* Optional Secondary Private GitHub Backup (Collapsed by default — strictly Private Repos Only) */}
        <details className="p-4 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D]">
          <summary className="cursor-pointer flex items-center justify-between gap-2 text-sm font-semibold">
            <span className="inline-flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-[#6C6960]" />
              Optional Secondary Backup: Private GitHub Data Repository
            </span>
            <span className="font-mono text-[11px] font-normal text-[#6C6960] dark:text-[#8E959E]">
              {ghStatus?.tokenConfigured
                ? ghStatus.isPrivate === true
                  ? `Private verified (${ghStatus.repo})`
                  : ghStatus.isPrivate === false
                    ? 'BLOCKED (public repo)'
                    : 'Token set'
                : 'Optional (uses Private-Repo Safety Lock)'}
            </span>
          </summary>

          <div className="mt-3 pt-3 border-t border-[#ECEAE2] dark:border-[#232830] space-y-3 text-xs">
            <p className="text-[#57544C] dark:text-[#9CA3AF]">
              If you also want Git commit history for your curated corpus, point this to a <strong>separate PRIVATE</strong>{' '}
              GitHub data repository (never the public tool repo). Pushes are strictly blocked if the target repo is public,
              and <code className="font-mono">workbench/staging</code> is never committed.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <input
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="owner/private-data-repo"
                className="sm:col-span-5 h-8 px-2 font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
              />
              <input
                value={branchInput}
                onChange={(e) => setBranchInput(e.target.value)}
                placeholder="main"
                className="sm:col-span-2 h-8 px-2 font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
              />
              <button
                type="button"
                onClick={async () => {
                  const res = await api.updateGitHubSettings({ repo: repoInput, branch: branchInput });
                  setGhStatus(res.status);
                  await refreshPrivacy();
                  onNotify(`Saved backup target ${res.status.repo}@${res.status.branch}`);
                }}
                className="sm:col-span-2 h-8 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] cursor-pointer"
              >
                Save Target
              </button>
              <button
                type="button"
                disabled={ghBusy}
                onClick={handlePullPreview}
                className="sm:col-span-3 h-8 px-2.5 rounded border border-[#0F5C6E]/40 text-[#0F5C6E] dark:text-[#38BDF8] font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${ghBusy ? 'animate-spin' : ''}`} /> Pull Diff
              </button>
            </div>

            {pullPreview && (
              <div className="p-3 rounded border border-[#0F5C6E]/35 bg-[#0F5C6E]/6 dark:bg-[#38BDF8]/10 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-mono">
                    {pullPreview.isEmptyRepo
                      ? 'Private repository is empty — ready for initial push.'
                      : `Remote ${pullPreview.remoteCommitSha.slice(0, 7)}: ${pullPreview.remoteWordsCount} words, ${pullPreview.remoteRootsCount} roots`}
                  </span>
                  {!pullPreview.isEmptyRepo && (
                    <button
                      type="button"
                      onClick={handleApplyPull}
                      className="h-7 px-3 rounded bg-[#0F5C6E] text-white font-medium cursor-pointer"
                    >
                      Apply Pull to Browser
                    </button>
                  )}
                </div>
                {!pullPreview.isEmptyRepo && (
                  <div className="text-[11px] text-[#57544C] dark:text-[#9CA3AF]">
                    Words: +{pullPreview.addedWords.length} new, {pullPreview.changedWords.length} changed · Roots: +
                    {pullPreview.addedRoots.length} new, {pullPreview.changedRoots.length} changed
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <input
                value={commitMsg}
                onChange={(e) => setCommitMsg(e.target.value)}
                placeholder="Optional commit message…"
                className="h-8 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315] flex-1 min-w-[220px]"
              />
              <button
                type="button"
                disabled={ghBusy || !ghStatus?.tokenConfigured}
                onClick={handlePushGitHub}
                className="h-8 px-3 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] disabled:opacity-45 text-white font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <GitPullRequest className="w-3.5 h-3.5" />
                Push Curated Backup to Private GitHub
              </button>
            </div>

            {patchedBuildYml && (
              <details className="pt-1">
                <summary className="cursor-pointer text-[#0F5C6E] dark:text-[#38BDF8] font-medium">
                  Recommended .github/workflows/build.yml template
                </summary>
                <div className="mt-2 relative">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(patchedBuildYml);
                      setCopiedYml(true);
                      setTimeout(() => setCopiedYml(false), 1800);
                    }}
                    className="absolute top-2 right-2 h-6 px-2 rounded bg-[#0F5C6E] text-white text-[11px] inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedYml ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedYml ? 'Copied' : 'Copy YAML'}
                  </button>
                  <pre className="p-3 rounded bg-[#FAF9F5] dark:bg-[#111315] border border-[#ECEAE2] dark:border-[#232830] overflow-x-auto font-mono text-[11px] max-h-56">
                    {patchedBuildYml}
                  </pre>
                </div>
              </details>
            )}
          </div>
        </details>
      </div>
    </div>
  );
}
