import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  Attestation,
  DriveSyncFileItem,
  DriveSyncPlan,
  DriveUserInfo,
  DriveVaultInfo,
  EntryAcademicMeta,
  GrammarSchema,
  IgtGloss,
  RootEntry,
  SpeakerProfile,
  StagingCandidate,
  TranscriptRecording,
  WhatsAppMessage,
  WordEntry,
} from '../../shared/types';
import { dumpCanonicalYaml, parseRootsYaml, parseWordsYaml } from '../../server/yaml';
import {
  generateCitationCff,
  generateCldfPackageFiles,
  generateRepoReadme,
} from '../../server/exportArchive';
import { abortableSleep, isAbortError, throwIfAborted } from './requestTracker';
import { buildSyncDiffReport, type SyncDiffReport } from './syncDiff';

export const DRIVE_VAULT_FOLDER_NAME = 'Naghada Lishan Didan Vault';
export const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.file'];

const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
const auth = getAuth(app);

const provider = new GoogleAuthProvider();
for (const scope of DRIVE_SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({ prompt: 'select_account' });

// Access token kept STRICTLY in JS memory — NEVER stored in localStorage or sessionStorage.
let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedUser: DriveUserInfo | null = null;

function toUserInfo(user: User): DriveUserInfo {
  return {
    uid: user.uid,
    email: user.email || '',
    displayName: user.displayName || user.email || 'Google User',
    photoURL: user.photoURL || undefined,
  };
}

export function initGoogleAuth(
  onAuthSuccess?: (user: DriveUserInfo, token: string) => void,
  onAuthFailure?: () => void,
) {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        cachedUser = toUserInfo(user);
        onAuthSuccess?.(cachedUser, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        cachedUser = null;
        onAuthFailure?.();
      }
    } else {
      cachedAccessToken = null;
      cachedUser = null;
      onAuthFailure?.();
    }
  });
}

export async function signInWithGoogleDrive(): Promise<{ user: DriveUserInfo; accessToken: string }> {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Google sign-in completed, but no Google Drive access token was returned. Please try again.');
    }
    cachedAccessToken = credential.accessToken;
    cachedUser = toUserInfo(result.user);
    return { user: cachedUser, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

export async function signOutGoogleDrive(): Promise<void> {
  cachedAccessToken = null;
  cachedUser = null;
  await signOut(auth);
}

export function getDriveAccessToken(): string | null {
  return cachedAccessToken;
}

export function getDriveUser(): DriveUserInfo | null {
  return cachedUser;
}

function requireToken(): string {
  if (!cachedAccessToken) {
    throw new Error('Sign in with Google Drive first to access your private vault.');
  }
  return cachedAccessToken;
}

interface DriveFileEntry {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  size?: string;
}

export const DRIVE_UPLOAD_CONCURRENCY = 6;
const DRIVE_MAX_RETRIES = 4;

async function fetchWithDriveRetry(
  url: string,
  buildInit: (token: string) => RequestInit,
  errorLabel: string,
  signal?: AbortSignal,
): Promise<Response> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= DRIVE_MAX_RETRIES; attempt++) {
    throwIfAborted(signal);
    const token = requireToken();
    try {
      const init = buildInit(token);
      const res = await fetch(url, { ...init, signal: signal || init.signal });
      if (res.status === 401) {
        cachedAccessToken = null;
        throw new Error('Your Google Drive session expired. Please click "Sign in with Google" again.');
      }
      if (res.status === 429 || (res.status >= 500 && res.status <= 504)) {
        if (attempt < DRIVE_MAX_RETRIES) {
          const retryAfter = Number(res.headers.get('Retry-After') || 0);
          const backoffMs =
            retryAfter > 0
              ? Math.min(10000, retryAfter * 1000)
              : Math.min(8000, 350 * Math.pow(2, attempt) + Math.floor(Math.random() * 250));
          await abortableSleep(backoffMs, signal);
          continue;
        }
      }
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`${errorLabel} (HTTP ${res.status}): ${txt.slice(0, 200)}`);
      }
      return res;
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) {
        throw new DOMException('Cancelled by user', 'AbortError');
      }
      const msg = err instanceof Error ? err.message : String(err);
      // Never retry auth expiration or permanent 4xx errors
      if (/session expired|Sign in with Google Drive|HTTP 4(?!29)\d\d/i.test(msg)) {
        throw err instanceof Error ? err : new Error(msg);
      }
      lastError = err instanceof Error ? err : new Error(msg);
      if (attempt < DRIVE_MAX_RETRIES) {
        const backoffMs = Math.min(8000, 400 * Math.pow(2, attempt) + Math.floor(Math.random() * 250));
        await abortableSleep(backoffMs, signal);
        continue;
      }
    }
  }
  throw lastError || new Error(`${errorLabel} failed after retries`);
}

/**
 * Bounded parallel worker pool so Drive uploads saturate bandwidth cleanly
 * without overwhelming browser connection limits or Drive rate limits.
 */
