import type { WordTiming } from '../../shared/types';
import { foldClientSearch } from './conjugator';

export interface DisplaySubToken {
  display: string;
  clean: string;
  timed?: WordTiming;
  separatorBefore?: string;
  separatorAfter?: string;
  dir: 'rtl' | 'ltr';
  /** Shared identifier for all parts of a hyphenated word (e.g. word1-word2-word3 or ה-əlha) */
  chainId?: string;
  /** 0-based position of this part within its hyphenated chain */
  chainIndex?: number;
}

export interface DisplayTokenGroup {
  key: string;
  rawText: string;
  isStandalonePunct?: boolean;
  isLineBreak?: boolean;
  noSpaceBefore?: boolean;
  dir: 'rtl' | 'ltr' | 'neutral';
  subs: DisplaySubToken[];
}

export interface DisplayBidiRun {
  key: string;
  dir: 'rtl' | 'ltr';
  isLineBreak?: boolean;
  spaceBefore: boolean;
  leadingPunctBeforeRun?: string;
  trailingPunctAfterRun?: string;
  groups: DisplayTokenGroup[];
}

const EDGE_PUNCT_RE = /^[,.;:!?()[\]"'״׳—–]+|[,.;:!?()[\]"'״׳—–]+$/g;
const STANDALONE_DASH_RE = /^[-–—]+$/;
const HEBREW_CHAR_RE = /[\u0590-\u05FF]/g;
// Includes Latin, Latin Extended, IPA Extensions (ə, ʃ, etc.), and Latin Extended Additional
const LATIN_CHAR_RE = /[A-Za-z\u00C0-\u02AF\u1E00-\u1EFF]/g;

function stripEdgePunct(s: string): string {
  return s.replace(EDGE_PUNCT_RE, '');
}

export function isHebrewDominant(text?: string): boolean {
  if (!text) return false;
  const heb = (text.match(HEBREW_CHAR_RE) || []).length;
  if (heb === 0) return false;
  const lat = (text.match(LATIN_CHAR_RE) || []).length;
  return heb >= lat;
}

export function detectTokenDir(text?: string): 'rtl' | 'ltr' | 'neutral' {
  if (!text) return 'neutral';
  const heb = (text.match(HEBREW_CHAR_RE) || []).length;
  const lat = (text.match(LATIN_CHAR_RE) || []).length;
  if (heb === 0 && lat === 0) return 'neutral';
  return heb >= lat ? 'rtl' : 'ltr';
}

/**
 * Flatten WordTiming[] so any legacy hyphen-joined timing entry (e.g. "bēt-sēfer")
 * is proportionally expanded into atomic sub-word timings, skipping standalone dashes.
 */
function flattenWordTimings(words?: WordTiming[]): WordTiming[] {
  if (!words?.length) return [];
  const out: WordTiming[] = [];
  for (const w of words) {
    const raw = (w.word || '').trim();
    if (!raw || STANDALONE_DASH_RE.test(raw)) continue;
    const parts = raw.split('-').filter((p) => p.length > 0);
    if (parts.length <= 1) {
      out.push(w);
      continue;
    }
    const totalChars = Math.max(1, parts.reduce((acc, p) => acc + p.length, 0));
    const dur = Math.max(0.05, w.end - w.start);
    let cur = w.start;
    parts.forEach((part, idx) => {
      const share = dur * (part.length / totalChars);
      const start = Number(cur.toFixed(2));
      const end = idx === parts.length - 1 ? w.end : Number(Math.max(start + 0.04, cur + share).toFixed(2));
      cur += share;
      out.push({ word: part, start, end, confidence: w.confidence });
    });
  }
  return out;
}

/**
 * Split a sentence into flat atomic tokens (cutting between '-'s while skipping bare dashes).
 * Used for Stamps Editor seeding, Tap-M live stamping, and IGT tokenization.
 */
export function splitSentenceForTimingOrIgt(ld: string): string[] {
  const out: string[] = [];
  for (const w of (ld || '').split(/\s+/).filter(Boolean)) {
    if (STANDALONE_DASH_RE.test(w)) continue;
    const parts = w.split('-').filter(Boolean);
    if (parts.length > 1) {
      out.push(...parts);
    } else if (parts.length === 1) {
      out.push(parts[0]);
    }
  }
  return out;
}

/**
 * Build clickable display token groups directly from `seg.ld` so every hyphen (`-`),
 * punctuation mark, and explicit line break (`\n`) is ALWAYS visually preserved, while
 * mapping `seg.words` timestamps onto each atomic clickable sub-word.
 *
 * Mixed-script hyphenated complexes (e.g. Hebrew prefix + Latin word `ה-əlha`) are split
 * into adjacent same-script groups with `noSpaceBefore: true` so the Hebrew prefix stays
 * in the RTL stream while the Latin word joins the LTR bidi run seamlessly.
 */
export function buildDisplayTokenGroups(
  segKey: string,
  ld?: string,
  words?: WordTiming[],
): DisplayTokenGroup[] {
  const flatTimings = flattenWordTimings(words);
  const rawStr = (ld || '').replace(/\r\n/g, '\n');
  const baseDir: 'rtl' | 'ltr' = isHebrewDominant(rawStr) ? 'rtl' : 'ltr';

  // Fallback if segment text is empty but word timings exist
  if (!rawStr.trim()) {
    return flatTimings.map((w, i) => {
      const clean = stripEdgePunct(w.word);
      const d = detectTokenDir(w.word);
      return {
        key: `${segKey}-w-${i}`,
        rawText: w.word,
        dir: d,
        subs: [{ display: w.word, clean, timed: w, dir: d === 'neutral' ? baseDir : d }],
      };
    });
  }

  let cursor = 0;
  const takeTiming = (part: string): WordTiming | undefined => {
    if (cursor >= flatTimings.length) return undefined;
    const targetFold = foldClientSearch(stripEdgePunct(part));
    if (targetFold) {
      const maxLook = Math.min(flatTimings.length - 1, cursor + 3);
      for (let k = cursor; k <= maxLook; k++) {
        if (foldClientSearch(stripEdgePunct(flatTimings[k].word)) === targetFold) {
          cursor = k + 1;
          return flatTimings[k];
        }
      }
    }
    return flatTimings[cursor++];
  };

  const groups: DisplayTokenGroup[] = [];
  const lines = rawStr.split('\n');
  let tokenIdx = 0;

  lines.forEach((line, lineIdx) => {
    if (lineIdx > 0) {
      groups.push({
        key: `${segKey}-br-${lineIdx}`,
        rawText: '\n',
        isLineBreak: true,
        dir: 'neutral',
        subs: [],
      });
    }
    const lineTokens = line.split(/[ \t]+/).filter(Boolean);
    lineTokens.forEach((raw) => {
      const idx = tokenIdx++;
      if (STANDALONE_DASH_RE.test(raw)) {
        groups.push({
          key: `${segKey}-p-${idx}`,
          rawText: raw,
          isStandalonePunct: true,
          dir: 'neutral',
          subs: [],
        });
        return;
      }

      if (raw.includes('-')) {
        const segments = raw.split('-');
        const nonEmpty = segments.filter((p) => p.length > 0);
        if (nonEmpty.length > 1) {
          const chainId = `${segKey}-ch-${idx}`;
          const subs: DisplaySubToken[] = [];
          let pendingHyphen = raw.startsWith('-');
          for (let sIdx = 0; sIdx < segments.length; sIdx++) {
            const part = segments[sIdx];
            if (!part) {
              pendingHyphen = true;
              continue;
            }
            const clean = stripEdgePunct(part);
            const timed = takeTiming(part);
            const partDirRaw = detectTokenDir(part);
            const partDir: 'rtl' | 'ltr' = partDirRaw === 'neutral' ? baseDir : partDirRaw;
            const chainIndex = subs.length;
            subs.push({
              display: part,
              clean,
              timed,
              separatorBefore: chainIndex > 0 || pendingHyphen ? '-' : undefined,
              dir: partDir,
              chainId,
              chainIndex,
            });
            pendingHyphen = false;
          }

          // Check if hyphenated sub-parts switch script (e.g. Hebrew prefix "ה" + Latin "əlha")
          const distinctDirs = new Set(subs.map((s) => s.dir));
          if (distinctDirs.size > 1) {
            subs.forEach((sub, sIdx) => {
              const nextSub = subs[sIdx + 1];
              // Keep the '-' visually attached to the prefix side (e.g. "ה-") when switching script
              const attachHyphenAfter = Boolean(nextSub && nextSub.separatorBefore && nextSub.dir !== sub.dir);
              const keepHyphenBefore = sIdx === 0 ? sub.separatorBefore : subs[sIdx - 1].dir === sub.dir ? sub.separatorBefore : undefined;
              groups.push({
                key: `${segKey}-gm-${idx}-${sIdx}`,
                rawText: sub.display,
                dir: sub.dir,
                noSpaceBefore: sIdx > 0,
                subs: [
                  {
                    ...sub,
                    separatorBefore: keepHyphenBefore,
                    separatorAfter: attachHyphenAfter ? '-' : undefined,
                  },
                ],
              });
            });
            return;
          }

          const groupDir = subs[0]?.dir || baseDir;
          groups.push({
            key: `${segKey}-g-${idx}`,
            rawText: raw,
            dir: groupDir,
            subs,
          });
          return;
        }
      }

      const clean = stripEdgePunct(raw);
      const timed = takeTiming(raw);
      const d = detectTokenDir(raw);
      groups.push({
        key: `${segKey}-t-${idx}`,
        rawText: raw,
        dir: d,
        subs: [{ display: raw, clean, timed, dir: d === 'neutral' ? baseDir : d }],
      });
    });
  });

  return groups;
}

/**
 * Group token groups into directional bidi runs so embedded Hebrew phrases inside
 * LTR Lishan Didan sentences (e.g. "gezəxwa בית ספר goyme") flow RTL ("בית ספר"),
 * AND embedded Lishan Didan/Latin phrases inside RTL Hebrew sentences (e.g.
 * "אז ה-əlha mante, əlha gallox, בעזרת השם") flow LTR ("əlha mante, əlha gallox,")!
 */
export function buildBidiDisplayRuns(
  segKey: string,
  ld?: string,
  words?: WordTiming[],
): { baseDir: 'rtl' | 'ltr'; runs: DisplayBidiRun[] } {
  const baseDir: 'rtl' | 'ltr' = isHebrewDominant(ld) ? 'rtl' : 'ltr';
  const groups = buildDisplayTokenGroups(segKey, ld, words);
  const runs: DisplayBidiRun[] = [];

  // Resolve neutral tokens (like standalone dashes or numbers):
  // keep them in the opposite-script run ONLY if sandwiched between two opposite-script tokens.
  const resolvedDirs: Array<'rtl' | 'ltr'> = groups.map((g, i) => {
    if (g.isLineBreak) return baseDir;
    if (g.dir !== 'neutral') return g.dir;
    let prevDir: 'rtl' | 'ltr' | null = null;
    for (let k = i - 1; k >= 0; k--) {
      if (groups[k].isLineBreak) break;
      if (groups[k].dir !== 'neutral') {
        prevDir = groups[k].dir as 'rtl' | 'ltr';
        break;
      }
    }
    let nextDir: 'rtl' | 'ltr' | null = null;
    for (let k = i + 1; k < groups.length; k++) {
      if (groups[k].isLineBreak) break;
      if (groups[k].dir !== 'neutral') {
        nextDir = groups[k].dir as 'rtl' | 'ltr';
        break;
      }
    }
    if (prevDir && nextDir && prevDir === nextDir) return prevDir;
    return baseDir;
  });

  let runIdx = 0;
  let atLineStart = true;

  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (g.isLineBreak) {
      runs.push({
        key: g.key,
        dir: baseDir,
        isLineBreak: true,
        spaceBefore: false,
        groups: [],
      });
      atLineStart = true;
      continue;
    }

    const dir = resolvedDirs[i];
    const lastRun = runs[runs.length - 1];
    if (lastRun && !lastRun.isLineBreak && lastRun.dir === dir) {
      lastRun.groups.push(g);
    } else {
      runs.push({
        key: `${segKey}-run-${runIdx++}`,
        dir,
        spaceBefore: !atLineStart && !g.noSpaceBefore,
        groups: [g],
      });
    }
    atLineStart = false;
  }

  // For opposite-script runs, pull outer leading/trailing boundary punctuation
  // (e.g. opening quote before an LTR phrase, or trailing comma/period at the end
  // of an LTR phrase before returning to Hebrew) into the base paragraph direction
  // so it matches the Unicode Bidirectional Algorithm (UBA).
  const LEAD_BOUNDARY_RE = /^([(\["'״׳]+)(.+)$/;
  const TRAIL_BOUNDARY_RE = /^(.+?)([,.;:!?)\]"'״׳…]+)$/;

  for (const run of runs) {
    if (run.isLineBreak || run.dir === baseDir || run.groups.length === 0) continue;

    const firstGroup = run.groups[0];
    if (!firstGroup.isStandalonePunct && firstGroup.subs.length > 0) {
      const firstSub = firstGroup.subs[0];
      if (!firstSub.separatorBefore) {
        const m = LEAD_BOUNDARY_RE.exec(firstSub.display);
        if (m && m[2] && detectTokenDir(m[2]) !== 'neutral') {
          run.leadingPunctBeforeRun = m[1];
          firstSub.display = m[2];
        }
      }
    }

    const lastGroup = run.groups[run.groups.length - 1];
    if (!lastGroup.isStandalonePunct && lastGroup.subs.length > 0) {
      const lastSub = lastGroup.subs[lastGroup.subs.length - 1];
      if (!lastSub.separatorAfter) {
        const m = TRAIL_BOUNDARY_RE.exec(lastSub.display);
        if (m && m[1] && detectTokenDir(m[1]) !== 'neutral') {
          run.trailingPunctAfterRun = m[2];
          lastSub.display = m[1];
        }
      }
    }
  }

  return { baseDir, runs };
}

export interface WordKaraokeState {
  /** True while the word is waking up (lead-in), speaking, or softly releasing */
  active: boolean;
  /** 0..1 visual glow/opacity envelope (smooth fade-in during lead-in, 1 during word, smooth fade-out during tail) */
  intensity: number;
  /** 0..1 continuous sweep progress along the word */
  progress: number;
}

const KARAOKE_LEAD_IN_SEC = 0.09;
const KARAOKE_TAIL_SEC = 0.08;

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Compute natural, perceptually-aligned karaoke animation state for a timed word:
 * - Begins illuminating ~90ms before acoustic onset so the eye lands right on the spoken word
 * - Sweeps smoothly across the word using an organic ease curve (no jerky width jumps)
 * - Softly fades out over ~80ms after word end instead of blinking off abruptly
 */
export function computeWordKaraokeState(
  curTime: number,
  start?: number,
  end?: number,
  enabled = true,
): WordKaraokeState {
  if (!enabled || typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) {
    return { active: false, intensity: 0, progress: 0 };
  }
  const safeEnd = Math.max(start + 0.05, end);
  const leadStart = Math.max(0, start - KARAOKE_LEAD_IN_SEC);
  const tailEnd = safeEnd + KARAOKE_TAIL_SEC;

  if (curTime < leadStart || curTime > tailEnd) {
    return { active: false, intensity: 0, progress: 0 };
  }

  if (curTime < start) {
    const u = (curTime - leadStart) / Math.max(0.01, start - leadStart);
    const eased = smoothstep01(u);
    return { active: true, intensity: eased, progress: eased * 0.12 };
  }

  if (curTime <= safeEnd) {
    const raw = (curTime - start) / Math.max(0.05, safeEnd - start);
    const sweep = 0.12 + 0.88 * Math.pow(Math.max(0, Math.min(1, raw)), 0.92);
    return { active: true, intensity: 1, progress: sweep };
  }

  const tailU = (curTime - safeEnd) / KARAOKE_TAIL_SEC;
  const fade = 1 - smoothstep01(tailU);
  return { active: fade > 0.02, intensity: fade, progress: 1 };
}

