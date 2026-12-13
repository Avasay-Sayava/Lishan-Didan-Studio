import * as yaml from 'js-yaml';
import type { RootEntry, WordEntry } from '../shared/types.js';

export const ROOT_KEY_ORDER = [
  'id',
  'root',
  'from',
  'cf',
  'stems',
  'stem',
  'class',
  'pretendant',
  'transitivity',
  'telicity',
  'bases',
  'lishan_didan',
  'meanings',
  'words',
  'pos',
  'forms',
  'ms',
  'fs',
  'sg',
  'pl',
  'meaning_en',
  'meaning_he',
  'idioms',
  'phrases',
  'examples',
];

export const WORD_KEY_ORDER = [
  'id',
  'word',
  'lishan_didan',
  'pos',
  'gender',
  'number',
  'countability',
  'invariable',
  'case',
  'usage',
  'root',
  'pattern',
  'from',
  'forms',
  'masculine_singular',
  'feminine_singular',
  'singular',
  'plural',
  'feminine_plural',
  'construct',
  'suffixed',
  'prefix',
  'annexed',
  'vocative',
  'variant',
  'meanings',
  'cf',
  'derived',
  'idioms',
  'phrases',
  'examples',
  'transitivity',
  'telicity',
  'meaning_en',
  'meaning_he',
];

// Exact Naghada Lishan Didan alphabet from Avasay-Sayava/Lishan-Didan/glossary/sort.py
export const NAGHADA_ALPHABET = [
  '∅', '+∅', 'a', '+a', 'b', '+b', 'c', '+c', 'č', '+č', 'd', '+d', 'e', '+e',
  'ə', '+ə', 'f', '+f', 'g', '+g', 'ġ', '+ġ', 'h', '+h', 'i', '+i', 'j', '+j',
  'k', '+k', 'l', '+l', 'm', '+m', 'n', '+n', 'o', '+o', 'p', '+p', 'q', '+q',
  'r', '+r', 's', '+s', 'ṣ', '+ṣ', 'š', '+š', 't', '+t', 'u', '+u', 'v', '+v',
  'w', '+w', 'x', '+x', 'y', '+y', 'z', '+z', 'ž', '+ž',
];

const ALPHA_INDEX = new Map<string, number>(NAGHADA_ALPHABET.map((tok, i) => [tok, i]));
const SORT_TOKENS = [...NAGHADA_ALPHABET].sort((a, b) => b.length - a.length);
const SORT_REGEX = new RegExp(
  `(${SORT_TOKENS.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}|.)`,
  'g',
);

const VOWEL_FOLD: Record<string, string> = {
  ā: 'a', ē: 'e', ī: 'i', ō: 'o', ū: 'u',
  á: 'a', é: 'e', í: 'i', ó: 'o', ú: 'u',
  à: 'a', è: 'e', ì: 'i', ò: 'o', ù: 'u',
  ă: 'a', ĕ: 'e', ĭ: 'i', ŏ: 'o', ŭ: 'u',
  ḕ: 'e', ḗ: 'e', ṑ: 'o', ṓ: 'o',
};

/**
 * Strips prosodic nuclear-stress marks (grave accent U+0300 / double-grave U+030F)
 * while preserving vowel length macrons (ā ē ī ō ū), consonant diacritics (š č ž ṣ ġ),
 * and non-default lexical acute stress (á é). Example: "yālè" -> "yāle".
 */
export function stripNuclearStress(input: string): string {
  if (!input) return '';
  return input
    .normalize('NFD')
    .replace(/[\u0300\u030F]/g, '')
    .normalize('NFC');
}

const ORTHO_MAP: Record<string, string> = {
  ş: 'š',
  Ş: 'Š',
  ç: 'č',
  Ç: 'Č',
  ț: 't',
  ţ: 't',
  Ţ: 'T',
  Ț: 'T',
  ğ: 'ġ',
  Ğ: 'Ġ',
};

