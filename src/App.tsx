import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  BookOpen,
  CloudDownload,
  CloudUpload,
  Cpu,
  HardDrive,
  Headphones,
  Inbox,
  Keyboard,
  LogOut,
  MessageSquare,
  Mic,
  Moon,
  Pause,
  Play,
  Redo2,
  RefreshCw,
  RotateCcw,
  Scissors,
  Sliders,
  Sun,
  Terminal,
  Type,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ActiveAttestationPlayback,
  AIProviderStatus,
  AISettings,
  Attestation,
  BatchJobStatus,
  CoverageReport,
  DriveSyncFileItem,
  DriveSyncPlan,
  DriveUserInfo,
  EntryAcademicMeta,
  GrammarSchema,
  IgtGloss,
  RootEntry,
  SpeakerProfile,
  StagingCandidate,
  StudioMeta,
  TranscriptRecording,
  WhatsAppMessage,
  WordEntry,
} from '../shared/types';
import { createDefaultGrammarSchema } from './lib/grammarEngine';
import { api, resolvePlayableAudio, subscribeClientJobs } from './lib/api';
import {
  buildDriveSyncFileList,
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
import { PrintDictionary } from './components/PrintDictionary';
import { GoogleSignInButton } from './components/GoogleSignInButton';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';
import type { WordClipAlignerInitial } from './components/WordClipAlignerModal';
import { emitTerminalLog, getClientTerminalLogs, subscribeTerminalLogs } from './lib/terminalLog';
import {
  DEFAULT_CUT_PAD_AFTER_SEC,
  DEFAULT_CUT_PAD_BEFORE_SEC,
  getExactCutPlaybackPref,
  playPrecomputedCut,
  setExactCutPlaybackPref,
  type ActiveCutPlaybackHandle,
} from './lib/audioSlice';
import {
  AudioCutProvider,
  CutProgressFill,
  publishPlaybackProgress,
  type PlaySliceRequest,
} from './lib/audioCutContext';
import {
  applyFontPreferences,
  loadFontPreferences,
  saveFontPreferences,
  type FontPreferences,
} from './lib/fontPrefs';
import { ActiveOperationsBar } from './components/ActiveOperationsBar';
import { isAbortError, startTrackedOperation } from './lib/requestTracker';
import { scheduleWorkspacePrewarm } from './lib/prewarmEngine';

const loadGrammarStudioView = () => import('./components/GrammarStudioView');
const loadTranscriptsView = () => import('./components/TranscriptsView');
const loadChatView = () => import('./components/ChatView');
const loadStagingView = () => import('./components/StagingDetectorsView');
const loadGrandmaView = () => import('./components/AskGrandmaView');
const loadSyncView = () => import('./components/SyncExportView');
const loadAIProvidersDrawer = () => import('./components/AIProvidersDrawer');
const loadDriveConfirmModal = () => import('./components/DriveConfirmModal');
const loadWordClipAlignerModal = () => import('./components/WordClipAlignerModal');
const loadTerminalDrawer = () => import('./components/TerminalDrawer');
const loadFontSettingsModal = () => import('./components/FontSettingsModal');

const ALL_LAZY_CHUNK_LOADERS = [
  loadGrammarStudioView,
  loadTranscriptsView,
  loadChatView,
  loadStagingView,
  loadGrandmaView,
  loadSyncView,
  loadWordClipAlignerModal,
  loadAIProvidersDrawer,
  loadDriveConfirmModal,
  loadTerminalDrawer,
  loadFontSettingsModal,
];

const GrammarStudioView = lazy(() => loadGrammarStudioView().then((m) => ({ default: m.GrammarStudioView })));
const TranscriptsView = lazy(() => loadTranscriptsView().then((m) => ({ default: m.TranscriptsView })));
const ChatView = lazy(() => loadChatView().then((m) => ({ default: m.ChatView })));
const StagingDetectorsView = lazy(() => loadStagingView().then((m) => ({ default: m.StagingDetectorsView })));
const AskGrandmaView = lazy(() => loadGrandmaView().then((m) => ({ default: m.AskGrandmaView })));
const SyncExportView = lazy(() => loadSyncView().then((m) => ({ default: m.SyncExportView })));
const AIProvidersDrawer = lazy(() => loadAIProvidersDrawer().then((m) => ({ default: m.AIProvidersDrawer })));
const DriveConfirmModal = lazy(() => loadDriveConfirmModal().then((m) => ({ default: m.DriveConfirmModal })));
const WordClipAlignerModal = lazy(() => loadWordClipAlignerModal().then((m) => ({ default: m.WordClipAlignerModal })));
const TerminalDrawer = lazy(() => loadTerminalDrawer().then((m) => ({ default: m.TerminalDrawer })));
const FontSettingsModal = lazy(() => loadFontSettingsModal().then((m) => ({ default: m.FontSettingsModal })));

type TabId = 'glossary' | 'grammar' | 'transcripts' | 'chat' | 'staging' | 'grandma' | 'sync';

function prefetchTabChunk(id: TabId) {
  if (id === 'grammar') void loadGrammarStudioView();
  else if (id === 'transcripts') void loadTranscriptsView();
  else if (id === 'chat') void loadChatView();
  else if (id === 'staging') void loadStagingView();
  else if (id === 'grandma') void loadGrandmaView();
  else if (id === 'sync') void loadSyncView();
}

export default function App() {
  const [tab, setTab] = useState<TabId>('glossary');
  const [dark, setDark] = useState<boolean>(() => localStorage.getItem('naghada_theme') === 'dark');
  const [showDiacritics, setShowDiacritics] = useState<boolean>(() => localStorage.getItem('naghada_diacritics') !== '0');
  const [fontPrefs, setFontPrefs] = useState<FontPreferences>(() => loadFontPreferences());
  const [fontModalOpen, setFontModalOpen] = useState(false);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalCount, setTerminalCount] = useState(() => getClientTerminalLogs().length);
  const [printMounted, setPrintMounted] = useState(false);

  // Per-User Google Drive Vault State (access token strictly in JS memory, never localStorage)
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
  const [syncFiles, setSyncFiles] = useState<DriveSyncFileItem[]>([]);

  // Private Per-User Browser Workspace State (IndexedDB)
  const [loading, setLoading] = useState(true);
  const [meta, setMeta] = useState<StudioMeta | null>(null);
  const [words, setWords] = useState<WordEntry[]>([]);
  const [roots, setRoots] = useState<RootEntry[]>([]);
  const [transcripts, setTranscripts] = useState<TranscriptRecording[]>([]);
  const [attestations, setAttestations] = useState<Attestation[]>([]);
  const [staging, setStaging] = useState<StagingCandidate[]>([]);
  const [whatsappMessages, setWhatsappMessages] = useState<WhatsAppMessage[]>([]);
  const [speakers, setSpeakers] = useState<SpeakerProfile[]>([]);
  const [igtList, setIgtList] = useState<IgtGloss[]>([]);
  const [entryMeta, setEntryMeta] = useState<EntryAcademicMeta[]>([]);
  const [coverage, setCoverage] = useState<CoverageReport | null>(null);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiProviders, setAiProviders] = useState<AIProviderStatus[]>([]);
  const [aiSettings, setAiSettings] = useState<AISettings | null>(null);
  const [jobs, setJobs] = useState<BatchJobStatus[]>([]);
  const [grammarSchema, setGrammarSchema] = useState<GrammarSchema>(() => createDefaultGrammarSchema());
  const [grammarFocusClassId, setGrammarFocusClassId] = useState<string | undefined>(undefined);

  const [selectedEntry, setSelectedEntry] = useState<{ type: 'word' | 'root'; id: string } | null>(null);
  const [transcriptFocus, setTranscriptFocus] = useState<{
    recordingId: string;
    segmentId?: string;
    startSec?: number;
  } | null>(null);
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'error' } | null>(null);
  const [activePlayback, setActivePlayback] = useState<ActiveAttestationPlayback | null>(null);
  const [alignerInitial, setAlignerInitial] = useState<WordClipAlignerInitial | null>(null);
  const [exactCutPlayback, setExactCutPlaybackState] = useState<boolean>(() => getExactCutPlaybackPref());
  const setExactCutPlayback = useCallback((exact: boolean) => {
    setExactCutPlaybackState(exact);
    setExactCutPlaybackPref(exact);
  }, []);

  const sliceAudioRef = useRef<HTMLAudioElement>(null);
  const sliceRafRef = useRef<number | null>(null);
  const cutHandleRef = useRef<ActiveCutPlaybackHandle | null>(null);
  const playSeqRef = useRef<number>(0);
  const playbackHideTimer = useRef<number | null>(null);
  const driveSyncCancelRef = useRef<(() => void) | null>(null);
  const drivePullCancelRef = useRef<(() => void) | null>(null);
  const bootstrapInFlightRef = useRef(false);
  const bootstrapQueuedRef = useRef(false);

  const resolver = useMemo(() => buildEntityIndex(words, roots), [words, roots]);
  const entryMetaMap = useMemo(() => new Map(entryMeta.map((m) => [m.entryId, m])), [entryMeta]);

  const notify = useCallback((msg: string, tone: 'info' | 'error' = 'info') => {
    setToast({ msg, tone });
    const lower = msg.toLowerCase();
    const category =
      tone === 'error'
        ? 'error'
        : /drive|sync|pull|vault|export|import/.test(lower)
          ? 'sync'
          : /transcrib|timestamp|align|gloss|ai|locate|analyz/.test(lower)
            ? 'ai'
            : /saved|deleted|removed|renamed|cleared|undid|redid|edited|updated|created|pinned|linked/.test(lower)
              ? 'edit'
              : 'message';
    emitTerminalLog(msg, {
      category,
      level: tone === 'error' ? 'error' : category === 'edit' ? 'ok' : 'info',
      source: 'studio',
    });
    window.setTimeout(() => {
      setToast((cur) => (cur?.msg === msg ? null : cur));
    }, 3800);
  }, []);

  const loadBootstrap = useCallback(
    async (silent = false) => {
      if (silent && bootstrapInFlightRef.current) {
        bootstrapQueuedRef.current = true;
        return;
      }
      bootstrapInFlightRef.current = true;
      if (!silent) setLoading(true);
      try {
        const [data, gSchema] = await Promise.all([
          api.bootstrap({ refreshAi: !silent }),
          api.getGrammarSchema(),
        ]);
        setMeta(data.meta);
        setWords(data.words);
        setRoots(data.roots);
        setTranscripts(data.transcripts);
        setAttestations(data.attestations);
        setStaging(data.staging);
        setWhatsappMessages(data.whatsappMessages || []);
        setSpeakers(data.speakers || []);
        setIgtList(data.igt || []);
        setEntryMeta(data.entryMeta || []);
        setCoverage(data.coverage || null);
        setAiEnabled(Boolean(data.aiEnabled));
        setAiProviders(data.ai.providers);
        setAiSettings(data.ai.settings);
        setJobs(data.jobs);
        setGrammarSchema(gSchema);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Failed to load workspace', 'error');
      } finally {
        bootstrapInFlightRef.current = false;
        if (!silent) setLoading(false);
        if (bootstrapQueuedRef.current) {
          bootstrapQueuedRef.current = false;
          void loadBootstrap(true);
        }
      }
    },
    [notify],
  );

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
    const unsubTerm = subscribeTerminalLogs(() => {
      setTerminalCount(getClientTerminalLogs().length);
    });
    const onBeforePrint = () => {
      flushSync(() => setPrintMounted(true));
    };
    const onAfterPrint = () => {
      setPrintMounted(false);
    };
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      unsubJobs();
      unsubAuth();
      unsubTerm();
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
    };
  }, [loadBootstrap]);

  // Background idle precalculation & preloading (chunks, audio index, detectors, elicitation, IPA, paradigms, local audio waveforms & cuts)
  useEffect(() => {
    if (loading) return;
    return scheduleWorkspacePrewarm({
      words,
      roots,
      transcripts,
      attestations,
      exactCutPlayback,
      warmChunks: ALL_LAZY_CHUNK_LOADERS,
    });
  }, [loading, words, roots, transcripts, attestations, exactCutPlayback]);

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
      notify(`Drive connected (${user.email || user.displayName || 'signed in'})`);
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
    notify('Signed out of Google Drive');
  };

  const handlePullFromDrive = async (includeWorkbench = true) => {
    if (drivePullBusy) return;
    if (!getDriveAccessToken()) {
      const ok = await handleConnectDrive();
      if (!ok) return;
    }
    const op = startTrackedOperation('Pull from Google Drive', 'sync');
    drivePullCancelRef.current = () => op.cancel();
    setDrivePullBusy(true);
    try {
      const res = await pullFromDriveVault(includeWorkbench, op.signal);
      await localStore.applyDrivePull(res);
      await loadBootstrap(true);
      notify(
        `Loaded from Drive: ${res.words?.length ?? 0}w, ${res.roots?.length ?? 0}r, ${res.transcripts?.length ?? 0} clips${
          includeWorkbench && res.staging ? `, ${res.staging.length} staged` : ''
        }`,
      );
    } catch (err) {
      if (isAbortError(err)) {
        notify('Drive pull cancelled');
      } else {
        notify(err instanceof Error ? err.message : 'Drive pull failed', 'error');
      }
    } finally {
      op.finish();
      drivePullCancelRef.current = null;
      setDrivePullBusy(false);
    }
  };

  const handleRequestDriveSync = async () => {
    if (syncBusy) {
      if (tab !== 'sync') {
        setTab('sync');
      } else {
        notify(syncProgress ? `Syncing in background: ${syncProgress}` : 'Google Drive sync is running in the background…');
      }
      return;
    }
    if (!getDriveAccessToken()) {
      const ok = await handleConnectDrive();
      if (!ok) return;
    }
    const snapshot = await localStore.buildDriveSnapshot();
    if (
      snapshot.words.length === 0 &&
      snapshot.roots.length === 0 &&
      snapshot.transcripts.length === 0 &&
      snapshot.staging.length === 0 &&
      snapshot.whatsappMessages.length === 0
    ) {
      notify('Workspace is empty — pull from Drive or import files first.', 'error');
      return;
    }
    const isNewVault = !localStore.getState().driveFolderId;
    setSyncSnapshot(snapshot);
    setSyncPlan(buildDriveSyncPlan(snapshot, isNewVault, includeWorkbenchSync));
    setSyncProgress('');
    setSyncModalOpen(true);
  };

  const handleConfirmDriveSync = () => {
    if (!syncSnapshot || syncBusy) return;
    const snapshot = syncSnapshot;
    const includeWb = includeWorkbenchSync;

    // Immediately close modal, populate live per-file checklist, and run sync asynchronously in background
    setSyncModalOpen(false);
    setSyncSnapshot(null);
    setSyncFiles(buildDriveSyncFileList(snapshot, includeWb));
    setSyncBusy(true);
    setSyncProgress('Connecting to Drive…');
    notify('Syncing to Google Drive in background…');

    const op = startTrackedOperation('Sync to Google Drive', 'sync');
    op.update('Connecting to Drive…');
    driveSyncCancelRef.current = () => op.cancel();

    void (async () => {
      try {
        const result = await executeDriveSync(
          snapshot,
          includeWb,
          (step: string) => {
            setSyncProgress(step);
            op.update(step);
            emitTerminalLog(step, { category: 'sync', level: 'info', source: 'drive-sync' });
          },
          (key, status, error) => {
            setSyncFiles((prev) =>
              prev.map((f) => (f.key === key ? { ...f, status, error } : f)),
            );
            if (status === 'error' && error) {
              emitTerminalLog(`Drive file failed: ${key}`, {
                category: 'error',
                level: 'error',
                source: 'drive-sync',
                detail: error,
              });
            }
          },
          op.signal,
        );
        await localStore.markDriveSynced(result);
        await loadBootstrap(true);
        const uploadedCount = result.uploadedCount ?? 0;
        const skippedCount = result.skippedCount ?? 0;
        notify(
          uploadedCount > 0
            ? `Drive sync complete (${uploadedCount} uploaded${skippedCount > 0 ? `, ${skippedCount} unchanged skipped` : ''})`
            : `Drive already up to date (${skippedCount} unchanged files verified)`,
        );
      } catch (err) {
        if (isAbortError(err)) {
          notify('Google Drive sync cancelled');
        } else {
          notify(err instanceof Error ? err.message : 'Google Drive sync failed', 'error');
        }
      } finally {
        op.finish();
        driveSyncCancelRef.current = null;
        setSyncBusy(false);
        setSyncProgress('');
      }
    })();
  };

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('naghada_theme', dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    localStorage.setItem('naghada_diacritics', showDiacritics ? '1' : '0');
  }, [showDiacritics]);

  useEffect(() => {
    applyFontPreferences(fontPrefs);
    saveFontPreferences(fontPrefs);
  }, [fontPrefs]);

  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => trackFocusElement(e.target);
    document.addEventListener('focusin', onFocusIn, true);
    return () => document.removeEventListener('focusin', onFocusIn, true);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (e.key === '/' && !inInput) {
        const activeSearch = document.querySelector<HTMLInputElement>('[data-window-search="true"]');
        if (activeSearch) {
          e.preventDefault();
          activeSearch.focus();
          activeSearch.select();
        }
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

  const handleStopAttestation = useCallback(() => {
    playSeqRef.current += 1;
    if (cutHandleRef.current) {
      cutHandleRef.current.stop();
      cutHandleRef.current = null;
    }
    if (sliceRafRef.current) {
      cancelAnimationFrame(sliceRafRef.current);
      sliceRafRef.current = null;
    }
    if (playbackHideTimer.current) {
      window.clearTimeout(playbackHideTimer.current);
      playbackHideTimer.current = null;
    }
    sliceAudioRef.current?.pause();
    publishPlaybackProgress(null, 0, 0);
    setActivePlayback(null);
  }, []);

  const handlePlayAttestation = useCallback(async (att: Attestation) => {
    const seq = ++playSeqRef.current;
    if (cutHandleRef.current) {
      cutHandleRef.current.stop();
      cutHandleRef.current = null;
    }
    if (sliceRafRef.current) {
      cancelAnimationFrame(sliceRafRef.current);
      sliceRafRef.current = null;
    }
    if (playbackHideTimer.current) {
      window.clearTimeout(playbackHideTimer.current);
      playbackHideTimer.current = null;
    }
    sliceAudioRef.current?.pause();

    const rec = transcripts.find((t) => t.id === att.recordingId);
    const seg = att.segmentId ? rec?.segments?.find((s) => s.id === att.segmentId) : undefined;
    const segRaw = seg as (typeof seg & { filename?: string; file?: string }) | undefined;
    const audioRefObj = {
      audioUrl: att.audioUrl || seg?.audio_url || rec?.audio_url,
      filename:
        att.audioFilename ||
        seg?.local_filename ||
        seg?.audio_file ||
        segRaw?.filename ||
        segRaw?.file ||
        rec?.local_filename,
      driveFileId: att.driveFileId || seg?.driveFileId || rec?.driveFileId,
    };

    const startSec = Math.max(0, Number.isFinite(att.startSec) ? att.startSec : 0);
    const endSec = Math.max(startSec + 0.08, Number.isFinite(att.endSec) ? att.endSec : startSec + 1.0);

    // Primary path: precompute & play exact trimmed AudioBuffer via Web Audio API (0ms bleed past endSec!)
    try {
      const stored = await api.getAudioBlobByRef(audioRefObj);
      if (seq !== playSeqRef.current) return;
      if (stored?.blob) {
        const handle = await playPrecomputedCut({
          blob: stored.blob,
          filename: stored.filename || audioRefObj.filename || att.recordingId,
          startSec,
          endSec,
          exact: exactCutPlayback,
          onStart: ({ startSec: s }) => {
            if (seq !== playSeqRef.current) return;
            publishPlaybackProgress(att.id, 0, s);
            setActivePlayback({ attestation: att, progress: 0, currentSec: s, playing: true });
          },
          onProgress: ({ progress, currentSec }) => {
            if (seq !== playSeqRef.current) return;
            publishPlaybackProgress(att.id, progress, currentSec);
          },
          onEnded: () => {
            if (seq !== playSeqRef.current) return;
            cutHandleRef.current = null;
            publishPlaybackProgress(att.id, 1, endSec);
            setActivePlayback({ attestation: att, progress: 1, currentSec: endSec, playing: false });
            playbackHideTimer.current = window.setTimeout(() => {
              if (seq !== playSeqRef.current) return;
              publishPlaybackProgress(null, 0, 0);
              setActivePlayback((cur) => (cur?.attestation.id === att.id && !cur.playing ? null : cur));
            }, 2600);
          },
        });
        if (seq !== playSeqRef.current) {
          handle.stop();
          return;
        }
        cutHandleRef.current = handle;
        return;
      }
    } catch {
      // Fall through to HTML <audio> fallback only if browser cannot decode this codec via Web Audio
    }

    const playableSrc = await resolvePlayableAudio(audioRefObj);
    if (seq !== playSeqRef.current) return;

    if (!playableSrc) {
      notify(`Audio missing for "${att.recordingId}" — attach audio folder in Audio or Sync.`, 'error');
      return;
    }

    try {
      const el = sliceAudioRef.current;
      if (!el) return;
      const bufStart = Math.max(0, startSec - (exactCutPlayback ? 0 : DEFAULT_CUT_PAD_BEFORE_SEC));
      const bufEnd = endSec + (exactCutPlayback ? 0 : DEFAULT_CUT_PAD_AFTER_SEC);
      const span = Math.max(0.1, bufEnd - bufStart);

      if (el.src !== playableSrc) {
        el.src = playableSrc;
      }
      el.currentTime = bufStart;
      publishPlaybackProgress(att.id, 0, bufStart);
      setActivePlayback({ attestation: att, progress: 0, currentSec: bufStart, playing: true });

      await el.play();

      const tick = () => {
        if (seq !== playSeqRef.current || !sliceAudioRef.current || sliceAudioRef.current.paused) {
          return;
        }
        const t = sliceAudioRef.current.currentTime;
        const pct = Math.max(0, Math.min(1, (t - bufStart) / span));
        if (t >= bufEnd - 0.015 || sliceAudioRef.current.ended) {
          sliceAudioRef.current.pause();
          publishPlaybackProgress(att.id, 1, endSec);
          setActivePlayback({ attestation: att, progress: 1, currentSec: endSec, playing: false });
          sliceRafRef.current = null;
          playbackHideTimer.current = window.setTimeout(() => {
            if (seq !== playSeqRef.current) return;
            publishPlaybackProgress(null, 0, 0);
            setActivePlayback((cur) => (cur?.attestation.id === att.id && !cur.playing ? null : cur));
          }, 2600);
          return;
        }
        publishPlaybackProgress(att.id, pct, t);
        sliceRafRef.current = requestAnimationFrame(tick);
      };
      sliceRafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to play audio clip', 'error');
    }
  }, [transcripts, notify, exactCutPlayback]);

  const handlePlaySlice = useCallback(
    (req: PlaySliceRequest) => {
      const synthetic: Attestation = {
        id: req.id || `slice_${req.recordingId}_${req.startSec.toFixed(2)}_${req.endSec.toFixed(2)}`,
        target: {
          kind: 'word_head',
          entryId: req.entryId || '',
          surface: req.label,
        },
        recordingId: req.recordingId,
        segmentId: req.segmentId,
        audioFilename: req.audioFilename,
        audioUrl: req.audioUrl,
        driveFileId: req.driveFileId,
        startSec: req.startSec,
        endSec: req.endSec,
        speaker: req.speaker || 'Naghada speaker',
        contextLd: req.contextLd,
        contextHe: req.contextHe,
        contextEn: req.contextEn,
        verified: false,
        createdAt: new Date().toISOString(),
      };
      void handlePlayAttestation(synthetic);
    },
    [handlePlayAttestation],
  );

  const handleDeleteAttestation = useCallback(
    async (id: string) => {
      await api.deleteAttestation(id);
      setAttestations((prev) => prev.filter((a) => a.id !== id));
      void loadBootstrap(true);
      notify('Removed word audio link');
    },
    [loadBootstrap, notify],
  );

  const navTabs: Array<{ id: TabId; label: string; icon: typeof BookOpen; badge?: number }> = [
    { id: 'glossary', label: 'Glossary', icon: BookOpen },
    { id: 'grammar', label: 'Grammar', icon: Sliders },
    { id: 'transcripts', label: 'Audio', icon: Headphones },
    {
      id: 'chat',
      label: 'Chat',
      icon: MessageSquare,
      badge: whatsappMessages.length || undefined,
    },
    {
      id: 'staging',
      label: 'Staging',
      icon: Inbox,
      badge: meta?.stagingPendingCount || undefined,
    },
    { id: 'grandma', label: 'Grandma', icon: Mic },
    {
      id: 'sync',
      label: 'Sync',
      icon: HardDrive,
      badge: meta?.github.dirtyCount || undefined,
    },
  ];

  const isEmptyWorkspace =
    !loading &&
    words.length === 0 &&
    roots.length === 0 &&
    transcripts.length === 0 &&
    whatsappMessages.length === 0 &&
    staging.length === 0;

  return (
    <AudioCutProvider
      attestations={attestations}
      words={words}
      roots={roots}
      activePlayback={activePlayback}
      exactCutPlayback={exactCutPlayback}
      setExactCutPlayback={setExactCutPlayback}
      playAttestation={(att) => void handlePlayAttestation(att)}
      playSlice={handlePlaySlice}
      stopPlayback={handleStopAttestation}
      openWordClipAligner={(init) => setAlignerInitial(init)}
      deleteAttestation={handleDeleteAttestation}
    >
      <div className="h-screen flex flex-col overflow-hidden bg-[#F6F5F0] dark:bg-[#111315] text-[#171614] dark:text-[#ECEEEB]">
        <audio ref={sliceAudioRef} className="hidden" />

      {/* Compact 44px Header */}
      <header className="no-print h-11 px-3 border-b border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <span className="font-semibold text-sm tracking-tight text-[#0F5C6E] dark:text-[#38BDF8] whitespace-nowrap">
              Naghada LD
            </span>
            <span className="hidden xl:inline font-mono text-[10.5px] text-[#8A867C] tabular-nums">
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
                  onMouseEnter={() => prefetchTabChunk(t.id)}
                  onFocus={() => prefetchTabChunk(t.id)}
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
                      className={`font-mono text-[10px] px-1 rounded tabular-nums ${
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

        {/* Compact Tools */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setShowDiacritics((v) => !v)}
            title="Toggle diacritic bar"
            className={`h-7 px-2 rounded border text-xs inline-flex items-center gap-1 cursor-pointer ${
              showDiacritics
                ? 'border-[#0F5C6E] text-[#0F5C6E] dark:text-[#38BDF8] bg-[#0F5C6E]/8'
                : 'border-[#D8D4C8] dark:border-[#2C323B] text-[#6C6960]'
            }`}
          >
            <Keyboard className="w-3.5 h-3.5" />
            <span className="hidden lg:inline font-lang">əš</span>
          </button>

          <button
            type="button"
            onClick={() => setFontModalOpen(true)}
            title="Fonts & Script Typography (separate UI and Language fonts)"
            className={`h-7 px-2 rounded border text-xs inline-flex items-center gap-1 cursor-pointer ${
              fontModalOpen
                ? 'border-[#0F5C6E] text-[#0F5C6E] dark:text-[#38BDF8] bg-[#0F5C6E]/8'
                : 'border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[#171614] dark:text-[#ECEEEB]'
            }`}
          >
            <Type className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">Fonts</span>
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
            onClick={() => setExactCutPlayback(!exactCutPlayback)}
            title={
              exactCutPlayback
                ? 'Cut playback mode: Exact 0ms (no widening) — click for Padded (+45/+65ms)'
                : 'Cut playback mode: Padded (+45/+65ms cushion) — click for Exact 0ms'
            }
            className={`hidden sm:inline-flex h-7 px-2 rounded border font-mono text-[10.5px] items-center gap-1 cursor-pointer whitespace-nowrap ${
              exactCutPlayback
                ? 'border-amber-500/80 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-semibold'
                : 'border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[#57544C] dark:text-[#9CA3AF]'
            }`}
          >
            <Scissors className="w-3 h-3" />
            <span>{exactCutPlayback ? 'Exact 0ms' : 'Padded'}</span>
          </button>

          {aiEnabled && (
            <button
              type="button"
              onClick={() => setAiDrawerOpen(true)}
              title="Local AI Providers"
              className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-xs inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <Cpu className="w-3.5 h-3.5 text-[#0F5C6E] dark:text-[#38BDF8]" />
              <span className="hidden sm:inline">AI</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setTerminalOpen((v) => !v)}
            title="Toggle Live Studio Terminal (messages, AI logs, sync, edits)"
            className={`h-7 px-2 rounded border text-xs inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
              terminalOpen
                ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white'
                : 'border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[#171614] dark:text-[#ECEEEB]'
            }`}
          >
            <Terminal className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">Terminal</span>
            {terminalCount > 0 && (
              <span
                className={`font-mono text-[10px] px-1 rounded tabular-nums ${
                  terminalOpen
                    ? 'bg-white/20 text-white'
                    : 'bg-[#EFECE3] dark:bg-[#252A32] text-[#0F5C6E] dark:text-[#38BDF8]'
                }`}
              >
                {terminalCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            title="Switch theme"
            className="h-7 w-7 rounded border border-[#D8D4C8] dark:border-[#2C323B] inline-flex items-center justify-center cursor-pointer"
          >
            {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>

          <PWAInstallButton onInstalled={() => notify('Installed for offline use')} />

          {driveConnected && driveUser ? (
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => void handleRequestDriveSync()}
                title={
                  syncBusy
                    ? `Background sync: ${syncProgress || 'Running…'}`
                    : `Sync to Google Drive (${driveUser.email || 'connected'})`
                }
                className={`h-7 px-2 rounded text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap tabular-nums ${
                  syncBusy ? 'bg-[#0C4A59]' : 'bg-[#0F5C6E] hover:bg-[#0C4A59]'
                }`}
              >
                {syncBusy ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CloudUpload className="w-3.5 h-3.5" />
                )}
                <span className="hidden lg:inline">
                  {syncBusy
                    ? (() => {
                        const m = /(\d+\/\d+)/.exec(syncProgress);
                        return m ? `Syncing ${m[1]}` : 'Syncing…';
                      })()
                    : `Sync${meta?.github.dirtyCount ? ` (${meta.github.dirtyCount})` : ''}`}
                </span>
              </button>
              <button
                type="button"
                onClick={() => void handleDisconnectDrive()}
                title={`Sign out (${driveUser.email || driveUser.displayName})`}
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

      <DiacriticBar visible={showDiacritics} />
      <ActiveOperationsBar jobs={jobs} onNotify={notify} />

      {/* Minimal 1-Line Empty Workspace Strip */}
      {isEmptyWorkspace && tab !== 'sync' && (
        <div className="no-print px-3 py-1.5 bg-[#FAF9F5] dark:bg-[#16191D] border-b border-[#E4E1D8] dark:border-[#252A30] flex items-center justify-between gap-2 text-xs">
          <span className="text-[#57544C] dark:text-[#9CA3AF]">Empty local workspace.</span>
          <div className="flex items-center gap-1.5">
            {driveConnected ? (
              <button
                type="button"
                disabled={drivePullBusy}
                onClick={() => void handlePullFromDrive(true)}
                className="h-6 px-2 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <CloudDownload className="w-3 h-3" />
                {drivePullBusy ? 'Pulling…' : 'Pull Drive'}
              </button>
            ) : (
              <GoogleSignInButton
                compact
                loading={driveAuthBusy}
                label="Connect Drive"
                onClick={() => void handleConnectDrive()}
              />
            )}
            <button
              type="button"
              onClick={() => setTab('sync')}
              className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <Upload className="w-3 h-3" /> Import Folder / Files
            </button>
          </div>
        </div>
      )}

      {/* Main Workspace */}
      <main className="no-print flex-1 min-h-0 flex flex-col overflow-hidden">
        {loading ? (
          <div className="flex-1 flex items-center justify-center text-xs font-mono text-[#6C6960]">
            Opening workspace…
          </div>
        ) : tab === 'glossary' ? (
          <GlossaryView
            words={words}
            roots={roots}
            attestations={attestations}
            resolver={resolver}
            entryMetaMap={entryMetaMap}
            grammarSchema={grammarSchema}
            selectedEntry={selectedEntry}
            aiEnabled={aiEnabled}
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
            activePlayback={activePlayback}
            onPlayAttestation={(att) => void handlePlayAttestation(att)}
            onStopAttestation={handleStopAttestation}
            onOpenWordClipAligner={(init) => setAlignerInitial(init)}
            onDeleteAttestation={handleDeleteAttestation}
            onJumpToTranscript={(recordingId, segmentId, startSec) => {
              setTranscriptFocus({ recordingId, segmentId, startSec });
              setTab('transcripts');
            }}
            onOpenGrammarClass={(classId) => {
              setGrammarFocusClassId(classId);
              setTab('grammar');
            }}
            onNotify={notify}
          />
        ) : (
          <Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center text-xs font-mono text-[#6C6960]">
                Loading view…
              </div>
            }
          >
            {tab === 'grammar' ? (
              <GrammarStudioView
                grammarSchema={grammarSchema}
                roots={roots}
                initialClassId={grammarFocusClassId}
                onSchemaSaved={(next) => {
                  setGrammarSchema(next);
                  void loadBootstrap(true);
                }}
                onRootsUpdated={async () => {
                  await loadBootstrap(true);
                }}
                onToast={(msg) => notify(msg)}
              />
            ) : tab === 'transcripts' ? (
              <TranscriptsView
            transcripts={transcripts}
            speakers={speakers}
            igtList={igtList}
            resolver={resolver}
            aiEnabled={aiEnabled}
            focusTarget={transcriptFocus}
            jobs={jobs}
            onTranscriptSaved={(rec) => {
              setTranscripts((prev) => {
                const exists = prev.some((t) => t.id === rec.id);
                return exists ? prev.map((t) => (t.id === rec.id ? rec : t)) : [rec, ...prev];
              });
              void loadBootstrap(true);
            }}
            onTranscriptDeleted={(id) => {
              setTranscripts((prev) => prev.filter((t) => t.id !== id));
              void loadBootstrap(true);
            }}
            onIgtSaved={(saved) => {
              setIgtList((prev) => [...prev.filter((g) => g.id !== saved.id), saved]);
              void loadBootstrap(true);
            }}
            onIgtDeleted={(id) => {
              setIgtList((prev) => prev.filter((g) => g.id !== id));
              void loadBootstrap(true);
            }}
            onAttestationSaved={(att) => {
              setAttestations((prev) => [att, ...prev.filter((a) => a.id !== att.id)]);
              void loadBootstrap(true);
            }}
            onOpenWordClipAligner={(init) => setAlignerInitial(init)}
            onOpenEntry={(type, id) => {
              setSelectedEntry({ type, id });
              setTab('glossary');
            }}
            onRefreshBootstrap={() => void loadBootstrap(true)}
            onNotify={notify}
          />
        ) : tab === 'chat' ? (
          <ChatView
            messages={whatsappMessages}
            transcripts={transcripts}
            stagingPendingCount={meta?.stagingPendingCount ?? 0}
            jobs={jobs}
            aiEnabled={aiEnabled}
            onOpenRecording={(recordingId, segmentId) => {
              setTranscriptFocus({ recordingId, segmentId });
              setTab('transcripts');
            }}
            onOpenWordClipAligner={(init) => setAlignerInitial(init)}
            onOpenStaging={() => setTab('staging')}
            onRefreshBootstrap={() => void loadBootstrap(true)}
            onNotify={notify}
          />
        ) : tab === 'staging' ? (
          <StagingDetectorsView
            words={words}
            roots={roots}
            staging={staging}
            transcripts={transcripts}
            resolver={resolver}
            jobs={jobs}
            aiEnabled={aiEnabled}
            onOpenEntry={(type, id) => {
              setSelectedEntry({ type, id });
              setTab('glossary');
            }}
            onOpenRecording={(recordingId) => {
              setTranscriptFocus({ recordingId });
              setTab('transcripts');
            }}
            onOpenWordClipAligner={(init) => setAlignerInitial(init)}
            onOpenChat={() => setTab('chat')}
            onRefreshBootstrap={() => void loadBootstrap(true)}
            onNotify={notify}
          />
        ) : tab === 'grandma' ? (
          <AskGrandmaView
            speakers={speakers}
            coverage={coverage}
            resolver={resolver}
            aiEnabled={aiEnabled}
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
        ) : (
          <SyncExportView
            meta={meta}
            transcripts={transcripts}
            speakers={speakers}
            driveUser={driveUser}
            driveConnected={driveConnected}
            driveAuthBusy={driveAuthBusy}
            drivePullBusy={drivePullBusy}
            syncBusy={syncBusy}
            syncProgress={syncProgress}
            syncFiles={syncFiles}
            onClearSyncFiles={() => setSyncFiles([])}
            aiEnabled={aiEnabled}
            jobs={jobs}
            onOpenAiDrawer={() => setAiDrawerOpen(true)}
            includeWorkbenchSync={includeWorkbenchSync}
            onToggleIncludeWorkbench={setIncludeWorkbenchSync}
            onConnectDrive={() => void handleConnectDrive()}
            onDisconnectDrive={() => void handleDisconnectDrive()}
            onPullFromDrive={(incWb) => void handlePullFromDrive(incWb)}
            onRequestDriveSync={() => void handleRequestDriveSync()}
            onCancelDriveSync={() => driveSyncCancelRef.current?.()}
            onCancelDrivePull={() => drivePullCancelRef.current?.()}
            onRefreshBootstrap={() => void loadBootstrap(true)}
            onNotify={notify}
          />
            )}
          </Suspense>
        )}
      </main>

      {/* Collapsible Live Studio Terminal Dock */}
      {terminalOpen && (
        <Suspense fallback={null}>
          <TerminalDrawer
            open={terminalOpen}
            onClose={() => setTerminalOpen(false)}
            aiEnabled={aiEnabled}
            jobs={jobs}
          />
        </Suspense>
      )}

      {/* Phone Bottom Navigation Bar */}
      <nav className="no-print md:hidden h-12 border-t border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] grid grid-cols-6 shrink-0">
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
              <span>{t.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Mandatory Google Drive Write Confirmation Modal */}
      {syncModalOpen && (
        <Suspense fallback={null}>
          <DriveConfirmModal
            open={syncModalOpen}
            user={driveUser}
            plan={syncPlan}
            snapshot={syncSnapshot}
            includeWorkbench={includeWorkbenchSync}
            onToggleWorkbench={setIncludeWorkbenchSync}
            busy={syncBusy}
            progressText={syncProgress}
            onConfirm={handleConfirmDriveSync}
            onCancel={() => setSyncModalOpen(false)}
            onNotify={notify}
          />
        </Suspense>
      )}

      {/* Local-Only AI Providers & Logs Slide-Over Drawer */}
      {aiEnabled && aiSettings && aiDrawerOpen && (
        <Suspense fallback={null}>
          <AIProvidersDrawer
            open={aiDrawerOpen}
            onClose={() => setAiDrawerOpen(false)}
            providers={aiProviders}
            settings={aiSettings}
            jobs={jobs}
            onUpdated={(d) => {
              setAiProviders(d.providers);
              setAiSettings(d.settings);
            }}
            onNotify={notify}
          />
        </Suspense>
      )}

      {(printMounted || tab === 'sync') && (
        <PrintDictionary words={words} roots={roots} entryMeta={entryMeta} resolver={resolver} />
      )}
      <OfflineIndicator />

      {/* Interactive AI Word-Utterance Boundary & Linker Modal */}
      {alignerInitial && (
        <Suspense fallback={null}>
          <WordClipAlignerModal
            open={Boolean(alignerInitial)}
            onClose={() => setAlignerInitial(null)}
            words={words}
            roots={roots}
            transcripts={transcripts}
            attestations={attestations}
            aiEnabled={aiEnabled}
            initial={alignerInitial}
            onSaved={(att) => {
              setAttestations((prev) => [att, ...prev.filter((a) => a.id !== att.id)]);
              void loadBootstrap(true);
            }}
            onNotify={notify}
          />
        </Suspense>
      )}

      {fontModalOpen && (
        <Suspense fallback={null}>
          <FontSettingsModal
            open={fontModalOpen}
            prefs={fontPrefs}
            onChange={setFontPrefs}
            onClose={() => setFontModalOpen(false)}
          />
        </Suspense>
      )}

      {/* Live Animated Spoken-Word Playback Pill */}
      {activePlayback && (
        <div
          className={`no-print fixed bottom-14 md:bottom-4 left-4 z-40 w-[330px] max-w-[calc(100vw-2rem)] rounded-lg border bg-white/95 dark:bg-[#161A20]/95 backdrop-blur-md shadow-xl overflow-hidden transition-colors ${
            activePlayback.playing
              ? 'border-[#0F5C6E] dark:border-[#38BDF8]'
              : 'border-[#D8D4C8] dark:border-[#2C323B]'
          }`}
        >
          {/* Sweeping live utterance progress bar */}
          <div className="h-1 w-full bg-[#ECEAE2] dark:bg-[#232830]">
            <CutProgressFill
              attestationId={activePlayback.attestation.id}
              className="h-full bg-[#0F5C6E] dark:bg-[#38BDF8]"
            />
          </div>
          <div className="relative px-3 py-2 flex items-center justify-between gap-2">
            {/* Subtle sweeping karaoke highlight fill */}
            <CutProgressFill
              attestationId={activePlayback.attestation.id}
              className="pointer-events-none absolute inset-y-0 left-0 bg-[#0F5C6E]/8 dark:bg-[#38BDF8]/10"
            />
            <div className="relative flex items-center gap-2.5 min-w-0">
              <div className="flex items-end gap-[2px] h-4 w-4 shrink-0">
                <span
                  className={`w-[2.5px] rounded-full bg-[#0F5C6E] dark:bg-[#38BDF8] ${
                    activePlayback.playing ? 'h-full animate-eq-bar-1' : 'h-1.5 opacity-45'
                  }`}
                />
                <span
                  className={`w-[2.5px] rounded-full bg-[#0F5C6E] dark:bg-[#38BDF8] ${
                    activePlayback.playing ? 'h-full animate-eq-bar-2' : 'h-3 opacity-45'
                  }`}
                />
                <span
                  className={`w-[2.5px] rounded-full bg-[#0F5C6E] dark:bg-[#38BDF8] ${
                    activePlayback.playing ? 'h-full animate-eq-bar-3' : 'h-2 opacity-45'
                  }`}
                />
                <span
                  className={`w-[2.5px] rounded-full bg-[#0F5C6E] dark:bg-[#38BDF8] ${
                    activePlayback.playing ? 'h-full animate-eq-bar-4' : 'h-2.5 opacity-45'
                  }`}
                />
              </div>
              <div className="min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    const id = activePlayback.attestation.target.entryId;
                    if (id) {
                      setSelectedEntry({ type: id.startsWith('r') ? 'root' : 'word', id });
                      setTab('glossary');
                    }
                  }}
                  className="font-lang text-sm font-bold text-[#171614] dark:text-white hover:text-[#0F5C6E] dark:hover:text-[#38BDF8] truncate block cursor-pointer"
                  title="Open linked entry in Glossary"
                >
                  {activePlayback.attestation.target.surface}
                </button>
                <div className="font-mono text-[10px] text-[#6C6960] dark:text-[#8E959E] truncate">
                  {activePlayback.attestation.speaker} · {activePlayback.attestation.startSec.toFixed(2)}s–
                  {activePlayback.attestation.endSec.toFixed(2)}s
                </div>
              </div>
            </div>

            <div className="relative flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setExactCutPlayback(!exactCutPlayback)}
                title={
                  exactCutPlayback
                    ? 'Exact 0ms cut (no widening) — click for Padded'
                    : 'Padded cut (+45/+65ms) — click for Exact 0ms'
                }
                className={`h-7 px-1.5 rounded border font-mono text-[10px] cursor-pointer whitespace-nowrap ${
                  exactCutPlayback
                    ? 'border-amber-500/80 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-semibold'
                    : 'border-[#D8D4C8] dark:border-[#2C323B] text-[#6C6960] dark:text-[#8E959E] hover:border-[#0F5C6E]'
                }`}
              >
                {exactCutPlayback ? 'Exact' : 'Pad'}
              </button>
              {activePlayback.playing ? (
                <button
                  type="button"
                  onClick={handleStopAttestation}
                  title="Stop"
                  className="h-7 w-7 rounded border border-[#D8D4C8] dark:border-[#2C323B] inline-flex items-center justify-center text-[#171614] dark:text-white cursor-pointer"
                >
                  <Pause className="w-3.5 h-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handlePlayAttestation(activePlayback.attestation)}
                  title="Replay word cut"
                  className="h-7 w-7 rounded bg-[#0F5C6E] text-white inline-flex items-center justify-center cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setAlignerInitial({ attestation: activePlayback.attestation })}
                title="Adjust word start/end boundaries (AI / Waveform)"
                className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                <Scissors className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={handleStopAttestation}
                title="Close"
                className="h-7 w-6 rounded text-[#6C6960] hover:text-[#171614] dark:hover:text-white inline-flex items-center justify-center cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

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
    </AudioCutProvider>
  );
}
