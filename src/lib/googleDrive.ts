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

async function driveJson<T>(url: string, init?: RequestInit): Promise<T> {
  const token = requireToken();
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init?.headers || {}),
    },
  });
  if (res.status === 401) {
    cachedAccessToken = null;
    throw new Error('Your Google Drive session expired. Please click "Sign in with Google" again.');
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Google Drive error (HTTP ${res.status}): ${txt.slice(0, 200)}`);
  }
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
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=nextPageToken,files(id,name,mimeType,modifiedTime,size)&pageSize=200${
      pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
    }`;
    const data = await driveJson<{ files?: DriveFileEntry[]; nextPageToken?: string }>(url);
    out.push(...(data.files || []));
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return out;
}

async function downloadFileText(fileId: string): Promise<string> {
  const token = requireToken();
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    cachedAccessToken = null;
    throw new Error('Your Google Drive session expired. Please sign in again.');
  }
  if (!res.ok) throw new Error(`Could not download Drive file (${res.status})`);
  return res.text();
}

export async function downloadDriveAudioBlob(fileId: string): Promise<Blob> {
  const token = requireToken();
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    cachedAccessToken = null;
    throw new Error('Your Google Drive session expired. Please sign in again.');
  }
  if (!res.ok) throw new Error(`Could not stream audio from Google Drive (${res.status})`);
  return res.blob();
}