export function normalizeOrthography(input: string): string {
  if (!input) return '';
  let s = input.normalize('NFC');
  // Fix combining-cedilla / comma-below sequences that NFC does not compose (e.g. z + U+0327)
  s = s.replace(/z[\u0327\u0326]/gi, (m) => (m[0] === 'Z' ? 'Ž' : 'ž'));
  s = s.replace(/s[\u0327\u0326]/gi, (m) => (m[0] === 'S' ? 'Š' : 'š'));
  s = s.replace(/c[\u0327\u0326]/gi, (m) => (m[0] === 'C' ? 'Č' : 'č'));
  s = s.replace(/t[\u0327\u0326]/gi, (m) => (m[0] === 'T' ? 'T' : 't'));
  s = s.replace(/[şŞçÇțţŢȚğĞ]/g, (ch) => ORTHO_MAP[ch] ?? ch);
  return s.normalize('NFC');
}

const SKIP_ORTHO_KEYS = new Set([
  'id',
  'entryId',
  'recordingId',
  'segmentId',
  'stemId',
  'audio_url',
  'audioUrl',
  'audio_file',
  'audioFilename',
  'local_filename',
  'driveFileId',
  'createdAt',
  'updatedAt',
  'ts',
  'url',
  'mimeType',
  'date',
  'time',
  'month',
  'source',
  'sourceType',
  'kind',
  'formKey',
  'baseKey',
  'status',
  'accessTier',
  'ipaOverride',
  'photoURL',
  'email',
  'uid',
  'provider',
  'model',
]);

/**
 * Recursively normalize diacritics & Unicode NFC across all linguistic text fields
 * of any saved record (words, roots, transcripts, segments, stamps, cuts, IGT, staging)
 * while leaving IDs, filenames, URLs, and timestamps untouched.
 */
export function normalizeDeepText<T>(value: T, keyName?: string): T {
  if (typeof value === 'string') {
    if (keyName && SKIP_ORTHO_KEYS.has(keyName)) return value;
    // Skip URLs and local_audio pointers
    if (/^(?:https?:\/\/|local_audio:|blob:|data:)/i.test(value)) return value;
    return normalizeOrthography(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeDeepText(item, keyName)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = v === undefined ? undefined : normalizeDeepText(v, k);
    }
    return out as T;
  }
  return value;
}

