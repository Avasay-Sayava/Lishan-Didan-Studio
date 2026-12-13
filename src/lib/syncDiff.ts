export interface DiffLine {
  type: 'context' | 'add' | 'del';
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface SyncFileDiff {
  key: string;
  label: string;
  group: 'curated' | 'cldf' | 'workbench';
  status: 'added' | 'modified' | 'no-baseline';
  addedLines: number;
  removedLines: number;
  hunks: DiffHunk[];
  truncated?: boolean;
  oldBytes?: number;
  newBytes: number;
}

export interface SyncSemanticChange {
  category: string;
  added: string[];
  modified: string[];
  removed: string[];
}

export interface SyncDiffReport {
  hasBaseline: boolean;
  source: 'local-baseline' | 'remote-drive' | 'none';
  semantic: SyncSemanticChange[];
  files: SyncFileDiff[];
  totalAddedLines: number;
  totalRemovedLines: number;
}

const CONTEXT_LINES = 3;
const MAX_LCS_CELLS = 1_800_000;
const MAX_HUNK_LINES = 450;

/**
 * Compute unified diff hunks between oldText and newText.
 * Trims common prefix/suffix first so even 50,000-line YAML/JSON files with a few edits
 * diff in < 5ms. Falls back to fast line-set diff if the changed middle block is massive.
 */
export function computeUnifiedDiff(
  oldText: string,
  newText: string,
): { hunks: DiffHunk[]; addedLines: number; removedLines: number; truncated: boolean } {
  const oldLines = oldText === '' ? [] : oldText.replace(/\r\n/g, '\n').split('\n');
  const newLines = newText === '' ? [] : newText.replace(/\r\n/g, '\n').split('\n');

  // Trim identical prefix & suffix
  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const oldMid = oldLines.slice(prefix, oldLines.length - suffix);
  const newMid = newLines.slice(prefix, newLines.length - suffix);

  if (oldMid.length === 0 && newMid.length === 0) {
    return { hunks: [], addedLines: 0, removedLines: 0, truncated: false };
  }

  type Op = { type: 'context' | 'add' | 'del'; oldIdx?: number; newIdx?: number; text: string };
  const midOps: Op[] = [];

  if (oldMid.length === 0) {
    for (let j = 0; j < newMid.length; j++) {
      midOps.push({ type: 'add', newIdx: prefix + j, text: newMid[j] });
    }
  } else if (newMid.length === 0) {
    for (let i = 0; i < oldMid.length; i++) {
      midOps.push({ type: 'del', oldIdx: prefix + i, text: oldMid[i] });
    }
  } else if (oldMid.length * newMid.length <= MAX_LCS_CELLS) {
    // Standard LCS DP over trimmed middle slice
    const n = oldMid.length;
    const m = newMid.length;
    const stride = m + 1;
    const dp = new Int32Array((n + 1) * stride);

    for (let i = n - 1; i >= 0; i--) {
      const a = oldMid[i];
      const row = i * stride;
      const nextRow = (i + 1) * stride;
      for (let j = m - 1; j >= 0; j--) {
        if (a === newMid[j]) {
          dp[row + j] = dp[nextRow + j + 1] + 1;
        } else {
          const down = dp[nextRow + j];
          const right = dp[row + j + 1];
          dp[row + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && oldMid[i] === newMid[j]) {
        midOps.push({ type: 'context', oldIdx: prefix + i, newIdx: prefix + j, text: oldMid[i] });
        i++;
        j++;
      } else if (i < n && (j === m || dp[(i + 1) * stride + j] >= dp[i * stride + j + 1])) {
        midOps.push({ type: 'del', oldIdx: prefix + i, text: oldMid[i] });
        i++;
      } else {
        midOps.push({ type: 'add', newIdx: prefix + j, text: newMid[j] });
        j++;
      }
    }
  } else {
    // Fast anchor-based fallback for huge diffs (matches unique lines as anchors)
    const oldPos = new Map<string, number>();
    const oldDup = new Set<string>();
    for (let i = 0; i < oldMid.length; i++) {
      const ln = oldMid[i];
      if (oldPos.has(ln)) oldDup.add(ln);
      else oldPos.set(ln, i);
    }
    const newPos = new Map<string, number>();
    const newDup = new Set<string>();
    for (let j = 0; j < newMid.length; j++) {
      const ln = newMid[j];
      if (newPos.has(ln)) newDup.add(ln);
      else newPos.set(ln, j);
    }

    const anchors: Array<{ oi: number; nj: number }> = [];
    let lastOi = -1;
    for (let j = 0; j < newMid.length; j++) {
      const ln = newMid[j];
      if (newDup.has(ln) || oldDup.has(ln)) continue;
      const oi = oldPos.get(ln);
      if (oi !== undefined && oi > lastOi) {
        anchors.push({ oi, nj: j });
        lastOi = oi;
      }
    }
    anchors.push({ oi: oldMid.length, nj: newMid.length });

    let ci = 0;
    let cj = 0;
    for (const anc of anchors) {
      while (ci < anc.oi) {
        midOps.push({ type: 'del', oldIdx: prefix + ci, text: oldMid[ci] });
        ci++;
      }
      while (cj < anc.nj) {
        midOps.push({ type: 'add', newIdx: prefix + cj, text: newMid[cj] });
        cj++;
      }
      if (ci < oldMid.length && cj < newMid.length) {
        midOps.push({ type: 'context', oldIdx: prefix + ci, newIdx: prefix + cj, text: oldMid[ci] });
        ci++;
        cj++;
      }
    }
  }

  // Reconstruct full op list only around prefix/suffix context boundaries
  const allOps: Op[] = [];
  const leadStart = Math.max(0, prefix - CONTEXT_LINES);
  for (let i = leadStart; i < prefix; i++) {
    allOps.push({ type: 'context', oldIdx: i, newIdx: i, text: oldLines[i] });
  }
  allOps.push(...midOps);
  const trailEnd = Math.min(oldLines.length, oldLines.length - suffix + CONTEXT_LINES);
  for (let i = oldLines.length - suffix; i < trailEnd; i++) {
    const newIdx = newLines.length - suffix + (i - (oldLines.length - suffix));
    allOps.push({ type: 'context', oldIdx: i, newIdx, text: oldLines[i] });
  }

  // Group into unified hunks
  const changeIndices: number[] = [];
  let addedLines = 0;
  let removedLines = 0;
  allOps.forEach((op, idx) => {
    if (op.type === 'add') {
      addedLines++;
      changeIndices.push(idx);
    } else if (op.type === 'del') {
      removedLines++;
      changeIndices.push(idx);
    }
  });

  if (changeIndices.length === 0) {
    return { hunks: [], addedLines: 0, removedLines: 0, truncated: false };
  }

  const ranges: Array<[number, number]> = [];
  for (const ci of changeIndices) {
    const s = Math.max(0, ci - CONTEXT_LINES);
    const e = Math.min(allOps.length - 1, ci + CONTEXT_LINES);
    const prev = ranges[ranges.length - 1];
    if (prev && s <= prev[1] + 1) {
      prev[1] = Math.max(prev[1], e);
    } else {
      ranges.push([s, e]);
    }
  }

  const hunks: DiffHunk[] = [];
  let emittedLines = 0;
  let truncated = false;

  for (const [s, e] of ranges) {
    const slice = allOps.slice(s, e + 1);
    const firstOld = slice.find((x) => x.oldIdx !== undefined)?.oldIdx ?? 0;
    const firstNew = slice.find((x) => x.newIdx !== undefined)?.newIdx ?? 0;
    const oldCount = slice.filter((x) => x.type !== 'add').length;
    const newCount = slice.filter((x) => x.type !== 'del').length;

    const lines: DiffLine[] = [];
    for (const op of slice) {
      if (emittedLines >= MAX_HUNK_LINES) {
        truncated = true;
        break;
      }
      lines.push({
        type: op.type,
        oldLine: op.oldIdx !== undefined ? op.oldIdx + 1 : undefined,
        newLine: op.newIdx !== undefined ? op.newIdx + 1 : undefined,
        text: op.text,
      });
      emittedLines++;
    }
    if (lines.length > 0) {
      hunks.push({
        header: `@@ -${firstOld + 1},${oldCount} +${firstNew + 1},${newCount} @@`,
        lines,
      });
    }
    if (truncated) break;
  }

  return { hunks, addedLines, removedLines, truncated };
}

function diffIdIndexedJsonArray(
  category: string,
  oldText: string | undefined,
  newText: string | undefined,
  labelOf: (item: Record<string, unknown>) => string,
): SyncSemanticChange | null {
  if (!oldText || !newText || oldText === newText) return null;
  try {
    const oldArr = JSON.parse(oldText);
    const newArr = JSON.parse(newText);
    if (!Array.isArray(oldArr) || !Array.isArray(newArr)) return null;
    const oldMap = new Map<string, string>();
    const oldLabels = new Map<string, string>();
    for (const item of oldArr) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = String(rec.id || rec.entryId || rec.key || '');
      if (!id) continue;
      oldMap.set(id, JSON.stringify(rec));
      oldLabels.set(id, labelOf(rec));
    }
    const added: string[] = [];
    const modified: string[] = [];
    const removed: string[] = [];
    const seen = new Set<string>();
    for (const item of newArr) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = String(rec.id || rec.entryId || rec.key || '');
      if (!id) continue;
      seen.add(id);
      const serialized = JSON.stringify(rec);
      const prev = oldMap.get(id);
      if (prev === undefined) {
        added.push(labelOf(rec));
      } else if (prev !== serialized) {
        modified.push(labelOf(rec));
      }
    }
    for (const [id, lbl] of oldLabels.entries()) {
      if (!seen.has(id)) removed.push(lbl);
    }
    if (!added.length && !modified.length && !removed.length) return null;
    return { category, added, modified, removed };
  } catch {
    return null;
  }
}

function parseYamlTopLevelBlocks(text: string): Map<string, { label: string; block: string }> {
  const map = new Map<string, { label: string; block: string }>();
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let curId = '';
  let curLabel = '';
  let curLines: string[] = [];

  const flush = () => {
    if (curId) {
      map.set(curId, { label: curLabel || curId, block: curLines.join('\n') });
    }
  };

  for (const ln of lines) {
    const startMatch = /^-\s+id:\s*(.+)$/.exec(ln);
    if (startMatch) {
      flush();
      curId = startMatch[1].trim().replace(/^['"]|['"]$/g, '');
      curLabel = curId;
      curLines = [ln];
      continue;
    }
    if (curId) {
      curLines.push(ln);
      const lblMatch = /^\s+(?:word|root):\s*(.+)$/.exec(ln);
      if (lblMatch && curLabel === curId) {
        curLabel = lblMatch[1].trim().replace(/^['"]|['"]$/g, '');
      }
    }
  }
  flush();
  return map;
}

function diffYamlEntries(
  category: string,
  oldText: string | undefined,
  newText: string | undefined,
): SyncSemanticChange | null {
  if (!oldText || !newText || oldText === newText) return null;
  const oldMap = parseYamlTopLevelBlocks(oldText);
  const newMap = parseYamlTopLevelBlocks(newText);
  if (oldMap.size === 0 && newMap.size === 0) return null;
  const added: string[] = [];
  const modified: string[] = [];
  const removed: string[] = [];
  for (const [id, entry] of newMap.entries()) {
    const prev = oldMap.get(id);
    if (!prev) added.push(entry.label);
    else if (prev.block !== entry.block) modified.push(entry.label);
  }
  for (const [id, entry] of oldMap.entries()) {
    if (!newMap.has(id)) removed.push(entry.label);
  }
  if (!added.length && !modified.length && !removed.length) return null;
  return { category, added, modified, removed };
}

export function buildSyncDiffReport(
  currentFiles: Array<{
    key: string;
    label: string;
    group: 'curated' | 'cldf' | 'workbench';
    content: string;
    dirty: boolean;
  }>,
  baselineTexts: Record<string, string>,
  source: SyncDiffReport['source'],
): SyncDiffReport {
  const hasBaseline = Object.keys(baselineTexts).length > 0;
  const files: SyncFileDiff[] = [];
  let totalAddedLines = 0;
  let totalRemovedLines = 0;

  const currentByKey = new Map(currentFiles.map((f) => [f.key, f.content]));

  for (const f of currentFiles) {
    if (!f.dirty) continue;
    const prev = baselineTexts[f.key];
    const newBytes = new Blob([f.content]).size;

    if (prev === undefined) {
      if (!hasBaseline) {
        const lineCount = f.content ? f.content.split('\n').length : 0;
        files.push({
          key: f.key,
          label: f.label,
          group: f.group,
          status: 'no-baseline',
          addedLines: lineCount,
          removedLines: 0,
          hunks: [],
          newBytes,
        });
      } else {
        const { hunks, addedLines, removedLines, truncated } = computeUnifiedDiff('', f.content);
        totalAddedLines += addedLines;
        totalRemovedLines += removedLines;
        files.push({
          key: f.key,
          label: f.label,
          group: f.group,
          status: 'added',
          addedLines,
          removedLines,
          hunks,
          truncated,
          oldBytes: 0,
          newBytes,
        });
      }
      continue;
    }

    if (prev === f.content) continue;

    const { hunks, addedLines, removedLines, truncated } = computeUnifiedDiff(prev, f.content);
    totalAddedLines += addedLines;
    totalRemovedLines += removedLines;
    files.push({
      key: f.key,
      label: f.label,
      group: f.group,
      status: 'modified',
      addedLines,
      removedLines,
      hunks,
      truncated,
      oldBytes: new Blob([prev]).size,
      newBytes,
    });
  }

  // Semantic summaries for key user-facing datasets
  const semantic: SyncSemanticChange[] = [];
  const pushSem = (s: SyncSemanticChange | null) => {
    if (s) semantic.push(s);
  };

  pushSem(diffYamlEntries('Words', baselineTexts['glossary/words.yaml'], currentByKey.get('glossary/words.yaml')));
  pushSem(diffYamlEntries('Roots', baselineTexts['glossary/roots.yaml'], currentByKey.get('glossary/roots.yaml')));
  pushSem(
    diffIdIndexedJsonArray(
      'Transcripts',
      baselineTexts['studio/transcripts.json'],
      currentByKey.get('studio/transcripts.json'),
      (r) => String(r.title || r.id || 'Recording'),
    ),
  );
  pushSem(
    diffIdIndexedJsonArray(
      'Audio Cuts',
      baselineTexts['studio/attestations.json'],
      currentByKey.get('studio/attestations.json'),
      (r) => {
        const t = r.target as { surface?: string } | undefined;
        return String(t?.surface || r.recordingId || r.id || 'Cut');
      },
    ),
  );
  pushSem(
    diffIdIndexedJsonArray(
      'Speakers',
      baselineTexts['studio/speakers.json'],
      currentByKey.get('studio/speakers.json'),
      (r) => String(r.name || r.id || 'Speaker'),
    ),
  );
  pushSem(
    diffIdIndexedJsonArray(
      'IGT Glosses',
      baselineTexts['studio/igt.json'],
      currentByKey.get('studio/igt.json'),
      (r) => String(r.segmentId || r.id || 'IGT'),
    ),
  );
  pushSem(
    diffIdIndexedJsonArray(
      'Staging',
      baselineTexts['workbench/staging.json'],
      currentByKey.get('workbench/staging.json'),
      (r) => String(r.word || r.id || 'Staged'),
    ),
  );

  return {
    hasBaseline,
    source: hasBaseline ? source : 'none',
    semantic,
    files,
    totalAddedLines,
    totalRemovedLines,
  };
}
