import type {
  Attestation,
  CoverageDomainStat,
  CoverageReport,
  EntryAcademicMeta,
  RootEntry,
  WordEntry,
} from '../shared/types.js';

interface DomainDefinition {
  id: string;
  code: string;
  name: string;
  nameHe: string;
  group: 'sil_rwc' | 'nena_diagnostic';
  targetCount: number;
  keywords: string[];
  coreConcepts: Array<{ en: string; he: string; match: string[] }>;
}

export const COVERAGE_DOMAINS: DomainDefinition[] = [
  {
    id: 'sil_1_universe',
    code: 'SIL 1',
    name: 'Universe & Creation',
    nameHe: 'טבע ומזג אוויר',
    group: 'sil_rwc',
    targetCount: 45,
    keywords: ['sun', 'moon', 'star', 'sky', 'rain', 'snow', 'wind', 'water', 'fire', 'earth', 'mountain', 'river', 'stone', 'weather', 'cloud', 'thunder', 'lightning', 'night', 'day', 'winter', 'summer'],
    coreConcepts: [
      { en: 'lightning', he: 'ברק', match: ['lightning'] },
      { en: 'thunder', he: 'רעם', match: ['thunder'] },
      { en: 'fog / mist', he: 'ערפל', match: ['fog', 'mist'] },
      { en: 'rainbow', he: 'קשת בענן', match: ['rainbow'] },
      { en: 'earthquake', he: 'רעידת אדמה', match: ['earthquake'] },
    ],
  },
  {
    id: 'sil_2_person',
    code: 'SIL 2',
    name: 'Person & Body',
    nameHe: 'גוף ובריאות',
    group: 'sil_rwc',
    targetCount: 55,
    keywords: ['head', 'eye', 'ear', 'nose', 'mouth', 'hand', 'foot', 'heart', 'blood', 'bone', 'hair', 'tooth', 'belly', 'back', 'sick', 'pain', 'medicine', 'sleep', 'dream', 'breathe', 'die', 'live'],
    coreConcepts: [
      { en: 'liver', he: 'כבד', match: ['liver'] },
      { en: 'elbow', he: 'מרפק', match: ['elbow'] },
      { en: 'eyebrow', he: 'גבה', match: ['eyebrow'] },
      { en: 'forehead', he: 'מצח', match: ['forehead'] },
      { en: 'cheek', he: 'לחי', match: ['cheek'] },
    ],
  },
  {
    id: 'sil_3_language',
    code: 'SIL 3',
    name: 'Language & Thought',
    nameHe: 'שפה ומחשבה',
    group: 'sil_rwc',
    targetCount: 50,
    keywords: ['speak', 'say', 'tell', 'ask', 'answer', 'know', 'think', 'remember', 'forget', 'understand', 'name', 'word', 'story', 'song', 'read', 'write', 'truth', 'lie', 'want', 'love', 'fear', 'happy', 'sad', 'angry'],
    coreConcepts: [
      { en: 'whisper', he: 'ללחוש', match: ['whisper'] },
      { en: 'riddle / proverb', he: 'חידה / פתגם', match: ['riddle', 'proverb'] },
      { en: 'lullaby', he: 'שיר ערש', match: ['lullaby'] },
      { en: 'promise', he: 'להבטיח', match: ['promise'] },
    ],
  },
  {
    id: 'sil_4_social',
    code: 'SIL 4',
    name: 'Kinship & Society',
    nameHe: 'משפחה וקהילה',
    group: 'sil_rwc',
    targetCount: 50,
    keywords: ['mother', 'father', 'brother', 'sister', 'son', 'daughter', 'grandmother', 'grandfather', 'uncle', 'aunt', 'husband', 'wife', 'bride', 'groom', 'wedding', 'neighbor', 'friend', 'guest', 'synagogue', 'rabbi', 'shabbat', 'holiday', 'passover', 'blessing'],
    coreConcepts: [
      { en: 'mother-in-law', he: 'חמות', match: ['mother-in-law'] },
      { en: 'son-in-law', he: 'חתן', match: ['son-in-law'] },
      { en: 'daughter-in-law', he: 'כלה', match: ['daughter-in-law'] },
      { en: 'Shabbat blessing', he: 'ברכה לשבת', match: ['shabbat'] },
      { en: 'Passover seder', he: 'ליל הסדר / מצה', match: ['passover', 'matzah', 'seder'] },
    ],
  },
  {
    id: 'sil_5_daily',
    code: 'SIL 5',
    name: 'Kitchen, Food & Daily Life',
    nameHe: 'מטבח, אוכל ובית',
    group: 'sil_rwc',
    targetCount: 65,
    keywords: ['bread', 'meat', 'rice', 'soup', 'egg', 'milk', 'cheese', 'salt', 'sugar', 'oil', 'tea', 'wine', 'cook', 'bake', 'eat', 'drink', 'pot', 'plate', 'spoon', 'knife', 'house', 'door', 'room', 'clothes', 'shoe', 'wash'],
    coreConcepts: [
      { en: 'pomegranate', he: 'רימון', match: ['pomegranate'] },
      { en: 'dough / knead', he: 'בצק / ללוש', match: ['dough', 'knead'] },
      { en: 'walnut', he: 'אגוז מלך', match: ['walnut'] },
      { en: 'ladle / wooden spoon', he: 'מצקת', match: ['ladle'] },
      { en: 'oven / tannur', he: 'תנור', match: ['oven', 'tannur'] },
    ],
  },
  {
    id: 'sil_6_work',
    code: 'SIL 6',
    name: 'Work & Craft',
    nameHe: 'עבודה ומלאכה',
    group: 'sil_rwc',
    targetCount: 40,
    keywords: ['work', 'build', 'sew', 'weave', 'buy', 'sell', 'money', 'market', 'shop', 'tailor', 'carry', 'cut', 'plant', 'harvest', 'garden', 'sheep', 'cow', 'horse', 'chicken'],
    coreConcepts: [
      { en: 'needle & thread', he: 'מחט וחוט', match: ['needle', 'thread'] },
      { en: 'loom / carpet', he: 'שטיח / אריגה', match: ['carpet', 'rug', 'loom'] },
      { en: 'merchant / peddler', he: 'סוחר / רוכל', match: ['merchant', 'peddler'] },
    ],
  },
  {
    id: 'sil_7_actions',
    code: 'SIL 7',
    name: 'Physical Actions & Motion',
    nameHe: 'תנועה ופעולות',
    group: 'sil_rwc',
    targetCount: 60,
    keywords: ['go', 'come', 'walk', 'run', 'sit', 'stand', 'enter', 'exit', 'bring', 'take', 'give', 'put', 'open', 'close', 'fall', 'rise', 'throw', 'hit', 'hold', 'turn', 'send', 'wait'],
    coreConcepts: [
      { en: 'crawl / climb', he: 'לזחול / לטפס', match: ['crawl', 'climb'] },
      { en: 'slip / stumble', he: 'להחליק / למעוד', match: ['slip', 'stumble'] },
      { en: 'pour', he: 'למזוג / לשפוך', match: ['pour'] },
    ],
  },
  {
    id: 'sil_8_states',
    code: 'SIL 8',
    name: 'States, Quality & Time',
    nameHe: 'תארים, צבעים וזמן',
    group: 'sil_rwc',
    targetCount: 55,
    keywords: ['big', 'small', 'good', 'bad', 'hot', 'cold', 'new', 'old', 'white', 'black', 'red', 'green', 'yellow', 'sweet', 'bitter', 'heavy', 'light', 'today', 'yesterday', 'tomorrow', 'year', 'month', 'week', 'now', 'always', 'one', 'two', 'three'],
    coreConcepts: [
      { en: 'day before yesterday', he: 'שלשום', match: ['day before yesterday'] },
      { en: 'day after tomorrow', he: 'מחרתיים', match: ['day after tomorrow'] },
      { en: 'lukewarm', he: 'פושר', match: ['lukewarm'] },
    ],
  },
  {
    id: 'sil_9_grammar',
    code: 'SIL 9',
    name: 'Grammar, Pronouns & Copulas',
    nameHe: 'דקדוק, כינויים ואוגדים',
    group: 'sil_rwc',
    targetCount: 55,
    keywords: ['pronoun', 'preposition', 'conjunction', 'particle', 'quantifier', 'i', 'you', 'we', 'they', 'this', 'that', 'who', 'what', 'where', 'when', 'why', 'how', 'because', 'if', 'not', 'also', 'still', 'copula', 'exist'],
    coreConcepts: [
      { en: 'reflexive self (gyān-)', he: 'עצמי / עצמו', match: ['myself', 'himself', 'self'] },
      { en: 'each other', he: 'זה את זה', match: ['each other'] },
      { en: 'nobody / nothing', he: 'אף אחד / כלום', match: ['nobody', 'nothing'] },
    ],
  },
  {
    id: 'nena_shibboleths',
    code: 'NENA-NAG',
    name: 'Naghada Shibboleths (vs. Urmia)',
    nameHe: 'מאפייני ניב נגדה',
    group: 'nena_diagnostic',
    targetCount: 30,
    keywords: ['naghada', 'solduz', 'velarized', 'emphatic', 'axni', 'axnan', 'ge', 'x-d-r', 'pretendant', 'didan'],
    coreConcepts: [
      { en: 'Naghada place / neighborhood names', he: 'שמות רחובות ומקומות בנגדה', match: ['solduz', 'naghada', 'naqadeh'] },
      { en: 'Naghada vs. Urmia lexical doublets', he: 'מילים ייחודיות לנגדה לעומת אורמיה', match: ['urmia'] },
      { en: 'Traditional Naghada greeting / farewell', he: 'ברכות שלום ופרידה בנגדה', match: ['farewell', 'greeting'] },
    ],
  },
];