async function runWithWorkers<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, workerIndex: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  if (!items.length) return;
  let nextIdx = 0;
  let firstError: unknown = null;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  const workers = Array.from({ length: workerCount }, async (_, workerIndex) => {
    while (!firstError) {
      if (signal?.aborted) {
        firstError = new DOMException('Cancelled by user', 'AbortError');
        break;
      }
      const idx = nextIdx++;
      if (idx >= items.length) break;
      try {
        await worker(items[idx], workerIndex);
      } catch (err) {
        if (!firstError) firstError = err;
        break;
      }
    }
  });
  await Promise.all(workers);
  if (firstError) throw firstError;
}

async function driveJson<T>(url: string, init?: RequestInit, signal?: AbortSignal): Promise<T> {
  const res = await fetchWithDriveRetry(
    url,
    (token) => ({
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init?.headers || {}),
      },
    }),
    'Google Drive error',
    signal,
  );
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function escDriveQ(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function findFolder(name: string, parentId?: string, signal?: AbortSignal): Promise<DriveFileEntry | null> {
  const parentClause = parentId ? ` and '${escDriveQ(parentId)}' in parents` : '';
  const q = `mimeType = 'application/vnd.google-apps.folder' and name = '${escDriveQ(name)}' and trashed = false${parentClause}`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,modifiedTime)&pageSize=5`;
  const data = await driveJson<{ files?: DriveFileEntry[] }>(url, undefined, signal);
  return data.files?.[0] || null;
}

async function createFolder(name: string, parentId?: string, signal?: AbortSignal): Promise<DriveFileEntry> {
  const body: Record<string, unknown> = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (parentId) body.parents = [parentId];
  return driveJson<DriveFileEntry>(
    'https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,modifiedTime',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    signal,
  );
}

async function ensureFolder(name: string, parentId?: string, signal?: AbortSignal): Promise<DriveFileEntry> {
  const existing = await findFolder(name, parentId, signal);
  if (existing) return existing;
  return createFolder(name, parentId, signal);
}

async function listFolderFiles(folderId: string, signal?: AbortSignal): Promise<DriveFileEntry[]> {
  const q = `'${escDriveQ(folderId)}' in parents and trashed = false`;
  const out: DriveFileEntry[] = [];
  let pageToken = '';
  do {
    throwIfAborted(signal);
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=nextPageToken,files(id,name,mimeType,modifiedTime,size)&pageSize=1000${
      pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
    }`;
    const data = await driveJson<{ files?: DriveFileEntry[]; nextPageToken?: string }>(url, undefined, signal);
    out.push(...(data.files || []));
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return out;
}

async function downloadFileText(fileId: string, signal?: AbortSignal): Promise<string> {
  const res = await fetchWithDriveRetry(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    (token) => ({ headers: { Authorization: `Bearer ${token}` } }),
    'Could not download Drive file',
    signal,
  );
  return res.text();
}

export async function downloadDriveAudioBlob(fileId: string, signal?: AbortSignal): Promise<Blob> {
  const res = await fetchWithDriveRetry(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    (token) => ({ headers: { Authorization: `Bearer ${token}` } }),
    'Could not stream audio from Google Drive',
    signal,
  );
  return res.blob();
}

async function upsertFileBlob(
  parentId: string,
  name: string,
  content: Blob | string,
  mimeType: string,
  existingId?: string,
  signal?: AbortSignal,
): Promise<DriveFileEntry> {
  const metadata: Record<string, unknown> = existingId ? { name } : { name, parents: [parentId] };
  const boundary = `naghada_boundary_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const bodyBlob = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
    JSON.stringify(metadata),
    `\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
    typeof content === 'string' ? new Blob([content], { type: mimeType }) : content,
    `\r\n--${boundary}--`,
  ]);

  const url = existingId
    ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingId)}?uploadType=multipart&fields=id,name,mimeType,modifiedTime,size`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,modifiedTime,size';

  const res = await fetchWithDriveRetry(
    url,
    (token) => ({
      method: existingId ? 'PATCH' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: bodyBlob,
    }),
    `Drive upload failed for ${name}`,
    signal,
  );
  return (await res.json()) as DriveFileEntry;
}

// Read-only vault inspection (safe without confirmation dialog)
export async function inspectDriveVault(signal?: AbortSignal): Promise<DriveVaultInfo> {
  const root = await findFolder(DRIVE_VAULT_FOLDER_NAME, undefined, signal);
  if (!root) {
    return {
      exists: false,
      curatedFileCount: 0,
      audioFileCount: 0,
      hasWorkbench: false,
    };
  }
  const topFiles = await listFolderFiles(root.id, signal);
  const sub = new Map(topFiles.map((f) => [f.name, f]));
  const [glossaryFiles, studioFiles, audioFiles, workbenchFiles] = await Promise.all([
    sub.get('glossary') ? listFolderFiles(sub.get('glossary')!.id, signal) : Promise.resolve([]),
    sub.get('studio') ? listFolderFiles(sub.get('studio')!.id, signal) : Promise.resolve([]),
    sub.get('audio') ? listFolderFiles(sub.get('audio')!.id, signal) : Promise.resolve([]),
    sub.get('workbench') ? listFolderFiles(sub.get('workbench')!.id, signal) : Promise.resolve([]),
  ]);

  return {
    exists: true,
    folderId: root.id,
    folderUrl: `https://drive.google.com/drive/folders/${root.id}`,
    modifiedTime: root.modifiedTime,
    curatedFileCount: glossaryFiles.length + studioFiles.length,
    audioFileCount: audioFiles.length,
    hasWorkbench: workbenchFiles.some(
      (f) => f.name === 'staging.json' || f.name === 'dismissed.json' || f.name === 'whatsapp_chat.json',
    ),
  };
}

