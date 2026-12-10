import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CloudDownload,
  CloudUpload,
  Cpu,
  HardDrive,
  Headphones,
  Keyboard,
  LogOut,
  Mic,
  Moon,
  Redo2,
  Search,
  ShieldCheck,
  Sun,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AIProviderStatus,
  AISettings,
  Attestation,
  BatchJobStatus,
  CoverageReport,
  DriveSyncPlan,
  DriveUserInfo,
  EntryAcademicMeta,
  IgtGloss,
  RootEntry,
  SpeakerProfile,
  StagingCandidate,
  StudioMeta,
  TranscriptRecording,
  WordEntry,
} from '../shared/types';
import { api, resolvePlayableAudio, subscribeClientJobs } from './lib/api';
import {
  buildDriveSyncPlan,
  executeDriveSync,
  getDriveAccessToken,
  initGoogleAuth,
  pullFromDriveVault,
  signInWithGoogleDrive,
  signOutGoogleDrive,
  type DriveSyncSnapshot,
} from './lib/googleDrive';
import { localStore } from './lib/localStore';
import { buildEntityIndex } from './lib/entityResolver';
import { trackFocusElement } from './lib/diacritics';
import { DiacriticBar } from './components/DiacriticBar';
import { GlossaryView } from './components/GlossaryView';
import { TranscriptsView } from './components/TranscriptsView';
import { AskGrandmaView } from './components/AskGrandmaView';
import { StagingDetectorsView } from './components/StagingDetectorsView';
import { SyncExportView } from './components/SyncExportView';
import { AIProvidersDrawer } from './components/AIProvidersDrawer';
import { PrintDictionary } from './components/PrintDictionary';
import { GoogleSignInButton } from './components/GoogleSignInButton';
import { DriveConfirmModal } from './components/DriveConfirmModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';

type TabId = 'glossary' | 'transcripts' | 'grandma' | 'detectors' | 'sync';

