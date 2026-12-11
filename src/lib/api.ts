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
  IgtGloss,
  IgtToken,
  PrivacyStatus,
  RootEntry,
  SpeakerProfile,
  StagingCandidate,
  StudioMeta,
  SurfaceMatch,
  TranscriptRecording,
  WhatsAppMessage,
  WordBoundaryMatch,
  WordEntry,
} from '../../shared/types';
import { foldForSearch } from '../../server/yaml';
import { getSegmentAudioRef, localStore } from './localStore';

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const isFormData = init?.body instanceof FormData;
  const headers: Record<string, string> = {};
  if (!isFormData && init?.body) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, {
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
  });
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 160)}`);
  }
  if (!res.ok) {
    const errMsg = (data as { error?: string })?.error || `HTTP ${res.status}`;
    throw new Error(errMsg);
  }
  return data as T;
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
const jobControl = new Map<string, { paused: boolean; cancelled: boolean }>();
const jobListeners = new Set<(jobs: BatchJobStatus[]) => void>();

function emitJobs() {
  const list = [...clientJobs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 20);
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
  bootstrap: async (): Promise<BootstrapPayload> => {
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
    let aiEnabled = false;
    let ai: { providers: AIProviderStatus[]; settings: AISettings } = {
      providers: [],
      settings: defaultSettings,
    };
    try {
      const res = await jsonFetch<{ aiEnabled?: boolean; providers?: AIProviderStatus[]; settings?: AISettings | null }>(
        '/api/ai/providers',
      );
      aiEnabled = res.aiEnabled !== false && Array.isArray(res.providers) && res.providers.length > 0;
      ai = {
        providers: res.providers || [],
        settings: res.settings || defaultSettings,
      };
    } catch {
      aiEnabled = false;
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
  clearWhatsAppChat: () => localStore.clearWhatsAppChat(),
  resetWhatsAppAnalysis: (month?: string) => localStore.resetWhatsAppAnalysis(month),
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
  aiProviders: () => jsonFetch<{ providers: AIProviderStatus[]; settings: AISettings }>('/api/ai/providers'),
  aiLogs: () => jsonFetch<{ logs: AILogEntry[] }>('/api/ai/logs'),
  clearAiLogs: () => jsonFetch<{ ok: boolean; logs: AILogEntry[] }>('/api/ai/logs', { method: 'DELETE' }),
  saveAISettings: (settings: AISettings) =>
    jsonFetch<{ providers: AIProviderStatus[]; settings: AISettings }>('/api/ai/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),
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

  aiTranscribe: (payload: {
    file?: File | Blob;
    filename?: string;
    referenceText?: string;
    provider?: 'gemini' | 'groq';
    model?: string;
  }) => {
    const fd = new FormData();
    if (payload.file) fd.append('audio', payload.file, payload.filename || 'clip.mp3');
    if (payload.referenceText) fd.append('referenceText', payload.referenceText);
    if (payload.provider) fd.append('provider', payload.provider);
    if (payload.model) fd.append('model', payload.model);
    fd.append('fewShotContext', buildFewShotContext());
    return jsonFetch<{
      provider: string;
      model: string;
      ld: string;
      en?: string;
      he?: string;
      words: Array<{ word: string; start: number; end: number }>;
    }>('/api/ai/transcribe', { method: 'POST', body: fd });
  },

  aiLocateWord: (payload: {
    file: File | Blob;
    filename?: string;
    targetWord: string;
    contextText?: string;
    meaningHe?: string;
    meaningEn?: string;
    durationSec?: number;
    provider?: 'gemini' | 'groq';
  }) => {
    const fd = new FormData();
    fd.append('audio', payload.file, payload.filename || 'clip.mp3');
    fd.append('targetWord', payload.targetWord);
    if (payload.contextText) fd.append('contextText', payload.contextText);
    if (payload.meaningHe) fd.append('meaningHe', payload.meaningHe);
    if (payload.meaningEn) fd.append('meaningEn', payload.meaningEn);
    if (payload.durationSec && Number.isFinite(payload.durationSec)) {
      fd.append('durationSec', String(payload.durationSec));
    }
    if (payload.provider) fd.append('provider', payload.provider);
    fd.append('fewShotContext', buildFewShotContext());
    return jsonFetch<{
      provider: string;
      model: string;
      matches: WordBoundaryMatch[];
      transcript?: string;
    }>('/api/ai/locate-word', { method: 'POST', body: fd });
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
    clientJobs.set(job.id, job);
    jobControl.set(job.id, { paused: false, cancelled: false });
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
    clientJobs.set(job.id, job);
    jobControl.set(job.id, { paused: false, cancelled: false });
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
    clientJobs.set(job.id, job);
    jobControl.set(job.id, { paused: false, cancelled: false });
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
                          en: res.en || s.en || '',
                          he: res.he || s.he || '',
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
                      en: res.en || '',
                      he: res.he || '',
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
              en: res.en || s.en || '',
              he: res.he || s.he || '',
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
      // Keep messages that have real text OR an attached audio file
      const cleanText = (m.text || '').replace(/<Media omitted>/gi, '').trim();
      return Boolean(cleanText || m.audioFilename);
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
    clientJobs.set(job.id, job);
    jobControl.set(job.id, { paused: false, cancelled: false });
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
              return {
                id: m.id,
                date: m.date,
                time: m.time,
                sender: m.sender,
                text: m.text,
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
    }
    emitJobs();
    return job;
  },

  importYaml: (payload: { rootsYaml?: string; wordsYaml?: string; apply: boolean }) => localStore.importYaml(payload),
};
