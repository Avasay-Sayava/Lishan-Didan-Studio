/**
 * Deterministic Naghada (Naqadeh / Solduz) Jewish Neo-Aramaic (Lishán Didán)
 * Orthography -> IPA Transducer.
 *
 * Distinct from Christian Urmia & Mahabad conventions:
 * - '+' marks suprasegmental emphasis / pharyngealization / velarization spread
 *   across the phonological word (affecting vowels a->ɑ, e->ɛ, i->ɪ, u->ʊ and
 *   coronals/liquids with ˤ).
 * - '∅' marks historical weak/zero radical (silent in surface realization).
 * - Preserves Naghada schwa ə, affricates č [tʃ], j [dʒ], sibilants š [ʃ], ž [ʒ],
 *   emphatics ṣ [sˤ], ṭ [tˤ], velar/uvular fricatives x [x], ġ/γ [ɣ], pharyngeal ḥ [ħ],
 *   ʿ [ʕ], glottal ʾ [ʔ], and vowel length macrons ā [aː], ē [eː], ī [iː], ō [oː], ū [uː].
 */

const CONS_MAP: Record<string, string> = {
  š: 'ʃ',
  č: 'tʃ',
  ž: 'ʒ',
  j: 'dʒ',
  ṣ: 'sˤ',
  ṭ: 'tˤ',
  ḍ: 'dˤ',
  ẓ: 'zˤ',
  ġ: 'ɣ',
  γ: 'ɣ',
  ḥ: 'ħ',
  ʿ: 'ʕ',
  ʾ: 'ʔ',
  '\'': 'ʔ',
  q: 'q',
  x: 'x',
  y: 'j',
  w: 'w',
  r: 'ɾ',
  l: 'l',
  m: 'm',
  n: 'n',
  p: 'p',
  b: 'b',
  t: 't',
  d: 'd',
  k: 'k',
  g: 'ɡ',
  f: 'f',
  v: 'v',
  s: 's',
  z: 'z',
  h: 'h',
  c: 'ts',
};

const VOWEL_PLAIN: Record<string, string> = {
  ā: 'aː',
  ē: 'eː',
  ī: 'iː',
  ō: 'oː',
  ū: 'uː',
  a: 'a',
  e: 'ɛ',
  i: 'i',
  o: 'o',
  u: 'u',
  ə: 'ə',
};

const VOWEL_EMPHATIC: Record<string, string> = {
  ā: 'ɑː',
  ē: 'eˤː',
  ī: 'ɨː',
  ō: 'ɔː',
  ū: 'uˤː',
  a: 'ɑ',
  e: 'ɛˤ',
  i: 'ɪ',
  o: 'ɔ',
  u: 'ʊ',
  ə: 'əˤ',
};

const EMPHATIC_CONS = new Set(['t', 'd', 's', 'z', 'l', 'r', 'n', 'ʃ', 'tʃ', 'ɾ']);

function isVowelChar(ch: string): boolean {
  return ch in VOWEL_PLAIN;
}

