import type {
  AssimilationRule,
  BaseComparisonItem,
  ClassDetectionResult,
  DetectCondition,
  GrammarAffixTable,
  GrammarMorphDef,
  GrammarPhonology,
  GrammarSchema,
  GrammarTenseDef,
  PhoneticStemMerger,
  RootEntry,
  RootStem,
  SuffixJoinerConfig,
  TenseRuleSpec,
  VerbClassDef,
  VerbMixinDef,
  VirtualVerbForm,
} from '../../shared/types';

export const GRAMMAR_SCHEMA_VERSION = 1;

// ---- Phonological Primitives (driven by active editable GrammarPhonology) ----

export function createDefaultSuffixJoiners(): SuffixJoinerConfig {
  return {
    objectSuffix: '',
    inflectionSuffix: '',
    derivedSuffix: '',
    negationPrefix: ' ',
    assimilateAcrossHyphen: true,
  };
}

export function createDefaultAssimilationRules(): AssimilationRule[] {
  return [
    {
      id: 'nl-nn',
      label: 'n + l → nn',
      description: 'Assimilates l-suffixes after stem-final n (e.g. axlén + la → axlénna, zbən + le → zbənne)',
      pattern: 'nl',
      replacement: 'nn',
      isRegex: false,
      scope: 'all',
      enabled: true,
    },
    {
      id: 'rl-rr',
      label: 'r + l → rr',
      description: 'Optional assimilation of l-suffixes after r (e.g. amər + le → amərre)',
      pattern: 'rl',
      replacement: 'rr',
      isRegex: false,
      scope: 'all',
      enabled: false,
    },
    {
      id: 'tl-tt',
      label: 't + l → tt',
      description: 'Optional assimilation of l-suffixes after t',
      pattern: 'tl',
      replacement: 'tt',
      isRegex: false,
      scope: 'all',
      enabled: false,
    },
    {
      id: 'dl-dd',
      label: 'd + l → dd',
      description: 'Optional assimilation of l-suffixes after d',
      pattern: 'dl',
      replacement: 'dd',
      isRegex: false,
      scope: 'all',
      enabled: false,
    },
  ];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Module-level singleton Intl.Segmenter so we never re-allocate it per word (huge perf win!)
const GRAPHEME_SEGMENTER: { segment: (s: string) => Iterable<{ segment: string }> } | null =
  typeof Intl !== 'undefined' && typeof (Intl as any).Segmenter === 'function'
    ? new (Intl as any).Segmenter('en', { granularity: 'grapheme' })
    : null;

export function segmentGraphemes(word: string): string[] {
  if (!word) return [];
  if (GRAPHEME_SEGMENTER) {
    return Array.from(GRAPHEME_SEGMENTER.segment(word), (x) => x.segment);
  }
  return Array.from(word);
}

export function createPhonologyHelpers(phonology: GrammarPhonology) {
  const vowels = new Set(phonology.vowels || []);
  const voiced = new Set(phonology.voiced || []);
  const unvoiced = new Set(phonology.unvoiced || []);
  const stressMark = phonology.stressMark || '\u0301';
  const lengthMark = phonology.lengthMark || '\u0304';
  const joiners: SuffixJoinerConfig = {
    ...createDefaultSuffixJoiners(),
    ...(phonology.suffixJoiners || {}),
  };
  const assimilations: AssimilationRule[] = Array.isArray(phonology.assimilations)
    ? phonology.assimilations
    : createDefaultAssimilationRules();

  const stripStress = (word: string): string => {
    if (!word) return '';
    return word
      .normalize('NFD')
      .replace(new RegExp(escapeRegExp(stressMark), 'g'), '')
      .normalize('NFC');
  };

  const stripLength = (word: string): string => {
    if (!word) return '';
    return word
      .normalize('NFD')
      .replace(new RegExp(escapeRegExp(lengthMark), 'g'), '')
      .normalize('NFC');
  };

  const isVowel = (ch: string): boolean => {
    const clean = (ch || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return vowels.has(ch) || vowels.has(clean);
  };

  /**
   * Drops the acute stress mark when stress falls on the final vowel/syllable of a word,
   * because word-final stress is the unmarked default in Naghada Lishan Didan.
   * Preserves vowel length macrons (e.g. ḗ -> ē) and keeps non-final stress (e.g. axlénna, maqrḗxwa-lan).
   */
  const dropFinalStress = (text: string): string => {
    if (typeof text !== 'string' || !text) return '';
    const markRe = new RegExp(escapeRegExp(stressMark), 'g');
    return text
      .split(/(\s+)/)
      .map((part) => {
        if (!part || /^\s+$/.test(part)) return part;
        const letters = segmentGraphemes(part);
        let lastVowelIdx = -1;
        for (let i = 0; i < letters.length; i++) {
          const baseChar = letters[i].normalize('NFD').replace(/[\u0300-\u036f]/g, '');
          if (vowels.has(letters[i]) || vowels.has(baseChar)) {
            lastVowelIdx = i;
          }
        }
        if (lastVowelIdx < 0) return part;
        const lastNfd = letters[lastVowelIdx].normalize('NFD');
        if (!lastNfd.includes(stressMark)) return part;
        letters[lastVowelIdx] = lastNfd.replace(markRe, '').normalize('NFC');
        return letters.join('');
      })
      .join('');
  };

  const applyAssimilations = (
    word: string,
    options?: { context?: 'base' | 'suffix' | 'object_suffix'; tenseId?: string },
  ): string => {
    if (typeof word !== 'string' || !word) return '';
    const ctx = options?.context || 'all';
    const tenseId = options?.tenseId;
    let out = word;

    for (const rule of assimilations) {
      if (!rule || !rule.enabled || !rule.pattern) continue;
      if (rule.tenseIds && rule.tenseIds.length > 0 && tenseId && !rule.tenseIds.includes(tenseId)) {
        continue;
      }
      if (rule.scope === 'object_suffix' && ctx !== 'object_suffix' && ctx !== 'all') continue;
      if (rule.scope === 'suffix' && ctx === 'base') continue;

      try {
        if (rule.isRegex) {
          const re = new RegExp(rule.pattern, 'gu');
          out = out.replace(re, rule.replacement);
        } else if (joiners.assimilateAcrossHyphen && rule.pattern.length >= 2) {
          // Match across an optional hyphen joiner (e.g. "nl" matches both "nl" and "n-l" -> "nn")
          const chars = segmentGraphemes(rule.pattern);
          const re = new RegExp(chars.map((c) => escapeRegExp(c)).join('-?'), 'gu');
          out = out.replace(re, rule.replacement);
        } else {
          out = out.split(rule.pattern).join(rule.replacement);
        }
      } catch {
        // Ignore malformed user regex while editing
      }
    }
    return out;
  };

  const joinSuffix = (
    left: string,
    right: string,
    kind: 'object' | 'inflection' | 'derived' = 'object',
    tenseId?: string,
  ): string => {
    const l = String(left ?? '');
    const r = String(right ?? '');
    if (!r) return l;
    const sep =
      kind === 'object'
        ? joiners.objectSuffix
        : kind === 'derived'
          ? joiners.derivedSuffix
          : joiners.inflectionSuffix;
    const joined = sep && l && !l.endsWith(sep) && !r.startsWith(sep) ? `${l}${sep}${r}` : `${l}${r}`;
    return applyAssimilations(joined, {
      context: kind === 'object' ? 'object_suffix' : 'suffix',
      tenseId,
    });
  };

  const joinObj = (left: string, right: string, tenseId?: string): string =>
    joinSuffix(left, right, 'object', tenseId);

  const joinDerived = (left: string, right: string, tenseId?: string): string =>
    joinSuffix(left, right, 'derived', tenseId);

  const stress = (word: string, index: number): string => {
    if (typeof word !== 'string') return String(word ?? '');
    if (typeof index !== 'number' || Number.isNaN(index)) return word;
    const nfd = word.normalize('NFD');
    if (nfd.includes(stressMark)) return word;

    const letters = segmentGraphemes(word);
    if (letters.length === 0) return word;

    const vowelIndices: number[] = [];
    for (let i = 0; i < letters.length; i++) {
      const baseChar = letters[i].normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (vowels.has(letters[i]) || vowels.has(baseChar)) {
        vowelIndices.push(i);
      }
    }
    const vowelCount = vowelIndices.length;
    if (vowelCount === 0 || index >= vowelCount || index < -vowelCount) return word;

    const targetPos = ((index % vowelCount) + vowelCount) % vowelCount;
    const letterIdx = vowelIndices[targetPos];
    letters[letterIdx] = (letters[letterIdx] + stressMark).normalize('NFC');
    return letters.join('');
  };

  /**
   * Lengthens the index-th vowel in `word` by adding a macron (̄, U+0304),
   * supporting negative indices like -1 (last vowel) just like s()/stress().
   * Commutative with s(): preserves acute stress marks cleanly (e.g. é -> ḗ, i -> ī).
   */
  const lengthen = (word: string, index: number): string => {
    if (typeof word !== 'string') return String(word ?? '');
    if (typeof index !== 'number' || Number.isNaN(index)) return word;

    const letters = segmentGraphemes(word);
    if (letters.length === 0) return word;

    const vowelIndices: number[] = [];
    for (let i = 0; i < letters.length; i++) {
      const baseChar = letters[i].normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (vowels.has(letters[i]) || vowels.has(baseChar)) {
        vowelIndices.push(i);
      }
    }
    const vowelCount = vowelIndices.length;
    if (vowelCount === 0 || index >= vowelCount || index < -vowelCount) return word;

    const targetPos = ((index % vowelCount) + vowelCount) % vowelCount;
    const letterIdx = vowelIndices[targetPos];
    const targetNfd = letters[letterIdx].normalize('NFD');
    if (targetNfd.includes(lengthMark)) return word;

    // Insert lengthMark immediately after the base vowel (before any acute accent) for canonical NFC (e.g. ḗ, ṓ)
    const chars = Array.from(targetNfd);
    letters[letterIdx] = (chars[0] + lengthMark + chars.slice(1).join('')).normalize('NFC');
    return letters.join('');
  };

  const replaceIndex = (
    word: string,
    search: string | RegExp,
    replace: string,
    index: number,
  ): string => {
    if (typeof word !== 'string' || !word) return '';
    const re =
      search instanceof RegExp
        ? new RegExp(search.source, search.flags.replace('g', '') + 'g')
        : new RegExp(escapeRegExp(String(search)), 'g');
    const matches = [...word.matchAll(re)];
    if (matches.length === 0) return word;
    const target = matches[index < 0 ? matches.length + index : index];
    if (!target || target.index === undefined) return word;
    return word.slice(0, target.index) + replace + word.slice(target.index + target[0].length);
  };

  const isVoiced = (ch: string): boolean => voiced.has((ch || '').trim());
  const isUnvoiced = (ch: string): boolean => unvoiced.has((ch || '').trim());

  return {
    stress,
    s: stress,
    stripStress,
    lengthen,
    l: lengthen,
    stripLength,
    dropFinalStress,
    applyAssimilations,
    assimilate: applyAssimilations,
    joinSuffix,
    joinObj,
    joinDerived,
    replaceIndex,
    isVowel,
    isVoiced,
    isUnvoiced,
    VOWELS: phonology.vowels,
    VOICED: phonology.voiced,
    UNVOICED: phonology.unvoiced,
    CONSONANTS: [...phonology.unvoiced, ...phonology.voiced],
    STRESS_MARK: stressMark,
    LENGTH_MARK: lengthMark,
    JOINERS: joiners,
  };
}

// ---- Editable Starter Grammar Schema (Naghada Lishan Didan Defaults) ----

export function createDefaultGrammarSchema(): GrammarSchema {
  const morphs: GrammarMorphDef[] = [
    { id: '1s', slug: '1s', label: '1.sg', tags: ['1', 'sg'] },
    { id: 'm_1s', slug: '1ms', label: '1m.sg', tags: ['1', 'm', 'sg'] },
    { id: 'f_1s', slug: '1fs', label: '1f.sg', tags: ['1', 'f', 'sg'] },
    { id: '1p', slug: '1p', label: '1.pl', tags: ['1', 'pl'] },
    { id: '2s', slug: '2s', label: '2.sg', tags: ['2', 'sg'] },
    { id: 'm_2s', slug: '2ms', label: '2m.sg', tags: ['2', 'm', 'sg'] },
    { id: 'f_2s', slug: '2fs', label: '2f.sg', tags: ['2', 'f', 'sg'] },
    { id: '2p', slug: '2p', label: '2.pl', tags: ['2', 'pl'] },
    { id: 'm_3s', slug: '3ms', label: '3m.sg', tags: ['3', 'm', 'sg'] },
    { id: 'f_3s', slug: '3fs', label: '3f.sg', tags: ['3', 'f', 'sg'] },
    { id: '3p', slug: '3p', label: '3.pl', tags: ['3', 'pl'] },
  ];

  const tenses: GrammarTenseDef[] = [
    {
      id: 'pres',
      label: 'Present / Realis',
      kind: 'inflected',
      group: 'core',
      morphIds: ['m_1s', 'f_1s', '1p', 'm_2s', 'f_2s', '2p', 'm_3s', 'f_3s', '3p'],
      supportsObjectSuffixes: true,
      supportsNegation: true,
      description: 'Present / realis stem with lamad-copula endings',
      builtIn: true,
    },
    {
      id: 'irr',
      label: 'Irrealis',
      kind: 'inflected',
      group: 'core',
      morphIds: ['m_1s', 'f_1s', '1p', 'm_2s', 'f_2s', '2p', 'm_3s', 'f_3s', '3p'],
      supportsObjectSuffixes: true,
      supportsNegation: true,
      description: 'Irrealis / subjunctive stem with copula endings',
      builtIn: true,
    },
    {
      id: 'past',
      label: 'Past',
      kind: 'inflected',
      group: 'core',
      morphIds: ['1s', '1p', 'm_2s', 'f_2s', '2p', 'm_3s', 'f_3s', '3p'],
      supportsObjectSuffixes: true,
      supportsNegation: true,
      description: 'Past stem derived from perfect base with lamad-personal endings',
      builtIn: true,
    },
    {
      id: 'perf',
      label: 'Perfect',
      kind: 'inflected',
      group: 'core',
      morphIds: ['m_1s', 'f_1s', '1p', 'm_2s', 'f_2s', '2p', 'm_3s', 'f_3s', '3p'],
      supportsObjectSuffixes: true,
      supportsNegation: true,
      description: 'Resultative / perfect participle base with copula endings',
      builtIn: true,
    },
    {
      id: 'imp',
      label: 'Imperative',
      kind: 'inflected',
      group: 'core',
      morphIds: ['2s', '2p'],
      supportsObjectSuffixes: true,
      supportsNegation: true,
      description: 'Imperative singular (2s) and plural (2p)',
      builtIn: true,
    },
    {
      id: 'ger',
      label: 'Gerund',
      kind: 'tense_level',
      group: 'nominal',
      morphIds: [],
      supportsObjectSuffixes: false,
      supportsNegation: false,
      description: 'Gerund derived from present stem + stressed ending',
      builtIn: true,
    },
    {
      id: 'part',
      label: 'Participle',
      kind: 'inflected',
      group: 'nominal',
      morphIds: ['m_3s', 'f_3s', '3p'],
      supportsObjectSuffixes: false,
      supportsNegation: false,
      description: 'Resultative / passive participle (m.sg / f.sg / pl)',
      builtIn: true,
    },
    {
      id: 'inf',
      label: 'Infinitive',
      kind: 'tense_level',
      group: 'nominal',
      morphIds: [],
      supportsObjectSuffixes: false,
      supportsNegation: false,
      description: 'Verbal infinitive form',
      builtIn: true,
    },
    {
      id: 'vn',
      label: 'Verbal Noun',
      kind: 'tense_level',
      group: 'nominal',
      morphIds: [],
      supportsObjectSuffixes: false,
      supportsNegation: false,
      description: 'Derived verbal noun',
      builtIn: true,
    },
  ];

  const affixTables: Record<string, GrammarAffixTable> = {
    personal: {
      id: 'personal',
      label: 'Personal',
      description: 'Base personal suffix set',
      values: {
        '1s': 'i',
        '1p': 'an',
        m_2s: 'ox',
        f_2s: 'ax',
        '2p': 'xun',
        m_3s: 'ew',
        f_3s: 'aw',
        '3p': 'u',
      },
      builtIn: true,
    },
    lamadPersonal: {
      id: 'lamadPersonal',
      label: 'Lamad-Personal (L-set)',
      description: 'L-series past subject / object endings',
      values: {
        '1s': 'li',
        '1p': 'lan',
        m_2s: 'lox',
        f_2s: 'lax',
        '2p': 'lxun',
        m_3s: 'le',
        f_3s: 'la',
        '3p': 'lu',
      },
      builtIn: true,
    },
    copula: {
      id: 'copula',
      label: 'Copula (E-set)',
      description: 'Copula / irrealis / perfect personal endings',
      values: {
        m_1s: 'en',
        f_1s: 'an',
        '1p': 'ex',
        m_2s: 'et',
        f_2s: 'at',
        '2p': 'etun',
        m_3s: '',
        f_3s: 'a',
        '3p': 'i',
      },
      builtIn: true,
    },
    lamadCopula: {
      id: 'lamadCopula',
      label: 'Lamad-Copula',
      description: 'Present / realis l-copula endings',
      values: {
        m_1s: 'len',
        f_1s: 'lan',
        '1p': 'lex',
        m_2s: 'let',
        f_2s: 'lat',
        '2p': 'letun',
        m_3s: 'le',
        f_3s: 'la',
        '3p': 'lu',
      },
      builtIn: true,
    },
    objectL: {
      id: 'objectL',
      label: 'Object L-Suffixes',
      description: 'Pronominal object suffixes attached to irrealis/present/imperative',
      values: {
        '1s': 'li',
        '1p': 'lan',
        m_2s: 'lox',
        f_2s: 'lax',
        '2p': 'lxun',
        m_3s: 'le',
        f_3s: 'la',
        '3p': 'lu',
      },
      builtIn: true,
    },
    objectE: {
      id: 'objectE',
      label: 'Object E-Infixes (Past)',
      description: 'Object markers infixed before L-subject in past tense (editable)',
      values: {
        m_3s: '',
        f_3s: 'a',
        '3p': 'i',
      },
      builtIn: true,
    },
    participleEndings: {
      id: 'participleEndings',
      label: 'Participle Endings',
      description: 'Nominal agreement endings for participles (m.sg / f.sg / pl)',
      values: {
        m_3s: 'a',
        f_3s: 'ta',
        '3p': 'e',
      },
      builtIn: true,
    },
  };

  const mixins: Record<string, VerbMixinDef> = {
    '3_I-∅': {
      id: '3_I-∅',
      name: 'I-∅ (Initial Weak ∅)',
      description: 'Drops C1 and shifts present/gerund initial vowel to i-',
      arity: 3,
      mode: 'template',
      radicalRemap: { 0: '' },
      tenseRules: {
        pres: { base: 'i{2}a{3}' },
        ger: { base: '{tense:pres}á' },
      },
      detect: {
        arity: 3,
        radicalRules: [{ index: 0, op: 'in', value: '∅,h/∅' }],
        priority: 20,
      },
      builtIn: true,
    },
    '3_II-y/∅': {
      id: '3_II-y/∅',
      name: 'II-y/∅ (Hollow Medial y)',
      description: 'Hollow medial y/∅ stem with CeC irrealis and CiyaC present',
      arity: 3,
      mode: 'template',
      radicalRemap: { 1: '' },
      tenseRules: {
        irr: { base: '{1}e{3}' },
        pres: { base: '{1}iya{3}' },
        ger: { base: '{tense:pres}á' },
      },
      detect: {
        arity: 3,
        radicalRules: [{ index: 1, op: 'equals', value: 'y/∅' }],
        priority: 25,
      },
      builtIn: true,
    },
    '3_II-w/∅': {
      id: '3_II-w/∅',
      name: 'II-w/∅ (Hollow Medial w)',
      description: 'Hollow medial w/∅ stem with CoC irrealis',
      arity: 3,
      mode: 'template',
      radicalRemap: { 1: 'w' },
      tenseRules: {
        irr: { base: '{1}o{3}' },
      },
      detect: {
        arity: 3,
        radicalRules: [{ index: 1, op: 'equals', value: 'w/∅' }],
        priority: 25,
      },
      builtIn: true,
    },
    '3_III-y/∅': {
      id: '3_III-y/∅',
      name: 'III-y/∅ (Final Weak y)',
      description: 'Final weak y/∅ with feminine y-glide in irrealis and -mun plural imperative',
      arity: 3,
      mode: 'template',
      radicalRemap: { 2: 'y' },
      tenseRules: {
        irr: {
          base: '{1}a{2}e',
          defaultForm: '{1}a{2} + s({affix:copula}, 0)',
          subgroupForms: { f: '{1}a{2}y + s({affix:copula}, 0)' },
          slotForms: { '3p': '{1}a{2}éni' },
        },
        perf: { base: '{1}{2}e' },
        imp: {
          base: '{1}{2}i',
          slotForms: { '2p': 's({tense:imp}, -1) + "mun"' },
        },
      },
      detect: {
        arity: 3,
        radicalRules: [{ index: 2, op: 'equals', value: 'y/∅' }],
        priority: 30,
      },
      builtIn: true,
    },
    '3_II-double': {
      id: '3_II-double',
      name: 'II-CC (Quadriliteral C-CC-C / Medial Cluster)',
      description: '4-letter roots written C-CC-C (behaves like 3-letter roots with schwa epenthesis between C1 and CC)',
      arity: 3,
      mode: 'template',
      tenseRules: {
        perf: { base: '{1}ə{2}i{3}' },
        imp: { base: '{1}ə{2}u{3}' },
        inf: { base: '{1}ə{2}ā{3}a' },
      },
      detect: {
        arity: 3,
        radicalRules: [{ index: 1, op: 'length_equals', value: '2' }],
        priority: 30,
      },
      builtIn: true,
    },
  };

  const classes: Record<string, VerbClassDef> = {
    '3': {
      id: '3',
      name: '3 — Strong Trilateral (I ≡ II)',
      description: 'Default Naghada 3-radical verb class shared phonetically by Stem I and Stem II',
      arity: 3,
      stems: ['I', 'II'],
      mixinIds: [],
      mode: 'template',
      tenseRules: {
        irr: {
          base: '{1}a{2}ə{3}',
          defaultForm: 'replaceIndex({tense:irr}, "ə", "", -1) + s({affix:copula}, 0)',
          slotForms: { m_3s: 's({tense:irr}, -1)' },
          objectForm: 'joinObj({form}, {affix:objectL})',
          negationForm: '"la" + JOINERS.negationPrefix + {form}',
        },
        perf: {
          base: '{1}{2}i{3}',
          defaultForm: '{tense:perf} + s({affix:copula}, 0)',
          objectForm: 'joinObj({form}, {affix:objectL})',
          negationForm: '"la" + JOINERS.negationPrefix + {form}',
        },
        pres: {
          base: '{1}a{2}o{3}',
          defaultForm: 's({tense:pres}, -1) + {affix:lamadCopula}',
          objectForm: 'joinObj({form}, {affix:objectL})',
          negationForm: '"la" + JOINERS.negationPrefix + {form}',
        },
        imp: {
          base: '{1}{2}u{3}',
          slotForms: {
            '2s': '{tense:imp}',
            '2p': 's({tense:imp}, -1) + "un"',
          },
          objectForm: 'joinObj({form}, {affix:objectL})',
          negationForm: '"la" + JOINERS.negationPrefix + {form:irr}',
        },
        past: {
          base: 'replaceIndex({tense:perf}, "i", "ə", -1)',
          defaultForm: 's({tense:past}, -1) + {affix:lamadPersonal}',
          objectForm: 's({tense:past}, -1) + {affix:objectE} + {affix:lamadPersonal}',
          negationForm: '"la" + JOINERS.negationPrefix + {form}',
        },
        ger: {
          base: '{tense:pres} + "é"',
        },
        part: {
          base: '{tense:perf}',
          defaultForm: 'l({tense:part}, -1) + {affix:participleEndings}',
          slotForms: {
            f_3s: 'replaceIndex({tense:part}, "i", "ə", -1) + {affix:participleEndings}',
          },
        },
        inf: {
          base: '{1}{2}ā{3}a',
        },
        vn: {
          base: '{tense:perf} + "a"',
        },
      },
      detect: { arity: 3, stems: ['I', 'II'], priority: 1 },
      builtIn: true,
    },
    '3_I-∅': {
      id: '3_I-∅',
      name: '3_I-∅ — Initial ∅ (I ≡ II)',
      description: 'Trilateral class with initial weak ∅ radical',
      arity: 3,
      stems: ['I', 'II'],
      parentClassId: '3',
      radicalRemap: { 0: '' },
      mixinIds: ['3_I-∅'],
      mode: 'template',
      tenseRules: {},
      detect: {
        arity: 3,
        stems: ['I', 'II'],
        radicalRules: [{ index: 0, op: 'equals', value: '∅' }],
        priority: 20,
      },
      builtIn: true,
    },
    '3_I-h/∅': {
      id: '3_I-h/∅',
      name: '3_I-h/∅ — Initial h/∅ (I ≡ II)',
      description: 'Trilateral class with initial weak h/∅ radical',
      arity: 3,
      stems: ['I', 'II'],
      parentClassId: '3',
      radicalRemap: { 0: '' },
      mixinIds: ['3_I-∅'],
      mode: 'template',
      tenseRules: {},
      detect: {
        arity: 3,
        stems: ['I', 'II'],
        radicalRules: [{ index: 0, op: 'equals', value: 'h/∅' }],
        priority: 22,
      },
      builtIn: true,
    },
    '3_II-y/∅': {
      id: '3_II-y/∅',
      name: '3_II-y/∅ — Hollow II-y/∅ (I ≡ II)',
      description: 'Trilateral hollow verb with medial y/∅',
      arity: 3,
      stems: ['I', 'II'],
      parentClassId: '3',
      radicalRemap: { 1: '' },
      mixinIds: ['3_II-y/∅'],
      mode: 'template',
      tenseRules: {},
      detect: {
        arity: 3,
        stems: ['I', 'II'],
        radicalRules: [{ index: 1, op: 'equals', value: 'y/∅' }],
        priority: 25,
      },
      builtIn: true,
    },
    '3_II-w/∅': {
      id: '3_II-w/∅',
      name: '3_II-w/∅ — Hollow II-w/∅ (I ≡ II)',
      description: 'Trilateral hollow verb with medial w/∅',
      arity: 3,
      stems: ['I', 'II'],
      parentClassId: '3',
      radicalRemap: { 1: 'w' },
      mixinIds: ['3_II-w/∅'],
      mode: 'template',
      tenseRules: {},
      detect: {
        arity: 3,
        stems: ['I', 'II'],
        radicalRules: [{ index: 1, op: 'equals', value: 'w/∅' }],
        priority: 25,
      },
      builtIn: true,
    },
    '3_III-y/∅': {
      id: '3_III-y/∅',
      name: '3_III-y/∅ — Final Weak y/∅ (I ≡ II)',
      description: 'Trilateral verb with final weak y/∅',
      arity: 3,
      stems: ['I', 'II'],
      parentClassId: '3',
      radicalRemap: { 2: 'y' },
      mixinIds: ['3_III-y/∅'],
      mode: 'template',
      tenseRules: {},
      detect: {
        arity: 3,
        stems: ['I', 'II'],
        radicalRules: [{ index: 2, op: 'equals', value: 'y/∅' }],
        priority: 30,
      },
      builtIn: true,
    },
    '3_I-∅_II-w/∅': {
      id: '3_I-∅_II-w/∅',
      name: '3_I-∅_II-w/∅ — Doubly Weak I-∅ + II-w/∅',
      description: 'Composed from I-∅ and II-w/∅ mixins',
      arity: 3,
      stems: ['I', 'II'],
      parentClassId: '3',
      radicalRemap: { 0: '', 1: 'w' },
      mixinIds: ['3_I-∅', '3_II-w/∅'],
      mode: 'template',
      tenseRules: {},
      detect: {
        arity: 3,
        stems: ['I', 'II'],
        radicalRules: [
          { index: 0, op: 'in', value: '∅,h/∅' },
          { index: 1, op: 'equals', value: 'w/∅' },
        ],
        priority: 45,
      },
      builtIn: true,
    },
    '3_II-double': {
      id: '3_II-double',
      name: '3_II-double — Geminate Medial (I ≡ II)',
      description: 'Trilateral verb with doubled medial consonant',
      arity: 3,
      stems: ['I', 'II'],
      parentClassId: '3',
      mixinIds: ['3_II-double'],
      mode: 'template',
      tenseRules: {},
      detect: {
        arity: 3,
        stems: ['I', 'II'],
        radicalRules: [{ index: 1, op: 'length_equals', value: '2' }],
        priority: 18,
      },
      builtIn: true,
    },
    '3_III': {
      id: '3_III',
      name: '3_III — Causative Stem III (ma-)',
      description: 'Causative m-prefix trilateral stem III (editable starter template)',
      arity: 3,
      stems: ['III'],
      parentClassId: '3',
      mixinIds: [],
      mode: 'template',
      tenseRules: {
        irr: { base: 'ma{1}{2}ə{3}' },
        perf: { base: 'mu{1}{2}i{3}' },
        pres: { base: 'ma{1}{2}o{3}' },
        imp: { base: 'ma{1}{2}ə{3}' },
        past: { base: 'replaceIndex({tense:perf}, "i", "ə", -1)' },
        ger: { base: '{tense:pres} + "é"' },
        inf: { base: 'ma{1}{2}ō{3}e' },
      },
      detect: { arity: 3, stems: ['III'], priority: 40 },
      builtIn: true,
    },
    '4_Q-I': {
      id: '4_Q-I',
      name: '4_Q-I — Quadriliteral C-CC-C (Q-I ≡ Q-II)',
      description: '4-letter roots written C-CC-C (e.g. t-lt-l, b-lb-l, g-nd-r) — behaves like class 3 with schwa epenthesis between C1 and CC',
      arity: 3,
      stems: ['Q-I', 'Q-II', 'I', 'II'],
      parentClassId: '3',
      mixinIds: ['3_II-double'],
      mode: 'template',
      tenseRules: {},
      detect: {
        arity: 3,
        stems: ['Q-I', 'Q-II'],
        radicalRules: [{ index: 1, op: 'length_equals', value: '2' }],
        priority: 42,
      },
      builtIn: true,
    },
    '4_Q-I_III-y/∅': {
      id: '4_Q-I_III-y/∅',
      name: '4_Q-I_III-y/∅ — Quadriliteral Final Weak (C-CC-y)',
      description: '4-letter C-CC-y roots (e.g. p-rp-y → parpoy, parpe, pərpe, pərpi)',
      arity: 3,
      stems: ['Q-I', 'Q-II', 'I', 'II'],
      parentClassId: '4_Q-I',
      radicalRemap: { 2: 'y' },
      mixinIds: ['3_III-y/∅'],
      mode: 'template',
      tenseRules: {
        perf: { base: '{1}ə{2}e' },
        imp: { base: '{1}ə{2}i' },
      },
      detect: {
        arity: 3,
        stems: ['Q-I', 'Q-II'],
        radicalRules: [
          { index: 1, op: 'length_equals', value: '2' },
          { index: 2, op: 'in', value: 'y,y/∅' },
        ],
        priority: 52,
      },
      builtIn: true,
    },
    '4_Q-III': {
      id: '4_Q-III',
      name: '4_Q-III — Causative Quadriliteral C-CC-C (Q-III)',
      description: 'Causative m-prefix on 4-letter C-CC-C roots',
      arity: 3,
      stems: ['Q-III'],
      parentClassId: '3_III',
      mixinIds: [],
      mode: 'template',
      tenseRules: {},
      detect: { arity: 3, stems: ['Q-III'], priority: 44 },
      builtIn: true,
    },
  };

  return {
    version: GRAMMAR_SCHEMA_VERSION,
    phonology: {
      vowels: ['a', 'e', 'i', 'o', 'u', 'ə', 'ā', 'ē', 'ī', 'ō', 'ū'],
      unvoiced: ['∅', 'h', 'k', 'x', 's', 'š', 'ṣ', 'p', 'f', 'č', 't', 'q'],
      voiced: ['b', 'v', 'g', 'j', 'd', 'w', 'z', 'ž', 'y', 'l', 'm', 'n', 'γ', 'ġ', 'r'],
      stressMark: '\u0301',
      lengthMark: '\u0304',
      velarizationMarker: '+',
      dropFinalStress: true,
      suffixJoiners: createDefaultSuffixJoiners(),
      assimilations: createDefaultAssimilationRules(),
    },
    stems: ['I', 'II', 'III', 'Q-I', 'Q-II', 'Q-III'],
    phoneticMergers: [
      {
        id: 'merge-I-II',
        label: 'I ≡ II',
        stems: ['I', 'II'],
        description: 'In Naghada Lishan Didan, Stem I and Stem II are phonetically merged across all words and differ only in meaning.',
        enabled: true,
      },
      {
        id: 'merge-QI-QII',
        label: 'Q-I ≡ Q-II',
        stems: ['Q-I', 'Q-II'],
        description: 'Quadriliteral Stem Q-I and Stem Q-II share the same phonetic forms and differ only in meaning.',
        enabled: true,
      },
    ],
    morphs,
    tenses,
    affixTables,
    mixins,
    classes,
  };
}

export function normalizeGrammarSchema(input?: Partial<GrammarSchema> | null): GrammarSchema {
  const def = createDefaultGrammarSchema();
  if (!input || typeof input !== 'object') return def;
  const classes =
    input.classes && Object.keys(input.classes).length > 0 ? structuredClone(input.classes) : def.classes;
  const mixins =
    input.mixins && Object.keys(input.mixins).length > 0 ? structuredClone(input.mixins) : def.mixins;

  // Upgrade untouched legacy built-in rules smoothly without clobbering user customizations
  if (mixins['3_II-double']?.builtIn && Object.keys(mixins['3_II-double'].tenseRules || {}).length === 0) {
    mixins['3_II-double'] = structuredClone(def.mixins['3_II-double']);
  }
  if (classes['4_Q-I']?.builtIn && classes['4_Q-I'].arity === 4 && classes['4_Q-I'].tenseRules?.irr?.base === 'm{1}a{2}{3}ə{4}') {
    classes['4_Q-I'] = structuredClone(def.classes['4_Q-I']);
  }
  if (classes['4_Q-III']?.builtIn && classes['4_Q-III'].arity === 4 && Object.keys(classes['4_Q-III'].tenseRules || {}).length === 0) {
    classes['4_Q-III'] = structuredClone(def.classes['4_Q-III']);
  }

  for (const cls of Object.values(classes)) {
    if (!cls?.tenseRules) continue;
    for (const [tId, rule] of Object.entries(cls.tenseRules)) {
      if (rule?.objectForm?.trim() === '{form} + {affix:objectL}') {
        rule.objectForm = 'joinObj({form}, {affix:objectL})';
      }
      if (rule?.negationForm?.trim() === '"la " + {form}') {
        rule.negationForm = '"la" + JOINERS.negationPrefix + {form}';
      }
      if (rule?.negationForm?.trim() === '"la " + {form:irr}') {
        rule.negationForm = '"la" + JOINERS.negationPrefix + {form:irr}';
      }
      // Upgrade legacy participle defaultForm to CCīCa / CCəCta / CCīCe using l()
      if (
        tId === 'part' &&
        rule?.defaultForm?.trim() === 's({tense:part}, -1) + {affix:participleEndings}' &&
        !rule.slotForms?.f_3s
      ) {
        rule.defaultForm = 'l({tense:part}, -1) + {affix:participleEndings}';
        rule.slotForms = {
          ...(rule.slotForms || {}),
          f_3s: 'replaceIndex({tense:part}, "i", "ə", -1) + {affix:participleEndings}',
        };
      }
    }
  }
  return {
    version: input.version || GRAMMAR_SCHEMA_VERSION,
    phonology: {
      vowels: Array.isArray(input.phonology?.vowels) && input.phonology.vowels.length > 0 ? input.phonology.vowels : def.phonology.vowels,
      voiced: Array.isArray(input.phonology?.voiced) && input.phonology.voiced.length > 0 ? input.phonology.voiced : def.phonology.voiced,
      unvoiced: Array.isArray(input.phonology?.unvoiced) && input.phonology.unvoiced.length > 0 ? input.phonology.unvoiced : def.phonology.unvoiced,
      stressMark: input.phonology?.stressMark || def.phonology.stressMark,
      lengthMark: input.phonology?.lengthMark || def.phonology.lengthMark || '\u0304',
      velarizationMarker: input.phonology?.velarizationMarker || def.phonology.velarizationMarker,
      dropFinalStress:
        typeof input.phonology?.dropFinalStress === 'boolean'
          ? input.phonology.dropFinalStress
          : true,
      suffixJoiners: {
        ...createDefaultSuffixJoiners(),
        ...(input.phonology?.suffixJoiners || {}),
      },
      assimilations: Array.isArray(input.phonology?.assimilations)
        ? input.phonology.assimilations
        : createDefaultAssimilationRules(),
    },
    stems: Array.isArray(input.stems) && input.stems.length > 0 ? input.stems : def.stems,
    phoneticMergers: Array.isArray(input.phoneticMergers) ? input.phoneticMergers : def.phoneticMergers,
    morphs: Array.isArray(input.morphs) && input.morphs.length > 0 ? input.morphs : def.morphs,
    tenses: Array.isArray(input.tenses) && input.tenses.length > 0 ? input.tenses : def.tenses,
    affixTables: input.affixTables && Object.keys(input.affixTables).length > 0 ? input.affixTables : def.affixTables,
    mixins,
    classes,
  };
}

// ---- Phonetic Stem Merger Utilities ----

export function getMergedStemGroup(schema: GrammarSchema, stemName?: string): PhoneticStemMerger | undefined {
  const clean = (stemName || '').trim();
  if (!clean) return undefined;
  return (schema.phoneticMergers || []).find((m) => m.enabled && m.stems.includes(clean));
}

export function getEquivalentStems(schema: GrammarSchema, stemName?: string): string[] {
  const clean = (stemName || '').trim();
  if (!clean) return [];
  const group = getMergedStemGroup(schema, clean);
  return group ? [...group.stems] : [clean];
}

export function areStemsPhoneticallyMerged(schema: GrammarSchema, stemA?: string, stemB?: string): boolean {
  if (!stemA || !stemB) return false;
  if (stemA === stemB) return true;
  const g = getMergedStemGroup(schema, stemA);
  return Boolean(g && g.stems.includes(stemB));
}

// ---- Deterministic Collision-Free Virtual Verb Form IDs ----

export function getMorphSlug(schema: GrammarSchema, morphId?: string): string {
  if (!morphId) return '';
  const found = schema.morphs.find((m) => m.id === morphId || m.slug === morphId);
  if (found) return found.slug;
  return morphId.replace(/[^a-z0-9]/gi, '').toLowerCase();
}

export function buildVerbSlotKey(
  schema: GrammarSchema,
  tenseId: string,
  morphId?: string,
  objectMorphId?: string,
  negated?: boolean,
): string {
  const parts: string[] = [];
  if (morphId) parts.push(getMorphSlug(schema, morphId));
  parts.push(tenseId.trim().toLowerCase().replace(/[^a-z0-9_-]/g, ''));
  if (objectMorphId) parts.push(`obj${getMorphSlug(schema, objectMorphId)}`);
  if (negated) parts.push('neg');
  return parts.filter(Boolean).join('-');
}

export function buildVirtualVerbFormId(
  rootId: string,
  stemId: string,
  slotKey: string,
): string {
  return `${rootId}-${stemId}-${slotKey}`;
}

export function parseVirtualVerbFormId(formId: string): {
  rootId: string;
  stemId: string;
  slotKey: string;
} | null {
  const m = /^(r\d+)-(s\d+)-(.+)$/i.exec((formId || '').trim());
  if (!m) return null;
  return { rootId: m[1], stemId: m[2], slotKey: m[3] };
}

// ---- Root Parsing & Fold Helper ----

export function parseRootRadicals(
  rawRoot: string,
  velarizationMarker = '+',
): { radicals: string[]; velarized: boolean; error?: string } {
  const clean = (rawRoot || '').trim().replace(/ġ/g, 'γ');
  if (!clean || !clean.includes('-')) {
    return { radicals: [], velarized: false, error: 'Enter a hyphenated root (e.g. k-t-b or t-lt-l)' };
  }
  let velarized = false;
  const parts = clean
    .split('-')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      if (velarizationMarker && p.includes(velarizationMarker)) {
        velarized = true;
        return p.split(velarizationMarker).join('');
      }
      return p;
    });
  if (parts.length < 2) {
    return { radicals: [], velarized: false, error: 'Root must have at least 2 hyphenated radicals' };
  }
  return { radicals: parts, velarized };
}

