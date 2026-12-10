import type {
  Attestation,
  EntryAcademicMeta,
  IgtGloss,
  RootEntry,
  SpeakerProfile,
  TranscriptRecording,
  WordEntry,
} from '../shared/types.js';
import {
  generateCitationCff,
  generateCldfPackageFiles,
  generateRepoReadme,
} from './exportArchive.js';
import { dumpCanonicalYaml, parseRootsYaml, parseWordsYaml } from './yaml.js';

const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]+$/;

export function isGitHubTokenConfigured(): boolean {
  const token = (process.env.GITHUB_TOKEN || '').trim().replace(/^["']|["']$/g, '');
  return token.length > 0 && !token.startsWith('MY_');
}

export function getDefaultGitHubRepo(): string {
  return (process.env.GITHUB_REPO || '').trim() || 'yosef-k/naghada-private-vault';
}

export function getDefaultGitHubBranch(): string {
  return (process.env.GITHUB_BRANCH || '').trim() || 'main';
}

function assertValidRepo(repo: string): string {
  const clean = (repo || '').trim();
  if (!REPO_SLUG_RE.test(clean) || clean.includes('..')) {
    throw new Error('Invalid GitHub repository slug. Expected "owner/repo".');
  }
  return clean;
}

function assertValidBranch(branch: string): string {
  const clean = (branch || 'main').trim();
  if (!BRANCH_RE.test(clean) || clean.includes('..')) {
    throw new Error('Invalid GitHub branch name.');
  }
  return clean;
}

function getGitHubHeaders(requireToken = false): Record<string, string> {
  const token = (process.env.GITHUB_TOKEN || '').trim().replace(/^["']|["']$/g, '');
  if (requireToken && (!token || token.startsWith('MY_'))) {
    throw new Error(
      'GITHUB_TOKEN is not configured in server environment secrets. Add a fine-grained PAT with contents:write on your PRIVATE data repo.',
    );
  }
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'naghada-lishan-didan-studio',
  };
  if (token && !token.startsWith('MY_')) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/**
 * Private-Repo Safety Lock: inspects repository metadata via GitHub API and
 * verifies `private === true` before allowing private linguistic data to be pushed.
 */
export async function checkGitHubRepoPrivacy(repoSlug: string): Promise<{
  repo: string;
  isPrivate: boolean | null;
  error?: string;
}> {
  let repo: string;
  try {
    repo = assertValidRepo(repoSlug);
  } catch (err) {
    return { repo: repoSlug, isPrivate: null, error: err instanceof Error ? err.message : String(err) };
  }

  if (!isGitHubTokenConfigured()) {
    return { repo, isPrivate: null, error: 'GITHUB_TOKEN not set on server' };
  }

  try {
    const res = await fetch(`https://api.github.com/repos/${repo}`, {
      headers: getGitHubHeaders(true),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return {
        repo,
        isPrivate: null,
        error: `GitHub API returned HTTP ${res.status} inspecting ${repo}`,
      };
    }
    const json = (await res.json()) as { private?: boolean };
    return { repo, isPrivate: Boolean(json.private) };
  } catch (err) {
    return {
      repo,
      isPrivate: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function previewGitHubPull(options: {
  repo: string;
  branch: string;
  localWords?: WordEntry[];
  localRoots?: RootEntry[];
}): Promise<{
  repo: string;
  branch: string;
  remoteCommitSha: string;
  remoteWordsCount: number;
  remoteRootsCount: number;
  localWordsCount: number;
  localRootsCount: number;
  addedWords: string[];
  changedWords: string[];
  addedRoots: string[];
  changedRoots: string[];
  isEmptyRepo?: boolean;
}> {
  const repo = assertValidRepo(options.repo);
  const branch = assertValidBranch(options.branch);
  const localWords = options.localWords || [];
  const localRoots = options.localRoots || [];
  const headers = getGitHubHeaders(false);
  const apiBase = `https://api.github.com/repos/${repo}`;

  const refRes = await fetch(`${apiBase}/git/ref/heads/${encodeURIComponent(branch)}`, {
    headers,
    signal: AbortSignal.timeout(12000),
  });
  if (refRes.status === 404 || refRes.status === 409) {
    return {
      repo,
      branch,
      remoteCommitSha: '(empty)',
      remoteWordsCount: 0,
      remoteRootsCount: 0,
      localWordsCount: localWords.length,
      localRootsCount: localRoots.length,
      addedWords: [],
      changedWords: [],
      addedRoots: [],
      changedRoots: [],
      isEmptyRepo: true,
    };
  }
  if (!refRes.ok) {
    throw new Error(`Could not inspect ${repo}@${branch} (HTTP ${refRes.status})`);
  }
  const refJson = (await refRes.json()) as { object?: { sha?: string } };
  const sha = refJson.object?.sha || 'HEAD';

  const rawHeaders = { ...headers, Accept: 'application/vnd.github.raw+json' };
  const [rootsRes, wordsRes] = await Promise.all([
    fetch(`${apiBase}/contents/glossary/roots.yaml?ref=${encodeURIComponent(sha)}`, {
      headers: rawHeaders,
      signal: AbortSignal.timeout(12000),
    }),
    fetch(`${apiBase}/contents/glossary/words.yaml?ref=${encodeURIComponent(sha)}`, {
      headers: rawHeaders,
      signal: AbortSignal.timeout(12000),
    }),
  ]);

  if (rootsRes.status === 404 && wordsRes.status === 404) {
    return {
      repo,
      branch,
      remoteCommitSha: sha,
      remoteWordsCount: 0,
      remoteRootsCount: 0,
      localWordsCount: localWords.length,
      localRootsCount: localRoots.length,
      addedWords: [],
      changedWords: [],
      addedRoots: [],
      changedRoots: [],
      isEmptyRepo: true,
    };
  }

  if (!rootsRes.ok || !wordsRes.ok) {
    throw new Error('Failed to fetch glossary/roots.yaml or glossary/words.yaml from GitHub.');
  }

  const remoteRoots = parseRootsYaml(await rootsRes.text());
  const remoteWords = parseWordsYaml(await wordsRes.text());

  const localWordMap = new Map(localWords.map((w) => [w.id, JSON.stringify(w)]));
  const localRootMap = new Map(localRoots.map((r) => [r.id, JSON.stringify(r)]));

  const addedWords: string[] = [];
  const changedWords: string[] = [];
  for (const w of remoteWords) {
    const cur = localWordMap.get(w.id);
    if (!cur) addedWords.push(`${w.id} ${w.word}`);
    else if (cur !== JSON.stringify(w)) changedWords.push(`${w.id} ${w.word}`);
  }

  const addedRoots: string[] = [];
  const changedRoots: string[] = [];
  for (const r of remoteRoots) {
    const cur = localRootMap.get(r.id);
    if (!cur) addedRoots.push(`${r.id} ${r.root}`);
    else if (cur !== JSON.stringify(r)) changedRoots.push(`${r.id} ${r.root}`);
  }

  return {
    repo,
    branch,
    remoteCommitSha: sha,
    remoteWordsCount: remoteWords.length,
    remoteRootsCount: remoteRoots.length,
    localWordsCount: localWords.length,
    localRootsCount: localRoots.length,
    addedWords: addedWords.slice(0, 40),
    changedWords: changedWords.slice(0, 40),
    addedRoots: addedRoots.slice(0, 40),
    changedRoots: changedRoots.slice(0, 40),
  };
}

export async function pullFromGitHub(options: {
  repo: string;
  branch: string;
}): Promise<{
  sha: string;
  roots: RootEntry[];
  words: WordEntry[];
  transcripts?: TranscriptRecording[];
  attestations?: Attestation[];
  speakers?: SpeakerProfile[];
  igt?: IgtGloss[];
  entryMeta?: EntryAcademicMeta[];
}> {
  const repo = assertValidRepo(options.repo);
  const branch = assertValidBranch(options.branch);
  const headers = getGitHubHeaders(false);
  const apiBase = `https://api.github.com/repos/${repo}`;

  const refRes = await fetch(`${apiBase}/git/ref/heads/${encodeURIComponent(branch)}`, {
    headers,
    signal: AbortSignal.timeout(12000),
  });
  if (!refRes.ok) {
    throw new Error(`Could not read ${repo}@${branch} (HTTP ${refRes.status})`);
  }
  const refJson = (await refRes.json()) as { object?: { sha?: string } };
  const sha = refJson.object?.sha || 'HEAD';

  const rawHeaders = { ...headers, Accept: 'application/vnd.github.raw+json' };
  const [rootsRes, wordsRes] = await Promise.all([
    fetch(`${apiBase}/contents/glossary/roots.yaml?ref=${encodeURIComponent(sha)}`, {
      headers: rawHeaders,
      signal: AbortSignal.timeout(12000),
    }),
    fetch(`${apiBase}/contents/glossary/words.yaml?ref=${encodeURIComponent(sha)}`, {
      headers: rawHeaders,
      signal: AbortSignal.timeout(12000),
    }),
  ]);

  if (!rootsRes.ok || !wordsRes.ok) {
    throw new Error('Remote repository has no glossary YAML files yet.');
  }

  const roots = parseRootsYaml(await rootsRes.text());
  const words = parseWordsYaml(await wordsRes.text());

  const fetchOptionalJson = async <T,>(filePath: string): Promise<T | undefined> => {
    try {
      const r = await fetch(`${apiBase}/contents/${filePath}?ref=${encodeURIComponent(sha)}`, {
        headers: rawHeaders,
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) return undefined;
      return (await r.json()) as T;
    } catch {
      return undefined;
    }
  };

  const [transcripts, attestations, speakers, igt, entryMeta] = await Promise.all([
    fetchOptionalJson<TranscriptRecording[]>('studio/transcripts.json'),
    fetchOptionalJson<Attestation[]>('studio/attestations.json'),
    fetchOptionalJson<SpeakerProfile[]>('studio/speakers.json'),
    fetchOptionalJson<IgtGloss[]>('studio/igt.json'),
    fetchOptionalJson<EntryAcademicMeta[]>('studio/academic_meta.json'),
  ]);

  return { sha, roots, words, transcripts, attestations, speakers, igt, entryMeta };
}

export async function pushToGitHub(payload: {
  repo: string;
  branch: string;
  message?: string;
  includeStudioData?: boolean;
  words: WordEntry[];
  roots: RootEntry[];
  transcripts: TranscriptRecording[];
  attestations: Attestation[];
  speakers: SpeakerProfile[];
  igt: IgtGloss[];
  entryMeta: EntryAcademicMeta[];
}): Promise<{ commitSha: string; commitUrl: string; filesCommitted: string[] }> {
  const repo = assertValidRepo(payload.repo);
  const branch = assertValidBranch(payload.branch);
  const headers = {
    ...getGitHubHeaders(true),
    'Content-Type': 'application/json',
  };
  const apiBase = `https://api.github.com/repos/${repo}`;

  // PRIVACY SHIELD: Verify repository is strictly PRIVATE before pushing a single byte!
  const privacy = await checkGitHubRepoPrivacy(repo);
  if (privacy.isPrivate !== true) {
    throw new Error(
      privacy.isPrivate === false
        ? `Push blocked by Privacy Shield: GitHub repository "${repo}" is PUBLIC. Only Private repositories can receive linguistic data backups.`
        : `Push blocked by Privacy Shield: could not verify that "${repo}" is Private (${privacy.error || 'access denied'}).`,
    );
  }

  const allWords = payload.words || [];
  const allRoots = payload.roots || [];
  const allTranscripts = payload.transcripts || [];
  const allAttestations = payload.attestations || [];
  const allSpeakers = payload.speakers || [];
  const allIgt = payload.igt || [];
  const allEntryMeta = payload.entryMeta || [];

  if (allWords.length === 0 && allRoots.length === 0) {
    throw new Error('Workspace is empty — pull from Google Drive or import a Data Pack before backing up to GitHub.');
  }

  // Strictly curated archive files — NEVER include staging or dismissed workbench data!
  const files: Array<{ path: string; content: string }> = [
    { path: 'glossary/roots.yaml', content: dumpCanonicalYaml(allRoots, true) },
    { path: 'glossary/words.yaml', content: dumpCanonicalYaml(allWords, false) },
    { path: 'CITATION.cff', content: generateCitationCff(allWords.length, allRoots.length, repo) },
    {
      path: 'README.md',
      content: generateRepoReadme(allWords.length, allRoots.length, allAttestations.length, allIgt.length),
    },
    ...generateCldfPackageFiles(allWords, allRoots, allAttestations, allSpeakers, allIgt, allEntryMeta, false),
  ];

  if (payload.includeStudioData !== false) {
    files.push(
      { path: 'studio/transcripts.json', content: JSON.stringify(allTranscripts, null, 2) + '\n' },
      { path: 'studio/attestations.json', content: JSON.stringify(allAttestations, null, 2) + '\n' },
      { path: 'studio/speakers.json', content: JSON.stringify(allSpeakers, null, 2) + '\n' },
      { path: 'studio/igt.json', content: JSON.stringify(allIgt, null, 2) + '\n' },
      { path: 'studio/academic_meta.json', content: JSON.stringify(allEntryMeta, null, 2) + '\n' },
    );
  }

  const msg =
    payload.message?.trim() ||
    `glossary: backup ${allWords.length} words, ${allRoots.length} roots & ${allIgt.length} IGT glosses from Naghada Studio`;

  let refRes = await fetch(`${apiBase}/git/ref/heads/${encodeURIComponent(branch)}`, { headers });
  if (refRes.status === 404 || refRes.status === 409) {
    const initFile = files[0];
    const initRes = await fetch(`${apiBase}/contents/${initFile.path}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        message: `chore: initialize ${branch} with Naghada Lishan Didan private backup`,
        branch,
        content: Buffer.from(initFile.content, 'utf8').toString('base64'),
      }),
    });
    if (!initRes.ok) {
      const errText = await initRes.text().catch(() => '');
      throw new Error(`Failed to initialize branch ${branch} on ${repo} (HTTP ${initRes.status}): ${errText.slice(0, 180)}`);
    }
    refRes = await fetch(`${apiBase}/git/ref/heads/${encodeURIComponent(branch)}`, { headers });
  }

  if (!refRes.ok) throw new Error(`Failed to read branch ${branch} (HTTP ${refRes.status})`);
  const refJson = (await refRes.json()) as { object: { sha: string } };
  const parentSha = refJson.object.sha;

  const commitRes = await fetch(`${apiBase}/git/commits/${parentSha}`, { headers });
  if (!commitRes.ok) throw new Error(`Failed to inspect parent commit (HTTP ${commitRes.status})`);
  const commitJson = (await commitRes.json()) as { tree: { sha: string } };
  const baseTreeSha = commitJson.tree.sha;

  const treeEntries: Array<{ path: string; mode: string; type: string; sha: string | null }> = await Promise.all(
    files.map(async (f) => {
      const blobRes = await fetch(`${apiBase}/git/blobs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ content: f.content, encoding: 'utf-8' }),
      });
      if (!blobRes.ok) throw new Error(`Failed to upload blob for ${f.path} (HTTP ${blobRes.status})`);
      const blob = (await blobRes.json()) as { sha: string };
      return { path: f.path, mode: '100644', type: 'blob', sha: blob.sha };
    }),
  );

  // Scrub any legacy staging/dismissed files if present in remote HEAD
  try {
    const existingTreeRes = await fetch(`${apiBase}/git/trees/${baseTreeSha}?recursive=1`, { headers });
    if (existingTreeRes.ok) {
      const existingTree = (await existingTreeRes.json()) as { tree?: Array<{ path?: string }> };
      const existingPaths = new Set((existingTree.tree || []).map((t) => t.path || ''));
      for (const forbidden of [
        'studio/staging.json',
        'studio/dismissed.json',
        'workbench/staging.json',
        'workbench/dismissed.json',
      ]) {
        if (existingPaths.has(forbidden)) {
          treeEntries.push({ path: forbidden, mode: '100644', type: 'blob', sha: null });
        }
      }
    }
  } catch {
    // Non-fatal check
  }

  const treeRes = await fetch(`${apiBase}/git/trees`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries }),
  });
  if (!treeRes.ok) throw new Error(`Failed to create Git tree (HTTP ${treeRes.status})`);
  const newTree = (await treeRes.json()) as { sha: string };

  const newCommitRes = await fetch(`${apiBase}/git/commits`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      message: msg,
      tree: newTree.sha,
      parents: [parentSha],
    }),
  });
  if (!newCommitRes.ok) throw new Error(`Failed to create Git commit (HTTP ${newCommitRes.status})`);
  const newCommit = (await newCommitRes.json()) as { sha: string };

  const updRes = await fetch(`${apiBase}/git/refs/heads/${encodeURIComponent(branch)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ sha: newCommit.sha, force: false }),
  });
  if (!updRes.ok) throw new Error(`Failed to update ${branch} ref (HTTP ${updRes.status})`);

  return {
    commitSha: newCommit.sha,
    commitUrl: `https://github.com/${repo}/commit/${newCommit.sha}`,
    filesCommitted: files.map((f) => f.path),
  };
}