function transliterateWordToken(raw: string): string {
  const token = raw.normalize('NFC').toLowerCase().trim();
  if (!token) return '';

  // Detect Naghada suprasegmental emphasis marker '+'
  const isEmphaticWord = token.includes('+') || /[ṣṭḍẓ]/.test(token);
  const cleanRaw = token.replace(/[+∅ˈˌ]/g, '');
  if (!cleanRaw) return '';

  // Split into base+combining clusters so accented vowels (e.g. e + grave, a + macron + grave, ə + grave)
  // map cleanly to their vowel IPA while recording explicit stress position (acute U+0301 or nuclear grave U+0300).
  const clusters: Array<{ base: string; stressed: boolean }> = [];
  const nfd = cleanRaw.normalize('NFD');
  let i = 0;
  while (i < nfd.length) {
    const ch = nfd[i];
    let comb = '';
    i++;
    while (i < nfd.length && /[\u0300-\u036f]/.test(nfd[i])) {
      comb += nfd[i];
      i++;
    }
    const stressed = /[\u0300\u0301\u030F]/.test(comb);
    const nonStressComb = comb.replace(/[\u0300\u0301\u030F]/g, '');
    const normalizedChar = (ch + nonStressComb).normalize('NFC');
    clusters.push({ base: normalizedChar, stressed });
  }

  const out: string[] = [];
  const vowelPositions: number[] = [];
  let explicitStressedVowelPos: number | null = null;

  for (let idx = 0; idx < clusters.length; idx++) {
    const { base: ch, stressed } = clusters[idx];
    const nextCh = clusters[idx + 1]?.base || '';
    const two = ch + nextCh;
    if (two === 'sh') {
      out.push(isEmphaticWord ? 'ʃˤ' : 'ʃ');
      idx++;
      continue;
    }
    if (two === 'ch') {
      out.push(isEmphaticWord ? 'tʃˤ' : 'tʃ');
      idx++;
      continue;
    }
    if (two === 'kh') {
      out.push('x');
      idx++;
      continue;
    }
    if (two === 'gh') {
      out.push('ɣ');
      idx++;
      continue;
    }

    if (isVowelChar(ch)) {
      const pos = out.length;
      vowelPositions.push(pos);
      if (stressed) explicitStressedVowelPos = pos;
      out.push((isEmphaticWord ? VOWEL_EMPHATIC : VOWEL_PLAIN)[ch] || ch);
    } else if (ch in CONS_MAP) {
      const mapped = CONS_MAP[ch];
      if (isEmphaticWord && EMPHATIC_CONS.has(mapped) && !mapped.includes('ˤ')) {
        out.push(`${mapped}ˤ`);
      } else {
        out.push(mapped);
      }
    } else if (ch === '-' || ch === '·') {
      out.push('.');
    }
  }

  // Naghada default word stress is word-final (ultimate), unless an explicit stress/nuclear stress mark is present.
  if (vowelPositions.length >= 1) {
    const targetVowelIdx =
      explicitStressedVowelPos !== null
        ? explicitStressedVowelPos
        : vowelPositions[vowelPositions.length - 1];
    if (vowelPositions.length === 1) {
      out.unshift('ˈ');
    } else {
      const stressPos = Math.max(0, targetVowelIdx - 1);
      if (out[stressPos] && out[stressPos] !== '.') {
        out.splice(stressPos, 0, 'ˈ');
      } else {
        out.splice(targetVowelIdx, 0, 'ˈ');
      }
    }
  }

  const joined = out.join('');
  return isEmphaticWord && !joined.includes('ˤ') ? `ˁ${joined}` : joined;
}

const IPA_CACHE = new Map<string, string>();
const MAX_IPA_CACHE = 4096;

/**
 * Computes deterministic Naghada IPA wrapped in /.../.
 * Handles multi-word expressions, slash variants, and root skeletons gracefully.
 */
export function computeNaghadaIpa(input: string, isRoot = false): string {
  const trimmed = (input || '').trim();
  if (!trimmed) return '';
  const cacheKey = `${isRoot ? '1' : '0'}|${trimmed}`;
  const cached = IPA_CACHE.get(cacheKey);
  if (cached !== undefined) return cached;

  let result: string;
  if (isRoot) {
    // For consonantal roots like "+r-x-š" or "∅-d-y", render consonant skeleton IPA
    const isEmph = trimmed.includes('+');
    const parts = trimmed
      .replace(/\+/g, '')
      .split(/[-\s]+/)
      .filter(Boolean)
      .map((rad) => {
        if (rad === '∅') return '∅';
        const sub = rad.split('/').map((alt) => {
          if (alt === '∅') return '∅';
          const mapped = CONS_MAP[alt.toLowerCase()] || alt;
          return isEmph && EMPHATIC_CONS.has(mapped) && !mapped.includes('ˤ') ? `${mapped}ˤ` : mapped;
        });
        return sub.join('/');
      });
    result = `/${isEmph ? 'ˁ' : ''}${parts.join('-')}/`;
  } else {
    const words = trimmed.split(/\s+/).filter(Boolean);
    const rendered = words.map((w) => {
      if (w.includes('/')) {
        return w
          .split('/')
          .map((part) => transliterateWordToken(part))
          .filter(Boolean)
          .join(' ~ ');
      }
      return transliterateWordToken(w);
    });
    result = `/${rendered.filter(Boolean).join(' ')}/`;
  }

  if (IPA_CACHE.size >= MAX_IPA_CACHE) {
    const firstKey = IPA_CACHE.keys().next().value;
    if (firstKey !== undefined) IPA_CACHE.delete(firstKey);
  }
  IPA_CACHE.set(cacheKey, result);
  return result;
}