export function foldVerbSurface(input: string): string {
  return (input || '')
    .normalize('NFD')
    .toLowerCase()
    .replace(/[\u0300\u0301\u0304\u0306\u030F\u02C8\u02CC]/g, '')
    .normalize('NFC')
    .replace(/[āáàă]/g, 'a')
    .replace(/[ēéèĕḕḗ]/g, 'e')
    .replace(/[īíìĭ]/g, 'i')
    .replace(/[ōóòŏṑṓ]/g, 'o')
    .replace(/[ūúùŭ]/g, 'u')
    .replace(/[+∅ʾʿ'’`\-/]/g, '')
    .replace(/γ/g, 'ġ')
    .trim();
}

// ---- Safe Visual Formula & JS Rule Compiler ----

type TemplateFn = (ctx: Record<string, any>) => string;

const FORMULA_FN_CACHE = new Map<string, (scope: Record<string, any>) => any>();
const JS_RULE_FN_CACHE = new Map<string, (ctx: Record<string, any>) => void>();

function compileVisualExpression(rawExpr: string): (scope: Record<string, any>) => any {
  const expr = (rawExpr || '').trim();
  const cached = FORMULA_FN_CACHE.get(expr);
  if (cached) return cached;

  // Detect whether the user wrote an expression with JS operators/functions or a pure template string like "{1}a{2}ə{3}"
  const looksLikeJsExpr =
    /\b(?:s|l|stress|lengthen|stripStress|stripLength|dropFinalStress|assimilate|applyAssimilations|joinObj|joinDerived|joinSuffix|replaceIndex|isVoiced|isUnvoiced|isVowel|JOINERS|LENGTH_MARK|STRESS_MARK)\b/.test(
      expr,
    ) ||
    /["'`+]/.test(expr) ||
    /\?.*:/.test(expr);

  let jsBody: string;
  if (looksLikeJsExpr) {
    // Replace {1}..{4}, {tense:x}, {form:x}, {affix:x}, {form}, {base}, {obj} inside JS expressions
    jsBody = expr
      .replace(/\{([1-6])\}/g, (_, n) => `(radicals[${Number(n) - 1}] ?? "")`)
      .replace(/\{tense:([a-zA-Z0-9_-]+)\}/g, (_, t) => `getTenseBase(${JSON.stringify(t)})`)
      .replace(/\{form:([a-zA-Z0-9_-]+)\}/g, (_, t) => `getTenseForm(${JSON.stringify(t)})`)
      .replace(/\{affix:([a-zA-Z0-9_-]+)\}/g, (_, a) => `getAffix(${JSON.stringify(a)})`)
      .replace(/\{form\}/g, '(currentForm ?? "")')
      .replace(/\{base\}/g, '(currentBase ?? "")')
      .replace(/\{obj\}/g, '(currentObj ?? "")');
  } else {
    // Pure template string like "{1}a{2}ə{3}" or "{tense:pres}é"
    const escaped = expr.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$/g, '\\$');
    const interpolated = escaped
      .replace(/\{([1-6])\}/g, (_, n) => `\${radicals[${Number(n) - 1}] ?? ""}`)
      .replace(/\{tense:([a-zA-Z0-9_-]+)\}/g, (_, t) => `\${getTenseBase(${JSON.stringify(t)})}`)
      .replace(/\{form:([a-zA-Z0-9_-]+)\}/g, (_, t) => `\${getTenseForm(${JSON.stringify(t)})}`)
      .replace(/\{affix:([a-zA-Z0-9_-]+)\}/g, (_, a) => `\${getAffix(${JSON.stringify(a)})}`)
      .replace(/\{form\}/g, '${currentForm ?? ""}')
      .replace(/\{base\}/g, '${currentBase ?? ""}')
      .replace(/\{obj\}/g, '${currentObj ?? ""}');
    jsBody = `\`${interpolated}\``;
  }

  let fn: (scope: Record<string, any>) => any;
  try {
    const compiled = new Function(
      'scope',
      `"use strict";
      const {
        radicals, rawRoot, velarized, stem, tense, morph, objectMorph, negated,
        affixes, phonemes, s, stress, stripStress, l, lengthen, stripLength, dropFinalStress,
        assimilate, applyAssimilations, joinSuffix, joinObj, joinDerived, JOINERS,
        STRESS_MARK, LENGTH_MARK,
        replaceIndex, isVoiced, isUnvoiced, isVowel, getTenseBase, getTenseForm, getAffix,
        currentForm, currentBase, currentObj
      } = scope;
      return String(${jsBody});`,
    );
    fn = (scope) => compiled(scope);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    fn = () => {
      throw new Error(`Formula error in "${expr}": ${msg}`);
    };
  }

  if (FORMULA_FN_CACHE.size > 1500) FORMULA_FN_CACHE.clear();
  FORMULA_FN_CACHE.set(expr, fn);
  return fn;
}

function compileJsRule(code: string): (ctx: Record<string, any>) => void {
  const clean = (code || '').trim();
  const cached = JS_RULE_FN_CACHE.get(clean);
  if (cached) return cached;

  let fn: (ctx: Record<string, any>) => void;
  try {
    const compiled = new Function(
      'ctx',
      `"use strict";
      const {
        templates, radicals, rawRoot, velarized, stem, affixes, phonemes,
        VOWELS, VOICED, UNVOICED, CONSONANTS, STRESS_MARK, LENGTH_MARK, JOINERS,
        s, stress, stripStress, l, lengthen, stripLength, dropFinalStress, assimilate, applyAssimilations,
        joinSuffix, joinObj, joinDerived, replaceIndex, isVoiced, isUnvoiced, isVowel,
        parent, applyMixin
      } = ctx;
      const [I, II, III, IV] = radicals;
      ${clean}`,
    );
    fn = (ctx) => compiled(ctx);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    fn = () => {
      throw new Error(`JS rule syntax error: ${msg}`);
    };
  }

  if (JS_RULE_FN_CACHE.size > 512) JS_RULE_FN_CACHE.clear();
  JS_RULE_FN_CACHE.set(clean, fn);
  return fn;
}

// ---- Auto-Detection Engine ----

export function matchesDetectCondition(
  cond: DetectCondition | undefined,
  radicals: string[],
  stemName: string,
  schema: GrammarSchema,
  helpers: ReturnType<typeof createPhonologyHelpers>,
): { matched: boolean; score: number; reasons: string[] } {
  if (!cond) return { matched: false, score: 0, reasons: [] };
  const reasons: string[] = [];

  if (cond.arity && radicals.length !== cond.arity) {
    return { matched: false, score: 0, reasons: [] };
  }
  if (cond.arity) reasons.push(`${cond.arity} radicals`);

  if (cond.stems && cond.stems.length > 0) {
    const eqStems = getEquivalentStems(schema, stemName);
    const stemMatch = cond.stems.some((s) => eqStems.includes(s));
    if (!stemMatch) return { matched: false, score: 0, reasons: [] };
    const merger = getMergedStemGroup(schema, stemName);
    reasons.push(merger ? `stem ${merger.label}` : `stem ${stemName}`);
  }

  if (cond.radicalRules && cond.radicalRules.length > 0) {
    for (const rule of cond.radicalRules) {
      const r = radicals[rule.index] ?? '';
      let ok = false;
      if (rule.op === 'equals') ok = r === rule.value;
      else if (rule.op === 'includes') ok = r.includes(rule.value);
      else if (rule.op === 'in') {
        const opts = rule.value.split(',').map((x) => x.trim()).filter(Boolean);
        ok = opts.includes(r);
      } else if (rule.op === 'length_equals') {
        ok = !r.includes('/') && segmentGraphemes(r).length === Number(rule.value);
      } else if (rule.op === 'voiced') ok = helpers.isVoiced(r);
      else if (rule.op === 'unvoiced') ok = helpers.isUnvoiced(r);
      if (!ok) return { matched: false, score: 0, reasons: [] };
      reasons.push(`C${rule.index + 1} ${rule.op.replace('_', ' ')} ${rule.value}`);
    }
  }

  const ruleBonus = (cond.radicalRules?.length || 0) * 20;
  const priority = cond.priority ?? 10;
  return { matched: true, score: priority + ruleBonus, reasons };
}

export type RootBaseKey = 'realis' | 'irrealis' | 'past' | 'imperative';

export const ROOT_BASE_TO_TENSE: ReadonlyArray<{ baseKey: RootBaseKey; tenseId: string }> = [
  { baseKey: 'realis', tenseId: 'pres' },
  { baseKey: 'irrealis', tenseId: 'irr' },
  { baseKey: 'past', tenseId: 'past' },
  { baseKey: 'imperative', tenseId: 'imp' },
];

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (la === 0) return lb;
  if (lb === 0) return la;
  const prev = new Array<number>(lb + 1);
  const curr = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= lb; j++) prev[j] = curr[j];
  }
  return prev[lb];
}