export function computeCoverageReport(
  words: WordEntry[],
  roots: RootEntry[],
  attestations: Attestation[],
  metaMap: Map<string, EntryAcademicMeta>,
): CoverageReport {
  const attestedEntryIds = new Set(attestations.map((a) => a.target.entryId));

  // Build searchable entries list
  const items: Array<{
    id: string;
    text: string;
    pos: string;
    explicitDomains: string[];
    dialectTags: string[];
    hasAudio: boolean;
  }> = [];

  for (const w of words) {
    const meta = metaMap.get(w.id);
    const glosses = (w.meanings || [])
      .map((m) => `${m.meaning_en || ''} ${m.meaning_he || ''}`)
      .join(' ');
    items.push({
      id: w.id,
      text: `${w.word} ${w.pos || ''} ${w.from || ''} ${glosses}`.toLowerCase(),
      pos: (w.pos || '').toLowerCase(),
      explicitDomains: [...(w.domains || []), ...(meta?.semanticDomains || [])],
      dialectTags: meta?.dialectTags || [],
      hasAudio: attestedEntryIds.has(w.id),
    });
  }

  for (const r of roots) {
    const meta = metaMap.get(r.id);
    const glosses = (r.stems || [])
      .flatMap((s) => (s.meanings || []).map((m) => `${m.meaning_en || ''} ${m.meaning_he || ''}`))
      .join(' ');
    items.push({
      id: r.id,
      text: `${r.root} verb ${r.from || ''} ${glosses}`.toLowerCase(),
      pos: 'verb',
      explicitDomains: [...(r.domains || []), ...(meta?.semanticDomains || [])],
      dialectTags: meta?.dialectTags || [],
      hasAudio: attestedEntryIds.has(r.id),
    });
  }

  const allCorpusText = items.map((i) => i.text).join(' | ');

  const domains: CoverageDomainStat[] = COVERAGE_DOMAINS.map((def) => {
    let documentedCount = 0;
    let attestedCount = 0;

    for (const item of items) {
      let matched = item.explicitDomains.includes(def.id);
      if (!matched && def.id === 'nena_shibboleths') {
        matched =
          item.dialectTags.includes('naghada_distinctive') ||
          item.dialectTags.includes('velarized_plus') ||
          item.text.includes('+');
      }
      if (!matched && def.id === 'sil_9_grammar') {
        matched = ['pronoun', 'preposition', 'conjunction', 'particle', 'quantifier'].includes(item.pos);
      }
      if (!matched) {
        matched = def.keywords.some((kw) => {
          const rx = new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
          return rx.test(item.text);
        });
      }
      if (matched) {
        documentedCount++;
        if (item.hasAudio) attestedCount++;
      }
    }

    const missingConcepts = def.coreConcepts
      .filter((c) => !c.match.some((m) => allCorpusText.includes(m.toLowerCase())))
      .map((c) => ({ en: c.en, he: c.he }));

    return {
      id: def.id,
      code: def.code,
      name: def.name,
      nameHe: def.nameHe,
      group: def.group,
      documentedCount,
      attestedCount,
      targetCount: def.targetCount,
      audioPct: documentedCount > 0 ? Math.round((attestedCount / documentedCount) * 100) : 0,
      missingConcepts,
    };
  });

  const totalEntries = words.length + roots.length;
  const totalAttestedEntries = items.filter((i) => i.hasAudio).length;

  return {
    totalEntries,
    totalAttestedEntries,
    overallAudioPct: totalEntries > 0 ? Math.round((totalAttestedEntries / totalEntries) * 100) : 0,
    domains,
  };
}
