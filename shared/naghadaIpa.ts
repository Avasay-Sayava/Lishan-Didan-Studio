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
  const clean = token.replace(/[+∅]/g, '');
  if (!clean) return '';

  const out: string[] = [];
  const vowelPositions: number[] = [];

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    // Handle digraphs if ever written in ASCII notes (sh/ch/zh/kh/gh)
    const two = clean.slice(i, i + 2);
    if (two === 'sh') {
      out.push(isEmphaticWord ? 'ʃˤ' : 'ʃ');
      i++;
      continue;
    }
    if (two === 'ch') {
      out.push(isEmphaticWord ? 'tʃˤ' : 'tʃ');
      i++;
      continue;
    }
    if (two === 'kh') {
      out.push('x');
      i++;
      continue;
    }
    if (two === 'gh') {
      out.push('ɣ');
      i++;
      continue;
    }

    if (isVowelChar(ch)) {
      vowelPositions.push(out.length);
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

  // Insert primary stress mark (Naghada nouns/verbs typically carry penultimate stress, or ultimate if monosyllabic/final long)
  if (vowelPositions.length >= 2) {
    const targetVowelIdx = vowelPositions[vowelPositions.length - 2];
    const stressPos = Math.max(0, targetVowelIdx - 1);
    if (out[stressPos] && out[stressPos] !== '.') {
      out.splice(stressPos, 0, 'ˈ');
    } else {
      out.splice(targetVowelIdx, 0, 'ˈ');
    }
  } else if (vowelPositions.length === 1) {
    out.unshift('ˈ');
  }

  const joined = out.join('');
  return isEmphaticWord && !joined.includes('ˤ') ? `ˁ${joined}` : joined;
}

/**
 * Computes deterministic Naghada IPA wrapped in /.../.
 * Handles multi-word expressions, slash variants, and root skeletons gracefully.
 */
export function computeNaghadaIpa(input: string, isRoot = false): string {
  const trimmed = (input || '').trim();
  if (!trimmed) return '';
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
    return `/${isEmph ? 'ˁ' : ''}${parts.join('-')}/`;
  }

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
  return `/${rendered.filter(Boolean).join(' ')}/`;
}