const CLASS_BASES_CACHE = new WeakMap<GrammarSchema, Map<string, Record<RootBaseKey, string>>>();

export function getClassGeneratedBasesForStem(
  schema: GrammarSchema,
  classId: string,
  rawRoot: string,
  stemName = 'I',
): Record<RootBaseKey, string> {
  const empty: Record<RootBaseKey, string> = {
    realis: '',
    irrealis: '',
    past: '',
    imperative: '',
  };
  if (!classId || !schema.classes[classId] || !rawRoot || !rawRoot.includes('-')) return empty;

  let perSchema = CLASS_BASES_CACHE.get(schema);
  if (!perSchema) {
    perSchema = new Map();
    CLASS_BASES_CACHE.set(schema, perSchema);
  }
  const cacheKey = `${classId}|${rawRoot}|${stemName}`;
  const hit = perSchema.get(cacheKey);
  if (hit) return hit;

  const sample = evaluateClassForRoot(schema, classId, rawRoot, stemName, {
    onlyCoreTenses: true,
    includeModifiers: false,
  });
  const res: Record<RootBaseKey, string> = {
    realis: sample.tenseBases.pres || '',
    irrealis: sample.tenseBases.irr || '',
    past: sample.tenseBases.past || '',
    imperative: sample.tenseBases.imp || '',
  };
  if (perSchema.size > 1500) perSchema.clear();
  perSchema.set(cacheKey, res);
  return res;
}