export const PATCHED_BUILD_YML = `name: Sort YAML and Build Glossary PDFs

on:
  push:
    branches:
      - main
    paths:
      - 'glossary/roots.yaml'
      - 'glossary/words.yaml'
      - 'glossary/sort.py'
      - 'glossary/convert.py'
  workflow_dispatch:

permissions:
  contents: write

jobs:
  build:
    if: github.actor != 'github-actions[bot]'
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - name: Set up Python
        uses: actions/setup-python@v5
        with:
          python-version: '3.12'

      - name: Install dependencies (PyYAML, XeLaTeX, Charis SIL font)
        run: |
          sudo apt-get update
          sudo apt-get install -y --no-install-recommends \\
            python3-yaml \\
            texlive-xetex \\
            texlive-latex-recommended \\
            texlive-latex-extra \\
            texlive-fonts-recommended \\
            fonts-sil-charis
          pip install pyyaml

      - name: Sort YAML and compile glossary PDFs
        working-directory: glossary
        run: |
          python3 sort.py
          python3 convert.py

      - name: Commit and push updated YAML and glossary PDFs
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git add glossary/roots.yaml glossary/words.yaml glossary/roots-glossary.pdf glossary/general-glossary.pdf
          if ! git diff --staged --quiet; then
            git commit -m "chore: sort glossary yaml and update pdfs [skip ci]"
            git push
          else
            echo "No changes to commit."
          fi
`;
