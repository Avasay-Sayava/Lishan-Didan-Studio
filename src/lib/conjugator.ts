// Wrapper around the user's real Naghada conjugator from Avasay-Sayava/Lishan-Didan/conjugator/lishan-conjugation.js
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore JS module from user repository
import { TENSES, MORPHS, generate } from './lishan-conjugation.js';

export interface ParadigmRow {
  tense: string;
  label: string;
  forms: Array<{ morph: string; form: string }>;
}

const TENSE_CONFIG: Array<{ key: string; label: string; morphs: Array<string | null> }> = [
  { key: TENSES.PRESENT, label: 'Present / Realis', morphs: ['m_1s', 'f_1s', '1p', 'm_2s', 'f_2s', '2p', 'm_3s', 'f_3s', '3p'] },
  { key: TENSES.IRREALIS, label: 'Irrealis', morphs: ['m_1s', 'f_1s', '1p', 'm_2s', 'f_2s', '2p', 'm_3s', 'f_3s', '3p'] },
  { key: TENSES.PAST, label: 'Past', morphs: ['1s', '1p', 'm_2s', 'f_2s', '2p', 'm_3s', 'f_3s', '3p'] },
  { key: TENSES.PERFECT, label: 'Perfect', morphs: ['m_1s', 'f_1s', '1p', 'm_2s', 'f_2s', '2p', 'm_3s', 'f_3s', '3p'] },
  { key: TENSES.IMPERATIVE, label: 'Imperative', morphs: ['2s', '2p'] },
  { key: TENSES.GERUND, label: 'Gerund', morphs: [null] },
];

export function generateNaghadaParadigm(rootText: string): { rows: ParadigmRow[]; error?: string } {
  const clean = (rootText || '').trim().replace(/ġ/g, 'γ');
  if (!clean || !clean.includes('-')) {
    return { rows: [], error: 'Enter a hyphenated Naghada root (e.g. k-t-b or h-w-y/∅)' };
  }

  const rows: ParadigmRow[] = [];
  let anySuccess = false;
  let lastError: string | undefined;

  for (const cfg of TENSE_CONFIG) {
    const forms: Array<{ morph: string; form: string }> = [];
    for (const morph of cfg.morphs) {
      if (morph !== null && !MORPHS.includes(morph)) continue;
      try {
        const res = generate(clean, cfg.key, morph);
        if (typeof res === 'string' && res.trim()) {
          forms.push({ morph: morph ?? 'ger', form: res });
          anySuccess = true;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    if (forms.length > 0) {
      rows.push({ tense: cfg.key, label: cfg.label, forms });
    }
  }

  return { rows, error: anySuccess ? undefined : lastError || 'Root pattern not yet handled by conjugator rules' };
}

export function foldClientSearch(input: string): string {
  return (input || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\u0301\u0306]/g, '')
    .replace(/[āáă]/g, 'a')
    .replace(/[ēéĕ]/g, 'e')
    .replace(/[īíĭ]/g, 'i')
    .replace(/[ōóŏ]/g, 'o')
    .replace(/[ūúŭ]/g, 'u')
    .replace(/[+∅ʾʿ'’`\-/]/g, '')
    .replace(/γ/g, 'ġ')
    .trim();
}

export function guessConsonantSkeleton(word: string): string {
  return (word || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\u0301\u0306+]/g, '')
    .replace(/[āēīōūáéíóúăĕĭŏŭaeiouə]/g, '')
    .replace(/[^a-zčšṣžġγḥʿʾ∅]/g, '');
}