export function compareExistingBasesWithClass(
  schema: GrammarSchema,
  classId: string,
  rawRoot: string,
  stemName = 'I',
  existingBases?: Record<string, string | undefined>,
): {
  matchedBases: number;
  comparedBases: number;
  baseComparisons: BaseComparisonItem[];
  baseScore: number;
} {
  const baseComparisons: BaseComparisonItem[] = [];
  if (!existingBases || !classId || !schema.classes[classId] || !rawRoot || !rawRoot.includes('-')) {
    return { matchedBases: 0, comparedBases: 0, baseComparisons, baseScore: 0 };
  }
  const hasAnyBase = ROOT_BASE_TO_TENSE.some(({ baseKey }) => Boolean(existingBases[baseKey]?.trim()));
  if (!hasAnyBase) {
    return { matchedBases: 0, comparedBases: 0, baseComparisons, baseScore: 0 };
  }

  const sample = evaluateClassForRoot(schema, classId, rawRoot, stemName, {
    onlyCoreTenses: true,
    includeModifiers: false,
  });

  let matchedBases = 0;
  let comparedBases = 0;
  let baseScore = 0;

  for (const { baseKey, tenseId } of ROOT_BASE_TO_TENSE) {
    const rawExisting = (existingBases[baseKey] || '').trim();
    if (!rawExisting) continue;
    const fExpected = foldVerbSurface(rawExisting);
    if (!fExpected) continue;

    comparedBases++;
    const genBase = (sample.tenseBases[tenseId] || '').trim();
    const citationRow =
      sample.forms.find((f) => f.tenseId === tenseId && (f.morphId === 'm_3s' || f.morphId === '2s')) ||
      sample.forms.find((f) => f.tenseId === tenseId && (f.morphId === '1s' || f.morphId === 'm_1s')) ||
      sample.forms.find((f) => f.tenseId === tenseId);
    const genCitation = (citationRow?.surface || '').trim();

    const candidates = [genBase, genCitation].map((s) => foldVerbSurface(s)).filter(Boolean);
    let minDist = 99;
    for (const cand of candidates) {
      const d = editDistance(fExpected, cand);
      if (d < minDist) minDist = d;
    }

    const matched = minDist === 0;
    if (matched) {
      matchedBases++;
      baseScore += 80;
    } else if (minDist === 1) {
      baseScore += 32;
    } else if (minDist === 2) {
      baseScore += 10;
    } else {
      baseScore -= 8;
    }

    baseComparisons.push({
      baseKey,
      tenseId,
      existing: rawExisting,
      generated: genBase,
      generatedCitation: genCitation && genCitation !== genBase ? genCitation : undefined,
      matched,
      distance: minDist,
    });
  }

  return { matchedBases, comparedBases, baseComparisons, baseScore };
}

