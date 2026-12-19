import type {
  AILogEntry,
  AIProviderId,
  AIProviderStatus,
  AISettings,
  Attestation,
  BatchJobStatus,
  CoverageReport,
  DetectorReport,
  ElicitationItem,
  EntryAcademicMeta,
  GrammarSchema,
  IgtGloss,
  IgtToken,
  PrivacyStatus,
  RootEntry,
  SpeakerProfile,
  StagingCandidate,
  StudioMeta,
  SurfaceMatch,
  TerminalMessage,
  TimestampedSegmentResult,
  TranscriptRecording,
  VerifiedCalibrationBundle,
  WhatsAppMessage,
  WordBoundaryMatch,
  WordEntry,
} from '../../shared/types';
import { foldForSearch } from '../../server/yaml';
import { getSegmentAudioRef, localStore, parseWhatsAppMessageMeta } from './localStore';
import { emitTerminalLog } from './terminalLog';
import { collectVerifiedCalibration, formatVerifiedCalibrationForPrompt } from './verifiedCalibration';
import {
  alignWordTimingsToAudioBuffer,
  decodeAudioBlobCached,
  encodeAudioSliceToWav,
  encodeSliceUnderLimit,
  encodeWholeBufferUnderLimit,
  MAX_AI_AUDIO_BYTES,
  refineWordCutToAudioBuffer,
  wavFilenameFor,
} from './audioSlice';

import {
  isAbortError,
  startTrackedOperation,
  throwIfAborted,
  type TrackedOpCategory,
} from './requestTracker';

const SILENT_POLL_URLS = new Set([
  '/api/ai/logs',
  '/api/terminal/logs',
  '/api/privacy/bundle-check',
  '/api/ai/providers',
]);

function inferRequestLabel(url: string): string {
  if (url.includes('/api/ai/gloss-token')) return 'AI Gloss Token';
  if (url.includes('/api/ai/gloss-igt')) return 'AI Interlinear Gloss';
  if (url.includes('/api/ai/autofill-entry')) return 'AI Autofill Entry';
  if (url.includes('/api/ai/transcribe')) return 'AI Transcribe Audio';
  if (url.includes('/api/ai/locate-word')) return 'AI Locate Word';
  if (url.includes('/api/ai/timestamp-transcript')) return 'AI Timestamp Transcript';
  if (url.includes('/api/ai/translate-segment')) return 'AI Translate Segment';
  if (url.includes('/api/ai/enrich-candidate')) return 'AI Enrich Candidate';
  if (url.includes('/api/ai/analyze-chat-chunk')) return 'AI Analyze Chat';
  if (url.includes('/api/ai/models/')) return 'Fetch AI Models';
  if (url.includes('/api/ai/settings')) return 'Save AI Settings';
  return `Request ${url.split('?')[0]}`;
}

async function jsonFetch<T>(
  url: string,
  init?: RequestInit,
  trackOpts?: { label?: string; category?: TrackedOpCategory; track?: boolean },
): Promise<T> {
  const isFormData = init?.body instanceof FormData;
  const headers: Record<string, string> = {};
  if (!isFormData && init?.body) {
    headers['Content-Type'] = 'application/json';
  }

  const basePath = url.split('?')[0];
  const shouldAutoTrack =
    !init?.signal &&
    trackOpts?.track !== false &&
    !SILENT_POLL_URLS.has(basePath);

  const tracked = shouldAutoTrack
    ? startTrackedOperation(
        trackOpts?.label || inferRequestLabel(url),
        trackOpts?.category || (basePath.startsWith('/api/ai/') ? 'ai' : 'network'),
      )
    : null;

  try {
    const res = await fetch(url, {
      ...init,
      signal: init?.signal || tracked?.signal,
      headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
    });
    const text = await res.text();
    let data: unknown = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      if (res.status === 413) {
        throw new Error('Audio upload exceeded server size limit (HTTP 413). Try slicing or a smaller clip.');
      }
      const stripped = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      throw new Error(`HTTP ${res.status}: ${stripped.slice(0, 160)}`);
    }
    if (!res.ok) {
      const errMsg = (data as { error?: string })?.error || `HTTP ${res.status}`;
      throw new Error(errMsg);
    }
    return data as T;
  } finally {
    tracked?.finish();
  }
}

// Build a compact Naghada few-shot grounding snippet from the user's own browser IndexedDB
// so stateless AI routes stay anchored to Naghada dialect without storing user data on the server.
function buildFewShotContext(): string {
  const st = localStore.getState();
  const wordLines = st.words
    .slice(0, 10)
    .map(
      (w) =>
        `${w.word} (${w.pos || ''}${w.gender ? ', ' + w.gender : ''}) = EN: ${w.meanings?.[0]?.meaning_en || ''} | HE: ${w.meanings?.[0]?.meaning_he || ''}`,
    )
    .join('\n');
  const rootLines = st.roots
    .slice(0, 5)
    .map(
      (r) =>
        `${r.root} (${r.stems?.[0]?.stem || 'I'}: realis ${r.stems?.[0]?.bases?.realis || ''}, past ${r.stems?.[0]?.bases?.past || ''}) = ${r.stems?.[0]?.meanings?.[0]?.meaning_en || ''}`,
    )
    .join('\n');
  return [wordLines, rootLines].filter(Boolean).join('\n');
}

// ---- Client-side Pausable / Cancellable Batch Job Runner (stateless server, local IndexedDB persistence) ----
const clientJobs = new Map<string, BatchJobStatus>();
const jobControl = new Map<string, { paused: boolean; cancelled: boolean; controller: AbortController }>();
const jobListeners = new Set<(jobs: BatchJobStatus[]) => void>();

const lastJobLogSig = new Map<string, string>();

function emitJobs() {
  const list = [...clientJobs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 20);
  for (const job of list) {
    const sig = `${job.status}|${job.completed}|${job.failed}|${job.currentLabel || ''}|${job.error || ''}`;
    if (lastJobLogSig.get(job.id) !== sig) {
      lastJobLogSig.set(job.id, sig);
      emitTerminalLog(
        `${job.kind} [${job.status}] ${job.completed}/${job.total}${job.failed ? ` (${job.failed} err)` : ''}${
          job.currentLabel ? ` · ${job.currentLabel}` : ''
        }`,
        {
          category: 'job',
          level: job.error ? 'error' : job.status === 'completed' ? 'ok' : job.status === 'cancelled' ? 'warn' : 'info',
          source: 'batch-job',
          detail: job.error,
        },
      );
    }
  }
  jobListeners.forEach((fn) => fn(list));
}

export function subscribeClientJobs(fn: (jobs: BatchJobStatus[]) => void): () => void {
  jobListeners.add(fn);
  return () => jobListeners.delete(fn);
}