export function foldForSearch(input: string): string {
  return normalizeOrthography(input)
    .normalize('NFD')
    .toLowerCase()
    .replace(/[\u0300\u0301\u0304\u0306\u030F\u02C8\u02CC]/g, '')
    .normalize('NFC')
    .replace(/[āēīōūáéíóúàèìòùăĕĭŏŭḕḗṑṓ]/g, (c) => VOWEL_FOLD[c] ?? c)
    .replace(/[+∅ʾʿ'’`\-/]/g, '')
    .replace(/γ/g, 'ġ')
    .replace(/ɾ/g, 'r')
    .trim();
}

export function sortKeyTuple(text: string): number[] {
  const clean = String(text || '')
    .normalize('NFD')
    .toLowerCase()
    .replace(/[\u0300\u0301\u0304\u0306\u030F\u02C8\u02CC]/g, '')
    .normalize('NFC')
    .replace(/[āēīōūáéíóúàèìòùăĕĭŏŭḕḗṑṓ]/g, (c) => VOWEL_FOLD[c] ?? c);
  const res: number[] = [];
  for (const m of clean.matchAll(SORT_REGEX)) {
    const tok = m[1];
    const idx = ALPHA_INDEX.get(tok);
    res.push(idx !== undefined ? idx : 999 + tok.codePointAt(0)!);
  }
  return res;
}

export function compareNaghadaText(a: string, b: string): number {
  const ka = sortKeyTuple(a);
  const kb = sortKeyTuple(b);
  const len = Math.min(ka.length, kb.length);
  for (let i = 0; i < len; i++) {
    if (ka[i] !== kb[i]) return ka[i] - kb[i];
  }
  return ka.length - kb.length;
}

export function sortKeyString(text: string): string {
  return sortKeyTuple(text)
    .map((n) => String(n).padStart(5, '0'))
    .join('.');
}

export function sortRootsInPlace(roots: RootEntry[]): RootEntry[] {
  return roots.sort((a, b) => {
    const c = compareNaghadaText(a.root || '', b.root || '');
    if (c !== 0) return c;
    return (a.id || '').localeCompare(b.id || '');
  });
}

export function sortWordsInPlace(words: WordEntry[]): WordEntry[] {
  return words.sort((a, b) => {
    const c = compareNaghadaText(a.word || '', b.word || '');
    if (c !== 0) return c;
    return (a.id || '').localeCompare(b.id || '');
  });
}

const TRANSIENT_KEYS = new Set(['domains']);

export function normalizeOrderedData(item: unknown, keyOrder: string[], stripTransient = false): unknown {
  if (typeof item === 'string') {
    return normalizeOrthography(item);
  }
  if (Array.isArray(item)) {
    return item.map((x) => normalizeOrderedData(x, keyOrder, stripTransient));
  }
  if (item && typeof item === 'object') {
    const rec = item as Record<string, unknown>;
    const ordered: Record<string, unknown> = {};
    for (const k of keyOrder) {
      if (stripTransient && TRANSIENT_KEYS.has(k)) continue;
      if (k in rec && rec[k] !== undefined) {
        ordered[k] = SKIP_ORTHO_KEYS.has(k) ? rec[k] : normalizeOrderedData(rec[k], keyOrder, stripTransient);
      }
    }
    for (const k of Object.keys(rec)) {
      if (stripTransient && TRANSIENT_KEYS.has(k)) continue;
      if (!(k in ordered) && rec[k] !== undefined) {
        ordered[k] = SKIP_ORTHO_KEYS.has(k) ? rec[k] : normalizeOrderedData(rec[k], keyOrder, stripTransient);
      }
    }
    return ordered;
  }
  return item;
}

function maxIdNum(items: unknown, prefix: string): number {
  const pat = new RegExp(`^${prefix}(\\d+)$`);
  let maxN = 0;
  function walk(obj: unknown) {
    if (Array.isArray(obj)) {
      for (const x of obj) walk(x);
    } else if (obj && typeof obj === 'object') {
      const rec = obj as Record<string, unknown>;
      if (typeof rec.id === 'string') {
        const m = pat.exec(rec.id);
        if (m) maxN = Math.max(maxN, parseInt(m[1], 10));
      }
      for (const v of Object.values(rec)) walk(v);
    }
  }
  walk(items);
  return maxN;
}

export function nextId(items: unknown[], prefix: string): string {
  return `${prefix}${String(maxIdNum(items, prefix) + 1).padStart(4, '0')}`;
}

export function assignCanonicalIds(roots: RootEntry[], words: WordEntry[]): void {
  let nextR = maxIdNum(roots, 'r') + 1;
  let nextS = maxIdNum(roots, 's') + 1;
  let nextW = maxIdNum(words, 'w') + 1;
  let nextM = Math.max(maxIdNum(roots, 'm'), maxIdNum(words, 'm')) + 1;

  for (const r of roots) {
    if (!r.id) r.id = `r${String(nextR++).padStart(4, '0')}`;
    for (const st of r.stems || []) {
      if (!st.id) st.id = `s${String(nextS++).padStart(4, '0')}`;
      for (const m of st.meanings || []) {
        if (!m.id) m.id = `m${String(nextM++).padStart(4, '0')}`;
      }
    }
  }
  for (const w of words) {
    if (!w.id) w.id = `w${String(nextW++).padStart(4, '0')}`;
    for (const m of w.meanings || []) {
      if (!m.id) m.id = `m${String(nextM++).padStart(4, '0')}`;
    }
  }
}

export function parseRootsYaml(content: string): RootEntry[] {
  const parsed = yaml.load(content);
  return Array.isArray(parsed) ? (parsed as RootEntry[]) : [];
}

export function parseWordsYaml(content: string): WordEntry[] {
  const parsed = yaml.load(content);
  return Array.isArray(parsed) ? (parsed as WordEntry[]) : [];
}

function formatYamlScalar(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean' || typeof val === 'number') return String(val);
  return JSON.stringify(String(val).normalize('NFC'));
}

function serializeYamlValue(val: unknown, indent: number): string {
  const pad = ' '.repeat(indent);
  if (Array.isArray(val)) {
    if (val.length === 0) return '[]';
    const lines: string[] = [];
    for (const item of val) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const entries = Object.entries(item as Record<string, unknown>).filter(([, v]) => v !== undefined);
        if (entries.length === 0) {
          lines.push(`${pad}- {}`);
          continue;
        }
        entries.forEach(([k, v], idx) => {
          const prefix = idx === 0 ? `${pad}- ` : `${pad}  `;
          if (v && typeof v === 'object') {
            if (Array.isArray(v) && v.length === 0) {
              lines.push(`${prefix}${k}: []`);
            } else if (!Array.isArray(v) && Object.keys(v as Record<string, unknown>).length === 0) {
              lines.push(`${prefix}${k}: {}`);
            } else {
              lines.push(`${prefix}${k}:`);
              lines.push(serializeYamlValue(v, indent + 4));
            }
          } else {
            lines.push(`${prefix}${k}: ${formatYamlScalar(v)}`);
          }
        });
      } else if (Array.isArray(item)) {
        lines.push(`${pad}-`);
        lines.push(serializeYamlValue(item, indent + 2));
      } else {
        lines.push(`${pad}- ${formatYamlScalar(item)}`);
      }
    }
    return lines.join('\n');
  }

  if (val && typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return '{}';
    const lines: string[] = [];
    for (const [k, v] of entries) {
      if (v && typeof v === 'object') {
        if (Array.isArray(v) && v.length === 0) {
          lines.push(`${pad}${k}: []`);
        } else if (!Array.isArray(v) && Object.keys(v as Record<string, unknown>).length === 0) {
          lines.push(`${pad}${k}: {}`);
        } else {
          lines.push(`${pad}${k}:`);
          lines.push(serializeYamlValue(v, indent + 2));
        }
      } else {
        lines.push(`${pad}${k}: ${formatYamlScalar(v)}`);
      }
    }
    return lines.join('\n');
  }

  return `${pad}${formatYamlScalar(val)}`;
}