export function detectVerbClassForRoot(
  schema: GrammarSchema,
  rawRoot: string,
  stemName = 'I',
  existingBases?: Record<string, string | undefined>,
): ClassDetectionResult {
  const { radicals } = parseRootRadicals(rawRoot, schema.phonology.velarizationMarker);
  const helpers = createPhonologyHelpers(schema.phonology);
  const allClasses = Object.values(schema.classes);
  if (radicals.length === 0 || allClasses.length === 0) {
    const fallback = allClasses[0];
    return {
      classId: fallback?.id || '3',
      className: fallback?.name || '3',
      reason: 'Fallback default class',
      confidence: 0.2,
      matchedMixins: [],
      matchedBases: 0,
      comparedBases: 0,
      baseComparisons: [],
    };
  }

  const matchedMixins = Object.values(schema.mixins)
    .filter((mx) => matchesDetectCondition(mx.detect, radicals, stemName, schema, helpers).matched)
    .map((mx) => mx.id);

  const eqStems = getEquivalentStems(schema, stemName);
  const hasExistingBases = Boolean(
    existingBases && ROOT_BASE_TO_TENSE.some(({ baseKey }) => Boolean(existingBases[baseKey]?.trim())),
  );

  // Evaluate candidate classes: if existing realis/irrealis/past/imperative bases are present,
  // compare EVERY class matching radical arity (even if detect rules don't match) so existing forms lead detection!
  const arityCandidates = allClasses.filter((c) => !c.arity || c.arity === radicals.length);
  const pool = arityCandidates.length > 0 ? arityCandidates : allClasses;

  let best: {
    cls: VerbClassDef;
    score: number;
    reasons: string[];
    matchedBases: number;
    comparedBases: number;
    baseComparisons: BaseComparisonItem[];
  } | null = null;

  for (const cls of pool) {
    const structRes = matchesDetectCondition(cls.detect, radicals, stemName, schema, helpers);
    const stemMatches = !cls.stems?.length || cls.stems.some((s) => eqStems.includes(s));

    // Without existing bases, only consider classes whose detect condition matched
    if (!hasExistingBases && !structRes.matched) continue;

    const cmp = hasExistingBases
      ? compareExistingBasesWithClass(schema, cls.id, rawRoot, stemName, existingBases)
      : { matchedBases: 0, comparedBases: 0, baseComparisons: [], baseScore: 0 };

    // Structural score is a tie-breaker / secondary signal when existing bases are compared
    const structScore = structRes.matched ? structRes.score : stemMatches ? 8 : -18;
    const total = cmp.baseScore + structScore;

    const reasons: string[] = [];
    if (cmp.comparedBases > 0) {
      reasons.push(`${cmp.matchedBases}/${cmp.comparedBases} bases match`);
    }
    if (structRes.matched && structRes.reasons.length > 0) {
      reasons.push(...structRes.reasons);
    } else if (stemMatches) {
      const merger = getMergedStemGroup(schema, stemName);
      reasons.push(merger ? `stem ${merger.label}` : `stem ${stemName}`);
    }

    if (!best || total > best.score) {
      best = {
        cls,
        score: total,
        reasons,
        matchedBases: cmp.matchedBases,
        comparedBases: cmp.comparedBases,
        baseComparisons: cmp.baseComparisons,
      };
    }
  }

  if (best) {
    const baseRatio = best.comparedBases > 0 ? best.matchedBases / best.comparedBases : 0;
    const confidence =
      best.comparedBases > 0
        ? Math.min(0.99, 0.45 + baseRatio * 0.5 + (best.score > 100 ? 0.04 : 0))
        : Math.min(0.85, 0.55 + best.score / 200);
    return {
      classId: best.cls.id,
      className: best.cls.name,
      reason: best.reasons.join(' · ') || 'Default match',
      confidence,
      matchedMixins,
      matchedBases: best.matchedBases,
      comparedBases: best.comparedBases,
      baseComparisons: best.baseComparisons,
    };
  }

  // Fallback by arity + stem
  const arityMatch =
    allClasses.find((c) => c.arity === radicals.length && c.stems.some((s) => eqStems.includes(s))) ||
    allClasses.find((c) => c.arity === radicals.length) ||
    allClasses[0];

  const fallbackCmp = compareExistingBasesWithClass(schema, arityMatch.id, rawRoot, stemName, existingBases);

  return {
    classId: arityMatch.id,
    className: arityMatch.name,
    reason:
      fallbackCmp.comparedBases > 0
        ? `${fallbackCmp.matchedBases}/${fallbackCmp.comparedBases} bases match · ${radicals.length} radicals fallback`
        : `${radicals.length} radicals fallback`,
    confidence: 0.45,
    matchedMixins,
    matchedBases: fallbackCmp.matchedBases,
    comparedBases: fallbackCmp.comparedBases,
    baseComparisons: fallbackCmp.baseComparisons,
  };
}