export default function App() {
  const [tab, setTab] = useState<TabId>('glossary');
  const [dark, setDark] = useState<boolean>(() => localStorage.getItem('naghada_theme') === 'dark');
  const [showDiacritics, setShowDiacritics] = useState<boolean>(() => localStorage.getItem('naghada_diacritics') !== '0');
  const [globalSearch, setGlobalSearch] = useState('');
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);

  // Per-User Google Drive Vault State (access token strictly in JS memory, never localStorage!)
  const [driveUser, setDriveUser] = useState<DriveUserInfo | null>(null);
  const [driveConnected, setDriveConnected] = useState(false);
  const [driveAuthBusy, setDriveAuthBusy] = useState(false);
  const [drivePullBusy, setDrivePullBusy] = useState(false);

  // Mandatory Confirmation Modal before ANY Google Drive write / upload
  const [includeWorkbenchSync, setIncludeWorkbenchSync] = useState(true);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [syncSnapshot, setSyncSnapshot] = useState<DriveSyncSnapshot | null>(null);
  const [syncPlan, setSyncPlan] = useState<DriveSyncPlan | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncProgress, setSyncProgress] = useState('');

  // Private Per-User Browser Workspace State (IndexedDB)
  const [loading, setLoading] = useState(true);
  const [meta, setMeta] = useState<StudioMeta | null>(null);
  const [words, setWords] = useState<WordEntry[]>([]);
  const [roots, setRoots] = useState<RootEntry[]>([]);
  const [transcripts, setTranscripts] = useState<TranscriptRecording[]>([]);
  const [attestations, setAttestations] = useState<Attestation[]>([]);
  const [staging, setStaging] = useState<StagingCandidate[]>([]);
  const [speakers, setSpeakers] = useState<SpeakerProfile[]>([]);
  const [igtList, setIgtList] = useState<IgtGloss[]>([]);
  const [entryMeta, setEntryMeta] = useState<EntryAcademicMeta[]>([]);
  const [coverage, setCoverage] = useState<CoverageReport | null>(null);
  const [aiProviders, setAiProviders] = useState<AIProviderStatus[]>([]);
  const [aiSettings, setAiSettings] = useState<AISettings | null>(null);
  const [jobs, setJobs] = useState<BatchJobStatus[]>([]);

  const [selectedEntry, setSelectedEntry] = useState<{ type: 'word' | 'root'; id: string } | null>(null);
  const [transcriptFocus, setTranscriptFocus] = useState<{
    recordingId: string;
    segmentId?: string;
    startSec?: number;
  } | null>(null);
  const [localAudioMap, setLocalAudioMap] = useState<Map<string, string>>(new Map());
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'error' } | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const sliceAudioRef = useRef<HTMLAudioElement>(null);
  const sliceStopTimer = useRef<number | null>(null);

  const resolver = useMemo(() => buildEntityIndex(words, roots), [words, roots]);
  const entryMetaMap = useMemo(() => new Map(entryMeta.map((m) => [m.entryId, m])), [entryMeta]);

  const notify = useCallback((msg: string, tone: 'info' | 'error' = 'info') => {
    setToast({ msg, tone });
    window.setTimeout(() => {
      setToast((cur) => (cur?.msg === msg ? null : cur));
    }, 3800);
  }, []);

  const loadBootstrap = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const data = await api.bootstrap();
        setMeta(data.meta);
        setWords(data.words);
        setRoots(data.roots);
        setTranscripts(data.transcripts);
        setAttestations(data.attestations);
        setStaging(data.staging);
        setSpeakers(data.speakers || []);
        setIgtList(data.igt || []);
        setEntryMeta(data.entryMeta || []);
        setCoverage(data.coverage || null);
        setAiProviders(data.ai.providers);
        setAiSettings(data.ai.settings);
        setJobs(data.jobs);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Failed to load local workspace', 'error');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [notify],
  );

  // Initialize open public tool immediately with per-user IndexedDB + Google Auth listener
  useEffect(() => {
    void loadBootstrap();
    const unsubJobs = subscribeClientJobs((nextJobs) => {
      setJobs(nextJobs);
      void loadBootstrap(true);
    });
    const unsubAuth = initGoogleAuth((u) => {
      setDriveUser(u);
      setDriveConnected(Boolean(u && getDriveAccessToken()));
    });
    return () => {
      unsubJobs();
      unsubAuth();
    };
  }, [loadBootstrap]);

  // Recompute sync plan when workbench checkbox toggles inside confirmation modal
  useEffect(() => {
    if (syncModalOpen && syncSnapshot) {
      const isNewVault = !localStore.getState().driveFolderId;
      setSyncPlan(buildDriveSyncPlan(syncSnapshot, isNewVault, includeWorkbenchSync));
    }
  }, [syncModalOpen, syncSnapshot, includeWorkbenchSync]);

  const handleConnectDrive = async (): Promise<boolean> => {
    setDriveAuthBusy(true);
    try {
      const { user } = await signInWithGoogleDrive();
      setDriveUser(user);
      setDriveConnected(true);
      notify(`Connected Google Drive Vault (${user.email || user.displayName || 'signed in'})`);
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Google sign-in failed', 'error');
      return false;
    } finally {
      setDriveAuthBusy(false);
    }
  };

  const handleDisconnectDrive = async () => {
    await signOutGoogleDrive();
    setDriveUser(null);
    setDriveConnected(false);
    notify('Signed out of Google Drive (in-memory token cleared)');
  };

  // Pull latest curated corpus + private cross-device workbench from user's Google Drive Vault
  const handlePullFromDrive = async (includeWorkbench = true) => {
    if (!getDriveAccessToken()) {
      const ok = await handleConnectDrive();
      if (!ok) return;
    }
    setDrivePullBusy(true);
    try {
      const res = await pullFromDriveVault(includeWorkbench);
      await localStore.applyDrivePull(res);
      await loadBootstrap(true);
      notify(
        `Loaded from Google Drive: ${res.words?.length ?? 0} words, ${res.roots?.length ?? 0} roots, ${res.transcripts?.length ?? 0} clips${
          includeWorkbench && res.staging ? `, ${res.staging.length} staged` : ''
        }`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to pull from Google Drive', 'error');
    } finally {
      setDrivePullBusy(false);
    }
  };

  // Open mandatory confirmation modal BEFORE any write/upload to Google Drive
  const handleRequestDriveSync = async () => {
    if (!getDriveAccessToken()) {
      const ok = await handleConnectDrive();
      if (!ok) return;
    }
    const snapshot = await localStore.buildDriveSnapshot();
    if (
      snapshot.words.length === 0 &&
      snapshot.roots.length === 0 &&
      snapshot.transcripts.length === 0 &&
      snapshot.staging.length === 0
    ) {
      notify('Your local workspace is empty — pull from Google Drive or import files before syncing.', 'error');
      return;
    }
    const isNewVault = !localStore.getState().driveFolderId;
    setSyncSnapshot(snapshot);
    setSyncPlan(buildDriveSyncPlan(snapshot, isNewVault, includeWorkbenchSync));
    setSyncProgress('');
    setSyncModalOpen(true);
  };

  const handleConfirmDriveSync = async () => {
    if (!syncSnapshot) return;
    setSyncBusy(true);
    setSyncProgress('Connecting to Naghada Lishan Didan Vault…');
    try {
      const result = await executeDriveSync(syncSnapshot, includeWorkbenchSync, (step: string) =>
        setSyncProgress(step),
      );
      await localStore.markDriveSynced(result);
      await loadBootstrap(true);
      setSyncModalOpen(false);
      const audioUploadedCount = Object.keys(result.uploadedAudio).length;
      notify(
        `Synced your private Google Drive Vault${
          audioUploadedCount ? ` (+ ${audioUploadedCount} audio clip${audioUploadedCount > 1 ? 's' : ''})` : ''
        }`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Google Drive sync failed', 'error');
    } finally {
      setSyncBusy(false);
      setSyncProgress('');
    }
  };

  // Theme class sync
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('naghada_theme', dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    localStorage.setItem('naghada_diacritics', showDiacritics ? '1' : '0');
  }, [showDiacritics]);

  // Track last focused input globally so DiacriticBar works EVERYWHERE
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => trackFocusElement(e.target);
    document.addEventListener('focusin', onFocusIn, true);
    return () => document.removeEventListener('focusin', onFocusIn, true);
  }, []);

  // Global shortcuts: `/` focuses search, `Cmd/Ctrl+Z` Undo, `Cmd/Ctrl+Shift+Z` Redo
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (e.key === '/' && !inInput) {
        e.preventDefault();
        searchInputRef.current?.focus();
        setTab('glossary');
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !inInput) {
        e.preventDefault();
        if (e.shiftKey) {
          void api.redo().then((r) => {
            if (r.ok) {
              void loadBootstrap(true);
              notify(`Redid: ${r.action}`);
            }
          });
        } else {
          void api.undo().then((r) => {
            if (r.ok) {
              void loadBootstrap(true);
              notify(`Undid: ${r.action}`);
            }
          });
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [loadBootstrap, notify]);

  const handleAttachLocalFiles = (files: FileList) => {
    const next = new Map(localAudioMap);
    let added = 0;
    for (const f of Array.from(files)) {
      const url = URL.createObjectURL(f);
      next.set(f.name.toLowerCase(), url);
      next.set(f.name.replace(/\.[^.]+$/, '').toLowerCase(), url);
      added++;
    }
    setLocalAudioMap(next);
    notify(`Attached ${added} browser-local audio file${added > 1 ? 's' : ''} (stays private in your browser)`);
  };

  // Play exact millisecond slice of a form-exact attestation (IndexedDB Blob, session file, or Drive audio/)
  const handlePlayAttestation = async (att: Attestation) => {
    const rec = transcripts.find((t) => t.id === att.recordingId);
    let playableSrc = '';

    // 1. Check session-attached local files
    const keys = [
      att.audioFilename,
      att.recordingId,
      rec?.local_filename,
      rec?.audio_url ? decodeURIComponent(rec.audio_url.split('/').pop() || '') : '',
    ].filter(Boolean) as string[];
    for (const k of keys) {
      const lk = k.toLowerCase();
      if (localAudioMap.has(lk)) {
        playableSrc = localAudioMap.get(lk)!;
        break;
      }
      for (const [mk, mu] of localAudioMap.entries()) {
        if (mk.includes(lk) || lk.includes(mk.replace(/\.[^.]+$/, ''))) {
          playableSrc = mu;
          break;
        }
      }
      if (playableSrc) break;
    }

    // 2. Resolve from private IndexedDB Blob or stream on demand from user's Google Drive Vault
    if (!playableSrc) {
      const resolved = await resolvePlayableAudio({
        audioUrl: att.audioUrl || rec?.audio_url,
        filename: att.audioFilename || rec?.local_filename,
        driveFileId: att.driveFileId || rec?.driveFileId,
      });
      if (resolved) playableSrc = resolved;
    }

    if (!playableSrc) {
      notify(
        `Audio clip for "${att.recordingId}" isn't cached yet — connect Google Drive or attach audio in Transcripts.`,
        'error',
      );
      return;
    }

    try {
      const el = sliceAudioRef.current;
      if (!el) return;
      if (sliceStopTimer.current) window.clearTimeout(sliceStopTimer.current);
      el.src = playableSrc;
      el.currentTime = Math.max(0, att.startSec);
      void el.play();
      const durMs = Math.max(400, (att.endSec - att.startSec) * 1000);
      sliceStopTimer.current = window.setTimeout(() => {
        el.pause();
      }, durMs);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to play audio clip', 'error');
    }
  };

  const navTabs: Array<{ id: TabId; label: string; shortLabel: string; icon: typeof BookOpen; badge?: number }> = [
    { id: 'glossary', label: 'Glossary', shortLabel: 'Glossary', icon: BookOpen },
    { id: 'transcripts', label: 'Transcripts', shortLabel: 'Audio', icon: Headphones },
    { id: 'grandma', label: 'Ask Grandma', shortLabel: 'Grandma', icon: Mic },
    {
      id: 'detectors',
      label: 'Detectors & Staging',
      shortLabel: 'Fix',
      icon: ShieldCheck,
      badge: meta?.stagingPendingCount || undefined,
    },
    {
      id: 'sync',
      label: 'Drive & Export',
      shortLabel: 'Drive',
      icon: HardDrive,
      badge: meta?.github.dirtyCount || undefined,
    },
  ];

  const isEmptyVault = !loading && words.length === 0 && roots.length === 0 && transcripts.length === 0;

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-[#F6F5F0] dark:bg-[#111315] text-[#171614] dark:text-[#ECEEEB]">
      <audio ref={sliceAudioRef} className="hidden" />

      {/* Compact 3-Zone 44px Top Bar */}
      <header className="no-print h-11 px-3 border-b border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] flex items-center justify-between gap-2 shrink-0">
        {/* Zone 1: Brand + Desktop Navigation */}
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <span className="font-semibold text-sm tracking-tight text-[#0F5C6E] dark:text-[#38BDF8] whitespace-nowrap">
              Naghada LD
            </span>
            <span className="hidden xl:inline font-mono text-[10.5px] text-[#8A867C]">
              {meta ? `${meta.wordCount}w · ${meta.rootCount}r` : ''}
            </span>
          </div>

          <nav className="hidden md:flex items-center gap-0.5">
            {navTabs.map((t) => {
              const Icon = t.icon;
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`h-7 px-2.5 rounded text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#0F5C6E] text-white'
                      : 'text-[#57544C] dark:text-[#9CA3AF] hover:bg-[#EFECE3] dark:hover:bg-[#1E2228]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{t.label}</span>
                  {t.badge ? (
                    <span
                      className={`font-mono text-[10px] px-1 rounded ${
                        active
                          ? 'bg-white/20 text-white'
                          : 'bg-[#EFECE3] dark:bg-[#252A32] text-[#0F5C6E] dark:text-[#38BDF8]'
                      }`}
                    >
                      {t.badge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Zone 2: Global Search (/) */}
        <div className="flex-1 max-w-xs relative">
          <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-[#8A867C]" />
          <input
            ref={searchInputRef}
            value={globalSearch}
            onChange={(e) => {
              setGlobalSearch(e.target.value);
              if (tab !== 'glossary' && e.target.value.trim()) setTab('glossary');
            }}
            placeholder="Search Naghada, forms, EN, עברית (/)"
            className="w-full h-7 pl-7 pr-6 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315] focus:outline-none focus:border-[#0F5C6E]"
          />
          {globalSearch && (
            <button
              type="button"
              onClick={() => setGlobalSearch('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[#8A867C] hover:text-[#171614] cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* Zone 3: Compact Tools (Diacritics, Undo/Redo, AI, Theme, Google Drive Vault) */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setShowDiacritics((v) => !v)}
            title="Toggle Naghada diacritic bar"
            className={`h-7 px-2 rounded border text-xs inline-flex items-center gap-1 cursor-pointer ${
              showDiacritics
                ? 'border-[#0F5C6E] text-[#0F5C6E] dark:text-[#38BDF8] bg-[#0F5C6E]/8'
                : 'border-[#D8D4C8] dark:border-[#2C323B] text-[#6C6960]'
            }`}
          >
            <Keyboard className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">əš</span>
          </button>

          <button
            type="button"
            disabled={!meta?.canUndo}
            title={meta?.undoLabel ? `Undo: ${meta.undoLabel} (⌘Z)` : 'Undo (⌘Z)'}
            onClick={() =>
              void api.undo().then((r) => {
                if (r.ok) {
                  void loadBootstrap(true);
                  notify(`Undid: ${r.action}`);
                }
              })
            }
            className="h-7 w-7 rounded border border-[#D8D4C8] dark:border-[#2C323B] inline-flex items-center justify-center disabled:opacity-35 cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            disabled={!meta?.canRedo}
            title="Redo (⌘⇧Z)"
            onClick={() =>
              void api.redo().then((r) => {
                if (r.ok) {
                  void loadBootstrap(true);
                  notify(`Redid: ${r.action}`);
                }
              })
            }
            className="hidden sm:inline-flex h-7 w-7 rounded border border-[#D8D4C8] dark:border-[#2C323B] items-center justify-center disabled:opacity-35 cursor-pointer"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setAiDrawerOpen(true)}
            title="AI Providers & Models (all 6)"
            className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-xs inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Cpu className="w-3.5 h-3.5 text-[#0F5C6E] dark:text-[#38BDF8]" />
            <span className="hidden sm:inline">AI</span>
          </button>

          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            title="Switch light / dark theme"
            className="h-7 w-7 rounded border border-[#D8D4C8] dark:border-[#2C323B] inline-flex items-center justify-center cursor-pointer"
          >
            {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>

          <PWAInstallButton onInstalled={() => notify('Naghada LD installed for offline desktop/mobile use')} />

          {driveConnected && driveUser ? (
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => void handleRequestDriveSync()}
                title={`Sync private workspace to Google Drive (${driveUser.email || 'connected'})`}
                className="h-7 px-2 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <CloudUpload className="w-3.5 h-3.5" />
                <span className="hidden lg:inline">
                  Sync{meta?.github.dirtyCount ? ` (${meta.github.dirtyCount})` : ''}
                </span>
              </button>
              <button
                type="button"
                onClick={() => void handleDisconnectDrive()}
                title={`Signed in as ${driveUser.email || driveUser.displayName} — click to sign out`}
                className="h-7 w-7 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-red-500 hover:text-red-600 dark:hover:text-red-400 inline-flex items-center justify-center cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <GoogleSignInButton
              compact
              loading={driveAuthBusy}
              label="Drive"
              onClick={() => void handleConnectDrive()}
            />
          )}
        </div>
      </header>

      {/* Persistent Universal Naghada Diacritic Character Bar */}
      <DiacriticBar visible={showDiacritics} />

      {/* Public Zero-Data Tool Onboarding Banner when browser IndexedDB is empty */}
      {isEmptyVault && tab !== 'sync' && (
        <div className="no-print px-4 py-2 bg-[#0F5C6E]/8 dark:bg-[#38BDF8]/10 border-b border-[#0F5C6E]/25 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span>
            <strong>Public Tool · Private Data:</strong> Zero personal data is published here. Connect your private
            Google Drive Vault to sync across phone &amp; computer, or load local files into your browser.
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {driveConnected ? (
              <button
                type="button"
                disabled={drivePullBusy}
                onClick={() => void handlePullFromDrive(true)}
                className="h-7 px-2.5 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <CloudDownload className="w-3.5 h-3.5" />
                {drivePullBusy ? 'Loading Vault…' : 'Load My Google Drive Vault'}
              </button>
            ) : (
              <GoogleSignInButton
                compact
                loading={driveAuthBusy}
                label="Sign in with Google Drive"
                onClick={() => void handleConnectDrive()}
              />
            )}
            <button
              type="button"
              onClick={() => setTab('sync')}
              className="h-7 px-2.5 rounded border border-[#0F5C6E]/40 text-[#0F5C6E] dark:text-[#38BDF8] bg-white dark:bg-[#171A1E] font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" /> Load Local Data Pack
            </button>
          </div>
        </div>
      )}

      {/* Main Workspace */}
      <main className="no-print flex-1 min-h-0 flex flex-col overflow-hidden">
        {loading ? (
          <div className="flex-1 flex items-center justify-center text-xs font-mono text-[#6C6960]">
            Opening local Naghada workspace…
          </div>
        ) : tab === 'glossary' ? (
          <GlossaryView
            words={words}
            roots={roots}
            attestations={attestations}
            resolver={resolver}
            entryMetaMap={entryMetaMap}
            globalSearch={globalSearch}
            selectedEntry={selectedEntry}
            onSelectEntry={setSelectedEntry}
            onWordSaved={(w) => {
              setWords((prev) => {
                const exists = prev.some((x) => x.id === w.id);
                return exists ? prev.map((x) => (x.id === w.id ? w : x)) : [...prev, w];
              });
              void loadBootstrap(true);
            }}
            onRootSaved={(r) => {
              setRoots((prev) => {
                const exists = prev.some((x) => x.id === r.id);
                return exists ? prev.map((x) => (x.id === r.id ? r : x)) : [...prev, r];
              });
              void loadBootstrap(true);
            }}
            onEntryMetaSaved={(em) => {
              setEntryMeta((prev) => [...prev.filter((x) => x.entryId !== em.entryId), em]);
              void loadBootstrap(true);
            }}
            onEntryDeleted={(type, id) => {
              if (type === 'word') setWords((p) => p.filter((x) => x.id !== id));
              else setRoots((p) => p.filter((x) => x.id !== id));
              setSelectedEntry(null);
              void loadBootstrap(true);
            }}
            onPlayAttestation={(att) => void handlePlayAttestation(att)}
            onJumpToTranscript={(recordingId, segmentId, startSec) => {
              setTranscriptFocus({ recordingId, segmentId, startSec });
              setTab('transcripts');
            }}
            onNotify={notify}
          />
        ) : tab === 'transcripts' ? (
          <TranscriptsView
            transcripts={transcripts}
            speakers={speakers}
            igtList={igtList}
            resolver={resolver}
            localAudioMap={localAudioMap}
            onAttachLocalFiles={handleAttachLocalFiles}
            focusTarget={transcriptFocus}
            jobs={jobs}
            onTranscriptSaved={(rec) => {
              setTranscripts((prev) => prev.map((t) => (t.id === rec.id ? rec : t)));
              void loadBootstrap(true);
            }}
            onIgtSaved={(saved) => {
              setIgtList((prev) => [...prev.filter((g) => g.id !== saved.id), saved]);
              void loadBootstrap(true);
            }}
            onAttestationSaved={(att) => {
              setAttestations((prev) => [att, ...prev.filter((a) => a.id !== att.id)]);
              void loadBootstrap(true);
            }}
            onOpenEntry={(type, id) => {
              setSelectedEntry({ type, id });
              setTab('glossary');
            }}
            onRefreshBootstrap={() => void loadBootstrap(true)}
            onNotify={notify}
          />
        ) : tab === 'grandma' ? (
          <AskGrandmaView
            speakers={speakers}
            coverage={coverage}
            resolver={resolver}
            onAttestationSaved={(att) => {
              setAttestations((prev) => [att, ...prev.filter((a) => a.id !== att.id)]);
              void loadBootstrap(true);
            }}
            onJumpToTranscript={(recordingId, segmentId, startSec) => {
              setTranscriptFocus({ recordingId, segmentId, startSec });
              setTab('transcripts');
            }}
            onOpenEntry={(type, id) => {
              setSelectedEntry({ type, id });
              setTab('glossary');
            }}
            onRefreshBootstrap={() => void loadBootstrap(true)}
            onNotify={notify}
          />
        ) : tab === 'detectors' ? (
          <StagingDetectorsView
            words={words}
            roots={roots}
            staging={staging}
            resolver={resolver}
            jobs={jobs}
            onOpenEntry={(type, id) => {
              setSelectedEntry({ type, id });
              setTab('glossary');
            }}
            onRefreshBootstrap={() => void loadBootstrap(true)}
            onNotify={notify}
          />
        ) : (
          <SyncExportView
            meta={meta}
            transcripts={transcripts}
            speakers={speakers}
            driveUser={driveUser}
            driveConnected={driveConnected}
            driveAuthBusy={driveAuthBusy}
            drivePullBusy={drivePullBusy}
            includeWorkbenchSync={includeWorkbenchSync}
            onToggleIncludeWorkbench={setIncludeWorkbenchSync}
            onConnectDrive={() => void handleConnectDrive()}
            onDisconnectDrive={() => void handleDisconnectDrive()}
            onPullFromDrive={(incWb) => void handlePullFromDrive(incWb)}
            onRequestDriveSync={() => void handleRequestDriveSync()}
            onRefreshBootstrap={() => void loadBootstrap(true)}
            onNotify={notify}
          />
        )}
      </main>

      {/* Phone Bottom Navigation Bar */}
      <nav className="no-print md:hidden h-12 border-t border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] grid grid-cols-5 shrink-0">
        {navTabs.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium cursor-pointer ${
                active ? 'text-[#0F5C6E] dark:text-[#38BDF8]' : 'text-[#6C6960] dark:text-[#8E959E]'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{t.shortLabel}</span>
            </button>
          );
        })}
      </nav>

      {/* Mandatory Google Drive Write Confirmation Modal */}
      <DriveConfirmModal
        open={syncModalOpen}
        user={driveUser}
        plan={syncPlan}
        includeWorkbench={includeWorkbenchSync}
        onToggleWorkbench={setIncludeWorkbenchSync}
        busy={syncBusy}
        progressText={syncProgress}
        onConfirm={() => void handleConfirmDriveSync()}
        onCancel={() => !syncBusy && setSyncModalOpen(false)}
      />

      {/* AI Providers Slide-Over Drawer */}
      {aiSettings && (
        <AIProvidersDrawer
          open={aiDrawerOpen}
          onClose={() => setAiDrawerOpen(false)}
          providers={aiProviders}
          settings={aiSettings}
          onUpdated={(d) => {
            setAiProviders(d.providers);
            setAiSettings(d.settings);
          }}
          onNotify={notify}
        />
      )}

      {/* Printable 2-Column Dictionary Sheet (Readable Headwords Only) */}
      <PrintDictionary words={words} roots={roots} entryMeta={entryMeta} />

      {/* Offline Status Banner */}
      <OfflineIndicator />

      {/* Crisp Toast Notification */}
      {toast && (
        <div
          className={`no-print fixed bottom-14 md:bottom-4 right-4 z-50 px-3 py-2 rounded border text-xs font-medium shadow-md max-w-sm ${
            toast.tone === 'error'
              ? 'bg-red-50 dark:bg-red-950 border-red-300 dark:border-red-800 text-red-800 dark:text-red-200'
              : 'bg-[#171614] dark:bg-white text-white dark:text-[#171614] border-transparent'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