async function waitWhilePaused(jobId: string): Promise<boolean> {
  while (true) {
    const ctrl = jobControl.get(jobId);
    if (!ctrl || ctrl.cancelled) return false;
    if (!ctrl.paused) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
}

export async function resolvePlayableAudio(ref: {
  audioUrl?: string;
  filename?: string;
  driveFileId?: string;
}): Promise<string | null> {
  return localStore.resolvePlayableAudioUrl(ref);
}

export function clearAudioCache(): void {
  localStore.clearAudioObjectUrls();
}

export interface BootstrapPayload {
  meta: StudioMeta;
  words: WordEntry[];
  roots: RootEntry[];
  transcripts: TranscriptRecording[];
  attestations: Attestation[];
  staging: StagingCandidate[];
  whatsappMessages: WhatsAppMessage[];
  speakers: SpeakerProfile[];
  igt: IgtGloss[];
  entryMeta: EntryAcademicMeta[];
  coverage: CoverageReport;
  aiEnabled: boolean;
  ai: { providers: AIProviderStatus[]; settings: AISettings };
  jobs: BatchJobStatus[];
}

let cachedAiSnapshot: {
  aiEnabled: boolean;
  ai: { providers: AIProviderStatus[]; settings: AISettings };
} | null = null;

export const api = {
  // ---- Privacy Shield (combines stateless server bundle check + client IndexedDB + Google Drive status) ----
  privacyStatus: async (): Promise<PrivacyStatus> => {
    await localStore.ensureLoaded();
    const [serverCheck, audioStats] = await Promise.all([
      jsonFetch<{
        publicBundleClean: boolean;
        unexpectedPublicFiles: string[];
        serverStateless: boolean;
      }>('/api/privacy/bundle-check'),
      localStore.getAudioStats(),
    ]);
    const st = localStore.getState();
    return {
      publicBundleClean: serverCheck.publicBundleClean,
      unexpectedPublicFiles: serverCheck.unexpectedPublicFiles,
      serverStateless: serverCheck.serverStateless,
      localCache: {
        wordCount: st.words.length,
        rootCount: st.roots.length,
        transcriptCount: st.transcripts.length,
        attestationCount: st.attestations.length,
        speakerCount: st.speakers.length,
        igtCount: st.igt.length,
        stagingCount: st.staging.length,
        whatsappMessageCount: st.whatsappMessages.length,
        audioFileCount: audioStats.count,
        audioBytes: audioStats.bytes,
      },
    };
  },

  wipeLocalCache: async () => localStore.wipeLocalCache(),

  importDataPack: async (payload: {
    wordsYaml?: string;
    rootsYaml?: string;
    transcriptsJson?: string;
    dismissedJson?: string;
    dismissedFiles?: Array<{ name: string; text: string }>;
    attestationsJson?: string;
    speakersJson?: string;
    igtJson?: string;
    entryMetaJson?: string;
    archiveJson?: string;
    stagingJson?: string;
    stagedYaml?: string;
    stagingFiles?: Array<{ name: string; text: string }>;
    whatsappChatJson?: string;
    whatsappText?: string;
    audioFiles?: File[];
    onProgress?: (done: number, total: number) => void;
  }) => localStore.importDataPack(payload),

  // ---- Bootstrap / Meta / Undo ----
  bootstrap: async (opts?: { refreshAi?: boolean }): Promise<BootstrapPayload> => {
    await localStore.ensureLoaded();
    const st = localStore.getState();
    const defaultSettings: AISettings = {
      providerOrder: ['gemini', 'groq', 'zai', 'siliconflow', 'modelscope', 'kilo'],
      audioProvider: 'gemini',
      audioModel: 'gemini-3.5-transcribe',
      providers: {
        gemini: { enabled: true, model: 'gemini-4-hydrogen' },
        groq: { enabled: true, model: 'llama-3.3-70b-versatile' },
        zai: { enabled: true, model: 'glm-4.7-flash' },
        siliconflow: { enabled: false, model: 'Qwen/Qwen3-8B' },
        modelscope: { enabled: false, model: 'Qwen/Qwen3.5-35B-A3B' },
        kilo: { enabled: false, model: 'kilo-auto/free' },
      },
    };
    let aiEnabled = cachedAiSnapshot?.aiEnabled ?? false;
    let ai: { providers: AIProviderStatus[]; settings: AISettings } = cachedAiSnapshot?.ai ?? {
      providers: [],
      settings: defaultSettings,
    };
    if (!cachedAiSnapshot || opts?.refreshAi) {
      try {
        const res = await jsonFetch<{ aiEnabled?: boolean; providers?: AIProviderStatus[]; settings?: AISettings | null }>(
          '/api/ai/providers',
        );
        aiEnabled = res.aiEnabled !== false && Array.isArray(res.providers) && res.providers.length > 0;
        ai = {
          providers: res.providers || [],
          settings: res.settings || defaultSettings,
        };
        cachedAiSnapshot = { aiEnabled, ai };
      } catch {
        if (!cachedAiSnapshot) aiEnabled = false;
      }
    }

    return {
      meta: localStore.getMeta(),
      words: st.words,
      roots: st.roots,
      transcripts: st.transcripts,
      attestations: st.attestations,
      staging: st.staging,
      whatsappMessages: st.whatsappMessages,
      speakers: st.speakers,
      igt: st.igt,
      entryMeta: st.entryMeta,
      coverage: localStore.computeCoverage(),
      aiEnabled,
      ai,
      jobs: [...clientJobs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 20),
    };
  },

  meta: async () => {
    await localStore.ensureLoaded();
    return localStore.getMeta();
  },
  undo: () => localStore.undo(),
  redo: () => localStore.redo(),

  // ---- Words & Roots (Per-User Local IndexedDB) ----
  saveWord: (word: WordEntry) => localStore.saveWord(word),
  deleteWord: (id: string) => localStore.deleteWord(id),
  saveRoot: (root: RootEntry) => localStore.saveRoot(root),
  deleteRoot: (id: string) => localStore.deleteRoot(id),
  mergeEntries: (entryType: 'word' | 'root', keepId: string, dropId: string) =>
    localStore.mergeEntries(entryType, keepId, dropId),

  lookupToken: async (q: string) => {
    await localStore.ensureLoaded();
    return { token: q, matches: localStore.lookupSurface(q) };
  },

  // ---- Speakers, IGT, Academic Entry Meta, Coverage ----
  speakers: async () => {
    await localStore.ensureLoaded();
    return localStore.getState().speakers;
  },
  saveSpeaker: (profile: Partial<SpeakerProfile> & { name: string }) => localStore.saveSpeaker(profile),
  deleteSpeaker: (id: string) => localStore.deleteSpeaker(id),
  cleanSpeakers: () => localStore.cleanAndDedupeSpeakers(),

  igtList: async (recordingId?: string) => {
    await localStore.ensureLoaded();
    const list = localStore.getState().igt;
    return recordingId ? list.filter((g) => g.recordingId === recordingId) : list;
  },
  saveIgt: (
    recordingId: string,
    segmentId: string,
    body: {
      tokens: IgtToken[];
      freeEn: string;
      freeHe: string;
      verified: boolean;
      provider?: string;
    },
  ) => localStore.saveIgt(recordingId, segmentId, body),
  deleteIgt: (id: string) => localStore.deleteIgt(id),

  saveEntryMeta: (entryId: string, body: Omit<EntryAcademicMeta, 'entryId' | 'updatedAt'>) =>
    localStore.saveEntryMeta(entryId, body),

  coverage: async () => {
    await localStore.ensureLoaded();
    return localStore.computeCoverage();
  },

  // ---- Attestations & Private Local Audio (IndexedDB Blob + Drive Sync) ----
  saveAttestation: (att: Omit<Attestation, 'id' | 'createdAt'> & { id?: string; createdAt?: string }) =>
    localStore.saveAttestation(att),
  deleteAttestation: (id: string) => localStore.deleteAttestation(id),

  previewAutoAttest: async (recordingId?: string) => {
    await localStore.ensureLoaded();
    return { proposals: localStore.previewAutoAttestations(recordingId) };
  },

  applyAutoAttest: async (items: Array<Omit<Attestation, 'id' | 'createdAt'>>) => {
    const saved: Attestation[] = [];
    for (const item of items) {
      const res = await localStore.saveAttestation(item);
      saved.push(res.attestation);
    }
    return { count: saved.length, attestations: saved, meta: localStore.getMeta() };
  },

  uploadAudio: (file: File | Blob, filename: string) => localStore.saveAudioBlob(file, filename),
  importAudioFiles: (
    files: File[],
    options?: {
      createUnmatched?: boolean;
      source?: string;
      speaker?: string;
      onProgress?: (done: number, total: number) => void;
    },
  ) => localStore.importAudioFiles(files, options),
  linkAudioFileToRecording: (recordingId: string, file: File) =>
    localStore.linkAudioFileToRecording(recordingId, file),
  linkAudioFileToSegment: (recordingId: string, segmentId: string, file: File) =>
    localStore.linkAudioFileToSegment(recordingId, segmentId, file),
  groupSingleWhatsAppRecordingsByMonth: () => localStore.groupSingleWhatsAppRecordingsByMonth(),
  getAudioFilenameSet: () => localStore.getAudioFilenameSet(),
  getAudioBlobByRef: (ref: { audioUrl?: string; filename?: string; driveFileId?: string }) =>
    localStore.getAudioBlobByRef(ref),

  saveTranscript: (rec: TranscriptRecording) => localStore.saveTranscript(rec),
  createTranscript: (rec: TranscriptRecording) => localStore.saveTranscript(rec),
  renameTranscript: (id: string, patch: { title?: string; speaker?: string; notes?: string; month?: string }) =>
    localStore.renameTranscript(id, patch),
  deleteTranscript: (id: string) => localStore.deleteTranscript(id),

  // ---- Private Cross-Device Workbench (Staging, Dismissed & WhatsApp Chat) ----
  saveStaging: (item: Partial<StagingCandidate> & { word?: string }) => localStore.saveStaging(item),
  deleteStaging: (id: string) => localStore.deleteStaging(id),
  clearStaging: () => localStore.clearStaging(),
  importStagingFile: (rawText: string, filename: string) => localStore.importStagingFile(rawText, filename),
  exportStagingYaml: () => localStore.exportStagingYaml(),
  importDismissedFile: (rawText: string, filename: string) => localStore.importDismissedFile(rawText, filename),
  updateWhatsAppMessage: (
    id: string,
    patch: Partial<Pick<WhatsAppMessage, 'sender' | 'text' | 'date' | 'time' | 'analyzed'>>,
  ) => localStore.updateWhatsAppMessage(id, patch),
  deleteWhatsAppMessage: (id: string) => localStore.deleteWhatsAppMessage(id),
  clearWhatsAppChat: () => localStore.clearWhatsAppChat(),
  deleteWhatsAppMonth: (month: string, options?: { deleteMessages?: boolean; deleteRecordings?: boolean }) =>
    localStore.deleteWhatsAppMonth(month, options),
  resetWhatsAppAnalysis: (month?: string) => localStore.resetWhatsAppAnalysis(month),
  relinkWhatsAppAudio: () => localStore.relinkWhatsAppAudio(),
  linkAudioToWhatsAppMessage: (msgId: string, audioFilename: string, recordingId?: string, segmentId?: string) =>
    localStore.linkAudioToWhatsAppMessage(msgId, audioFilename, recordingId, segmentId),
  extractWhatsApp: (payload: {
    text?: string;
    messages?: WhatsAppMessage[];
    minYear?: number;
    month?: string;
    includeHebrewOnly?: boolean;
    saveToStaging?: boolean;
  }) => localStore.extractWhatsApp(payload),
  runOfflineChatScan: async (options?: { month?: string }) => {
    await localStore.ensureLoaded();
    const st = localStore.getState();
    const res = await localStore.extractWhatsApp({
      messages: st.whatsappMessages,
      month: options?.month,
      minYear: 2000,
      saveToStaging: true,
    });
    return res;
  },
  importWhatsAppFolder: (payload: {
    text?: string;
    audioFiles?: File[];
    minYear?: number;
    includeHebrewOnly?: boolean;
    saveToStaging?: boolean;
    importVoiceNotes?: boolean;
    onProgress?: (done: number, total: number) => void;
  }) => localStore.importWhatsAppFolder(payload),

  detectors: () => localStore.runDetectors(),
  dismissedList: async () => {
    await localStore.ensureLoaded();
    return localStore.getState().dismissed;
  },
  dismissFlag: (key: string, category: string) => localStore.dismissFlag(key, category),
  restoreDismissed: (key: string) => localStore.restoreDismissed(key),

  elicitation: async () => {
    await localStore.ensureLoaded();
    return { items: localStore.buildElicitationQueue() };
  },

  // ---- Stateless Multi-Provider AI Routes (Server Proxy) ----
  aiProviders: async () => {
    const res = await jsonFetch<{ aiEnabled?: boolean; providers: AIProviderStatus[]; settings: AISettings }>('/api/ai/providers');
    cachedAiSnapshot = {
      aiEnabled: res.aiEnabled !== false && Array.isArray(res.providers) && res.providers.length > 0,
      ai: { providers: res.providers || [], settings: res.settings },
    };
    return res;
  },
  aiLogs: () => jsonFetch<{ logs: AILogEntry[] }>('/api/ai/logs'),
  clearAiLogs: () => jsonFetch<{ ok: boolean; logs: AILogEntry[] }>('/api/ai/logs', { method: 'DELETE' }),
  getTerminalLogs: () => jsonFetch<{ logs: TerminalMessage[]; aiLogs: AILogEntry[] }>('/api/terminal/logs'),
  clearTerminalLogs: () => jsonFetch<{ ok: boolean }>('/api/terminal/logs', { method: 'DELETE' }),
  saveAISettings: async (settings: AISettings) => {
    const res = await jsonFetch<{ providers: AIProviderStatus[]; settings: AISettings }>('/api/ai/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
    cachedAiSnapshot = {
      aiEnabled: Array.isArray(res.providers) && res.providers.length > 0,
      ai: { providers: res.providers || [], settings: res.settings },
    };
    return res;
  },
  aiModels: (provider: AIProviderId, refresh = false) =>
    jsonFetch<{ provider: AIProviderId; models: string[] }>(
      `/api/ai/models/${provider}${refresh ? '?refresh=1' : ''}`,
    ),
  aiGlossToken: (payload: {
    token: string;
    contextLd?: string;
    contextHe?: string;
    contextEn?: string;
    preferredProvider?: AIProviderId;
  }) =>
    jsonFetch<{
      data: {
        lemma: string;
        pos: string;
        gender?: string;
        meaning_en: string;
        meaning_he: string;
        rootGuess?: string;
        patternGuess?: string;
        morphologyNote: string;
      };
      provider: AIProviderId;
      model: string;
    }>('/api/ai/gloss-token', {
      method: 'POST',
      body: JSON.stringify({ ...payload, fewShotContext: buildFewShotContext() }),
    }),

  aiGlossIgt: async (payload: { ld: string; en?: string; he?: string; preferredProvider?: AIProviderId }) => {
    await localStore.ensureLoaded();
    const rawTokens = (payload.ld || '')
      .trim()
      .split(/\s+/)
      .flatMap((w) =>
        w
          .replace(/^[.,;:!?()"'«»״׳[\]{}]+|[.,;:!?()"'«»״׳[\]{}]+$/g, '')
          .split('-')
          .filter(Boolean),
      );
    const knownHints = rawTokens.map((tok) => ({
      token: tok,
      matches: localStore
        .lookupSurface(tok)
        .slice(0, 2)
        .map((h) => ({
          entryId: h.entryId,
          headword: h.headword,
          glossEn: h.glossEn,
          slot: h.slot.formKey || h.slot.baseKey || h.slot.kind,
        })),
    }));
    return jsonFetch<{
      data: { tokens: IgtToken[]; freeEn: string; freeHe: string };
      provider: AIProviderId;
      model: string;
    }>('/api/ai/gloss-igt', {
      method: 'POST',
      body: JSON.stringify({ ...payload, knownHints, fewShotContext: buildFewShotContext() }),
    });
  },

  aiAutofill: (entryType: 'word' | 'root', draft: Record<string, unknown>, preferredProvider?: AIProviderId) =>
    jsonFetch<{ data: Record<string, string>; provider: AIProviderId; model: string }>('/api/ai/autofill-entry', {
      method: 'POST',
      body: JSON.stringify({ entryType, draft, preferredProvider, fewShotContext: buildFewShotContext() }),
    }),

  aiTranscribe: async (payload: {
    file?: File | Blob;
    filename?: string;
    referenceText?: string;
    provider?: 'gemini' | 'groq';
    model?: string;
    recordingId?: string;
    speaker?: string;
    useVerifiedLearning?: boolean;
    signal?: AbortSignal;
  }) => {
    let uploadBlob = payload.file;
    let uploadName = payload.filename || 'clip.mp3';
    const op = payload.signal
      ? null
      : startTrackedOperation(`AI Transcribe · ${uploadName}`, 'ai');
    const signal = payload.signal || op?.signal;
    const useVerified = payload.useVerifiedLearning !== false;
    const verifiedCal = useVerified
      ? collectVerifiedCalibration(localStore.getState().transcripts, {
          recordingId: payload.recordingId,
          speaker: payload.speaker,
          targetText: payload.referenceText,
        })
      : null;
    const verifiedPrompt = verifiedCal ? formatVerifiedCalibrationForPrompt(verifiedCal) : '';

    try {
      throwIfAborted(signal);
      if (uploadBlob && uploadBlob.size > MAX_AI_AUDIO_BYTES) {
        emitTerminalLog(
          `Compressing ${(uploadBlob.size / 1024 / 1024).toFixed(1)} MB audio for AI transcription…`,
          { category: 'audio', level: 'info', source: 'ai-transcribe' },
        );
        try {
          const buf = await decodeAudioBlobCached(uploadBlob, uploadName);
          throwIfAborted(signal);
          const compact = encodeWholeBufferUnderLimit(buf, MAX_AI_AUDIO_BYTES);
          if (compact) {
            uploadBlob = compact.blob;
            uploadName = wavFilenameFor(uploadName, 'speech');
          } else {
            // Very long recording: chunk into 3.5-minute 16kHz speech slices and merge!
            const chunkSec = 210;
            const totalChunks = Math.ceil(buf.duration / chunkSec);
            const allWords: Array<{ word: string; start: number; end: number }> = [];
            const ldParts: string[] = [];
            const enParts: string[] = [];
            const heParts: string[] = [];
            let lastProvider: string = payload.provider || 'gemini';
            let lastModel = payload.model || '';
            for (let ci = 0; ci < totalChunks; ci++) {
              throwIfAborted(signal);
              const start = ci * chunkSec;
              const end = Math.min(buf.duration, start + chunkSec);
              op?.update(`AI Transcribe ${ci + 1}/${totalChunks} · ${uploadName}`);
              emitTerminalLog(`Transcribing chunk ${ci + 1}/${totalChunks} (${start.toFixed(0)}s–${end.toFixed(0)}s)…`, {
                category: 'ai',
                level: 'info',
                source: 'ai-transcribe',
              });
              const slice = encodeAudioSliceToWav(buf, start, end, 16000, 16);
              const fd = new FormData();
              fd.append('audio', slice.blob, wavFilenameFor(uploadName, `part${ci + 1}`));
              if (payload.referenceText) fd.append('referenceText', payload.referenceText);
              if (payload.provider) fd.append('provider', payload.provider);
              if (payload.model) fd.append('model', payload.model);
              fd.append('fewShotContext', buildFewShotContext());
              if (verifiedPrompt) fd.append('verifiedCalibrationContext', verifiedPrompt);
              const part = await jsonFetch<{
                provider: string;
                model: string;
                ld: string;
                en?: string;
                he?: string;
                words: Array<{ word: string; start: number; end: number }>;
              }>('/api/ai/transcribe', { method: 'POST', body: fd, signal });
              lastProvider = part.provider;
              lastModel = part.model;
              if (part.ld) ldParts.push(part.ld.trim());
              if (part.en) enParts.push(part.en.trim());
              if (part.he) heParts.push(part.he.trim());
              for (const w of part.words || []) {
                allWords.push({
                  word: w.word,
                  start: Number((w.start + slice.offsetSec).toFixed(2)),
                  end: Number((w.end + slice.offsetSec).toFixed(2)),
                });
              }
            }
            return {
              provider: lastProvider,
              model: lastModel,
              ld: ldParts.join(' '),
              en: enParts.join(' ') || undefined,
              he: heParts.join(' ') || undefined,
              words: allWords,
            };
          }
        } catch (err) {
          if (isAbortError(err)) throw err;
          throw new Error(
            `Audio is ${(uploadBlob.size / 1024 / 1024).toFixed(1)} MB and could not be downsampled in-browser (${
              err instanceof Error ? err.message : 'unsupported codec'
            }). Convert to MP3/Opus or under 8 MB.`,
          );
        }
      }

      throwIfAborted(signal);
      const fd = new FormData();
      if (uploadBlob) fd.append('audio', uploadBlob, uploadName);
      if (payload.referenceText) fd.append('referenceText', payload.referenceText);
      if (payload.provider) fd.append('provider', payload.provider);
      if (payload.model) fd.append('model', payload.model);
      fd.append('fewShotContext', buildFewShotContext());
      if (verifiedPrompt) fd.append('verifiedCalibrationContext', verifiedPrompt);
      return await jsonFetch<{
        provider: string;
        model: string;
        ld: string;
        en?: string;
        he?: string;
        words: Array<{ word: string; start: number; end: number }>;
      }>('/api/ai/transcribe', { method: 'POST', body: fd, signal });
    } finally {
      op?.finish();
    }
  },

  aiLocateWord: async (payload: {
    file: File | Blob;
    filename?: string;
    targetWord: string;
    contextText?: string;
    meaningHe?: string;
    meaningEn?: string;
    durationSec?: number;
    windowStartSec?: number;
    windowEndSec?: number;
    provider?: 'gemini' | 'groq';
    recordingId?: string;
    speaker?: string;
    useVerifiedLearning?: boolean;
    signal?: AbortSignal;
  }) => {
    const origName = payload.filename || 'clip.mp3';
    const op = payload.signal
      ? null
      : startTrackedOperation(`AI Locate "${payload.targetWord}"`, 'ai');
    const signal = payload.signal || op?.signal;
    const verifiedCal =
      payload.useVerifiedLearning !== false
        ? collectVerifiedCalibration(localStore.getState().transcripts, {
            recordingId: payload.recordingId,
            speaker: payload.speaker,
            targetText: payload.contextText,
            targetWord: payload.targetWord,
          })
        : null;
    const verifiedPrompt = verifiedCal ? formatVerifiedCalibrationForPrompt(verifiedCal) : '';

    const sendSlice = async (blob: Blob, fname: string, offsetSec: number, durSec?: number) => {
      throwIfAborted(signal);
      const fd = new FormData();
      fd.append('audio', blob, fname);
      fd.append('targetWord', payload.targetWord);
      if (payload.contextText) fd.append('contextText', payload.contextText);
      if (payload.meaningHe) fd.append('meaningHe', payload.meaningHe);
      if (payload.meaningEn) fd.append('meaningEn', payload.meaningEn);
      if (durSec && Number.isFinite(durSec)) fd.append('durationSec', String(durSec));
      if (payload.provider) fd.append('provider', payload.provider);
      fd.append('fewShotContext', buildFewShotContext());
      if (verifiedPrompt) fd.append('verifiedCalibrationContext', verifiedPrompt);
      const res = await jsonFetch<{
        provider: string;
        model: string;
        matches: WordBoundaryMatch[];
        transcript?: string;
      }>('/api/ai/locate-word', { method: 'POST', body: fd, signal });
      if (offsetSec === 0) return res;
      return {
        ...res,
        matches: (res.matches || []).map((m) => ({
          ...m,
          startSec: Number((m.startSec + offsetSec).toFixed(2)),
          endSec: Number((m.endSec + offsetSec).toFixed(2)),
        })),
      };
    };

    const refineMatches = async (
      matches: WordBoundaryMatch[],
      knownBuf?: AudioBuffer,
    ): Promise<WordBoundaryMatch[]> => {
      if (!matches.length) return matches;
      let buf = knownBuf;
      if (!buf) {
        try {
          buf = await decodeAudioBlobCached(payload.file, origName);
        } catch {
          return matches;
        }
      }
      return matches.map((m) => {
        const refined = refineWordCutToAudioBuffer(buf!, m.startSec, m.endSec);
        return {
          ...m,
          startSec: refined.startSec,
          endSec: refined.endSec,
        };
      });
    };

    try {
      throwIfAborted(signal);
      const hasFocusWindow =
        typeof payload.windowStartSec === 'number' &&
        typeof payload.windowEndSec === 'number' &&
        payload.windowEndSec > payload.windowStartSec;

      if (payload.file.size <= MAX_AI_AUDIO_BYTES && !(hasFocusWindow && payload.file.size > 2 * 1024 * 1024)) {
        const res = await sendSlice(payload.file, origName, 0, payload.durationSec);
        return { ...res, matches: await refineMatches(res.matches || []) };
      }

      const buf = await decodeAudioBlobCached(payload.file, origName);
      throwIfAborted(signal);

      // Focused window slice (e.g. searching inside a known segment of a long recording)
      if (hasFocusWindow) {
        const padStart = Math.max(0, (payload.windowStartSec as number) - 2);
        const padEnd = Math.min(buf.duration, (payload.windowEndSec as number) + 2);
        const focused = encodeSliceUnderLimit(buf, padStart, padEnd, MAX_AI_AUDIO_BYTES);
        if (focused) {
          emitTerminalLog(
            `Sliced focused window (${focused.offsetSec.toFixed(1)}s–${(focused.offsetSec + focused.durationSec).toFixed(1)}s, ${(focused.blob.size / 1024).toFixed(0)} KB) to locate "${payload.targetWord}"`,
            { category: 'audio', level: 'info', source: 'ai-locate' },
          );
          const res = await sendSlice(focused.blob, wavFilenameFor(origName, 'window'), focused.offsetSec, focused.durationSec);
          return { ...res, matches: await refineMatches(res.matches || [], buf) };
        }
      }

      emitTerminalLog(
        `Large audio (${(payload.file.size / 1024 / 1024).toFixed(1)} MB) — slicing for AI word search…`,
        { category: 'audio', level: 'info', source: 'ai-locate' },
      );
      const compact = encodeWholeBufferUnderLimit(buf, MAX_AI_AUDIO_BYTES);
      if (compact) {
        const res = await sendSlice(compact.blob, wavFilenameFor(origName, 'speech'), 0, compact.durationSec);
        return { ...res, matches: await refineMatches(res.matches || [], buf) };
      }

      // Very long file: scan in 3.5-min overlapping windows and merge matches
      const chunkSec = 210;
      const overlap = 4;
      const allMatches: WordBoundaryMatch[] = [];
      const transcripts: string[] = [];
      let lastProvider: string = payload.provider || 'gemini';
      let lastModel = '';
      const totalChunks = Math.ceil(buf.duration / chunkSec);
      for (let ci = 0; ci < totalChunks; ci++) {
        throwIfAborted(signal);
        const start = Math.max(0, ci * chunkSec - (ci > 0 ? overlap : 0));
        const end = Math.min(buf.duration, (ci + 1) * chunkSec);
        op?.update(`AI Locate "${payload.targetWord}" (${ci + 1}/${totalChunks})`);
        emitTerminalLog(`Scanning "${payload.targetWord}" in chunk ${ci + 1}/${totalChunks}…`, {
          category: 'ai',
          level: 'info',
          source: 'ai-locate',
        });
        const slice = encodeAudioSliceToWav(buf, start, end, 16000, 16);
        const part = await sendSlice(slice.blob, wavFilenameFor(origName, `part${ci + 1}`), slice.offsetSec, slice.durationSec);
        lastProvider = part.provider;
        lastModel = part.model;
        if (part.transcript) transcripts.push(part.transcript);
        for (const m of part.matches || []) {
          allMatches.push(m);
        }
      }
      allMatches.sort((a, b) => a.startSec - b.startSec);
      const deduped: WordBoundaryMatch[] = [];
      for (const m of allMatches) {
        const prev = deduped[deduped.length - 1];
        if (prev && Math.abs(prev.startSec - m.startSec) < 0.25) {
          if (m.confidence > prev.confidence) deduped[deduped.length - 1] = m;
        } else {
          deduped.push(m);
        }
      }
      return {
        provider: lastProvider,
        model: lastModel,
        matches: await refineMatches(deduped, buf),
        transcript: transcripts.join(' ') || undefined,
      };
    } finally {
      op?.finish();
    }
  },

  aiTimestampTranscript: async (payload: {
    file: File | Blob;
    filename?: string;
    segments: Array<{
      id: string;
      ld: string;
      start?: number;
      end?: number;
      anchors?: Array<{ word: string; start: number; end: number }>;
    }>;
    durationSec?: number;
    provider?: 'gemini' | 'groq';
    recordingId?: string;
    speaker?: string;
    useVerifiedLearning?: boolean;
    signal?: AbortSignal;
  }) => {
    const origName = payload.filename || 'clip.mp3';
    const op = payload.signal
      ? null
      : startTrackedOperation(
          `AI Stamp (${payload.segments.length} seg${payload.segments.length === 1 ? '' : 's'}) · ${origName}`,
          'ai',
        );
    const signal = payload.signal || op?.signal;

    const targetCombinedText = payload.segments.map((s) => s.ld).join(' ');
    const verifiedCal =
      payload.useVerifiedLearning !== false
        ? collectVerifiedCalibration(localStore.getState().transcripts, {
            recordingId: payload.recordingId,
            speaker: payload.speaker,
            targetText: targetCombinedText,
          })
        : null;
    const verifiedPrompt = verifiedCal ? formatVerifiedCalibrationForPrompt(verifiedCal) : '';

    const anchorsBySegId = new Map<string, Array<{ word: string; start: number; end: number }>>();
    for (const s of payload.segments) {
      if (s.anchors?.length) {
        anchorsBySegId.set(s.id, s.anchors);
      }
    }

    const sendWindow = async (
      blob: Blob,
      fname: string,
      segs: Array<{
        id: string;
        ld: string;
        start?: number;
        end?: number;
        anchors?: Array<{ word: string; start: number; end: number }>;
      }>,
      offsetSec: number,
      durSec?: number,
    ) => {
      throwIfAborted(signal);
      const shifted = segs.map((s) => ({
        id: s.id,
        ld: s.ld,
        start:
          typeof s.start === 'number' && Number.isFinite(s.start)
            ? Number(Math.max(0, s.start - offsetSec).toFixed(2))
            : undefined,
        end:
          typeof s.end === 'number' && Number.isFinite(s.end)
            ? Number(Math.max(0, s.end - offsetSec).toFixed(2))
            : undefined,
        anchors: (s.anchors || [])
          .map((a) => ({
            word: a.word,
            start: Number((a.start - offsetSec).toFixed(2)),
            end: Number((a.end - offsetSec).toFixed(2)),
          }))
          .filter(
            (a) =>
              a.end > Math.max(0, a.start + 0.02) &&
              a.start >= -0.05 &&
              (!durSec || a.start <= durSec + 0.2),
          )
          .map((a) => ({
            ...a,
            start: Math.max(0, a.start),
            end: durSec ? Math.min(durSec, Math.max(a.start + 0.04, a.end)) : Math.max(a.start + 0.04, a.end),
          })),
      }));
      const fd = new FormData();
      fd.append('audio', blob, fname);
      fd.append('segments', JSON.stringify(shifted));
      if (durSec && Number.isFinite(durSec)) fd.append('durationSec', String(durSec));
      if (payload.provider) fd.append('provider', payload.provider);
      fd.append('fewShotContext', buildFewShotContext());
      if (verifiedPrompt) fd.append('verifiedCalibrationContext', verifiedPrompt);
      if (verifiedCal && verifiedCal.lockedAnchors.length > 0) {
        const shiftedLocked = verifiedCal.lockedAnchors
          .map((a) => ({
            segmentId: a.segmentId,
            start: Number((a.start - offsetSec).toFixed(2)),
            end: Number((a.end - offsetSec).toFixed(2)),
            ld: a.ld,
          }))
          .filter((a) => a.end > 0 && (!durSec || a.start <= durSec + 0.5))
          .map((a) => ({
            ...a,
            start: Math.max(0, a.start),
            end: durSec ? Math.min(durSec, a.end) : a.end,
          }));
        if (shiftedLocked.length > 0) {
          fd.append('lockedAnchors', JSON.stringify(shiftedLocked));
        }
      }

      const res = await jsonFetch<{
        provider: string;
        model: string;
        segments: TimestampedSegmentResult[];
      }>('/api/ai/timestamp-transcript', { method: 'POST', body: fd, signal });

      if (offsetSec === 0) return res;
      return {
        ...res,
        segments: res.segments.map((s) => ({
          ...s,
          start: Number((s.start + offsetSec).toFixed(2)),
          end: Number((s.end + offsetSec).toFixed(2)),
          words: (s.words || []).map((w) => ({
            ...w,
            start: Number((w.start + offsetSec).toFixed(2)),
            end: Number((w.end + offsetSec).toFixed(2)),
          })),
        })),
      };
    };

    const postAlignSegments = async (
      res: { provider: string; model: string; segments: TimestampedSegmentResult[] },
      knownBuf?: AudioBuffer,
    ) => {
      throwIfAborted(signal);
      let audioBuf = knownBuf;
      if (!audioBuf) {
        try {
          audioBuf = await decodeAudioBlobCached(payload.file, origName);
        } catch {
          return res;
        }
      }
      const shifts: number[] = [];
      let totalAnchorsApplied = 0;
      const alignedSegs = res.segments.map((seg) => {
        if (!seg.words?.length) return seg;
        const segAnchors = anchorsBySegId.get(seg.id);
        const { words: alignedWords, shiftSec, anchorsApplied } = alignWordTimingsToAudioBuffer(
          audioBuf!,
          seg.words,
          { anchors: segAnchors },
        );
        if (Math.abs(shiftSec) >= 0.03) shifts.push(shiftSec);
        totalAnchorsApplied += anchorsApplied;
        if (!alignedWords.length) return seg;
        const nextStart = Number(Math.max(0, alignedWords[0].start).toFixed(2));
        const nextEnd = Number(
          Math.max(nextStart + 0.1, alignedWords[alignedWords.length - 1].end).toFixed(2),
        );
        return {
          ...seg,
          start: nextStart,
          end: nextEnd,
          words: alignedWords,
        };
      });
      if (shifts.length > 0 || totalAnchorsApplied > 0) {
        const avgShift = shifts.length ? shifts.reduce((a, b) => a + b, 0) / shifts.length : 0;
        const sign = avgShift >= 0 ? '+' : '';
        const anchorNote =
          totalAnchorsApplied > 0
            ? ` (anchored to ${totalAnchorsApplied} verified cut${totalAnchorsApplied === 1 ? '' : 's'})`
            : '';
        emitTerminalLog(
          `Acoustic waveform align calibrated AI stamps by ${sign}${avgShift.toFixed(2)}s across ${alignedSegs.length} segment${alignedSegs.length === 1 ? '' : 's'}${anchorNote}`,
          { category: 'audio', level: 'info', source: 'ai-stamp' },
        );
      }
      return { ...res, segments: alignedSegs };
    };

    try {
      throwIfAborted(signal);
      const isSingleFocusedWindow =
        payload.segments.length === 1 &&
        typeof payload.segments[0].start === 'number' &&
        typeof payload.segments[0].end === 'number' &&
        payload.segments[0].end > payload.segments[0].start;

      // ALWAYS decode in browser (cached) and precompile the exact target audio window to an
      // unsaved in-memory 16kHz mono PCM WAV before AI stamping so MP3/Opus VBR codec priming
      // delays never skew Gemini timestamps relative to the browser waveform clock!
      let buf: AudioBuffer;
      try {
        buf = await decodeAudioBlobCached(payload.file, origName);
        throwIfAborted(signal);
      } catch (err) {
        if (isAbortError(err)) throw err;
        if (payload.file.size <= MAX_AI_AUDIO_BYTES) {
          const res = await sendWindow(payload.file, origName, payload.segments, 0, payload.durationSec);
          return await postAlignSegments(res);
        }
        throw new Error(
          `Audio is ${(payload.file.size / 1024 / 1024).toFixed(1)} MB and browser could not decode it to slice (${
            err instanceof Error ? err.message : 'unsupported codec'
          }). Convert to MP3/Opus or under 8 MB.`,
        );
      }

      // Case 1: Single segment with known start/end -> precompile exact focused cut window (+/- 1.5s cushion) in memory!
      if (isSingleFocusedWindow) {
        const seg = payload.segments[0];
        const padStart = Math.max(0, (seg.start as number) - 1.5);
        const padEnd = Math.min(buf.duration, (seg.end as number) + 1.5);
        const slice = encodeSliceUnderLimit(buf, padStart, padEnd, MAX_AI_AUDIO_BYTES);
        if (slice) {
          emitTerminalLog(
            `Precompiled in-memory WAV for ${seg.id} (${slice.offsetSec.toFixed(2)}s–${(slice.offsetSec + slice.durationSec).toFixed(2)}s, ${(slice.blob.size / 1024).toFixed(0)} KB)`,
            { category: 'audio', level: 'info', source: 'ai-stamp' },
          );
          const res = await sendWindow(
            slice.blob,
            wavFilenameFor(origName, seg.id),
            payload.segments,
            slice.offsetSec,
            slice.durationSec,
          );
          return await postAlignSegments(res, buf);
        }
      }

      // Case 2: Multiple segments that have existing rough start/end windows -> group into <= 3.5-min precompiled WAV chunks!
      const allHaveBounds = payload.segments.every(
        (s) => typeof s.start === 'number' && typeof s.end === 'number' && s.end > s.start,
      );
      if (allHaveBounds && payload.segments.length > 1) {
        const maxWindowSec = 200; // ~6.4 MB at 16kHz 16-bit mono WAV
        const groups: Array<typeof payload.segments> = [];
        let cur: typeof payload.segments = [];
        let curStart = 0;

        for (const s of payload.segments) {
          if (cur.length === 0) {
            cur = [s];
            curStart = s.start as number;
          } else if ((s.end as number) - curStart <= maxWindowSec && cur.length < 30) {
            cur.push(s);
          } else {
            groups.push(cur);
            cur = [s];
            curStart = s.start as number;
          }
        }
        if (cur.length) groups.push(cur);

        const merged: TimestampedSegmentResult[] = [];
        let lastProvider: string = payload.provider || 'gemini';
        let lastModel = '';
        for (let gi = 0; gi < groups.length; gi++) {
          throwIfAborted(signal);
          const g = groups[gi];
          const gStart = Math.max(0, Math.min(...g.map((x) => x.start as number)) - 1.5);
          const gEnd = Math.min(buf.duration, Math.max(...g.map((x) => x.end as number)) + 1.5);
          const slice = encodeSliceUnderLimit(buf, gStart, gEnd, MAX_AI_AUDIO_BYTES);
          if (!slice) continue;
          op?.update(`AI Stamp chunk ${gi + 1}/${groups.length} · ${origName}`);
          emitTerminalLog(
            `Precompiled AI Stamp WAV chunk ${gi + 1}/${groups.length} (${g.length} segs, ${slice.offsetSec.toFixed(1)}s–${(slice.offsetSec + slice.durationSec).toFixed(1)}s, ${(slice.blob.size / 1024 / 1024).toFixed(1)} MB)`,
            { category: 'ai', level: 'info', source: 'ai-stamp' },
          );
          const res = await sendWindow(
            slice.blob,
            wavFilenameFor(origName, `chunk${gi + 1}`),
            g,
            slice.offsetSec,
            slice.durationSec,
          );
          lastProvider = res.provider;
          lastModel = res.model;
          merged.push(...res.segments);
        }
        if (merged.length > 0) {
          return await postAlignSegments({ provider: lastProvider, model: lastModel, segments: merged }, buf);
        }
      }

      // Case 3: Short clip (WhatsApp voice note or recording without segment bounds) -> precompile full clip to in-memory 16kHz WAV!
      const fullSlice = encodeSliceUnderLimit(buf, 0, buf.duration, MAX_AI_AUDIO_BYTES);
      if (fullSlice) {
        emitTerminalLog(
          `Precompiled in-memory WAV (${fullSlice.durationSec.toFixed(2)}s, ${(fullSlice.blob.size / 1024).toFixed(0)} KB) for zero-lag AI Stamp`,
          { category: 'audio', level: 'info', source: 'ai-stamp' },
        );
        const res = await sendWindow(
          fullSlice.blob,
          wavFilenameFor(origName, 'precompiled'),
          payload.segments,
          0,
          fullSlice.durationSec,
        );
        return await postAlignSegments(res, buf);
      }

      // Case 4: Untimed full recording > 8 MB -> compress whole audio under 8 MB (supports up to ~16 min in 1 shot)
      const compact = encodeWholeBufferUnderLimit(buf, MAX_AI_AUDIO_BYTES);
      if (compact) {
        emitTerminalLog(
          `Compressed ${(payload.file.size / 1024 / 1024).toFixed(1)} MB → ${(compact.blob.size / 1024 / 1024).toFixed(1)} MB WAV for AI Timestamp`,
          { category: 'audio', level: 'info', source: 'ai-stamp' },
        );
        const res = await sendWindow(compact.blob, wavFilenameFor(origName, 'speech'), payload.segments, 0, compact.durationSec);
        return await postAlignSegments(res, buf);
      }

      // Case 5: Very long untimed recording (> 16 min) without segment hints -> partition proportionally by text length
      const totalChars = Math.max(1, payload.segments.reduce((acc, s) => acc + s.ld.length, 0));
      const maxWindowSec = 200;
      const chunkCount = Math.max(2, Math.ceil(buf.duration / maxWindowSec));
      const merged: TimestampedSegmentResult[] = [];
      let lastProvider: string = payload.provider || 'gemini';
      let lastModel = '';
      let segIdx = 0;

      for (let ci = 0; ci < chunkCount && segIdx < payload.segments.length; ci++) {
        throwIfAborted(signal);
        const targetChars = (totalChars / chunkCount) * (ci + 1);
        const group: typeof payload.segments = [];
        let accChars = payload.segments.slice(0, segIdx).reduce((a, s) => a + s.ld.length, 0);
        while (segIdx < payload.segments.length && (ci === chunkCount - 1 || accChars < targetChars || group.length === 0)) {
          group.push(payload.segments[segIdx]);
          accChars += payload.segments[segIdx].ld.length;
          segIdx++;
        }
        const wStart = Math.max(0, (buf.duration / chunkCount) * ci - (ci > 0 ? 4 : 0));
        const wEnd = Math.min(buf.duration, (buf.duration / chunkCount) * (ci + 1) + 4);
        const slice = encodeAudioSliceToWav(buf, wStart, wEnd, 16000, 16);
        op?.update(`AI Stamp window ${ci + 1}/${chunkCount} · ${origName}`);
        emitTerminalLog(
          `AI Stamp window ${ci + 1}/${chunkCount} (${group.length} segs, ${slice.offsetSec.toFixed(0)}s–${(slice.offsetSec + slice.durationSec).toFixed(0)}s)`,
          { category: 'ai', level: 'info', source: 'ai-stamp' },
        );
        const res = await sendWindow(
          slice.blob,
          wavFilenameFor(origName, `win${ci + 1}`),
          group,
          slice.offsetSec,
          slice.durationSec,
        );
        lastProvider = res.provider;
        lastModel = res.model;
        merged.push(...res.segments);
      }
      return await postAlignSegments({ provider: lastProvider, model: lastModel, segments: merged }, buf);
    } finally {
      op?.finish();
    }
  },

  aiTranslateSegment: async (payload: {
    ld: string;
    en?: string;
    he?: string;
    preferredProvider?: AIProviderId;
  }) => {
    await localStore.ensureLoaded();
    return jsonFetch<{ data: { en: string; he: string }; provider: AIProviderId; model: string }>(
      '/api/ai/translate-segment',
      {
        method: 'POST',
        body: JSON.stringify({
          ld: payload.ld,
          en: payload.en,
          he: payload.he,
          preferredProvider: payload.preferredProvider,
          fewShotContext: buildFewShotContext(),
        }),
      },
    );
  },

  // ---- Client-Driven Batch Jobs (Pausable / Cancellable) ----
  jobs: async () => [...clientJobs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 20),

  startTranslateJob: async (recordingId: string, preferredProvider?: AIProviderId): Promise<BatchJobStatus> => {
    await localStore.ensureLoaded();
    const rec = localStore.getState().transcripts.find((t) => t.id === recordingId);
    if (!rec) throw new Error(`Recording "${recordingId}" not found`);
    const targets = rec.segments.filter((s) => s.ld && (!s.en || !s.he));
    const now = new Date().toISOString();
    const job: BatchJobStatus = {
      id: `job_tr_${Date.now()}`,
      kind: 'translate_segments',
      status: targets.length === 0 ? 'completed' : 'running',
      total: targets.length,
      completed: 0,
      failed: 0,
      currentLabel: targets[0]?.id || 'All segments already translated',
      startedAt: now,
      updatedAt: now,
    };
    const controller = new AbortController();
    clientJobs.set(job.id, job);
    jobControl.set(job.id, { paused: false, cancelled: false, controller });
    emitJobs();

    if (targets.length > 0) {
      void (async () => {
        for (const seg of targets) {
          const ok = await waitWhilePaused(job.id);
          if (!ok) {
            job.status = 'cancelled';
            emitJobs();
            return;
          }
          job.currentLabel = seg.id;
          emitJobs();
          try {
            const res = await jsonFetch<{ data: { en: string; he: string }; provider: AIProviderId; model: string }>(
              '/api/ai/translate-segment',
              {
                method: 'POST',
                signal: controller.signal,
                body: JSON.stringify({
                  ld: seg.ld,
                  en: seg.en,
                  he: seg.he,
                  preferredProvider,
                  fewShotContext: buildFewShotContext(),
                }),
              },
            );
            const latest = localStore.getState().transcripts.find((t) => t.id === recordingId);
            if (latest) {
              const updated: TranscriptRecording = {
                ...latest,
                segments: latest.segments.map((s) =>
                  s.id === seg.id
                    ? { ...s, en: s.en || res.data.en || '', he: s.he || res.data.he || '' }
                    : s,
                ),
              };
              await localStore.saveTranscript(updated);
            }
            job.completed++;
          } catch (err) {
            if (isAbortError(err) || jobControl.get(job.id)?.cancelled) {
              job.status = 'cancelled';
              emitJobs();
              return;
            }
            job.failed++;
            job.error = `${seg.id}: ${err instanceof Error ? err.message : String(err)}`;
          }
          emitJobs();
        }
        job.status = 'completed';
        emitJobs();
      })();
    }

    return job;
  },

  startEnrichStagingJob: async (preferredProvider?: AIProviderId): Promise<BatchJobStatus> => {
    await localStore.ensureLoaded();
    const targets = localStore
      .getState()
      .staging.filter(
        (c) => c.status === 'pending' && Boolean(c.word?.trim()) && (!c.meaning_en || !c.meaning_he || !c.pos),
      );
    const now = new Date().toISOString();
    const job: BatchJobStatus = {
      id: `job_stg_${Date.now()}`,
      kind: 'enrich_staging',
      status: targets.length === 0 ? 'completed' : 'running',
      total: targets.length,
      completed: 0,
      failed: 0,
      currentLabel: targets[0]?.word || 'No unenriched staging candidates',
      startedAt: now,
      updatedAt: now,
    };
    const controller = new AbortController();
    clientJobs.set(job.id, job);
    jobControl.set(job.id, { paused: false, cancelled: false, controller });
    emitJobs();

    if (targets.length > 0) {
      void (async () => {
        for (const item of targets) {
          const ok = await waitWhilePaused(job.id);
          if (!ok) {
            job.status = 'cancelled';
            emitJobs();
            return;
          }
          job.currentLabel = item.word || item.rawLine || item.id;
          emitJobs();
          try {
            const res = await jsonFetch<{
              data: { word: string; pos: string; gender?: string; meaning_en: string; meaning_he: string; notes?: string };
              provider: AIProviderId;
              model: string;
            }>('/api/ai/enrich-candidate', {
              method: 'POST',
              signal: controller.signal,
              body: JSON.stringify({
                word: item.word,
                meaning_en: item.meaning_en,
                meaning_he: item.meaning_he,
                source_quote: item.rawLine || item.context?.[0] || '',
                preferredProvider,
                fewShotContext: buildFewShotContext(),
              }),
            });
            await localStore.saveStaging({
              ...item,
              word: res.data.word || item.word,
              pos: item.pos || res.data.pos,
              gender: item.gender || res.data.gender,
              meaning_en: item.meaning_en || res.data.meaning_en,
              meaning_he: item.meaning_he || res.data.meaning_he,
            });
            job.completed++;
          } catch (err) {
            if (isAbortError(err) || jobControl.get(job.id)?.cancelled) {
              job.status = 'cancelled';
              emitJobs();
              return;
            }
            job.failed++;
            job.error = `${item.word}: ${err instanceof Error ? err.message : String(err)}`;
          }
          emitJobs();
        }
        job.status = 'completed';
        emitJobs();
      })();
    }

    return job;
  },

  startTranscribeWhatsAppJob: async (
    recordingIds: string[],
    provider: 'gemini' | 'groq' = 'gemini',
    autoStageWords = true,
    maxClips = 25,
  ): Promise<BatchJobStatus> => {
    await localStore.ensureLoaded();
    const idSet = new Set(recordingIds);
    const matchingRecs = localStore
      .getState()
      .transcripts.filter((t) => (idSet.size ? idSet.has(t.id) : t.source === 'whatsapp' || Boolean(t.month)));

    // Build flat list of untranscribed voice-note targets:
    // - monthly recordings -> each segment with empty `ld` and its own audio clip
    // - legacy single-file recordings -> recordings with 0 segments
    type TargetItem = {
      recordingId: string;
      segmentId?: string;
      label: string;
      notes?: string;
      speaker?: string;
      audioRef: { audioUrl?: string; filename?: string; driveFileId?: string };
    };
    const targets: TargetItem[] = [];
    for (const rec of matchingRecs) {
      if ((rec.segments || []).length === 0 && (rec.local_filename || rec.audio_url || rec.driveFileId)) {
        targets.push({
          recordingId: rec.id,
          label: rec.title,
          notes: rec.notes,
          speaker: rec.speaker,
          audioRef: { audioUrl: rec.audio_url, filename: rec.local_filename, driveFileId: rec.driveFileId },
        });
      } else {
        for (const seg of rec.segments || []) {
          if (seg.ld && seg.ld.trim()) continue;
          const ref = getSegmentAudioRef(seg, rec);
          if (!ref.filename && !ref.audioUrl && !ref.driveFileId) continue;
          targets.push({
            recordingId: rec.id,
            segmentId: seg.id,
            label: `${rec.title} · ${ref.filename || seg.id}`,
            notes: seg.notes || rec.notes,
            speaker: seg.sender || rec.speaker,
            audioRef: ref,
          });
        }
      }
      if (maxClips > 0 && targets.length >= maxClips) break;
    }
    const batchTargets = maxClips > 0 ? targets.slice(0, maxClips) : targets;

    const now = new Date().toISOString();
    const job: BatchJobStatus = {
      id: `job_wa_tr_${Date.now()}`,
      kind: 'transcribe_whatsapp',
      status: batchTargets.length === 0 ? 'completed' : 'running',
      total: batchTargets.length,
      completed: 0,
      failed: 0,
      currentLabel: batchTargets[0]?.label || 'All selected clips already transcribed',
      startedAt: now,
      updatedAt: now,
    };
    const controller = new AbortController();
    clientJobs.set(job.id, job);
    jobControl.set(job.id, { paused: false, cancelled: false, controller });
    emitJobs();

    if (batchTargets.length > 0) {
      void (async () => {
        const seenStaged = new Set(localStore.getState().staging.map((s) => (s.normalizedWord || s.word).toLowerCase()));
        for (const item of batchTargets) {
          const ok = await waitWhilePaused(job.id);
          if (!ok) {
            job.status = 'cancelled';
            emitJobs();
            return;
          }
          job.currentLabel = item.label;
          job.updatedAt = new Date().toISOString();
          emitJobs();
          try {
            const audio = await localStore.getAudioBlobByRef(item.audioRef);
            if (!audio) {
              throw new Error('Audio blob not found locally');
            }
            const res = await api.aiTranscribe({
              file: audio.blob,
              filename: audio.filename,
              referenceText: item.notes,
              provider,
              signal: controller.signal,
            });
            const endSec = res.words?.length ? res.words[res.words.length - 1].end : 8;
            const latest = localStore.getState().transcripts.find((t) => t.id === item.recordingId);
            if (latest) {
              if (item.segmentId) {
                await localStore.saveTranscript({
                  ...latest,
                  segments: latest.segments.map((s) =>
                    s.id === item.segmentId
                      ? {
                          ...s,
                          end: s.end > 0 ? s.end : Number(endSec.toFixed(2)),
                          ld: res.ld || '',
                          words: res.words || s.words || [],
                        }
                      : s,
                  ),
                });
              } else {
                await localStore.saveTranscript({
                  ...latest,
                  segments: [
                    {
                      id: `seg_${Date.now()}`,
                      start: 0,
                      end: Number(endSec.toFixed(2)),
                      sender: item.speaker || 'WhatsApp',
                      ld: res.ld || '',
                      en: '',
                      he: '',
                      words: res.words || [],
                    },
                  ],
                });
              }
            }
            if (autoStageWords && res.ld) {
              const tokens = res.ld
                .split(/[\s,.;:!?()\[\]"'״׳—–\-]+/)
                .map((t) => t.trim())
                .filter((t) => t.length >= 3 && /[A-Za-zčšṣžġəāēīōū]/.test(t));
              for (const tok of tokens) {
                const lower = tok.toLowerCase();
                if (seenStaged.has(lower)) continue;
                const hits = localStore.lookupSurface(tok);
                if (hits.length > 0) continue;
                seenStaged.add(lower);
                await localStore.saveStaging({
                  word: tok,
                  entryType: 'word',
                  source: 'whatsapp',
                  sourceMeta: item.label,
                  context: [res.ld, res.he ? `HE: ${res.he}` : '', res.en ? `EN: ${res.en}` : ''].filter(Boolean),
                  status: 'pending',
                });
              }
            }
            job.completed++;
          } catch (err) {
            if (isAbortError(err) || jobControl.get(job.id)?.cancelled) {
              job.status = 'cancelled';
              job.updatedAt = new Date().toISOString();
              emitJobs();
              return;
            }
            job.failed++;
            job.error = `${item.label}: ${err instanceof Error ? err.message : String(err)}`;
          }
          job.updatedAt = new Date().toISOString();
          emitJobs();
        }
        job.status = 'completed';
        job.updatedAt = new Date().toISOString();
        emitJobs();
      })();
    }

    return job;
  },

  transcribeSingleWhatsAppSegment: async (
    recordingId: string,
    segmentId: string,
    provider: 'gemini' | 'groq' = 'gemini',
  ) => {
    await localStore.ensureLoaded();
    const rec = localStore.getState().transcripts.find((t) => t.id === recordingId);
    if (!rec) throw new Error('Recording not found');
    const seg = rec.segments.find((s) => s.id === segmentId);
    if (!seg) throw new Error('Audio segment not found');
    const ref = getSegmentAudioRef(seg, rec);
    const audio = await localStore.getAudioBlobByRef(ref);
    if (!audio) throw new Error('Audio file not found locally — attach audio folder first.');
    const res = await api.aiTranscribe({
      file: audio.blob,
      filename: audio.filename,
      referenceText: seg.notes || rec.notes,
      provider,
    });
    const endSec = res.words?.length ? res.words[res.words.length - 1].end : 8;
    const latest = localStore.getState().transcripts.find((t) => t.id === recordingId) || rec;
    const saved = await localStore.saveTranscript({
      ...latest,
      segments: latest.segments.map((s) =>
        s.id === segmentId
          ? {
              ...s,
              end: s.end > 0 ? s.end : Number(endSec.toFixed(2)),
              ld: res.ld || '',
              words: res.words || s.words || [],
            }
          : s,
      ),
    });
    return { transcript: saved.transcript, result: res };
  },

  startAnalyzeChatJob: async (options?: {
    month?: string;
    onlyUnanalyzed?: boolean;
    includeVoiceTranscripts?: boolean;
    preferredProvider?: AIProviderId;
  }): Promise<BatchJobStatus> => {
    await localStore.ensureLoaded();
    const st = localStore.getState();
    const onlyUnanalyzed = options?.onlyUnanalyzed !== false;
    const includeVoice = options?.includeVoiceTranscripts !== false;

    const targetMessages = st.whatsappMessages.filter((m) => {
      if (options?.month && options.month !== 'all' && m.month !== options.month) return false;
      if (onlyUnanalyzed && m.analyzed) return false;
      // Keep messages that have real text (ignoring system tags) OR an attached/linked audio file
      const meta = parseWhatsAppMessageMeta(m.text, Boolean(m.audioFilename || m.recordingId));
      return Boolean(meta.displayText.trim() || m.audioFilename || m.recordingId);
    });

    // Build overlapping conversation windows (35 msgs per chunk, 4-msg overlap so Q&A threads across borders aren't split)
    const CHUNK_SIZE = 35;
    const OVERLAP = 4;
    const chunks: WhatsAppMessage[][] = [];
    if (targetMessages.length > 0) {
      let start = 0;
      while (start < targetMessages.length) {
        const end = Math.min(targetMessages.length, start + CHUNK_SIZE);
        chunks.push(targetMessages.slice(start, end));
        if (end >= targetMessages.length) break;
        start = Math.max(start + 1, end - OVERLAP);
      }
    }

    const now = new Date().toISOString();
    const job: BatchJobStatus = {
      id: `job_chat_${Date.now()}`,
      kind: 'analyze_chat',
      status: chunks.length === 0 ? 'completed' : 'running',
      total: chunks.length,
      completed: 0,
      failed: 0,
      currentLabel:
        chunks.length === 0
          ? 'No unanalyzed chat messages in scope'
          : `Chunk 1/${chunks.length} (${targetMessages.length} msgs)`,
      startedAt: now,
      updatedAt: now,
    };
    const controller = new AbortController();
    clientJobs.set(job.id, job);
    jobControl.set(job.id, { paused: false, cancelled: false, controller });
    emitJobs();

    if (chunks.length > 0) {
      void (async () => {
        // Build lookup for transcripts by recordingId/segmentId
        const getSegForMsg = (m: WhatsAppMessage) => {
          if (!m.recordingId) return undefined;
          const rec = localStore.getState().transcripts.find((t) => t.id === m.recordingId);
          if (!rec) return undefined;
          return m.segmentId ? rec.segments.find((s) => s.id === m.segmentId) : rec.segments[0];
        };

        const existingKeys = new Set<string>();
        const curState = localStore.getState();
        for (const w of curState.words) {
          existingKeys.add(foldForSearch(w.word));
          if (w.forms) {
            for (const val of Object.values(w.forms)) {
              for (const v of Array.isArray(val) ? val : val ? [val] : []) {
                existingKeys.add(foldForSearch(v));
              }
            }
          }
        }
        for (const r of curState.roots) existingKeys.add(foldForSearch(r.root));
        for (const s of curState.staging) existingKeys.add(foldForSearch(s.word));
        const dismissedKeys = new Set(curState.dismissed.map((d) => d.key));
        const existingHeadwordsSample = [
          ...curState.words.slice(0, 180).map((w) => w.word),
          ...curState.roots.slice(0, 70).map((r) => r.root),
        ];

        let totalAdded = 0;

        for (let ci = 0; ci < chunks.length; ci++) {
          const ok = await waitWhilePaused(job.id);
          if (!ok) {
            job.status = 'cancelled';
            job.updatedAt = new Date().toISOString();
            emitJobs();
            return;
          }

          const chunk = chunks[ci];
          const monthSet = Array.from(new Set(chunk.map((m) => m.month))).join(', ');
          job.currentLabel = `Chunk ${ci + 1}/${chunks.length} (${monthSet}) · +${totalAdded} staged`;
          job.updatedAt = new Date().toISOString();
          emitJobs();

          try {
            const payloadMsgs = chunk.map((m) => {
              const seg = includeVoice ? getSegForMsg(m) : undefined;
              const meta = parseWhatsAppMessageMeta(m.text, Boolean(m.audioFilename || seg));
              return {
                id: m.id,
                date: m.date,
                time: m.time,
                sender: m.sender,
                text: meta.displayText || (m.audioFilename || seg ? '[voice note]' : ''),
                audioFilename: m.audioFilename,
                transcriptLd: seg?.ld?.trim() || undefined,
                transcriptEn: seg?.en?.trim() || undefined,
                transcriptHe: seg?.he?.trim() || undefined,
              };
            });

            const res = await jsonFetch<{
              data: {
                candidates?: Array<{
                  word: string;
                  entryType?: 'word' | 'root';
                  pos?: string;
                  gender?: string;
                  plural?: string;
                  rootGuess?: string;
                  meaning_en?: string;
                  meaning_he?: string;
                  notes?: string;
                  quote?: string;
                  confidence?: number;
                  messageId?: string;
                }>;
              };
              provider: AIProviderId;
              model: string;
            }>('/api/ai/analyze-chat-chunk', {
              method: 'POST',
              signal: controller.signal,
              body: JSON.stringify({
                messages: payloadMsgs,
                existingHeadwords: existingHeadwordsSample,
                monthLabel: `${monthSet} (${ci + 1}/${chunks.length})`,
                preferredProvider: options?.preferredProvider,
                fewShotContext: buildFewShotContext(),
              }),
            });

            const msgById = new Map(chunk.map((m) => [m.id, m]));
            const candidates = Array.isArray(res.data?.candidates) ? res.data.candidates : [];

            for (const c of candidates) {
              const rawWord = String(c.word || '').trim();
              if (!rawWord || rawWord.length < 2) continue;
              const folded = foldForSearch(rawWord);
              if (!folded || existingKeys.has(folded) || dismissedKeys.has(`unindexed:${folded}`)) continue;
              existingKeys.add(folded);

              const srcMsg = (c.messageId && msgById.get(c.messageId)) || chunk[0];
              await localStore.saveStaging({
                word: rawWord,
                entryType: c.entryType === 'root' ? 'root' : 'word',
                pos: c.pos || undefined,
                gender: c.gender || undefined,
                plural: c.plural || undefined,
                rootGuess: c.rootGuess || undefined,
                meaning_en: c.meaning_en || undefined,
                meaning_he: c.meaning_he || undefined,
                notes: c.notes || undefined,
                source: 'whatsapp',
                sourceMeta: srcMsg ? `${srcMsg.date} · ${srcMsg.sender} (AI)` : `WhatsApp ${monthSet} (AI)`,
                context: c.quote ? [c.quote] : srcMsg ? [`${srcMsg.sender}: ${srcMsg.text.slice(0, 180)}`] : undefined,
                confidence: typeof c.confidence === 'number' ? c.confidence : 0.85,
                status: 'pending',
              });
              totalAdded++;
            }

            await localStore.markWhatsAppMessagesAnalyzed(
              chunk.map((m) => m.id),
              true,
            );
            job.completed++;
            job.currentLabel = `Chunk ${ci + 1}/${chunks.length} done · +${totalAdded} staged`;
          } catch (err) {
            if (isAbortError(err) || jobControl.get(job.id)?.cancelled) {
              job.status = 'cancelled';
              job.updatedAt = new Date().toISOString();
              emitJobs();
              return;
            }
            job.failed++;
            job.error = `Chunk ${ci + 1}: ${err instanceof Error ? err.message : String(err)}`;
          }
          job.updatedAt = new Date().toISOString();
          emitJobs();
        }

        job.status = 'completed';
        job.currentLabel = `Done · +${totalAdded} candidate(s) added to Staging`;
        job.updatedAt = new Date().toISOString();
        emitJobs();
      })();
    }

    return job;
  },

  controlJob: async (id: string, action: 'pause' | 'resume' | 'cancel'): Promise<BatchJobStatus> => {
    const job = clientJobs.get(id);
    const ctrl = jobControl.get(id);
    if (!job || !ctrl) throw new Error('Job not found');
    if (action === 'pause') {
      ctrl.paused = true;
      job.status = 'paused';
    } else if (action === 'resume') {
      ctrl.paused = false;
      job.status = 'running';
    } else {
      ctrl.cancelled = true;
      ctrl.paused = false;
      job.status = 'cancelled';
      try {
        ctrl.controller.abort(new DOMException('Cancelled by user', 'AbortError'));
      } catch {
        // ignore
      }
    }
    emitJobs();
    return job;
  },

  importYaml: (payload: { rootsYaml?: string; wordsYaml?: string; apply: boolean }) => localStore.importYaml(payload),

  // ---- Editable Grammar Schema, Verb Classes & Verified Learning APIs ----
  getGrammarSchema: async (): Promise<GrammarSchema> => {
    await localStore.ensureLoaded();
    return localStore.getGrammarSchema();
  },
  saveGrammarSchema: (schema: GrammarSchema) => localStore.saveGrammarSchema(schema),
  resetGrammarSchema: () => localStore.resetGrammarSchema(),
  previewAutoAssignClasses: async (overwriteExisting = false) => {
    await localStore.ensureLoaded();
    return localStore.previewAutoAssignClasses(overwriteExisting);
  },
  autoAssignClassesToRoots: (options?: {
    overwriteExisting?: boolean;
    stemOverrides?: Record<string, string>;
    approvedKeys?: string[];
  }) => localStore.autoAssignClassesToRoots(options),
  updateRootStemOverride: (
    rootId: string,
    stemId: string,
    slotKey: string,
    surface: string | null,
    syncMergedStems = true,
  ) => localStore.updateRootStemOverride(rootId, stemId, slotKey, surface, syncMergedStems),
  setSegmentVerified: (recordingId: string, segmentId: string, verified: boolean) =>
    localStore.setSegmentVerified(recordingId, segmentId, verified),
  setRecordingVerified: (recordingId: string, verified: boolean) =>
    localStore.setRecordingVerified(recordingId, verified),
  getVerifiedCalibration: async (options?: {
    recordingId?: string;
    speaker?: string;
    targetText?: string;
    targetWord?: string;
  }): Promise<VerifiedCalibrationBundle> => {
    await localStore.ensureLoaded();
    return collectVerifiedCalibration(localStore.getState().transcripts, options);
  },
};