// ---- Core Evaluation Engine ----

export interface EvaluatedFormRow {
  tenseId: string;
  morphId?: string;
  objectMorphId?: string;
  negated?: boolean;
  slotKey: string;
  surface: string;
  error?: string;
}

export interface EvaluatedClassResult {
  classId: string;
  radicals: string[];
  velarized: boolean;
  tenseBases: Record<string, string>;
  forms: EvaluatedFormRow[];
  error?: string;
}

const EVAL_CACHE = new Map<string, EvaluatedClassResult>();
const MAX_EVAL_CACHE = 1200;

export function clearGrammarEngineCache(): void {
  EVAL_CACHE.clear();
  FORMULA_FN_CACHE.clear();
  JS_RULE_FN_CACHE.clear();
}

export function evaluateClassForRoot(
  schema: GrammarSchema,
  classId: string,
  rawRoot: string,
  stemName = 'I',
  options?: {
    onlyCoreTenses?: boolean;
    includeModifiers?: boolean;
    objectMorphIds?: string[];
    includeNegation?: boolean;
    tenseBaseOverrides?: Record<string, string>;
    cacheTag?: string;
  },
): EvaluatedClassResult {
  const cls = schema.classes[classId];
  const parsed = parseRootRadicals(rawRoot, schema.phonology.velarizationMarker);
  if (!cls) {
    return {
      classId,
      radicals: parsed.radicals,
      velarized: parsed.velarized,
      tenseBases: {},
      forms: [],
      error: `Verb class "${classId}" not found`,
    };
  }
  if (parsed.error || parsed.radicals.length === 0) {
    return {
      classId,
      radicals: parsed.radicals,
      velarized: parsed.velarized,
      tenseBases: {},
      forms: [],
      error: parsed.error || 'Invalid root',
    };
  }

  const baseOverridesSig = options?.tenseBaseOverrides
    ? Object.entries(options.tenseBaseOverrides)
        .filter(([, v]) => Boolean(v?.trim()))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${v.trim()}`)
        .join(';')
    : '';

  const cacheKey = options?.cacheTag
    ? `${options.cacheTag}|${classId}|${rawRoot}|${stemName}|${options.onlyCoreTenses ? 1 : 0}|${options.includeModifiers ? 1 : 0}|${(options.objectMorphIds || []).join(',')}|${options.includeNegation ? 1 : 0}|${baseOverridesSig}`
    : '';
  if (cacheKey) {
    const hit = EVAL_CACHE.get(cacheKey);
    if (hit) return hit;
  }

  const helpers = createPhonologyHelpers(schema.phonology);
  const morphById = new Map(schema.morphs.map((m) => [m.id, m]));
  const tenseById = new Map(schema.tenses.map((t) => [t.id, t]));

  // Build effective template registry by walking parent chain + mixins + class rules
  const templates: Record<string, TemplateFn> = {};
  const objectRules: Record<string, TemplateFn> = {};
  const negationRules: Record<string, TemplateFn> = {};
  const visitedClasses = new Set<string>();

  const makeAffixMapForMorph = (morphId?: string, objMorphId?: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [tableId, tbl] of Object.entries(schema.affixTables)) {
      const lookupKey =
        (tableId === 'objectL' || tableId === 'objectE') && objMorphId ? objMorphId : morphId || '';
      out[tableId] = (lookupKey ? tbl.values[lookupKey] : '') ?? '';
    }
    return out;
  };

  // Recursive resolver with cycle protection
  const baseCache = new Map<string, string>();
  const formCache = new Map<string, string>();
  const activeStack = new Set<string>();

  const getTenseBase = (tId: string): string => {
    if (baseCache.has(tId)) return baseCache.get(tId)!;
    const overrideBase = options?.tenseBaseOverrides?.[tId]?.trim();
    if (overrideBase) {
      baseCache.set(tId, overrideBase);
      return overrideBase;
    }
    const stackKey = `base:${tId}`;
    if (activeStack.has(stackKey)) {
      throw new Error(`Circular tense base reference on "${tId}"`);
    }
    const fn = templates[tId];
    if (!fn) return '';
    activeStack.add(stackKey);
    try {
      const val = String(fn({ morphId: undefined, objectMorphId: undefined, negated: false }) ?? '');
      baseCache.set(tId, val);
      return val;
    } finally {
      activeStack.delete(stackKey);
    }
  };

  const getTenseForm = (tId: string, morphId?: string): string => {
    const tDef = tenseById.get(tId);
    if (!tDef) return getTenseBase(tId);
    if (tDef.kind === 'tense_level' || !morphId) return getTenseBase(tId);
    const key = `${tId}::${morphId}`;
    if (formCache.has(key)) return formCache.get(key)!;
    const stackKey = `form:${key}`;
    if (activeStack.has(stackKey)) {
      throw new Error(`Circular tense form reference on "${tId}" (${morphId})`);
    }
    const morphDef = morphById.get(morphId);
    const exactFn = templates[`${tId}_${morphId}`];
    let subFn: TemplateFn | undefined;
    if (!exactFn && morphDef) {
      for (const tag of morphDef.tags) {
        if (templates[`${tId}_${tag}_base`]) {
          subFn = templates[`${tId}_${tag}_base`];
          break;
        }
      }
    }
    const baseFn = exactFn || subFn || templates[`${tId}_base`];
    if (!baseFn) return '';
    activeStack.add(stackKey);
    try {
      const affixScope = makeAffixMapForMorph(morphId, undefined);
      const val = String(baseFn({ ...affixScope, morphId, objectMorphId: undefined, negated: false }) ?? '');
      formCache.set(key, val);
      return val;
    } finally {
      activeStack.delete(stackKey);
    }
  };

  const applyTenseRuleMap = (
    rules: Record<string, TenseRuleSpec> | undefined,
    activeRads: string[],
  ) => {
    if (!rules) return;
    for (const [tId, spec] of Object.entries(rules)) {
      if (!spec) continue;
      const makeRunner = (expr: string) => {
        const compiled = compileVisualExpression(expr);
        return (callCtx: Record<string, any>) => {
          const mId = callCtx.morphId as string | undefined;
          const objId = callCtx.objectMorphId as string | undefined;
          const affMap = makeAffixMapForMorph(mId, objId);
          return compiled({
            radicals: activeRads,
            rawRoot,
            velarized: parsed.velarized,
            stem: stemName,
            tense: tId,
            morph: mId,
            objectMorph: objId,
            negated: Boolean(callCtx.negated),
            affixes: schema.affixTables,
            phonemes: schema.phonology,
            ...helpers,
            getTenseBase: (refTense: string) => getTenseBase(refTense),
            getTenseForm: (refTense: string) => getTenseForm(refTense, mId),
            getAffix: (tableId: string) => affMap[tableId] ?? '',
            currentForm: callCtx.currentForm ?? '',
            currentBase: callCtx.currentBase ?? '',
            currentObj: objId ? (schema.affixTables.objectL?.values?.[objId] ?? '') : '',
          });
        };
      };

      if (spec.base && spec.base.trim()) {
        templates[tId] = makeRunner(spec.base);
      }
      if (spec.defaultForm && spec.defaultForm.trim()) {
        templates[`${tId}_base`] = makeRunner(spec.defaultForm);
      }
      if (spec.subgroupForms) {
        for (const [tag, expr] of Object.entries(spec.subgroupForms)) {
          if (expr && expr.trim()) {
            templates[`${tId}_${tag}_base`] = makeRunner(expr);
          }
        }
      }
      if (spec.slotForms) {
        for (const [mId, expr] of Object.entries(spec.slotForms)) {
          if (expr && expr.trim()) {
            templates[`${tId}_${mId}`] = makeRunner(expr);
          }
        }
      }
      if (spec.objectForm && spec.objectForm.trim()) {
        objectRules[tId] = makeRunner(spec.objectForm);
      }
      if (spec.negationForm && spec.negationForm.trim()) {
        negationRules[tId] = makeRunner(spec.negationForm);
      }
    }
  };

  const remapRadicals = (baseRads: string[], remap?: Record<number, string>): string[] => {
    if (!remap) return [...baseRads];
    const next = [...baseRads];
    for (const [idxStr, val] of Object.entries(remap)) {
      const idx = Number(idxStr);
      if (Number.isInteger(idx) && idx >= 0 && idx < next.length && val !== undefined) {
        next[idx] = val;
      }
    }
    return next;
  };

  const applyMixin = (mixinId: string, activeRads: string[]) => {
    const mx = schema.mixins[mixinId];
    if (!mx) return;
    const mxRads = remapRadicals(activeRads, mx.radicalRemap);
    if (mx.mode === 'js' && mx.jsCode?.trim()) {
      const runner = compileJsRule(mx.jsCode);
      runner({
        templates,
        radicals: mxRads,
        rawRoot,
        velarized: parsed.velarized,
        stem: stemName,
        affixes: schema.affixTables,
        phonemes: schema.phonology,
        ...helpers,
        parent: () => {},
        applyMixin,
      });
    } else {
      applyTenseRuleMap(mx.tenseRules, mxRads);
    }
  };

  let topError: string | undefined;

  const applyClass = (cId: string, activeRads: string[]) => {
    if (visitedClasses.has(cId)) return;
    const cDef = schema.classes[cId];
    if (!cDef) return;
    visitedClasses.add(cId);

    const mappedRads = remapRadicals(activeRads, cDef.radicalRemap);

    if (cDef.parentClassId && schema.classes[cDef.parentClassId]) {
      applyClass(cDef.parentClassId, mappedRads);
    }

    for (const mxId of cDef.mixinIds || []) {
      applyMixin(mxId, mappedRads);
    }

    if (cDef.mode === 'js' && cDef.jsCode?.trim()) {
      const runner = compileJsRule(cDef.jsCode);
      runner({
        templates,
        radicals: mappedRads,
        rawRoot,
        velarized: parsed.velarized,
        stem: stemName,
        affixes: schema.affixTables,
        phonemes: schema.phonology,
        ...helpers,
        parent: (overrideRads?: string[]) => {
          if (cDef.parentClassId) {
            visitedClasses.delete(cDef.parentClassId);
            applyClass(cDef.parentClassId, overrideRads || mappedRads);
          }
        },
        applyMixin: (mxId: string, overrideRads?: string[]) => applyMixin(mxId, overrideRads || mappedRads),
      });
    } else {
      applyTenseRuleMap(cDef.tenseRules, mappedRads);
    }
  };

  try {
    applyClass(classId, parsed.radicals);
  } catch (err) {
    topError = err instanceof Error ? err.message : String(err);
  }

  const velPrefix = parsed.velarized ? schema.phonology.velarizationMarker || '+' : '';
  const shouldDropFinalStress = schema.phonology.dropFinalStress !== false;
  const negJoiner = helpers.JOINERS.negationPrefix ?? ' ';

  /**
   * Finalizes a generated surface form AFTER all suffixes, derived endings, and negations
   * have been composed (keeping stress intact during derivation so e.g. axlén + la -> axlénna
   * preserves é while standalone axlén drops final stress to axlen).
   */
  const finalizeSurface = (
    str: string,
    context: 'base' | 'suffix' | 'object_suffix',
    tenseId?: string,
  ): string => {
    let out = (str || '').trim();
    if (!out) return '';
    out = helpers.applyAssimilations(out, { context, tenseId });
    if (shouldDropFinalStress) {
      out = helpers.dropFinalStress(out);
    }
    if (velPrefix && !out.startsWith(velPrefix)) {
      out = velPrefix + out;
    }
    return out;
  };

  const tenseBases: Record<string, string> = {};
  const forms: EvaluatedFormRow[] = [];

  const targetTenses = options?.onlyCoreTenses
    ? schema.tenses.filter((t) => t.group === 'core' || t.group === 'nominal')
    : schema.tenses;

  for (const tDef of targetTenses) {
    try {
      const b = getTenseBase(tDef.id);
      if (b) tenseBases[tDef.id] = finalizeSurface(b, 'base', tDef.id);
    } catch {
      // Captured per-form below
    }

    if (tDef.kind === 'tense_level' || tDef.morphIds.length === 0) {
      try {
        const raw = getTenseBase(tDef.id);
        if (raw) {
          forms.push({
            tenseId: tDef.id,
            slotKey: buildVerbSlotKey(schema, tDef.id),
            surface: finalizeSurface(raw, 'suffix', tDef.id),
          });
        }
      } catch (err) {
        forms.push({
          tenseId: tDef.id,
          slotKey: buildVerbSlotKey(schema, tDef.id),
          surface: '',
          error: err instanceof Error ? err.message : String(err),
        });
      }
      continue;
    }

    for (const mId of tDef.morphIds) {
      try {
        const raw = getTenseForm(tDef.id, mId);
        if (!raw) continue;
        const surface = finalizeSurface(raw, 'suffix', tDef.id);
        const slotKey = buildVerbSlotKey(schema, tDef.id, mId);
        forms.push({
          tenseId: tDef.id,
          morphId: mId,
          slotKey,
          surface,
        });

        // Optional negation expansion
        if (options?.includeModifiers && options?.includeNegation && tDef.supportsNegation) {
          const negFn = negationRules[tDef.id];
          const negRaw = negFn
            ? String(negFn({ morphId: mId, currentForm: raw, currentBase: getTenseBase(tDef.id), negated: true }) ?? '')
            : `la${negJoiner}${raw}`;
          if (negRaw.trim()) {
            forms.push({
              tenseId: tDef.id,
              morphId: mId,
              negated: true,
              slotKey: buildVerbSlotKey(schema, tDef.id, mId, undefined, true),
              surface: finalizeSurface(negRaw, 'suffix', tDef.id),
            });
          }
        }

        // Optional object suffix expansion
        if (
          options?.includeModifiers &&
          tDef.supportsObjectSuffixes &&
          options?.objectMorphIds &&
          options.objectMorphIds.length > 0
        ) {
          const objFn = objectRules[tDef.id];
          for (const objId of options.objectMorphIds) {
            const objSuffix = schema.affixTables.objectL?.values?.[objId];
            if (!objSuffix) continue;
            const objRaw = objFn
              ? String(
                  objFn({
                    morphId: mId,
                    objectMorphId: objId,
                    currentForm: raw,
                    currentBase: getTenseBase(tDef.id),
                    negated: false,
                  }) ?? '',
                )
              : helpers.joinObj(raw, objSuffix, tDef.id);
            if (objRaw.trim()) {
              forms.push({
                tenseId: tDef.id,
                morphId: mId,
                objectMorphId: objId,
                slotKey: buildVerbSlotKey(schema, tDef.id, mId, objId, false),
                surface: finalizeSurface(objRaw, 'object_suffix', tDef.id),
              });
              if (options.includeNegation && tDef.supportsNegation) {
                const negFn = negationRules[tDef.id];
                const negObjRaw = negFn
                  ? String(negFn({ morphId: mId, objectMorphId: objId, currentForm: objRaw, currentBase: getTenseBase(tDef.id), negated: true }) ?? '')
                  : `la${negJoiner}${objRaw}`;
                if (negObjRaw.trim()) {
                  forms.push({
                    tenseId: tDef.id,
                    morphId: mId,
                    objectMorphId: objId,
                    negated: true,
                    slotKey: buildVerbSlotKey(schema, tDef.id, mId, objId, true),
                    surface: finalizeSurface(negObjRaw, 'object_suffix', tDef.id),
                  });
                }
              }
            }
          }
        }
      } catch (err) {
        forms.push({
          tenseId: tDef.id,
          morphId: mId,
          slotKey: buildVerbSlotKey(schema, tDef.id, mId),
          surface: '',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const result: EvaluatedClassResult = {
    classId,
    radicals: parsed.radicals,
    velarized: parsed.velarized,
    tenseBases,
    forms,
    error: topError,
  };

  if (cacheKey) {
    if (EVAL_CACHE.size >= MAX_EVAL_CACHE) {
      const oldest = EVAL_CACHE.keys().next().value;
      if (oldest !== undefined) EVAL_CACHE.delete(oldest);
    }
    EVAL_CACHE.set(cacheKey, result);
  }
  return result;
}

// ---- Materialize Virtual Verb Forms for a Root Stem (With Overrides & Deterministic IDs) ----

export function buildVirtualFormsForStem(
  schema: GrammarSchema,
  root: RootEntry,
  stem: RootStem,
  options?: {
    includeModifiers?: boolean;
    objectMorphIds?: string[];
    includeNegation?: boolean;
    previewClassId?: string;
    cacheTag?: string;
  },
): VirtualVerbForm[] {
  // Never silently auto-assign a class to an unapproved root stem unless an explicit previewClassId is requested
  const approvedClassId = stem.class && schema.classes[stem.class] ? stem.class : undefined;
  const effectiveClassId =
    approvedClassId ||
    (options?.previewClassId && schema.classes[options.previewClassId] ? options.previewClassId : undefined);
  if (!effectiveClassId) return [];

  const tenseBaseOverrides: Record<string, string> = {};
  if (stem.customBases && stem.customBases.length > 0 && stem.bases) {
    for (const { baseKey, tenseId } of ROOT_BASE_TO_TENSE) {
      if (stem.customBases.includes(baseKey)) {
        const customVal = stem.bases[baseKey]?.trim();
        if (customVal) tenseBaseOverrides[tenseId] = customVal;
      }
    }
  }

  const evaluated = evaluateClassForRoot(schema, effectiveClassId, root.root, stem.stem, {
    ...options,
    tenseBaseOverrides: Object.keys(tenseBaseOverrides).length > 0 ? tenseBaseOverrides : undefined,
  });
  const tenseById = new Map(schema.tenses.map((t) => [t.id, t]));
  const morphById = new Map(schema.morphs.map((m) => [m.id, m]));
  const merger = getMergedStemGroup(schema, stem.stem);
  const firstMeaning = stem.meanings?.[0];
  const glossEn = firstMeaning?.meaning_en || '';
  const glossHe = firstMeaning?.meaning_he || '';
  const overrides = stem.formOverrides || {};

  const out: VirtualVerbForm[] = [];
  const seenSlots = new Set<string>();

  for (const row of evaluated.forms) {
    const tDef = tenseById.get(row.tenseId);
    const mDef = row.morphId ? morphById.get(row.morphId) : undefined;
    const objDef = row.objectMorphId ? morphById.get(row.objectMorphId) : undefined;
    const overrideVal = overrides[row.slotKey];
    const surface = (overrideVal !== undefined && overrideVal.trim() !== '' ? overrideVal : row.surface).trim();
    if (!surface && !row.error) continue;
    seenSlots.add(row.slotKey);

    out.push({
      id: buildVirtualVerbFormId(root.id, stem.id, row.slotKey),
      slotKey: row.slotKey,
      rootId: root.id,
      rootText: root.root,
      stemId: stem.id,
      stemLabel: stem.stem,
      mergedStems: merger ? merger.stems : undefined,
      classId: effectiveClassId,
      tenseId: row.tenseId,
      tenseLabel: tDef?.label || row.tenseId,
      tenseGroup: tDef?.group || 'core',
      morphId: row.morphId,
      morphSlug: mDef?.slug,
      morphLabel: mDef?.label,
      objectMorphId: row.objectMorphId,
      objectMorphSlug: objDef?.slug,
      negated: row.negated,
      surface,
      generatedSurface: row.surface,
      foldedSurface: foldVerbSurface(surface),
      isOverridden: overrideVal !== undefined && overrideVal.trim() !== '' && overrideVal.trim() !== row.surface.trim(),
      glossEn,
      glossHe,
      error: row.error,
    });
  }

  // Also materialize any custom overrides for modifier/custom slots not in the current expansion
  for (const [slotKey, customSurface] of Object.entries(overrides)) {
    if (seenSlots.has(slotKey) || !customSurface?.trim()) continue;
    const negated = slotKey.endsWith('-neg');
    const cleanSlot = negated ? slotKey.slice(0, -4) : slotKey;
    const objMatch = /-obj([a-z0-9]+)$/i.exec(cleanSlot);
    const objSlug = objMatch ? objMatch[1] : undefined;
    const withoutObj = objMatch ? cleanSlot.slice(0, -objMatch[0].length) : cleanSlot;
    const parts = withoutObj.split('-');
    let tenseId = parts[parts.length - 1] || 'past';
    let morphSlug = parts.length > 1 ? parts[0] : undefined;
    if (!tenseById.has(tenseId) && tenseById.has(withoutObj)) {
      tenseId = withoutObj;
      morphSlug = undefined;
    }
    const tDef = tenseById.get(tenseId);
    const mDef = morphSlug ? schema.morphs.find((m) => m.slug === morphSlug || m.id === morphSlug) : undefined;
    const objDef = objSlug ? schema.morphs.find((m) => m.slug === objSlug || m.id === objSlug) : undefined;

    out.push({
      id: buildVirtualVerbFormId(root.id, stem.id, slotKey),
      slotKey,
      rootId: root.id,
      rootText: root.root,
      stemId: stem.id,
      stemLabel: stem.stem,
      mergedStems: merger ? merger.stems : undefined,
      classId: effectiveClassId,
      tenseId,
      tenseLabel: tDef?.label || tenseId,
      tenseGroup: tDef?.group || 'core',
      morphId: mDef?.id,
      morphSlug: mDef?.slug || morphSlug,
      morphLabel: mDef?.label || morphSlug,
      objectMorphId: objDef?.id,
      objectMorphSlug: objDef?.slug || objSlug,
      negated,
      surface: customSurface.trim(),
      generatedSurface: '',
      foldedSurface: foldVerbSurface(customSurface),
      isOverridden: true,
      glossEn,
      glossHe,
    });
  }

  return out;
}

export function resolveVirtualVerbFormById(
  schema: GrammarSchema,
  roots: RootEntry[],
  formId: string,
): VirtualVerbForm | null {
  const parsed = parseVirtualVerbFormId(formId);
  if (!parsed) return null;
  const root = roots.find((r) => r.id === parsed.rootId);
  if (!root) return null;
  const stem = (root.stems || []).find((s) => s.id === parsed.stemId);
  if (!stem) return null;

  const hasNeg = parsed.slotKey.endsWith('-neg');
  const objMatch = /-obj([a-z0-9]+)/i.exec(parsed.slotKey);
  const objDef = objMatch
    ? schema.morphs.find((m) => m.slug === objMatch[1] || m.id === objMatch[1])
    : undefined;

  const forms = buildVirtualFormsForStem(schema, root, stem, {
    includeModifiers: Boolean(hasNeg || objDef),
    includeNegation: hasNeg,
    objectMorphIds: objDef ? [objDef.id] : undefined,
  });
  return forms.find((f) => f.id === formId || f.slotKey === parsed.slotKey) || null;
}

export function buildAllVirtualVerbForms(
  schema: GrammarSchema,
  roots: RootEntry[],
  cacheTag?: string,
): VirtualVerbForm[] {
  const all: VirtualVerbForm[] = [];
  for (const r of roots) {
    for (const st of r.stems || []) {
      const forms = buildVirtualFormsForStem(schema, r, st, {
        includeModifiers: false,
        cacheTag,
      });
      for (const f of forms) all.push(f);
    }
  }
  return all;
}