/**
 * Read-only fetch of remote Drive text files for exact before/after Sync Diff comparison.
 */
export async function fetchRemoteDriveTexts(
  keys: string[],
  signal?: AbortSignal,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const root = await findFolder(DRIVE_VAULT_FOLDER_NAME, undefined, signal);
  if (!root) return out;

  const topFiles = await listFolderFiles(root.id, signal);
  const sub = new Map(topFiles.map((f) => [f.name, f]));
  const neededFolders = new Set<string>();
  for (const k of keys) {
    const slash = k.indexOf('/');
    neededFolders.add(slash === -1 ? 'root' : k.slice(0, slash));
  }

  const folderLists = new Map<string, Map<string, DriveFileEntry>>();
  folderLists.set('root', new Map(topFiles.map((f) => [f.name, f])));

  await Promise.all(
    [...neededFolders]
      .filter((f) => f !== 'root' && sub.has(f))
      .map(async (folderName) => {
        const list = await listFolderFiles(sub.get(folderName)!.id, signal);
        folderLists.set(folderName, new Map(list.map((f) => [f.name, f])));
      }),
  );

  const jobs = keys
    .map((key) => {
      const slash = key.indexOf('/');
      const folder = slash === -1 ? 'root' : key.slice(0, slash);
      const name = slash === -1 ? key : key.slice(slash + 1);
      const entry = folderLists.get(folder)?.get(name);
      return entry ? { key, entry } : null;
    })
    .filter((x): x is { key: string; entry: DriveFileEntry } => Boolean(x));

  await runWithWorkers(
    jobs,
    4,
    async (job) => {
      const txt = await downloadFileText(job.entry.id, signal);
      out[job.key] = txt;
    },
    signal,
  );

  return out;
}

export interface DrivePullResult {
  folderId: string;
  folderUrl: string;
  words?: WordEntry[];
  roots?: RootEntry[];
  transcripts?: TranscriptRecording[];
  attestations?: Attestation[];
  speakers?: SpeakerProfile[];
  igt?: IgtGloss[];
  entryMeta?: EntryAcademicMeta[];
  grammarSchema?: GrammarSchema;
  staging?: StagingCandidate[];
  dismissed?: Array<{ key: string; category: string; created_at: string }>;
  whatsappMessages?: WhatsAppMessage[];
  audioIndex: Record<string, { fileId: string; name: string; mimeType: string; size: number }>;
  rawTexts?: Record<string, string>;
}

// Read-only pull from user's private Google Drive vault
export async function pullFromDriveVault(includeWorkbench = true, signal?: AbortSignal): Promise<DrivePullResult> {
  const root = await findFolder(DRIVE_VAULT_FOLDER_NAME, undefined, signal);
  if (!root) {
    throw new Error(`No "${DRIVE_VAULT_FOLDER_NAME}" folder exists in your Google Drive yet. Load your files and click Sync to Drive to create it.`);
  }
  const top = await listFolderFiles(root.id, signal);
  const sub = new Map(top.map((f) => [f.name, f]));

  const [glossaryFiles, studioFiles, audioFiles, workbenchFiles] = await Promise.all([
    sub.get('glossary') ? listFolderFiles(sub.get('glossary')!.id, signal) : Promise.resolve([]),
    sub.get('studio') ? listFolderFiles(sub.get('studio')!.id, signal) : Promise.resolve([]),
    sub.get('audio') ? listFolderFiles(sub.get('audio')!.id, signal) : Promise.resolve([]),
    includeWorkbench && sub.get('workbench') ? listFolderFiles(sub.get('workbench')!.id, signal) : Promise.resolve([]),
  ]);

  const byName = (list: DriveFileEntry[]) => new Map(list.map((f) => [f.name, f]));
  const gMap = byName(glossaryFiles);
  const sMap = byName(studioFiles);
  const wMap = byName(workbenchFiles);

  const rawTexts: Record<string, string> = {};

  const readTextAndStore = async (key: string, entry?: DriveFileEntry): Promise<string | undefined> => {
    if (!entry) return undefined;
    const txt = await downloadFileText(entry.id, signal);
    rawTexts[key] = txt;
    return txt;
  };

  const readJson = async <T,>(key: string, entry?: DriveFileEntry): Promise<T | undefined> => {
    if (!entry) return undefined;
    try {
      const txt = await readTextAndStore(key, entry);
      if (txt === undefined) return undefined;
      return JSON.parse(txt) as T;
    } catch (err) {
      if (isAbortError(err)) throw err;
      return undefined;
    }
  };

  const [wordsText, rootsText, transcripts, attestations, speakers, igt, entryMeta, grammarSchema, staging, dismissed, whatsappMessages] =
    await Promise.all([
      readTextAndStore('glossary/words.yaml', gMap.get('words.yaml')),
      readTextAndStore('glossary/roots.yaml', gMap.get('roots.yaml')),
      readJson<TranscriptRecording[]>('studio/transcripts.json', sMap.get('transcripts.json')),
      readJson<Attestation[]>('studio/attestations.json', sMap.get('attestations.json')),
      readJson<SpeakerProfile[]>('studio/speakers.json', sMap.get('speakers.json')),
      readJson<IgtGloss[]>('studio/igt.json', sMap.get('igt.json')),
      readJson<EntryAcademicMeta[]>('studio/academic_meta.json', sMap.get('academic_meta.json')),
      readJson<GrammarSchema>('studio/grammar.json', sMap.get('grammar.json')),
      includeWorkbench ? readJson<StagingCandidate[]>('workbench/staging.json', wMap.get('staging.json')) : Promise.resolve(undefined),
      includeWorkbench
        ? readJson<Array<{ key: string; category: string; created_at: string }>>('workbench/dismissed.json', wMap.get('dismissed.json'))
        : Promise.resolve(undefined),
      includeWorkbench ? readJson<WhatsAppMessage[]>('workbench/whatsapp_chat.json', wMap.get('whatsapp_chat.json')) : Promise.resolve(undefined),
    ]);

  const audioIndex: DrivePullResult['audioIndex'] = {};
  for (const af of audioFiles) {
    audioIndex[af.name] = {
      fileId: af.id,
      name: af.name,
      mimeType: af.mimeType,
      size: Number(af.size || 0),
    };
  }

  return {
    folderId: root.id,
    folderUrl: `https://drive.google.com/drive/folders/${root.id}`,
    words: wordsText ? parseWordsYaml(wordsText) : undefined,
    roots: rootsText ? parseRootsYaml(rootsText) : undefined,
    transcripts,
    attestations,
    speakers,
    igt,
    entryMeta,
    grammarSchema,
    staging,
    dismissed,
    whatsappMessages,
    audioIndex,
    rawTexts,
  };
}

