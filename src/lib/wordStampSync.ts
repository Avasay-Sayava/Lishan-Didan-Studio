import type { Attestation, TranscriptSegment, WordTiming } from '../../shared/types';
import { foldClientSearch } from './conjugator';

export interface ResolvedWordStamp extends WordTiming {
  index: number;
  lockedByCut?: Attestation;
}

/**
 * Canonical transcription word tokenizer shared across Stamps Editor, Waveform,
 * Karaoke playback, and Saved-Cut reconciliation.
 * - Ignores non-speech / chatter annotations like `[chatter]`, `[laughter]`, `[pause]`, `[?]`.
 * - Unwraps inline language-switch blocks like `{he: לבית ספר}` into their inner spoken words.
 * - Keeps hyphenated chains (`əm-rēši`, `g-bet-mədraš`) intact as one timestamp entry.
 */
export function tokenizeTranscriptionWords(text: string): string[] {
  const cleaned = (text || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\{([a-zA-Z]{2,8})\s*:\s*([^}]*)\}/g, ' $2 ');
  return cleaned
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/^[,.;:!?()[\]"'״׳—–{}]+|[,.;:!?()[\]"'״׳—–{}]+$/g, ''))
    .filter(Boolean);
}

export function normalizeWordForStampMatch(word: string): string {
  const stripped = (word || '').replace(/^[,.;:!?()[\]"'״׳—–]+|[,.;:!?()[\]"'״׳—–]+$/g, '');
  return foldClientSearch(stripped).replace(/[-‐‑‒–—]+/g, '-');
}

function diceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const bigrams = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigrams.set(bg, (bigrams.get(bg) || 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const cnt = bigrams.get(bg) || 0;
    if (cnt > 0) {
      overlap++;
      bigrams.set(bg, cnt - 1);
    }
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

function round2(n: number): number {
  return Number((Number.isFinite(n) ? Math.max(0, n) : 0).toFixed(2));
}

/**
 * Distribute a sequence of newly inserted tokens cleanly inside [windowStart..windowEnd]
 * proportionally to their character length.
 */
function interpolateWordsInWindow(
  tokens: string[],
  windowStart: number,
  windowEnd: number,
): WordTiming[] {
  if (!tokens.length) return [];
  const safeStart = Math.max(0, Number.isFinite(windowStart) ? windowStart : 0);
  const safeEnd = Math.max(
    safeStart + Math.max(0.08 * tokens.length, 0.12),
    Number.isFinite(windowEnd) ? windowEnd : safeStart + tokens.length * 0.42,
  );
  const span = safeEnd - safeStart;
  const totalChars = Math.max(1, tokens.reduce((acc, t) => acc + Math.max(1, t.length), 0));
  let cur = safeStart;
  return tokens.map((tok, i) => {
    const share = span * (Math.max(1, tok.length) / totalChars);
    const s = round2(cur);
    const e = i === tokens.length - 1 ? round2(Math.max(s + 0.05, safeEnd)) : round2(Math.max(s + 0.05, cur + share));
    cur += share;
    return { word: tok, start: s, end: e };
  });
}

/**
 * Reconcile a segment's word timestamps whenever the transcription text (`ld`) changes:
 *  - Unchanged words keep their exact `[start, end]`.
 *  - Words edited in place (e.g. fixing spelling/diacritics) retain their existing `[start, end]`.
 *  - Newly inserted words appear in their exact position with interpolated timestamps between neighbors.
 *  - Deleted words are removed cleanly without shifting surrounding stamps.
 *  - Any word with a verified saved cut (`Attestation`) ALWAYS adopts that saved cut's `[startSec, endSec]`.
 */
export function reconcileWordStampsWithText(
  newLd: string,
  prevWords: WordTiming[] | undefined,
  opts?: {
    segStart?: number;
    segEnd?: number;
    savedCuts?: Attestation[];
  },
): WordTiming[] {
  const newTokens = tokenizeTranscriptionWords(newLd);
  if (newTokens.length === 0) return [];

  const oldList = (prevWords || []).filter(
    (w) => w && typeof w.word === 'string' && w.word.trim() && Number.isFinite(w.start) && Number.isFinite(w.end),
  );

  const segStart =
    typeof opts?.segStart === 'number' && Number.isFinite(opts.segStart)
      ? Math.max(0, opts.segStart)
      : oldList.length > 0
        ? Math.max(0, oldList[0].start)
        : 0;
  const segEnd =
    typeof opts?.segEnd === 'number' && Number.isFinite(opts.segEnd) && opts.segEnd > segStart + 0.05
      ? opts.segEnd
      : oldList.length > 0 && oldList[oldList.length - 1].end > segStart + 0.05
        ? oldList[oldList.length - 1].end
        : segStart + Math.max(1, newTokens.length * 0.45);

  if (oldList.length === 0) {
    const fresh = interpolateWordsInWindow(newTokens, segStart, segEnd);
    return applySavedCutsToStamps(fresh, opts?.savedCuts || []).map(({ word, start, end }) => ({
      word,
      start,
      end,
    }));
  }

  const oldNorms = oldList.map((w) => normalizeWordForStampMatch(w.word));
  const newNorms = newTokens.map((t) => normalizeWordForStampMatch(t));

  // 1. Longest Common Subsequence (LCS) of normalized tokens -> exact anchor pairs
  const m = oldNorms.length;
  const n = newNorms.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (oldNorms[i] && oldNorms[i] === newNorms[j]) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const anchors: Array<{ oldIdx: number; newIdx: number }> = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldNorms[i] && oldNorms[i] === newNorms[j]) {
      anchors.push({ oldIdx: i, newIdx: j });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }

  // 2. Map every new token index to an old timestamp (if matched or edited in place) or null (inserted)
  const assigned: Array<{ start: number; end: number } | null> = new Array(n).fill(null);
  for (const a of anchors) {
    assigned[a.newIdx] = { start: oldList[a.oldIdx].start, end: oldList[a.oldIdx].end };
  }

  // Walk each gap between consecutive LCS anchors (including before first and after last)
  const sentinelAnchors = [
    { oldIdx: -1, newIdx: -1 },
    ...anchors,
    { oldIdx: m, newIdx: n },
  ];

  for (let g = 0; g < sentinelAnchors.length - 1; g++) {
    const oStart = sentinelAnchors[g].oldIdx + 1;
    const oEnd = sentinelAnchors[g + 1].oldIdx;
    const nStart = sentinelAnchors[g].newIdx + 1;
    const nEnd = sentinelAnchors[g + 1].newIdx;

    const oldGapLen = oEnd - oStart;
    const newGapLen = nEnd - nStart;
    if (newGapLen <= 0 || oldGapLen <= 0) continue;

    if (oldGapLen === newGapLen) {
      // Pure in-place spelling/diacritic edits: 1-to-1 preserve timestamps!
      for (let k = 0; k < newGapLen; k++) {
        assigned[nStart + k] = {
          start: oldList[oStart + k].start,
          end: oldList[oStart + k].end,
        };
      }
    } else {
      // Mixed edits + insertions/deletions: greedily match highest-similarity monotonic pairs
      const pairs: Array<{ oi: number; ni: number; score: number }> = [];
      for (let oi = oStart; oi < oEnd; oi++) {
        for (let ni = nStart; ni < nEnd; ni++) {
          const sim = diceSimilarity(oldNorms[oi], newNorms[ni]);
          // Small positional affinity bonus so similar words stay ordered naturally
          const posOld = (oi - oStart + 0.5) / oldGapLen;
          const posNew = (ni - nStart + 0.5) / newGapLen;
          const posScore = 1 - Math.abs(posOld - posNew);
          const total = sim * 0.75 + posScore * 0.25;
          pairs.push({ oi, ni, score: total });
        }
      }
      pairs.sort((a, b) => b.score - a.score);
      const chosen: Array<{ oi: number; ni: number }> = [];
      const usedOld = new Set<number>();
      const usedNew = new Set<number>();
      for (const p of pairs) {
        if (usedOld.has(p.oi) || usedNew.has(p.ni)) continue;
        // Preserve monotonic order with already chosen pairs
        const monotonic = chosen.every(
          (c) => (p.oi < c.oi && p.ni < c.ni) || (p.oi > c.oi && p.ni > c.ni),
        );
        if (!monotonic) continue;
        // Accept either genuine similarity or clean 1-word substitution in a small gap
        if (p.score >= 0.35 || (oldGapLen === 1 && newGapLen === 1)) {
          chosen.push({ oi: p.oi, ni: p.ni });
          usedOld.add(p.oi);
          usedNew.add(p.ni);
        }
      }
      for (const c of chosen) {
        assigned[c.ni] = {
          start: oldList[c.oi].start,
          end: oldList[c.oi].end,
        };
      }
    }
  }

  // 3. Interpolate any remaining null slots (newly inserted words) between their nearest stamped neighbors
  const result: WordTiming[] = newTokens.map((tok, idx) => {
    const hit = assigned[idx];
    return hit
      ? { word: tok, start: round2(hit.start), end: round2(Math.max(hit.start + 0.05, hit.end)) }
      : { word: tok, start: -1, end: -1 };
  });

  let idx = 0;
  while (idx < result.length) {
    if (result[idx].start >= 0) {
      idx++;
      continue;
    }
    const runStart = idx;
    while (idx < result.length && result[idx].start < 0) idx++;
    const runEnd = idx; // exclusive
    const runTokens = newTokens.slice(runStart, runEnd);

    const prevBound = runStart > 0 ? result[runStart - 1].end : segStart;
    const nextBound = runEnd < result.length ? result[runEnd].start : segEnd;

    let winStart = prevBound;
    let winEnd = nextBound;

    if (winEnd <= winStart + 0.06) {
      // Tight or zero gap between adjacent existing words: gently share space from neighbors if possible
      const defaultDur = Math.max(0.18, Math.min(0.42, 0.25 * runTokens.length));
      if (runStart > 0 && runEnd < result.length) {
        // Place centered between prev and next without invalidating their order
        const mid = (result[runStart - 1].end + result[runEnd].start) / 2;
        winStart = Math.max(result[runStart - 1].start + 0.05, mid - defaultDur / 2);
        winEnd = Math.max(winStart + 0.08 * runTokens.length, mid + defaultDur / 2);
      } else if (runStart === 0 && runEnd < result.length) {
        winEnd = result[runEnd].start;
        winStart = Math.max(0, Math.min(segStart, winEnd - defaultDur));
        if (winEnd <= winStart + 0.06) winEnd = winStart + defaultDur;
      } else {
        winStart = Math.max(segStart, prevBound);
        winEnd = Math.max(winStart + defaultDur, segEnd);
      }
    }

    const filled = interpolateWordsInWindow(runTokens, winStart, winEnd);
    for (let k = 0; k < filled.length; k++) {
      result[runStart + k] = filled[k];
    }
  }

  // 4. Enforce Saved Cut Single Source of Truth on top of reconciled timestamps
  const resolved = applySavedCutsToStamps(result, opts?.savedCuts || []);
  return resolved.map(({ word, start, end }) => ({ word, start, end }));
}

/**
 * Overlay saved dictionary cuts (`Attestation`) onto a segment's word list.
 * Any word that matches a saved cut (exact normalized token, or sub-word inside a hyphenated token)
 * ALWAYS takes the saved cut's `[startSec, endSec]` so saved cuts are the single source of truth.
 */
export function applySavedCutsToStamps(
  stamps: WordTiming[],
  savedCuts: Attestation[],
): ResolvedWordStamp[] {
  const out: ResolvedWordStamp[] = stamps.map((w, index) => ({
    word: w.word,
    start: round2(w.start),
    end: round2(Math.max(w.start + 0.05, w.end)),
    index,
  }));

  if (!out.length || !savedCuts.length) return out;

  // Prefer verified cuts first, then newest cuts
  const sortedCuts = [...savedCuts]
    .filter((c) => Number.isFinite(c.startSec) && Number.isFinite(c.endSec) && c.endSec > c.startSec + 0.02)
    .sort((a, b) => {
      if (Boolean(a.verified) !== Boolean(b.verified)) return a.verified ? -1 : 1;
      return (b.createdAt || '').localeCompare(a.createdAt || '');
    });

  const usedWordIndices = new Set<number>();

  for (const cut of sortedCuts) {
    const cutNorm = normalizeWordForStampMatch(cut.target.surface);
    if (!cutNorm) continue;
    const cutMid = (cut.startSec + cut.endSec) / 2;

    // 1. Exact full-word match (preferring closest existing timestamp if word appears multiple times)
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < out.length; i++) {
      if (usedWordIndices.has(i)) continue;
      const wNorm = normalizeWordForStampMatch(out[i].word);
      if (wNorm === cutNorm) {
        const wMid = (out[i].start + out[i].end) / 2;
        const dist = Math.abs(wMid - cutMid);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
    }

    // 2. Fallback: if the word was edited in spelling (e.g. diacritic tweaked), match by strong time overlap
    //    (midpoint inside [start..end] or >55% overlap) + reasonable similarity so a saved cut still sticks!
    if (bestIdx < 0) {
      let bestOverlapScore = 0;
      for (let i = 0; i < out.length; i++) {
        if (usedWordIndices.has(i)) continue;
        const overlapStart = Math.max(out[i].start, cut.startSec);
        const overlapEnd = Math.min(out[i].end, cut.endSec);
        const overlap = Math.max(0, overlapEnd - overlapStart);
        const cutDur = Math.max(0.05, cut.endSec - cut.startSec);
        const wordDur = Math.max(0.05, out[i].end - out[i].start);
        const iou = overlap / Math.max(0.05, Math.min(cutDur, wordDur));
        const sim = diceSimilarity(normalizeWordForStampMatch(out[i].word), cutNorm);
        if (iou >= 0.55 && sim >= 0.45) {
          const score = iou * 0.6 + sim * 0.4;
          if (score > bestOverlapScore) {
            bestOverlapScore = score;
            bestIdx = i;
          }
        }
      }
    }

    if (bestIdx >= 0) {
      usedWordIndices.add(bestIdx);
      out[bestIdx] = {
        ...out[bestIdx],
        start: round2(cut.startSec),
        end: round2(Math.max(cut.startSec + 0.05, cut.endSec)),
        lockedByCut: cut,
      };
    }
  }

  return out;
}

/**
 * Resolve the authoritative word stamps for a segment:
 * always synchronized 1-to-1 with `seg.ld`, with all saved cuts applied on top.
 */
export function resolveSegmentWordStamps(
  seg: TranscriptSegment,
  savedCuts: Attestation[] = [],
  fallbackEndSec?: number,
): ResolvedWordStamp[] {
  const tokens = tokenizeTranscriptionWords(seg.ld || '');
  if (!tokens.length) return [];

  const existing = seg.words || [];
  const exactOrderMatch =
    existing.length === tokens.length &&
    existing.every((w, i) => normalizeWordForStampMatch(w.word) === normalizeWordForStampMatch(tokens[i]));

  if (exactOrderMatch) {
    // Keep exact token spelling from transcription (`seg.ld`) + existing timestamps + saved cut overrides
    const synced = existing.map((w, i) => ({
      word: tokens[i],
      start: w.start,
      end: w.end,
    }));
    return applySavedCutsToStamps(synced, savedCuts);
  }

  const reconciled = reconcileWordStampsWithText(seg.ld || '', existing, {
    segStart: seg.start,
    segEnd:
      typeof seg.end === 'number' && seg.end > (seg.start || 0)
        ? seg.end
        : fallbackEndSec,
    savedCuts,
  });
  return applySavedCutsToStamps(reconciled, savedCuts);
}