// Serializes matching Avasay-Sayava/Lishan-Didan/glossary/sort.py dump_yaml()
export function dumpCanonicalYaml(data: RootEntry[] | WordEntry[], isRoots: boolean): string {
  const ordered = normalizeOrderedData(
    isRoots ? sortRootsInPlace([...(data as RootEntry[])]) : sortWordsInPlace([...(data as WordEntry[])]),
    isRoots ? ROOT_KEY_ORDER : WORD_KEY_ORDER,
    true,
  ) as Array<Record<string, unknown>>;

  let text = serializeYamlValue(ordered, 0);
  text = text.replace(/\n- id:/g, '\n\n- id:');
  if (isRoots) {
    text = text.replace(/([^\n:]+)\n(    )- id:/g, '$1\n\n$2- id:');
  }
  return text.trim() + '\n';
}

export function extractConsonantSkeleton(word: string): string {
  const clean = normalizeOrthography(word)
    .normalize('NFD')
    .toLowerCase()
    .replace(/[\u0300\u0301\u0304\u0306\u030F\u02C8\u02CC+]/g, '')
    .normalize('NFC')
    .replace(/[āēīōūáéíóúàèìòùăĕĭŏŭḕḗṑṓaeiouə]/g, '')
    .replace(/[^a-zčšṣžġγḥʿʾ∅]/g, '');
  return clean;
}