/**
 * Fast synchronous deterministic 64-bit content fingerprint (dual 32-bit FNV-1a + length)
 * used to skip re-uploading unchanged curated, CLDF, and workbench files to Google Drive.
 */
export function hashDriveContent(str: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${str.length.toString(36)}_${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

export interface DriveSyncSnapshot {
  words: WordEntry[];
  roots: RootEntry[];
  transcripts: TranscriptRecording[];
  attestations: Attestation[];
  speakers: SpeakerProfile[];
  igt: IgtGloss[];
  entryMeta: EntryAcademicMeta[];
  grammarSchema?: GrammarSchema;
  staging: StagingCandidate[];
  dismissed: Array<{ key: string; category: string; created_at: string }>;
  whatsappMessages: WhatsAppMessage[];
  pendingAudio: Array<{ filename: string; blob: Blob; mimeType: string; bytes: number }>;
  lastSyncedHashes?: Record<string, string>;
  lastSyncedTexts?: Record<string, string>;
}

interface SyncTextFileSpec {
  key: string;
  label: string;
  planLabel: string;
  group: 'curated' | 'cldf' | 'workbench';
  folder: 'root' | 'glossary' | 'studio' | 'cldf' | 'workbench';
  name: string;
  content: string;
  mimeType: string;
  hash: string;
  audioDependent?: boolean;
}

function buildSnapshotTextFiles(
  snapshot: DriveSyncSnapshot,
  includeWorkbench: boolean,
  overrideTranscripts?: TranscriptRecording[],
  overrideAttestations?: Attestation[],
): SyncTextFileSpec[] {
  const transcripts = overrideTranscripts ?? snapshot.transcripts;
  const attestations = overrideAttestations ?? snapshot.attestations;
  const specs: SyncTextFileSpec[] = [];

  const pushSpec = (
    item: Omit<SyncTextFileSpec, 'hash'>,
  ) => {
    specs.push({ ...item, hash: hashDriveContent(item.content) });
  };

  pushSpec({
    key: 'glossary/words.yaml',
    label: `glossary/words.yaml (${snapshot.words.length}w)`,
    planLabel: `glossary/words.yaml (${snapshot.words.length} words)`,
    group: 'curated',
    folder: 'glossary',
    name: 'words.yaml',
    content: dumpCanonicalYaml(snapshot.words, false),
    mimeType: 'text/yaml',
  });
  pushSpec({
    key: 'glossary/roots.yaml',
    label: `glossary/roots.yaml (${snapshot.roots.length}r)`,
    planLabel: `glossary/roots.yaml (${snapshot.roots.length} roots)`,
    group: 'curated',
    folder: 'glossary',
    name: 'roots.yaml',
    content: dumpCanonicalYaml(snapshot.roots, true),
    mimeType: 'text/yaml',
  });
  pushSpec({
    key: 'CITATION.cff',
    label: 'CITATION.cff',
    planLabel: 'CITATION.cff',
    group: 'curated',
    folder: 'root',
    name: 'CITATION.cff',
    content: generateCitationCff(snapshot.words.length, snapshot.roots.length, 'Private Google Drive Vault'),
    mimeType: 'text/yaml',
  });
  pushSpec({
    key: 'README.md',
    label: 'README.md',
    planLabel: 'README.md',
    group: 'curated',
    folder: 'root',
    name: 'README.md',
    content: generateRepoReadme(
      snapshot.words.length,
      snapshot.roots.length,
      attestations.length,
      snapshot.igt.length,
    ),
    mimeType: 'text/markdown',
  });
  pushSpec({
    key: 'studio/transcripts.json',
    label: `studio/transcripts.json (${transcripts.length} clips)`,
    planLabel: `studio/transcripts.json (${transcripts.length} recordings)`,
    group: 'curated',
    folder: 'studio',
    name: 'transcripts.json',
    content: JSON.stringify(transcripts, null, 2) + '\n',
    mimeType: 'application/json',
    audioDependent: true,
  });
  pushSpec({
    key: 'studio/attestations.json',
    label: `studio/attestations.json (${attestations.length} cuts)`,
    planLabel: `studio/attestations.json (${attestations.length} audio cuts)`,
    group: 'curated',
    folder: 'studio',
    name: 'attestations.json',
    content: JSON.stringify(attestations, null, 2) + '\n',
    mimeType: 'application/json',
    audioDependent: true,
  });
  pushSpec({
    key: 'studio/speakers.json',
    label: `studio/speakers.json (${snapshot.speakers.length})`,
    planLabel: `studio/speakers.json (${snapshot.speakers.length} speakers)`,
    group: 'curated',
    folder: 'studio',
    name: 'speakers.json',
    content: JSON.stringify(snapshot.speakers, null, 2) + '\n',
    mimeType: 'application/json',
  });
  pushSpec({
    key: 'studio/igt.json',
    label: `studio/igt.json (${snapshot.igt.length})`,
    planLabel: `studio/igt.json (${snapshot.igt.length} Leipzig glosses)`,
    group: 'curated',
    folder: 'studio',
    name: 'igt.json',
    content: JSON.stringify(snapshot.igt, null, 2) + '\n',
    mimeType: 'application/json',
  });
  pushSpec({
    key: 'studio/academic_meta.json',
    label: `studio/academic_meta.json (${snapshot.entryMeta.length})`,
    planLabel: `studio/academic_meta.json (${snapshot.entryMeta.length} metadata records)`,
    group: 'curated',
    folder: 'studio',
    name: 'academic_meta.json',
    content: JSON.stringify(snapshot.entryMeta, null, 2) + '\n',
    mimeType: 'application/json',
  });
  if (snapshot.grammarSchema) {
    pushSpec({
      key: 'studio/grammar.json',
      label: `studio/grammar.json (${Object.keys(snapshot.grammarSchema.classes || {}).length} classes)`,
      planLabel: `studio/grammar.json (${Object.keys(snapshot.grammarSchema.classes || {}).length} verb classes)`,
      group: 'curated',
      folder: 'studio',
      name: 'grammar.json',
      content: JSON.stringify(snapshot.grammarSchema, null, 2) + '\n',
      mimeType: 'application/json',
    });
  }

  const cldfFiles = generateCldfPackageFiles(
    snapshot.words,
    snapshot.roots,
    attestations,
    snapshot.speakers,
    snapshot.igt,
    snapshot.entryMeta,
    false,
  );
  for (const f of cldfFiles) {
    const name = f.path.replace(/^cldf\//, '');
    const cleanPath = `cldf/${name}`;
    pushSpec({
      key: cleanPath,
      label: cleanPath,
      planLabel: cleanPath,
      group: 'cldf',
      folder: 'cldf',
      name,
      content: f.content,
      mimeType: name.endsWith('.json') ? 'application/json' : 'text/csv',
      audioDependent: name === 'attestations.csv' || name === 'media.csv',
    });
  }

  if (includeWorkbench) {
    pushSpec({
      key: 'workbench/staging.json',
      label: `workbench/staging.json (${snapshot.staging.length})`,
      planLabel: `workbench/staging.json (${snapshot.staging.length} staged items — excluded from exports)`,
      group: 'workbench',
      folder: 'workbench',
      name: 'staging.json',
      content: JSON.stringify(snapshot.staging, null, 2) + '\n',
      mimeType: 'application/json',
    });
    pushSpec({
      key: 'workbench/dismissed.json',
      label: `workbench/dismissed.json (${snapshot.dismissed.length})`,
      planLabel: `workbench/dismissed.json (${snapshot.dismissed.length} detector flags — excluded from exports)`,
      group: 'workbench',
      folder: 'workbench',
      name: 'dismissed.json',
      content: JSON.stringify(snapshot.dismissed, null, 2) + '\n',
      mimeType: 'application/json',
    });
    pushSpec({
      key: 'workbench/whatsapp_chat.json',
      label: `workbench/whatsapp_chat.json (${snapshot.whatsappMessages.length})`,
      planLabel: `workbench/whatsapp_chat.json (${snapshot.whatsappMessages.length} chat messages — excluded from exports)`,
      group: 'workbench',
      folder: 'workbench',
      name: 'whatsapp_chat.json',
      content: JSON.stringify(snapshot.whatsappMessages, null, 2) + '\n',
      mimeType: 'application/json',
    });
  }

  return specs;
}

function isSpecDirty(
  spec: SyncTextFileSpec,
  lastHashes: Record<string, string>,
  isNewVault: boolean,
  hasPendingAudio: boolean,
): boolean {
  if (isNewVault) return true;
  if (hasPendingAudio && spec.audioDependent) return true;
  const prev = lastHashes[spec.key];
  return !prev || prev !== spec.hash;
}

// Build exact human-readable plan BEFORE asking user confirmation (diffing unchanged files!)
export function buildDriveSyncPlan(
  snapshot: DriveSyncSnapshot,
  isNewVault: boolean,
  includeWorkbench: boolean,
): DriveSyncPlan {
  const lastHashes = snapshot.lastSyncedHashes || {};
  const hasPendingAudio = snapshot.pendingAudio.length > 0;
  const specs = buildSnapshotTextFiles(snapshot, includeWorkbench);

  const curatedFiles: string[] = [];
  const workbenchFiles: string[] = [];
  let changedCldfCount = 0;
  let skippedUnchangedCount = 0;

  for (const spec of specs) {
    const dirty = isSpecDirty(spec, lastHashes, isNewVault, hasPendingAudio);
    if (!dirty) {
      skippedUnchangedCount++;
      continue;
    }
    if (spec.group === 'curated') {
      curatedFiles.push(spec.planLabel);
    } else if (spec.group === 'cldf') {
      changedCldfCount++;
    } else if (spec.group === 'workbench') {
      workbenchFiles.push(spec.planLabel);
    }
  }

  if (changedCldfCount > 0) {
    curatedFiles.push(`cldf/* (${changedCldfCount} changed W3C CLDF table${changedCldfCount === 1 ? '' : 's'})`);
  }

  return {
    folderName: DRIVE_VAULT_FOLDER_NAME,
    isNewVault,
    includeWorkbench,
    curatedFiles,
    workbenchFiles,
    audioUploads: snapshot.pendingAudio.map((a) => ({
      filename: a.filename,
      bytes: a.bytes,
      mimeType: a.mimeType,
    })),
    skippedUnchangedCount,
  };
}

/**
 * Build structured semantic + unified line-by-line diff report for changed sync files.
 */
export function buildDriveSyncDiff(
  snapshot: DriveSyncSnapshot,
  isNewVault: boolean,
  includeWorkbench: boolean,
  overrideBaselineTexts?: Record<string, string>,
  source: SyncDiffReport['source'] = 'local-baseline',
): SyncDiffReport {
  const lastHashes = snapshot.lastSyncedHashes || {};
  const hasPendingAudio = snapshot.pendingAudio.length > 0;
  const specs = buildSnapshotTextFiles(snapshot, includeWorkbench);
  const baseline = overrideBaselineTexts ?? snapshot.lastSyncedTexts ?? {};

  return buildSyncDiffReport(
    specs.map((s) => ({
      key: s.key,
      label: s.label,
      group: s.group,
      content: s.content,
      dirty: overrideBaselineTexts
        ? baseline[s.key] !== s.content
        : isSpecDirty(s, lastHashes, isNewVault, hasPendingAudio),
    })),
    baseline,
    source,
  );
}

export function getDirtyDriveFileKeys(
  snapshot: DriveSyncSnapshot,
  isNewVault: boolean,
  includeWorkbench: boolean,
): string[] {
  const lastHashes = snapshot.lastSyncedHashes || {};
  const hasPendingAudio = snapshot.pendingAudio.length > 0;
  const specs = buildSnapshotTextFiles(snapshot, includeWorkbench);
  return specs
    .filter((s) => isSpecDirty(s, lastHashes, isNewVault, hasPendingAudio))
    .map((s) => s.key);
}

// Exact per-file checklist for live background progress UI (only includes files expected to upload!)
export function buildDriveSyncFileList(
  snapshot: DriveSyncSnapshot,
  includeWorkbench: boolean,
): DriveSyncFileItem[] {
  const items: DriveSyncFileItem[] = [];
  const lastHashes = snapshot.lastSyncedHashes || {};
  const hasPendingAudio = snapshot.pendingAudio.length > 0;

  for (const clip of snapshot.pendingAudio) {
    items.push({
      key: `audio/${clip.filename}`,
      label: `audio/${clip.filename}`,
      group: 'audio',
      bytes: clip.bytes,
      status: 'pending',
    });
  }

  const specs = buildSnapshotTextFiles(snapshot, includeWorkbench);
  for (const spec of specs) {
    if (!isSpecDirty(spec, lastHashes, false, hasPendingAudio)) continue;
    items.push({
      key: spec.key,
      label: spec.label,
      group: spec.group,
      status: 'pending',
    });
  }

  return items;
}

// Execute Drive sync ONLY after explicit user confirmation in DriveConfirmModal!
export async function executeDriveSync(
  snapshot: DriveSyncSnapshot,
  includeWorkbench: boolean,
  onProgress?: (label: string) => void,
  onFileUpdate?: (key: string, status: DriveSyncFileItem['status'], error?: string) => void,
  signal?: AbortSignal,
): Promise<{
  folderId: string;
  folderUrl: string;
  syncedAt: string;
  uploadedAudio: Record<string, { fileId: string; name: string; mimeType: string; size: number }>;
  syncedFileHashes: Record<string, string>;
  syncedFileTexts: Record<string, string>;
  uploadedCount: number;
  skippedCount: number;
}> {
  throwIfAborted(signal);
  const prevHashes = snapshot.lastSyncedHashes || {};
  const syncedFileHashes: Record<string, string> = { ...prevHashes };
  const syncedFileTexts: Record<string, string> = { ...(snapshot.lastSyncedTexts || {}) };
  let completedFiles = 0;
  let uploadedCount = 0;
  let skippedCount = 0;
  let totalPlannedUploads = 0;
  let activeWorkers = 0;

  const formatProgress = (label: string) => {
    const denom = Math.max(totalPlannedUploads, completedFiles, 1);
    return activeWorkers > 1
      ? `${completedFiles}/${denom} · ${activeWorkers} workers · ${label}`
      : `${completedFiles}/${denom} · ${label}`;
  };

  const trackUpload = async <T,>(key: string, displayLabel: string, fn: () => Promise<T>): Promise<T> => {
    throwIfAborted(signal);
    activeWorkers++;
    onFileUpdate?.(key, 'uploading');
    onProgress?.(formatProgress(displayLabel));
    try {
      const res = await fn();
      completedFiles++;
      uploadedCount++;
      onFileUpdate?.(key, 'done');
      onProgress?.(formatProgress(displayLabel));
      return res;
    } catch (err) {
      const msg = isAbortError(err) ? 'Cancelled' : err instanceof Error ? err.message : String(err);
      onFileUpdate?.(key, 'error', msg);
      throw err;
    } finally {
      activeWorkers = Math.max(0, activeWorkers - 1);
    }
  };

  onProgress?.('Opening Drive vault & checking changed files…');
  const root = await ensureFolder(DRIVE_VAULT_FOLDER_NAME, undefined, signal);
  const [glossaryDir, studioDir, cldfDir, audioDir, workbenchDir] = await Promise.all([
    ensureFolder('glossary', root.id, signal),
    ensureFolder('studio', root.id, signal),
    ensureFolder('cldf', root.id, signal),
    ensureFolder('audio', root.id, signal),
    includeWorkbench ? ensureFolder('workbench', root.id, signal) : Promise.resolve(null),
  ]);

  const [rootList, glossaryList, studioList, cldfList, audioList, workbenchList] = await Promise.all([
    listFolderFiles(root.id, signal),
    listFolderFiles(glossaryDir.id, signal),
    listFolderFiles(studioDir.id, signal),
    listFolderFiles(cldfDir.id, signal),
    listFolderFiles(audioDir.id, signal),
    workbenchDir ? listFolderFiles(workbenchDir.id, signal) : Promise.resolve([]),
  ]);

  const idMap = (list: DriveFileEntry[]) => new Map(list.map((f) => [f.name, f.id]));
  const folderIdMap: Record<SyncTextFileSpec['folder'], string | null> = {
    root: root.id,
    glossary: glossaryDir.id,
    studio: studioDir.id,
    cldf: cldfDir.id,
    workbench: workbenchDir?.id || null,
  };
  const existingIdMaps: Record<SyncTextFileSpec['folder'], Map<string, string>> = {
    root: idMap(rootList),
    glossary: idMap(glossaryList),
    studio: idMap(studioList),
    cldf: idMap(cldfList),
    workbench: idMap(workbenchList),
  };
  const audioEntryMap = new Map(audioList.map((f) => [f.name, f]));

  const uploadedAudio: Record<string, { fileId: string; name: string; mimeType: string; size: number }> = {};
  for (const af of audioList) {
    uploadedAudio[af.name] = {
      fileId: af.id,
      name: af.name,
      mimeType: af.mimeType,
      size: Number(af.size || 0),
    };
  }

  type UploadJob = { key: string; label: string; run: () => Promise<void> };
  const phase1Jobs: UploadJob[] = [];

  for (const clip of snapshot.pendingAudio) {
    const existing = audioEntryMap.get(clip.filename);
    const existingSize = existing?.size != null ? Number(existing.size) : -1;
    // Skip re-uploading audio files that already exist on Drive with the exact same byte size
    if (existing && existingSize > 0 && existingSize === clip.bytes) {
      skippedCount++;
      onFileUpdate?.(`audio/${clip.filename}`, 'done');
      uploadedAudio[clip.filename] = {
        fileId: existing.id,
        name: existing.name,
        mimeType: existing.mimeType,
        size: existingSize,
      };
      continue;
    }
    phase1Jobs.push({
      key: `audio/${clip.filename}`,
      label: clip.filename,
      run: async () => {
        const saved = await upsertFileBlob(
          audioDir.id,
          clip.filename,
          clip.blob,
          clip.mimeType || 'audio/webm',
          existing?.id,
          signal,
        );
        uploadedAudio[clip.filename] = {
          fileId: saved.id,
          name: saved.name,
          mimeType: saved.mimeType,
          size: clip.bytes,
        };
      },
    });
  }

  // Stage 1: Queue only changed OR missing-on-Drive non-audio-dependent text files
  const preSpecs = buildSnapshotTextFiles(snapshot, includeWorkbench);
  const nonAudioSpecs = preSpecs.filter((s) => !s.audioDependent && s.group !== 'cldf');
  for (const spec of nonAudioSpecs) {
    const parentId = folderIdMap[spec.folder];
    if (!parentId) continue;
    const existingId = existingIdMaps[spec.folder].get(spec.name);
    if (existingId && prevHashes[spec.key] === spec.hash) {
      syncedFileHashes[spec.key] = spec.hash;
      syncedFileTexts[spec.key] = spec.content;
      skippedCount++;
      onFileUpdate?.(spec.key, 'done');
      continue;
    }
    phase1Jobs.push({
      key: spec.key,
      label: spec.key,
      run: async () => {
        await upsertFileBlob(parentId, spec.name, spec.content, spec.mimeType, existingId, signal);
        syncedFileHashes[spec.key] = spec.hash;
        syncedFileTexts[spec.key] = spec.content;
      },
    });
  }

  // Estimate total uploads so progress denominator reflects actual uploads (not skipped unchanged files)
  totalPlannedUploads = phase1Jobs.length;
  if (phase1Jobs.length > 0) {
    onProgress?.(
      `0/${totalPlannedUploads} · Uploading ${phase1Jobs.length} changed file${phase1Jobs.length === 1 ? '' : 's'} (${Math.min(DRIVE_UPLOAD_CONCURRENCY, phase1Jobs.length)} workers)…`,
    );
    await runWithWorkers(
      phase1Jobs,
      DRIVE_UPLOAD_CONCURRENCY,
      async (job) => {
        await trackUpload(job.key, job.label, job.run);
      },
      signal,
    );
  }

  throwIfAborted(signal);

  // Enrich transcripts (including per-segment WhatsApp clips) and attestations with Drive file IDs
  const lookupUploadedId = (raw?: string): string | undefined => {
    if (!raw) return undefined;
    const cleaned = raw.startsWith('local_audio:') ? raw.slice(12) : raw;
    const base = cleaned.split(/[\\/]/).pop() || cleaned;
    return uploadedAudio[cleaned]?.fileId || uploadedAudio[base]?.fileId;
  };

  const syncedTranscripts = snapshot.transcripts.map((tr) => {
    const recDriveId = lookupUploadedId(tr.local_filename || tr.audio_url) || tr.driveFileId;
    let segChanged = false;
    const nextSegs = (tr.segments || []).map((seg) => {
      const segHit =
        lookupUploadedId(seg.local_filename) ||
        lookupUploadedId(seg.audio_file) ||
        lookupUploadedId(seg.audio_url);
      if (segHit && seg.driveFileId !== segHit) {
        segChanged = true;
        return { ...seg, driveFileId: segHit };
      }
      return seg;
    });
    if (recDriveId !== tr.driveFileId || segChanged) {
      return { ...tr, driveFileId: recDriveId, segments: segChanged ? nextSegs : tr.segments };
    }
    return tr;
  });

  const syncedAttestations = snapshot.attestations.map((att) => {
    const hitId = lookupUploadedId(att.audioFilename || att.audioUrl);
    return hitId ? { ...att, driveFileId: hitId } : att;
  });

  // Stage 2: Only upload changed OR missing-on-Drive audio-dependent manifests & CLDF tables
  const postSpecs = buildSnapshotTextFiles(snapshot, includeWorkbench, syncedTranscripts, syncedAttestations);
  const phase2Specs = postSpecs.filter((s) => s.audioDependent || s.group === 'cldf');
  const phase2Jobs: UploadJob[] = [];

  for (const spec of phase2Specs) {
    const parentId = folderIdMap[spec.folder];
    if (!parentId) continue;
    const existingId = existingIdMaps[spec.folder].get(spec.name);
    if (existingId && prevHashes[spec.key] === spec.hash) {
      syncedFileHashes[spec.key] = spec.hash;
      syncedFileTexts[spec.key] = spec.content;
      skippedCount++;
      onFileUpdate?.(spec.key, 'done');
      continue;
    }
    phase2Jobs.push({
      key: spec.key,
      label: spec.key,
      run: async () => {
        await upsertFileBlob(parentId, spec.name, spec.content, spec.mimeType, existingId, signal);
        syncedFileHashes[spec.key] = spec.hash;
        syncedFileTexts[spec.key] = spec.content;
      },
    });
  }

  totalPlannedUploads = completedFiles + phase2Jobs.length;
  if (phase2Jobs.length > 0) {
    await runWithWorkers(
      phase2Jobs,
      DRIVE_UPLOAD_CONCURRENCY,
      async (job) => {
        await trackUpload(job.key, job.label, job.run);
      },
      signal,
    );
  }

  return {
    folderId: root.id,
    folderUrl: `https://drive.google.com/drive/folders/${root.id}`,
    syncedAt: new Date().toISOString(),
    uploadedAudio,
    syncedFileHashes,
    syncedFileTexts,
    uploadedCount,
    skippedCount,
  };
}