async function upsertFileBlob(
  parentId: string,
  name: string,
  content: Blob | string,
  mimeType: string,
  existingId?: string,
): Promise<DriveFileEntry> {
  const token = requireToken();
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

  const res = await fetch(url, {
    method: existingId ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: bodyBlob,
  });
  if (res.status === 401) {
    cachedAccessToken = null;
    throw new Error('Your Google Drive session expired. Please sign in again.');
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Drive upload failed for ${name} (HTTP ${res.status}): ${txt.slice(0, 180)}`);
  }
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

  const trackUpload = async <T,>(key: string, displayLabel: string, fn: () => Promise<T>): Promise<T> => {
    onFileUpdate?.(key, 'uploading');
    onProgress?.(`${completedFiles}/${totalFiles} · ${displayLabel}`);
    try {
      const res = await fn();
      completedFiles++;
      onFileUpdate?.(key, 'done');
      onProgress?.(`${completedFiles}/${totalFiles} · ${displayLabel}`);
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onFileUpdate?.(key, 'error', msg);
      throw err;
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
  const audioIds = idMap(audioList);
  const workbenchIds = idMap(workbenchList);

  // 1. Upload pending private audio clips first so recordings/attestations carry driveFileId
  const uploadedAudio: Record<string, { fileId: string; name: string; mimeType: string; size: number }> = {};
  for (const af of audioList) {
    uploadedAudio[af.name] = {
      fileId: af.id,
      name: af.name,
      mimeType: af.mimeType,
      size: Number(af.size || 0),
    };
  }
  for (const clip of snapshot.pendingAudio) {
    const saved = await trackUpload(`audio/${clip.filename}`, clip.filename, () =>
      upsertFileBlob(
        audioDir.id,
        clip.filename,
        clip.blob,
        clip.mimeType || 'audio/webm',
        audioIds.get(clip.filename),
      ),
    );
    uploadedAudio[clip.filename] = {
      fileId: saved.id,
      name: saved.name,
      mimeType: saved.mimeType,
      size: clip.bytes,
    };
  }

  // Enrich transcripts/attestations with their Drive file IDs if matched
  const syncedTranscripts = snapshot.transcripts.map((tr) => {
    const fname = tr.local_filename || (tr.audio_url?.startsWith('local_audio:') ? tr.audio_url.slice(12) : '');
    const hit = fname ? uploadedAudio[fname] : undefined;
    return hit ? { ...tr, driveFileId: hit.fileId } : tr;
  });
  const syncedAttestations = snapshot.attestations.map((att) => {
    const fname =
      att.audioFilename || (att.audioUrl?.startsWith('local_audio:') ? att.audioUrl.slice(12) : '');
    const hit = fname ? uploadedAudio[fname] : undefined;
    return hit ? { ...att, driveFileId: hit.fileId } : att;
  });

  // 2. Upload curated glossary YAML + README + CITATION.cff
  await Promise.all([
    trackUpload('glossary/words.yaml', 'glossary/words.yaml', () =>
      upsertFileBlob(
        glossaryDir.id,
        'words.yaml',
        dumpCanonicalYaml(snapshot.words, false),
        'text/yaml',
        glossaryIds.get('words.yaml'),
      ),
    ),
    trackUpload('glossary/roots.yaml', 'glossary/roots.yaml', () =>
      upsertFileBlob(
        glossaryDir.id,
        'roots.yaml',
        dumpCanonicalYaml(snapshot.roots, true),
        'text/yaml',
        glossaryIds.get('roots.yaml'),
      ),
    ),
    trackUpload('CITATION.cff', 'CITATION.cff', () =>
      upsertFileBlob(
        root.id,
        'CITATION.cff',
        generateCitationCff(snapshot.words.length, snapshot.roots.length, 'Private Google Drive Vault'),
        'text/yaml',
        rootIds.get('CITATION.cff'),
      ),
    ),
    trackUpload('README.md', 'README.md', () =>
      upsertFileBlob(
        root.id,
        'README.md',
        generateRepoReadme(
          snapshot.words.length,
          snapshot.roots.length,
          syncedAttestations.length,
          snapshot.igt.length,
        ),
        'text/markdown',
        rootIds.get('README.md'),
      ),
    ),
  ]);

  // 3. Upload curated studio/*.json
  await Promise.all([
    trackUpload('studio/transcripts.json', 'studio/transcripts.json', () =>
      upsertFileBlob(
        studioDir.id,
        'transcripts.json',
        JSON.stringify(syncedTranscripts, null, 2) + '\n',
        'application/json',
        studioIds.get('transcripts.json'),
      ),
    ),
    trackUpload('studio/attestations.json', 'studio/attestations.json', () =>
      upsertFileBlob(
        studioDir.id,
        'attestations.json',
        JSON.stringify(syncedAttestations, null, 2) + '\n',
        'application/json',
        studioIds.get('attestations.json'),
      ),
    ),
    trackUpload('studio/speakers.json', 'studio/speakers.json', () =>
      upsertFileBlob(
        studioDir.id,
        'speakers.json',
        JSON.stringify(snapshot.speakers, null, 2) + '\n',
        'application/json',
        studioIds.get('speakers.json'),
      ),
    ),
    trackUpload('studio/igt.json', 'studio/igt.json', () =>
      upsertFileBlob(
        studioDir.id,
        'igt.json',
        JSON.stringify(snapshot.igt, null, 2) + '\n',
        'application/json',
        studioIds.get('igt.json'),
      ),
    ),
    trackUpload('studio/academic_meta.json', 'studio/academic_meta.json', () =>
      upsertFileBlob(
        studioDir.id,
        'academic_meta.json',
        JSON.stringify(snapshot.entryMeta, null, 2) + '\n',
        'application/json',
        studioIds.get('academic_meta.json'),
      ),
    ),
  ]);

  // 4. Upload CLDF v1.0 tables
  const cldfFiles = generateCldfPackageFiles(
    snapshot.words,
    snapshot.roots,
    syncedAttestations,
    snapshot.speakers,
    snapshot.igt,
    snapshot.entryMeta,
    false,
  );
  await Promise.all(
    cldfFiles.map((f) => {
      const name = f.path.replace(/^cldf\//, '');
      const cleanKey = `cldf/${name}`;
      const mime = name.endsWith('.json') ? 'application/json' : 'text/csv';
      return trackUpload(cleanKey, cleanKey, () =>
        upsertFileBlob(cldfDir.id, name, f.content, mime, cldfIds.get(name)),
      );
    }),
  );

  // 5. Upload private cross-device workbench/ (staging, dismissed & chat — strictly separated from archive/exports!)
  if (includeWorkbench && workbenchDir) {
    await Promise.all([
      trackUpload('workbench/staging.json', 'workbench/staging.json', () =>
        upsertFileBlob(
          workbenchDir.id,
          'staging.json',
          JSON.stringify(snapshot.staging, null, 2) + '\n',
          'application/json',
          workbenchIds.get('staging.json'),
        ),
      ),
      trackUpload('workbench/dismissed.json', 'workbench/dismissed.json', () =>
        upsertFileBlob(
          workbenchDir.id,
          'dismissed.json',
          JSON.stringify(snapshot.dismissed, null, 2) + '\n',
          'application/json',
          workbenchIds.get('dismissed.json'),
        ),
      ),
      trackUpload('workbench/whatsapp_chat.json', 'workbench/whatsapp_chat.json', () =>
        upsertFileBlob(
          workbenchDir.id,
          'whatsapp_chat.json',
          JSON.stringify(snapshot.whatsappMessages, null, 2) + '\n',
          'application/json',
          workbenchIds.get('whatsapp_chat.json'),
        ),
      ),
    ]);
  }

  return {
    folderId: root.id,
    folderUrl: `https://drive.google.com/drive/folders/${root.id}`,
    syncedAt: new Date().toISOString(),
    uploadedAudio,
  };
}
