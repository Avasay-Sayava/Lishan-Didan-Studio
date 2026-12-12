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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithDriveRetry(
  url: string,
  buildInit: (token: string) => RequestInit,
  errorLabel: string,
): Promise<Response> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= DRIVE_MAX_RETRIES; attempt++) {
    const token = requireToken();
    try {
      const res = await fetch(url, buildInit(token));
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
          await sleep(backoffMs);
          continue;
        }
      }
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`${errorLabel} (HTTP ${res.status}): ${txt.slice(0, 200)}`);
      }
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Never retry auth expiration or permanent 4xx errors
      if (/session expired|Sign in with Google Drive|HTTP 4(?!29)\d\d/i.test(msg)) {
        throw err instanceof Error ? err : new Error(msg);
      }
      lastError = err instanceof Error ? err : new Error(msg);
      if (attempt < DRIVE_MAX_RETRIES) {
        const backoffMs = Math.min(8000, 400 * Math.pow(2, attempt) + Math.floor(Math.random() * 250));
        await sleep(backoffMs);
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
): Promise<void> {
  if (!items.length) return;
  let nextIdx = 0;
  let firstError: unknown = null;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  const workers = Array.from({ length: workerCount }, async (_, workerIndex) => {
    while (!firstError) {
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

async function driveJson<T>(url: string, init?: RequestInit): Promise<T> {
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
  );
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function escDriveQ(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function findFolder(name: string, parentId?: string): Promise<DriveFileEntry | null> {
  const parentClause = parentId ? ` and '${escDriveQ(parentId)}' in parents` : '';
  const q = `mimeType = 'application/vnd.google-apps.folder' and name = '${escDriveQ(name)}' and trashed = false${parentClause}`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,modifiedTime)&pageSize=5`;
  const data = await driveJson<{ files?: DriveFileEntry[] }>(url);
  return data.files?.[0] || null;
}

async function createFolder(name: string, parentId?: string): Promise<DriveFileEntry> {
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
  );
}

async function ensureFolder(name: string, parentId?: string): Promise<DriveFileEntry> {
  const existing = await findFolder(name, parentId);
  if (existing) return existing;
  return createFolder(name, parentId);
}

async function listFolderFiles(folderId: string): Promise<DriveFileEntry[]> {
  const q = `'${escDriveQ(folderId)}' in parents and trashed = false`;
  const out: DriveFileEntry[] = [];
  let pageToken = '';
  do {
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=nextPageToken,files(id,name,mimeType,modifiedTime,size)&pageSize=1000${
      pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
    }`;
    const data = await driveJson<{ files?: DriveFileEntry[]; nextPageToken?: string }>(url);
    out.push(...(data.files || []));
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return out;
}

async function downloadFileText(fileId: string): Promise<string> {
  const res = await fetchWithDriveRetry(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    (token) => ({ headers: { Authorization: `Bearer ${token}` } }),
    'Could not download Drive file',
  );
  return res.text();
}

export async function downloadDriveAudioBlob(fileId: string): Promise<Blob> {
  const res = await fetchWithDriveRetry(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    (token) => ({ headers: { Authorization: `Bearer ${token}` } }),
    'Could not stream audio from Google Drive',
  );
  return res.blob();
}

async function upsertFileBlob(
  parentId: string,
  name: string,
  content: Blob | string,
  mimeType: string,
  existingId?: string,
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
  );
  return (await res.json()) as DriveFileEntry;
}

// Read-only vault inspection (safe without confirmation dialog)
export async function inspectDriveVault(): Promise<DriveVaultInfo> {
  const root = await findFolder(DRIVE_VAULT_FOLDER_NAME);
  if (!root) {
    return {
      exists: false,
      curatedFileCount: 0,
      audioFileCount: 0,
      hasWorkbench: false,
    };
  }
  const topFiles = await listFolderFiles(root.id);
  const sub = new Map(topFiles.map((f) => [f.name, f]));
  const [glossaryFiles, studioFiles, audioFiles, workbenchFiles] = await Promise.all([
    sub.get('glossary') ? listFolderFiles(sub.get('glossary')!.id) : Promise.resolve([]),
    sub.get('studio') ? listFolderFiles(sub.get('studio')!.id) : Promise.resolve([]),
    sub.get('audio') ? listFolderFiles(sub.get('audio')!.id) : Promise.resolve([]),
    sub.get('workbench') ? listFolderFiles(sub.get('workbench')!.id) : Promise.resolve([]),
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
  staging?: StagingCandidate[];
  dismissed?: Array<{ key: string; category: string; created_at: string }>;
  whatsappMessages?: WhatsAppMessage[];
  audioIndex: Record<string, { fileId: string; name: string; mimeType: string; size: number }>;
}

// Read-only pull from user's private Google Drive vault
export async function pullFromDriveVault(includeWorkbench = true): Promise<DrivePullResult> {
  const root = await findFolder(DRIVE_VAULT_FOLDER_NAME);
  if (!root) {
    throw new Error(`No "${DRIVE_VAULT_FOLDER_NAME}" folder exists in your Google Drive yet. Load your files and click Sync to Drive to create it.`);
  }
  const top = await listFolderFiles(root.id);
  const sub = new Map(top.map((f) => [f.name, f]));

  const [glossaryFiles, studioFiles, audioFiles, workbenchFiles] = await Promise.all([
    sub.get('glossary') ? listFolderFiles(sub.get('glossary')!.id) : Promise.resolve([]),
    sub.get('studio') ? listFolderFiles(sub.get('studio')!.id) : Promise.resolve([]),
    sub.get('audio') ? listFolderFiles(sub.get('audio')!.id) : Promise.resolve([]),
    includeWorkbench && sub.get('workbench') ? listFolderFiles(sub.get('workbench')!.id) : Promise.resolve([]),
  ]);

  const byName = (list: DriveFileEntry[]) => new Map(list.map((f) => [f.name, f]));
  const gMap = byName(glossaryFiles);
  const sMap = byName(studioFiles);
  const wMap = byName(workbenchFiles);

  const readJson = async <T,>(entry?: DriveFileEntry): Promise<T | undefined> => {
    if (!entry) return undefined;
    try {
      const txt = await downloadFileText(entry.id);
      return JSON.parse(txt) as T;
    } catch {
      return undefined;
    }
  };

  const [wordsText, rootsText, transcripts, attestations, speakers, igt, entryMeta, staging, dismissed, whatsappMessages] =
    await Promise.all([
      gMap.get('words.yaml') ? downloadFileText(gMap.get('words.yaml')!.id) : Promise.resolve(undefined),
      gMap.get('roots.yaml') ? downloadFileText(gMap.get('roots.yaml')!.id) : Promise.resolve(undefined),
      readJson<TranscriptRecording[]>(sMap.get('transcripts.json')),
      readJson<Attestation[]>(sMap.get('attestations.json')),
      readJson<SpeakerProfile[]>(sMap.get('speakers.json')),
      readJson<IgtGloss[]>(sMap.get('igt.json')),
      readJson<EntryAcademicMeta[]>(sMap.get('academic_meta.json')),
      includeWorkbench ? readJson<StagingCandidate[]>(wMap.get('staging.json')) : Promise.resolve(undefined),
      includeWorkbench
        ? readJson<Array<{ key: string; category: string; created_at: string }>>(wMap.get('dismissed.json'))
        : Promise.resolve(undefined),
      includeWorkbench ? readJson<WhatsAppMessage[]>(wMap.get('whatsapp_chat.json')) : Promise.resolve(undefined),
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
    staging,
    dismissed,
    whatsappMessages,
    audioIndex,
  };
}

export interface DriveSyncSnapshot {
  words: WordEntry[];
  roots: RootEntry[];
  transcripts: TranscriptRecording[];
  attestations: Attestation[];
  speakers: SpeakerProfile[];
  igt: IgtGloss[];
  entryMeta: EntryAcademicMeta[];
  staging: StagingCandidate[];
  dismissed: Array<{ key: string; category: string; created_at: string }>;
  whatsappMessages: WhatsAppMessage[];
  pendingAudio: Array<{ filename: string; blob: Blob; mimeType: string; bytes: number }>;
}

// Build exact human-readable plan BEFORE asking user confirmation
export function buildDriveSyncPlan(
  snapshot: DriveSyncSnapshot,
  isNewVault: boolean,
  includeWorkbench: boolean,
): DriveSyncPlan {
  const curatedFiles = [
    `glossary/words.yaml (${snapshot.words.length} words)`,
    `glossary/roots.yaml (${snapshot.roots.length} roots)`,
    `studio/transcripts.json (${snapshot.transcripts.length} recordings)`,
    `studio/attestations.json (${snapshot.attestations.length} audio cuts)`,
    `studio/speakers.json (${snapshot.speakers.length} speakers)`,
    `studio/igt.json (${snapshot.igt.length} Leipzig glosses)`,
    `studio/academic_meta.json (${snapshot.entryMeta.length} metadata records)`,
    'cldf/* (W3C CSVW CLDF v1.0 tables)',
    'CITATION.cff & README.md',
  ];

  const workbenchFiles = includeWorkbench
    ? [
        `workbench/staging.json (${snapshot.staging.length} staged items — excluded from exports)`,
        `workbench/dismissed.json (${snapshot.dismissed.length} detector flags — excluded from exports)`,
        `workbench/whatsapp_chat.json (${snapshot.whatsappMessages.length} chat messages — excluded from exports)`,
      ]
    : [];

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
  };
}

// Exact per-file checklist for live background progress UI
export function buildDriveSyncFileList(
  snapshot: DriveSyncSnapshot,
  includeWorkbench: boolean,
): DriveSyncFileItem[] {
  const items: DriveSyncFileItem[] = [];

  for (const clip of snapshot.pendingAudio) {
    items.push({
      key: `audio/${clip.filename}`,
      label: `audio/${clip.filename}`,
      group: 'audio',
      bytes: clip.bytes,
      status: 'pending',
    });
  }

  const curated: Array<[string, string]> = [
    ['glossary/words.yaml', `glossary/words.yaml (${snapshot.words.length}w)`],
    ['glossary/roots.yaml', `glossary/roots.yaml (${snapshot.roots.length}r)`],
    ['CITATION.cff', 'CITATION.cff'],
    ['README.md', 'README.md'],
    ['studio/transcripts.json', `studio/transcripts.json (${snapshot.transcripts.length} clips)`],
    ['studio/attestations.json', `studio/attestations.json (${snapshot.attestations.length} cuts)`],
    ['studio/speakers.json', `studio/speakers.json (${snapshot.speakers.length})`],
    ['studio/igt.json', `studio/igt.json (${snapshot.igt.length})`],
    ['studio/academic_meta.json', `studio/academic_meta.json (${snapshot.entryMeta.length})`],
  ];
  for (const [key, label] of curated) {
    items.push({ key, label, group: 'curated', status: 'pending' });
  }

  const cldfFiles = generateCldfPackageFiles(
    snapshot.words,
    snapshot.roots,
    snapshot.attestations,
    snapshot.speakers,
    snapshot.igt,
    snapshot.entryMeta,
    false,
  );
  for (const f of cldfFiles) {
    const cleanPath = f.path.startsWith('cldf/') ? f.path : `cldf/${f.path}`;
    items.push({ key: cleanPath, label: cleanPath, group: 'cldf', status: 'pending' });
  }

  if (includeWorkbench) {
    items.push({
      key: 'workbench/staging.json',
      label: `workbench/staging.json (${snapshot.staging.length})`,
      group: 'workbench',
      status: 'pending',
    });
    items.push({
      key: 'workbench/dismissed.json',
      label: `workbench/dismissed.json (${snapshot.dismissed.length})`,
      group: 'workbench',
      status: 'pending',
    });
    items.push({
      key: 'workbench/whatsapp_chat.json',
      label: `workbench/whatsapp_chat.json (${snapshot.whatsappMessages.length})`,
      group: 'workbench',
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
): Promise<{
  folderId: string;
  folderUrl: string;
  syncedAt: string;
  uploadedAudio: Record<string, { fileId: string; name: string; mimeType: string; size: number }>;
}> {
  const cldfPreview = generateCldfPackageFiles(
    snapshot.words,
    snapshot.roots,
    snapshot.attestations,
    snapshot.speakers,
    snapshot.igt,
    snapshot.entryMeta,
    false,
  );
  const totalFiles =
    snapshot.pendingAudio.length + 9 + cldfPreview.length + (includeWorkbench ? 3 : 0);
  let completedFiles = 0;
  let activeWorkers = 0;

  const formatProgress = (label: string) =>
    activeWorkers > 1
      ? `${completedFiles}/${totalFiles} · ${activeWorkers} workers · ${label}`
      : `${completedFiles}/${totalFiles} · ${label}`;

  const trackUpload = async <T,>(key: string, displayLabel: string, fn: () => Promise<T>): Promise<T> => {
    activeWorkers++;
    onFileUpdate?.(key, 'uploading');
    onProgress?.(formatProgress(displayLabel));
    try {
      const res = await fn();
      completedFiles++;
      onFileUpdate?.(key, 'done');
      onProgress?.(formatProgress(displayLabel));
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onFileUpdate?.(key, 'error', msg);
      throw err;
    } finally {
      activeWorkers = Math.max(0, activeWorkers - 1);
    }
  };

  onProgress?.(`0/${totalFiles} · Opening Drive vault folder…`);
  const root = await ensureFolder(DRIVE_VAULT_FOLDER_NAME);
  const [glossaryDir, studioDir, cldfDir, audioDir, workbenchDir] = await Promise.all([
    ensureFolder('glossary', root.id),
    ensureFolder('studio', root.id),
    ensureFolder('cldf', root.id),
    ensureFolder('audio', root.id),
    includeWorkbench ? ensureFolder('workbench', root.id) : Promise.resolve(null),
  ]);

  const [rootList, glossaryList, studioList, cldfList, audioList, workbenchList] = await Promise.all([
    listFolderFiles(root.id),
    listFolderFiles(glossaryDir.id),
    listFolderFiles(studioDir.id),
    listFolderFiles(cldfDir.id),
    listFolderFiles(audioDir.id),
    workbenchDir ? listFolderFiles(workbenchDir.id) : Promise.resolve([]),
  ]);

  const idMap = (list: DriveFileEntry[]) => new Map(list.map((f) => [f.name, f.id]));
  const rootIds = idMap(rootList);
  const glossaryIds = idMap(glossaryList);
  const studioIds = idMap(studioList);
  const cldfIds = idMap(cldfList);
  const audioEntryMap = new Map(audioList.map((f) => [f.name, f]));
  const workbenchIds = idMap(workbenchList);

  const uploadedAudio: Record<string, { fileId: string; name: string; mimeType: string; size: number }> = {};
  for (const af of audioList) {
    uploadedAudio[af.name] = {
      fileId: af.id,
      name: af.name,
      mimeType: af.mimeType,
      size: Number(af.size || 0),
    };
  }

  // Stage 1 (Parallel Pool): Upload new/changed audio clips AND all non-audio-dependent curated/workbench files together!
  type UploadJob = { key: string; label: string; run: () => Promise<void> };
  const phase1Jobs: UploadJob[] = [];

  for (const clip of snapshot.pendingAudio) {
    const existing = audioEntryMap.get(clip.filename);
    const existingSize = existing?.size != null ? Number(existing.size) : -1;
    // Skip re-uploading audio files that already exist on Drive with the exact same byte size
    if (existing && existingSize > 0 && existingSize === clip.bytes) {
      completedFiles++;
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

  // Non-audio-dependent files can upload concurrently with audio in the same parallel worker pool
  phase1Jobs.push(
    {
      key: 'glossary/words.yaml',
      label: 'glossary/words.yaml',
      run: async () => {
        await upsertFileBlob(
          glossaryDir.id,
          'words.yaml',
          dumpCanonicalYaml(snapshot.words, false),
          'text/yaml',
          glossaryIds.get('words.yaml'),
        );
      },
    },
    {
      key: 'glossary/roots.yaml',
      label: 'glossary/roots.yaml',
      run: async () => {
        await upsertFileBlob(
          glossaryDir.id,
          'roots.yaml',
          dumpCanonicalYaml(snapshot.roots, true),
          'text/yaml',
          glossaryIds.get('roots.yaml'),
        );
      },
    },
    {
      key: 'CITATION.cff',
      label: 'CITATION.cff',
      run: async () => {
        await upsertFileBlob(
          root.id,
          'CITATION.cff',
          generateCitationCff(snapshot.words.length, snapshot.roots.length, 'Private Google Drive Vault'),
          'text/yaml',
          rootIds.get('CITATION.cff'),
        );
      },
    },
    {
      key: 'README.md',
      label: 'README.md',
      run: async () => {
        await upsertFileBlob(
          root.id,
          'README.md',
          generateRepoReadme(
            snapshot.words.length,
            snapshot.roots.length,
            snapshot.attestations.length,
            snapshot.igt.length,
          ),
          'text/markdown',
          rootIds.get('README.md'),
        );
      },
    },
    {
      key: 'studio/speakers.json',
      label: 'studio/speakers.json',
      run: async () => {
        await upsertFileBlob(
          studioDir.id,
          'speakers.json',
          JSON.stringify(snapshot.speakers, null, 2) + '\n',
          'application/json',
          studioIds.get('speakers.json'),
        );
      },
    },
    {
      key: 'studio/igt.json',
      label: 'studio/igt.json',
      run: async () => {
        await upsertFileBlob(
          studioDir.id,
          'igt.json',
          JSON.stringify(snapshot.igt, null, 2) + '\n',
          'application/json',
          studioIds.get('igt.json'),
        );
      },
    },
    {
      key: 'studio/academic_meta.json',
      label: 'studio/academic_meta.json',
      run: async () => {
        await upsertFileBlob(
          studioDir.id,
          'academic_meta.json',
          JSON.stringify(snapshot.entryMeta, null, 2) + '\n',
          'application/json',
          studioIds.get('academic_meta.json'),
        );
      },
    },
  );

  if (includeWorkbench && workbenchDir) {
    phase1Jobs.push(
      {
        key: 'workbench/staging.json',
        label: 'workbench/staging.json',
        run: async () => {
          await upsertFileBlob(
            workbenchDir.id,
            'staging.json',
            JSON.stringify(snapshot.staging, null, 2) + '\n',
            'application/json',
            workbenchIds.get('staging.json'),
          );
        },
      },
      {
        key: 'workbench/dismissed.json',
        label: 'workbench/dismissed.json',
        run: async () => {
          await upsertFileBlob(
            workbenchDir.id,
            'dismissed.json',
            JSON.stringify(snapshot.dismissed, null, 2) + '\n',
            'application/json',
            workbenchIds.get('dismissed.json'),
          );
        },
      },
      {
        key: 'workbench/whatsapp_chat.json',
        label: 'workbench/whatsapp_chat.json',
        run: async () => {
          await upsertFileBlob(
            workbenchDir.id,
            'whatsapp_chat.json',
            JSON.stringify(snapshot.whatsappMessages, null, 2) + '\n',
            'application/json',
            workbenchIds.get('whatsapp_chat.json'),
          );
        },
      },
    );
  }

  onProgress?.(`${completedFiles}/${totalFiles} · Starting ${Math.min(DRIVE_UPLOAD_CONCURRENCY, Math.max(1, phase1Jobs.length))} parallel workers…`);
  await runWithWorkers(phase1Jobs, DRIVE_UPLOAD_CONCURRENCY, async (job) => {
    await trackUpload(job.key, job.label, job.run);
  });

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

  // Stage 2 (Parallel Pool): Upload audio-dependent manifests (transcripts, attestations, CLDF tables)
  const cldfFiles = generateCldfPackageFiles(
    snapshot.words,
    snapshot.roots,
    syncedAttestations,
    snapshot.speakers,
    snapshot.igt,
    snapshot.entryMeta,
    false,
  );

  const phase2Jobs: UploadJob[] = [
    {
      key: 'studio/transcripts.json',
      label: 'studio/transcripts.json',
      run: async () => {
        await upsertFileBlob(
          studioDir.id,
          'transcripts.json',
          JSON.stringify(syncedTranscripts, null, 2) + '\n',
          'application/json',
          studioIds.get('transcripts.json'),
        );
      },
    },
    {
      key: 'studio/attestations.json',
      label: 'studio/attestations.json',
      run: async () => {
        await upsertFileBlob(
          studioDir.id,
          'attestations.json',
          JSON.stringify(syncedAttestations, null, 2) + '\n',
          'application/json',
          studioIds.get('attestations.json'),
        );
      },
    },
    ...cldfFiles.map((f) => {
      const name = f.path.replace(/^cldf\//, '');
      const cleanKey = `cldf/${name}`;
      const mime = name.endsWith('.json') ? 'application/json' : 'text/csv';
      return {
        key: cleanKey,
        label: cleanKey,
        run: async () => {
          await upsertFileBlob(cldfDir.id, name, f.content, mime, cldfIds.get(name));
        },
      };
    }),
  ];

  await runWithWorkers(phase2Jobs, DRIVE_UPLOAD_CONCURRENCY, async (job) => {
    await trackUpload(job.key, job.label, job.run);
  });

  return {
    folderId: root.id,
    folderUrl: `https://drive.google.com/drive/folders/${root.id}`,
    syncedAt: new Date().toISOString(),
    uploadedAudio,
  };
}
