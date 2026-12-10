import type {
  Attestation,
  CfItem,
  EntryAcademicMeta,
  IgtGloss,
  RootEntry,
  SpeakerProfile,
  TranscriptRecording,
  WordEntry,
} from '../shared/types.js';
import { computeNaghadaIpa } from '../shared/naghadaIpa.js';

function escTex(text?: string): string {
  if (!text) return '';
  return text
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/&/g, '\\&')
    .replace(/%/g, '\\%')
    .replace(/\$/g, '\\$')
    .replace(/#/g, '\\#')
    .replace(/_/g, '\\_')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}')
    .replace(/\+/g, '\\textsuperscript{+}')
    .replace(/\/∅/g, '\\textsuperscript{∅}');
}

function escXml(s?: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escCsv(val?: string | number | null): string {
  const s = val === null || val === undefined ? '' : String(val).normalize('NFC');
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function toCsv(headers: string[], rows: Array<Array<string | number | null | undefined>>): string {
  const lines = [headers.map(escCsv).join(',')];
  for (const row of rows) {
    lines.push(row.map((v) => escCsv(v)).join(','));
  }
  return lines.join('\n') + '\n';
}

// Build readable label resolver for print & LaTeX exports (ZERO raw w####/r####/s####/m#### codes printed!)
function buildReadableMap(words: WordEntry[], roots: RootEntry[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const w of words) {
    map.set(w.id, w.word);
    for (const m of w.meanings || []) {
      if (m.id) map.set(m.id, w.word);
    }
  }
  for (const r of roots) {
    map.set(r.id, r.root);
    for (const st of r.stems || []) {
      if (st.id) map.set(st.id, `${r.root} (${st.stem})`);
      for (const m of st.meanings || []) {
        if (m.id) map.set(m.id, `${r.root} (${st.stem})`);
      }
    }
  }
  return map;
}

function resolveReadableRootRef(rootRef: string | undefined, readable: Map<string, string>): string {
  if (!rootRef) return '';
  return rootRef.replace(/\b([wrsm]\d{4})\b/g, (id) => readable.get(id) || '');
}

function resolveReadableCfList(cfs: CfItem[] | undefined, readable: Map<string, string>): string[] {
  if (!cfs || cfs.length === 0) return [];
  const out: string[] = [];
  for (const c of cfs) {
    const id = typeof c === 'string' ? c : c.id;
    const rel = typeof c === 'object' ? c.relation : undefined;
    const lbl = readable.get(id);
    if (!lbl) continue;
    out.push(rel ? `${rel}: ${lbl}` : lbl);
  }
  return out;
}

// Privacy filter helper honoring ELDP / CARE speaker access tiers
export function filterByPrivacyTier(
  attestations: Attestation[],
  speakers: SpeakerProfile[],
  excludeFamilyPrivate = false,
): Attestation[] {
  if (!excludeFamilyPrivate) return attestations;
  const privateNames = new Set(
    speakers.filter((s) => s.accessTier === 'family_private').map((s) => s.name.trim().toLowerCase()),
  );
  return attestations.filter((a) => !privateNames.has((a.speaker || '').trim().toLowerCase()));
}

/**
 * Generates publication-ready 2-column XeLaTeX glossary with READABLE HEADWORDS & ROOTS ONLY
 * (zero internal w#### / r#### / s#### / m#### IDs printed).
 */
export function generateLatexSource(
  words: WordEntry[],
  roots: RootEntry[],
  entryMeta: EntryAcademicMeta[] = [],
): string {
  const readable = buildReadableMap(words, roots);
  const metaById = new Map(entryMeta.map((m) => [m.entryId, m]));

  const lines: string[] = [
    '% Naghada Jewish Neo-Aramaic (Lishán Didán) Glossary — Exported from Naghada Studio',
    '% Compile with XeLaTeX (Charis SIL + Ezra SIL / Frank Ruhl Libre)',
    '% Reader edition: human-readable headwords and roots only (internal IDs omitted)',
    '\\documentclass[10pt,twocolumn]{article}',
    '\\usepackage{fontspec}',
    '\\usepackage{polyglossia}',
    '\\setdefaultlanguage{english}',
    '\\setotherlanguage{hebrew}',
    '\\setmainfont{Charis SIL}',
    '\\newfontfamily\\hebrewfont[Script=Hebrew]{Ezra SIL}',
    '\\usepackage[margin=1.6cm]{geometry}',
    '\\setlength{\\parindent}{0pt}',
    '\\setlength{\\parskip}{3pt}',
    '\\begin{document}',
    '\\section*{Naghada Lishán Didán — General Glossary}',
  ];

  for (const w of words) {
    const em = metaById.get(w.id);
    const ipa = em?.ipaOverride || computeNaghadaIpa(w.word, false);
    const resolvedRoot = resolveReadableRootRef(w.root, readable).trim();
    const meta = [w.pos, w.gender, w.number, resolvedRoot ? `root ${resolvedRoot}` : '', w.from]
      .filter(Boolean)
      .join(', ');
    const glosses = (w.meanings || [])
      .map((m, i) => {
        const prefix = (w.meanings || []).length > 1 ? `${i + 1}. ` : '';
        const en = escTex(m.meaning_en);
        const he = m.meaning_he ? ` \\texthebrew{${m.meaning_he}}` : '';
        return `${prefix}${en}${he}`;
      })
      .join('; ');
    const forms: string[] = [];
    if (w.forms) {
      for (const [k, v] of Object.entries(w.forms)) {
        if (!v) continue;
        const txt = Array.isArray(v) ? v.join(', ') : v;
        forms.push(`\\textit{${escTex(k)}:} ${escTex(txt)}`);
      }
    }
    const cfs = resolveReadableCfList(w.cf, readable);
    const cfStr = cfs.length ? ` \\textit{See also:} ${cfs.map((c) => `\\textbf{${escTex(c)}}`).join(', ')}.` : '';
    lines.push(
      `\\textbf{${escTex(w.word)}}${ipa ? ` {\\footnotesize ${escTex(ipa)}}` : ''}${meta ? ` (\\textit{${escTex(meta)}})` : ''}${forms.length ? ` [${forms.join('; ')}]` : ''} — ${glosses}.${cfStr}`,
    );
  }

  lines.push('', '\\clearpage', '\\section*{Naghada Lishán Didán — Verbal Roots}');
  for (const r of roots) {
    const cfs = resolveReadableCfList(r.cf, readable);
    const cfStr = cfs.length ? ` \\textit{cf.} ${cfs.map((c) => `\\textbf{${escTex(c)}}`).join(', ')}` : '';
    lines.push(`\\textbf{${escTex(r.root)}}${r.from ? ` (\\textit{${escTex(r.from)}})` : ''}${cfStr}`);
    for (const st of r.stems || []) {
      const bases = Object.entries(st.bases || {})
        .filter(([, v]) => Boolean(v))
        .map(([k, v]) => `${k}: ${escTex(v)}`)
        .join(', ');
      const meanings = (st.meanings || [])
        .map((m) => `${escTex(m.meaning_en)}${m.meaning_he ? ` \\texthebrew{${m.meaning_he}}` : ''}`)
        .join('; ');
      lines.push(`\\quad \\textbf{${escTex(st.stem)}}${bases ? ` (${bases})` : ''} — ${meanings}.`);
    }
  }

  lines.push('\\end{document}', '');
  return lines.join('\n');
}

// Generate archival MPI ELAN .eaf v3.0 XML (with BCP-47 tags, Attested-Forms tier, and Leipzig 4-Tier IGT tiers!)
export function generateElanEaf(
  rec: TranscriptRecording,
  attestations: Attestation[] = [],
  igtList: IgtGloss[] = [],
): string {
  const slots: Array<{ id: string; ms: number }> = [];
  const annLd: string[] = [];
  const annMorph: string[] = [];
  const annGloss: string[] = [];
  const annEn: string[] = [];
  const annHe: string[] = [];
  const annForms: string[] = [];
  let slotIdx = 1;
  let annIdx = 1;

  const igtBySeg = new Map(igtList.filter((g) => g.recordingId === rec.id).map((g) => [g.segmentId, g]));

  for (const seg of rec.segments || []) {
    const ts1 = `ts${slotIdx++}`;
    const ts2 = `ts${slotIdx++}`;
    slots.push({ id: ts1, ms: Math.max(0, Math.round((seg.start || 0) * 1000)) });
    slots.push({ id: ts2, ms: Math.max(0, Math.round((seg.end || seg.start + 1) * 1000)) });

    const aLd = `a${annIdx++}`;
    annLd.push(
      `    <ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${aLd}" TIME_SLOT_REF1="${ts1}" TIME_SLOT_REF2="${ts2}"><ANNOTATION_VALUE>${escXml(seg.ld)}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
    );

    const igt = igtBySeg.get(seg.id);
    if (igt && igt.tokens.length > 0) {
      const aM = `a${annIdx++}`;
      annMorph.push(
        `    <ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${aM}" ANNOTATION_REF="${aLd}"><ANNOTATION_VALUE>${escXml(igt.tokens.map((t) => t.morphemes || t.surface).join(' '))}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`,
      );
      const aG = `a${annIdx++}`;
      annGloss.push(
        `    <ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${aG}" ANNOTATION_REF="${aLd}"><ANNOTATION_VALUE>${escXml(igt.tokens.map((t) => t.gloss).join(' '))}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`,
      );
    }

    const freeEn = igt?.freeEn || seg.en;
    if (freeEn) {
      const aEn = `a${annIdx++}`;
      annEn.push(
        `    <ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${aEn}" ANNOTATION_REF="${aLd}"><ANNOTATION_VALUE>${escXml(freeEn)}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`,
      );
    }
    const freeHe = igt?.freeHe || seg.he;
    if (freeHe) {
      const aHe = `a${annIdx++}`;
      annHe.push(
        `    <ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${aHe}" ANNOTATION_REF="${aLd}"><ANNOTATION_VALUE>${escXml(freeHe)}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`,
      );
    }
  }

  const recAtts = attestations.filter((a) => a.recordingId === rec.id);
  for (const att of recAtts) {
    const ts1 = `ts${slotIdx++}`;
    const ts2 = `ts${slotIdx++}`;
    slots.push({ id: ts1, ms: Math.max(0, Math.round((att.startSec || 0) * 1000)) });
    slots.push({ id: ts2, ms: Math.max(0, Math.round((att.endSec || att.startSec + 0.5) * 1000)) });
    const aForm = `a${annIdx++}`;
    const label = `${att.target.entryId}${att.target.formKey ? `.${att.target.formKey}` : att.target.baseKey ? `.${att.target.baseKey}` : ''}:${att.target.surface}`;
    annForms.push(
      `    <ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${aForm}" TIME_SLOT_REF1="${ts1}" TIME_SLOT_REF2="${ts2}"><ANNOTATION_VALUE>${escXml(label)}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
    );
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="Naghada Lishan Didan Studio" DATE="${new Date().toISOString()}" FORMAT="3.0" VERSION="3.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="http://www.mpi.nl/tools/elan/EAFv3.0.xsd">
  <HEADER MEDIA_FILE="" TIME_UNITS="milliseconds">
    <MEDIA_DESCRIPTOR MEDIA_URL="${escXml(rec.local_filename || rec.id)}" MIME_TYPE="audio/mpeg" />
    <PROPERTY NAME="dialect">Naghada Jewish Neo-Aramaic (Lishán Didán, Naqadeh / Solduz)</PROPERTY>
    <PROPERTY NAME="iso639_3">trg</PROPERTY>
    <PROPERTY NAME="glottocode">lish1246</PROPERTY>
    <PROPERTY NAME="speaker">${escXml(rec.speaker || 'Unknown')}</PROPERTY>
  </HEADER>
  <TIME_ORDER>
${slots.map((s) => `    <TIME_SLOT TIME_SLOT_ID="${s.id}" TIME_VALUE="${s.ms}" />`).join('\n')}
  </TIME_ORDER>
  <TIER DEFAULT_LOCALE="en" LANG_REF="trg-Latn-x-naghada" LINGUISTIC_TYPE_REF="default-lt" PARTICIPANT="${escXml(rec.speaker || 'Speaker')}" TIER_ID="LishanDidan-Naghada">
${annLd.join('\n')}
  </TIER>
  <TIER DEFAULT_LOCALE="en" LANG_REF="trg-Latn-x-naghada" LINGUISTIC_TYPE_REF="translation-lt" PARENT_REF="LishanDidan-Naghada" TIER_ID="Morphemes-IGT">
${annMorph.join('\n')}
  </TIER>
  <TIER DEFAULT_LOCALE="en" LANG_REF="en" LINGUISTIC_TYPE_REF="translation-lt" PARENT_REF="LishanDidan-Naghada" TIER_ID="Leipzig-Gloss">
${annGloss.join('\n')}
  </TIER>
  <TIER DEFAULT_LOCALE="en" LANG_REF="en" LINGUISTIC_TYPE_REF="translation-lt" PARENT_REF="LishanDidan-Naghada" TIER_ID="English">
${annEn.join('\n')}
  </TIER>
  <TIER DEFAULT_LOCALE="he" LANG_REF="he" LINGUISTIC_TYPE_REF="translation-lt" PARENT_REF="LishanDidan-Naghada" TIER_ID="Hebrew">
${annHe.join('\n')}
  </TIER>
  <TIER DEFAULT_LOCALE="en" LANG_REF="trg-Latn-x-naghada" LINGUISTIC_TYPE_REF="attestation-lt" PARTICIPANT="${escXml(rec.speaker || 'Speaker')}" TIER_ID="Attested-Forms">
${annForms.join('\n')}
  </TIER>
  <LINGUISTIC_TYPE GRAPHIC_REFERENCES="false" LINGUISTIC_TYPE_ID="default-lt" TIME_ALIGNABLE="true" />
  <LINGUISTIC_TYPE CONSTRAINTS="Symbolic_Association" GRAPHIC_REFERENCES="false" LINGUISTIC_TYPE_ID="translation-lt" TIME_ALIGNABLE="false" />
  <LINGUISTIC_TYPE GRAPHIC_REFERENCES="false" LINGUISTIC_TYPE_ID="attestation-lt" TIME_ALIGNABLE="true" />
  <LANGUAGE LANG_DEF="http://cdb.iso.org/lg/CDB-00130975-001" LANG_ID="en" LANG_LABEL="English (en)" />
  <LANGUAGE LANG_DEF="http://cdb.iso.org/lg/CDB-00138502-001" LANG_ID="he" LANG_LABEL="Hebrew (he)" />
  <LANGUAGE LANG_DEF="https://glottolog.org/resource/languoid/id/lish1246" LANG_ID="trg-Latn-x-naghada" LANG_LABEL="Naghada Jewish Neo-Aramaic / Lishán Didán (trg)" />
</ANNOTATION_DOCUMENT>
`;
}

// Generate SIL FieldWorks LIFT 0.13 XML (Lexicon Interchange FormaT)
export function generateLiftXml(
  words: WordEntry[],
  roots: RootEntry[],
  entryMeta: EntryAcademicMeta[] = [],
): string {
  const metaById = new Map(entryMeta.map((m) => [m.entryId, m]));
  const now = new Date().toISOString();
  const entriesXml: string[] = [];

  for (const w of words) {
    const em = metaById.get(w.id);
    const ipa = em?.ipaOverride || computeNaghadaIpa(w.word, false);
    const sensesXml = (w.meanings || [])
      .map((m) => {
        const gram = m.pos || w.pos || '';
        return `    <sense id="${escXml(m.id || `${w.id}_s1`)}">
      ${gram ? `<grammatical-info value="${escXml(gram)}" />` : ''}
      ${m.meaning_en ? `<gloss lang="en"><text>${escXml(m.meaning_en)}</text></gloss>` : ''}
      ${m.meaning_he ? `<gloss lang="he"><text>${escXml(m.meaning_he)}</text></gloss>` : ''}
    </sense>`;
      })
      .join('\n');

    const variantsXml: string[] = [];
    if (w.forms) {
      for (const [k, v] of Object.entries(w.forms)) {
        if (!v) continue;
        const vals = Array.isArray(v) ? v : [v];
        for (const val of vals) {
          if (!val) continue;
          variantsXml.push(
            `    <variant><form lang="trg-Latn-x-naghada"><text>${escXml(val)}</text></form><trait name="morph-type" value="${escXml(k)}" /></variant>`,
          );
        }
      }
    }

    const traits: string[] = [];
    if (w.gender) traits.push(`    <trait name="gender" value="${escXml(w.gender)}" />`);
    if (w.number) traits.push(`    <trait name="number" value="${escXml(w.number)}" />`);
    if (em?.etymologyStratum) traits.push(`    <trait name="etymology-stratum" value="${escXml(em.etymologyStratum)}" />`);
    for (const tag of em?.dialectTags || []) {
      traits.push(`    <trait name="naghada-feature" value="${escXml(tag)}" />`);
    }
    for (const dom of em?.semanticDomains || []) {
      traits.push(`    <trait name="semantic-domain-ddp4" value="${escXml(dom)}" />`);
    }

    entriesXml.push(`  <entry id="${escXml(w.id)}" dateModified="${now}">
    <lexical-unit>
      <form lang="trg-Latn-x-naghada"><text>${escXml(w.word)}</text></form>
    </lexical-unit>
    ${ipa ? `<pronunciation><form lang="trg-fonipa-x-naghada"><text>${escXml(ipa)}</text></form></pronunciation>` : ''}
    ${w.from ? `<etymology type="borrowing" source="${escXml(w.from)}"><form lang="en"><text>${escXml(w.from)}</text></form></etymology>` : ''}
${traits.join('\n')}
${variantsXml.join('\n')}
${sensesXml}
  </entry>`);
  }

  for (const r of roots) {
    const em = metaById.get(r.id);
    const ipa = em?.ipaOverride || computeNaghadaIpa(r.root, true);
    const sensesXml = (r.stems || [])
      .flatMap((st) =>
        (st.meanings || []).map(
          (m) => `    <sense id="${escXml(m.id || `${r.id}_${st.id}`)}">
      <grammatical-info value="verb" />
      <trait name="stem" value="${escXml(st.stem)}" />
      ${m.transitivity ? `<trait name="transitivity" value="${escXml(m.transitivity)}" />` : ''}
      ${m.telicity ? `<trait name="telicity" value="${escXml(m.telicity)}" />` : ''}
      ${m.meaning_en ? `<gloss lang="en"><text>${escXml(m.meaning_en)}</text></gloss>` : ''}
      ${m.meaning_he ? `<gloss lang="he"><text>${escXml(m.meaning_he)}</text></gloss>` : ''}
    </sense>`,
        ),
      )
      .join('\n');

    entriesXml.push(`  <entry id="${escXml(r.id)}" dateModified="${now}">
    <lexical-unit>
      <form lang="trg-Latn-x-naghada"><text>${escXml(r.root)}</text></form>
    </lexical-unit>
    ${ipa ? `<pronunciation><form lang="trg-fonipa-x-naghada"><text>${escXml(ipa)}</text></form></pronunciation>` : ''}
    <trait name="morph-type" value="root" />
${sensesXml}
  </entry>`);
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<lift version="0.13" producer="Naghada Lishan Didan Studio">
  <header>
    <fields>
      <field tag="naghada-feature"><form lang="en"><text>Naghada Dialect Feature</text></form></field>
      <field tag="etymology-stratum"><form lang="en"><text>Etymological Stratum</text></form></field>
    </fields>
  </header>
${entriesXml.join('\n')}
</lift>
`;
}

// Generate BibTeX academic citation (.bib)
export function generateBibTex(wordsCount: number, rootsCount: number, repo: string): string {
  const year = new Date().getFullYear();
  const date = new Date().toISOString().slice(0, 10);
  return `@misc{naghada_lishan_didan_${year},
  title        = {Naghada Jewish Neo-Aramaic (Lish{\\'a}n Did{\\'a}n) Lexical and Audio Documentation Archive},
  author       = {{Naghada Lish{\\'a}n Did{\\'a}n Documentation Project}},
  year         = {${year}},
  howpublished = {Private CLDF / LIFT / ELAN archival dataset (${wordsCount} lexical entries, ${rootsCount} verbal roots)},
  note         = {Dialect: Naghada (Naqadeh / Solduz), ISO 639-3: trg, Glottolog: lish1246, BCP 47: trg-Latn-x-naghada. Exported ${date}. Vault: ${repo}}
}
`;
}

// Generate CITATION.cff (Citation File Format 1.2.0 — GitHub / Zenodo / JOSS academic standard)
export function generateCitationCff(wordsCount: number, rootsCount: number, repo: string): string {
  const date = new Date().toISOString().slice(0, 10);
  return `cff-version: 1.2.0
message: "If you use this Naghada Jewish Neo-Aramaic (Lishán Didán) dataset, please cite it as below."
title: "Naghada Jewish Neo-Aramaic (Lishán Didán) Lexical & Audio Corpus"
type: dataset
date-released: "${date}"
abstract: >-
  Endangered-language lexicographical database, Leipzig interlinear glossed texts,
  and form-exact spoken audio attestations for the Naghada (Naqadeh / Solduz) dialect
  of Jewish Neo-Aramaic (Lishán Didán, ISO 639-3: trg, Glottolog: lish1246).
  Contains ${wordsCount} lexical entries and ${rootsCount} verbal roots.
keywords:
  - "Lishan Didan"
  - "Jewish Neo-Aramaic"
  - "Naghada"
  - "Naqadeh"
  - "Solduz"
  - "NENA"
  - "CLDF"
  - "endangered languages"
identifiers:
  - type: other
    value: "iso639-3:trg"
    description: "ISO 639-3 code for Lishán Didán"
  - type: other
    value: "glottolog:lish1246"
    description: "Glottolog languoid identifier"
repository-code: "https://github.com/${repo}"
`;
}

// Generate W3C CSVW / CLDF v1.0 Dictionary tables (+ examples.csv for Leipzig IGT & contributors.csv for Speakers!)
export function generateCldfPackageFiles(
  words: WordEntry[],
  roots: RootEntry[],
  attestations: Attestation[],
  speakers: SpeakerProfile[] = [],
  igtList: IgtGloss[] = [],
  entryMeta: EntryAcademicMeta[] = [],
  excludeFamilyPrivate = false,
): Array<{ path: string; content: string }> {
  const filteredAtts = filterByPrivacyTier(attestations, speakers, excludeFamilyPrivate);
  const metaById = new Map(entryMeta.map((m) => [m.entryId, m]));

  const attCountByKey = new Map<string, number>();
  for (const a of filteredAtts) {
    const k = `${a.target.entryId}|${a.target.kind}|${a.target.formKey || a.target.baseKey || ''}|${a.target.surface}`;
    attCountByKey.set(k, (attCountByKey.get(k) || 0) + 1);
  }

  const languagesCsv = toCsv(
    ['ID', 'Name', 'Macroarea', 'Latitude', 'Longitude', 'Glottocode', 'ISO639P3code', 'Dialect'],
    [['naghada', 'Lishán Didán (Naghada)', 'Eurasia', 36.9553, 45.388, 'lish1246', 'trg', 'Naghada (Naqadeh / Solduz)']],
  );

  const entryRows: Array<Array<string | number | undefined>> = [];
  const senseRows: Array<Array<string | number | undefined>> = [];
  const formRows: Array<Array<string | number | undefined>> = [];

  for (const w of words) {
    const em = metaById.get(w.id);
    const ipa = em?.ipaOverride || computeNaghadaIpa(w.word, false);
    entryRows.push([
      w.id,
      'naghada',
      'word',
      w.word,
      ipa,
      w.pos || '',
      w.root || '',
      w.from || em?.etymologyStratum || '',
      w.gender || '',
      w.number || '',
      (em?.dialectTags || []).join(';'),
    ]);
    const headKey = `${w.id}|word_head||${w.word}`;
    formRows.push([`${w.id}_head`, w.id, 'naghada', w.word, ipa, 'word_head', 'headword', attCountByKey.get(headKey) || 0]);

    if (w.forms) {
      let fi = 0;
      for (const [formKey, val] of Object.entries(w.forms)) {
        if (!val) continue;
        const vals = Array.isArray(val) ? val : [val];
        for (const v of vals) {
          if (!v) continue;
          const fk = `${w.id}|word_form|${formKey}|${v}`;
          formRows.push([
            `${w.id}_f${++fi}`,
            w.id,
            'naghada',
            v,
            computeNaghadaIpa(v, false),
            'word_form',
            formKey,
            attCountByKey.get(fk) || 0,
          ]);
        }
      }
    }

    for (const m of w.meanings || []) {
      senseRows.push([m.id, w.id, '', m.meaning_en || '', m.meaning_he || '', '', '']);
    }
  }

  for (const r of roots) {
    const em = metaById.get(r.id);
    const ipa = em?.ipaOverride || computeNaghadaIpa(r.root, true);
    entryRows.push([
      r.id,
      'naghada',
      'root',
      r.root,
      ipa,
      'verb',
      r.root,
      r.from || em?.etymologyStratum || '',
      '',
      '',
      (em?.dialectTags || []).join(';'),
    ]);
    for (const st of r.stems || []) {
      if (st.bases) {
        for (const [baseKey, val] of Object.entries(st.bases)) {
          if (!val) continue;
          const bk = `${r.id}|root_base|${baseKey}|${val}`;
          formRows.push([
            `${r.id}_${st.id}_${baseKey}`,
            r.id,
            'naghada',
            val,
            computeNaghadaIpa(val, false),
            'root_base',
            `${st.stem}:${baseKey}`,
            attCountByKey.get(bk) || 0,
          ]);
        }
      }
      for (const m of st.meanings || []) {
        senseRows.push([m.id, r.id, st.stem, m.meaning_en || '', m.meaning_he || '', m.transitivity || '', m.telicity || '']);
      }
    }
  }

  const mediaRows = filteredAtts.map((a) => [
    a.id,
    a.target.entryId,
    a.target.kind,
    a.target.formKey || a.target.baseKey || 'headword',
    a.target.surface,
    a.recordingId,
    a.segmentId || '',
    a.startSec,
    a.endSec,
    a.speaker,
    a.contextLd || '',
    a.contextHe || '',
    a.contextEn || '',
    a.createdAt,
  ]);

  const exampleRows = igtList.map((g) => [
    g.id,
    'naghada',
    g.recordingId,
    g.segmentId,
    g.tokens.map((t) => t.surface).join(' '),
    g.tokens.map((t) => t.morphemes || t.surface).join('\t'),
    g.tokens.map((t) => t.gloss).join('\t'),
    g.freeEn,
    g.freeHe,
    g.verified ? 'true' : 'false',
  ]);

  const visibleSpeakers = excludeFamilyPrivate
    ? speakers.filter((s) => s.accessTier !== 'family_private')
    : speakers;
  const contributorRows = visibleSpeakers.map((s) => [
    s.id,
    s.accessTier === 'family_private' && excludeFamilyPrivate ? s.initials : s.name,
    s.initials,
    s.role,
    s.birthYear || '',
    s.originPlace,
    s.consentStatus,
    s.accessTier,
    s.dialectNotes || '',
  ]);

  const entriesCsv = toCsv(
    ['ID', 'Language_ID', 'Entry_Type', 'Headword', 'IPA', 'Part_Of_Speech', 'Root', 'Etymology', 'Gender', 'Number', 'Dialect_Tags'],
    entryRows,
  );
  const sensesCsv = toCsv(['ID', 'Entry_ID', 'Stem', 'Description', 'Hebrew_Gloss', 'Transitivity', 'Telicity'], senseRows);
  const formsCsv = toCsv(
    ['ID', 'Entry_ID', 'Language_ID', 'Form', 'IPA', 'Slot_Kind', 'Morphological_Slot', 'Attestation_Count'],
    formRows,
  );
  const attestationsCsv = toCsv(
    [
      'ID',
      'Entry_ID',
      'Slot_Kind',
      'Morphological_Slot',
      'Surface',
      'Recording_ID',
      'Segment_ID',
      'Start_Sec',
      'End_Sec',
      'Speaker',
      'Context_LD',
      'Context_HE',
      'Context_EN',
      'Created_At',
    ],
    mediaRows,
  );
  const examplesCsv = toCsv(
    [
      'ID',
      'Language_ID',
      'Recording_ID',
      'Segment_ID',
      'Primary_Text',
      'Analyzed_Word',
      'Gloss',
      'Translated_Text',
      'Hebrew_Translation',
      'Verified',
    ],
    exampleRows,
  );
  const contributorsCsv = toCsv(
    ['ID', 'Name', 'Initials', 'Role', 'Birth_Year', 'Origin_Place', 'Consent_Status', 'Access_Tier', 'Dialect_Notes'],
    contributorRows,
  );

  const cldfMetadata = {
    '@context': ['http://www.w3.org/ns/csvw', { '@language': 'en' }],
    'dc:conformsTo': 'http://cldf.clld.org/v1.0/terms.rdf#Dictionary',
    'dc:title': 'Naghada Jewish Neo-Aramaic (Lishán Didán) Lexical & Audio Corpus',
    'dc:description':
      'Endangered-language lexicographical database, Leipzig IGT examples, speaker provenance, and form-exact audio attestation archive for the Naghada (Naqadeh / Solduz) dialect of Jewish Neo-Aramaic (Lishán Didán, ISO 639-3: trg, Glottolog: lish1246).',
    'dc:language': 'trg-Latn-x-naghada',
    'dc:modified': new Date().toISOString(),
    tables: [
      {
        url: 'languages.csv',
        'dc:conformsTo': 'http://cldf.clld.org/v1.0/terms.rdf#LanguageTable',
        tableSchema: {
          columns: [
            { name: 'ID', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#id' },
            { name: 'Name', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#name' },
            { name: 'Macroarea', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#macroarea' },
            { name: 'Latitude', datatype: 'decimal', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#latitude' },
            { name: 'Longitude', datatype: 'decimal', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#longitude' },
            { name: 'Glottocode', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#glottocode' },
            { name: 'ISO639P3code', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#iso639P3code' },
            { name: 'Dialect' },
          ],
          primaryKey: ['ID'],
        },
      },
      {
        url: 'entries.csv',
        'dc:conformsTo': 'http://cldf.clld.org/v1.0/terms.rdf#EntryTable',
        tableSchema: {
          columns: [
            { name: 'ID', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#id' },
            { name: 'Language_ID', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#languageReference' },
            { name: 'Entry_Type' },
            { name: 'Headword', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#headword' },
            { name: 'IPA' },
            { name: 'Part_Of_Speech', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#partOfSpeech' },
            { name: 'Root' },
            { name: 'Etymology' },
            { name: 'Gender' },
            { name: 'Number' },
            { name: 'Dialect_Tags' },
          ],
          primaryKey: ['ID'],
        },
      },
      {
        url: 'senses.csv',
        'dc:conformsTo': 'http://cldf.clld.org/v1.0/terms.rdf#SenseTable',
        tableSchema: {
          columns: [
            { name: 'ID', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#id' },
            { name: 'Entry_ID', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#entryReference' },
            { name: 'Stem' },
            { name: 'Description', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#description' },
            { name: 'Hebrew_Gloss' },
            { name: 'Transitivity' },
            { name: 'Telicity' },
          ],
          primaryKey: ['ID'],
        },
      },
      {
        url: 'forms.csv',
        tableSchema: {
          columns: [
            { name: 'ID', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#id' },
            { name: 'Entry_ID', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#entryReference' },
            { name: 'Language_ID', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#languageReference' },
            { name: 'Form', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#form' },
            { name: 'IPA' },
            { name: 'Slot_Kind' },
            { name: 'Morphological_Slot' },
            { name: 'Attestation_Count', datatype: 'integer' },
          ],
          primaryKey: ['ID'],
        },
      },
      {
        url: 'examples.csv',
        'dc:conformsTo': 'http://cldf.clld.org/v1.0/terms.rdf#ExampleTable',
        tableSchema: {
          columns: [
            { name: 'ID', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#id' },
            { name: 'Language_ID', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#languageReference' },
            { name: 'Recording_ID' },
            { name: 'Segment_ID' },
            { name: 'Primary_Text', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#primaryText' },
            { name: 'Analyzed_Word', separator: '\t', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#analyzedWord' },
            { name: 'Gloss', separator: '\t', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#gloss' },
            { name: 'Translated_Text', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#translatedText' },
            { name: 'Hebrew_Translation' },
            { name: 'Verified', datatype: 'boolean' },
          ],
          primaryKey: ['ID'],
        },
      },
      {
        url: 'contributors.csv',
        tableSchema: {
          columns: [
            { name: 'ID', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#id' },
            { name: 'Name' },
            { name: 'Initials' },
            { name: 'Role' },
            { name: 'Birth_Year' },
            { name: 'Origin_Place' },
            { name: 'Consent_Status' },
            { name: 'Access_Tier' },
            { name: 'Dialect_Notes' },
          ],
          primaryKey: ['ID'],
        },
      },
      {
        url: 'attestations.csv',
        tableSchema: {
          columns: [
            { name: 'ID', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#id' },
            { name: 'Entry_ID', propertyUrl: 'http://cldf.clld.org/v1.0/terms.rdf#entryReference' },
            { name: 'Slot_Kind' },
            { name: 'Morphological_Slot' },
            { name: 'Surface' },
            { name: 'Recording_ID' },
            { name: 'Segment_ID' },
            { name: 'Start_Sec', datatype: 'decimal' },
            { name: 'End_Sec', datatype: 'decimal' },
            { name: 'Speaker' },
            { name: 'Context_LD' },
            { name: 'Context_HE' },
            { name: 'Context_EN' },
            { name: 'Created_At' },
          ],
          primaryKey: ['ID'],
        },
      },
    ],
  };

  return [
    { path: 'cldf/cldf-metadata.json', content: JSON.stringify(cldfMetadata, null, 2) + '\n' },
    { path: 'cldf/languages.csv', content: languagesCsv },
    { path: 'cldf/entries.csv', content: entriesCsv },
    { path: 'cldf/senses.csv', content: sensesCsv },
    { path: 'cldf/forms.csv', content: formsCsv },
    { path: 'cldf/examples.csv', content: examplesCsv },
    { path: 'cldf/contributors.csv', content: contributorsCsv },
    { path: 'cldf/attestations.csv', content: attestationsCsv },
  ];
}

export function generateRepoReadme(
  wordsCount: number,
  rootsCount: number,
  attestationsCount: number,
  igtCount = 0,
): string {
  return `# Naghada Jewish Neo-Aramaic (Lishán Didán) — Private Lexical & Audio Archive

Private archival lexicographical repository for the critically endangered **Naghada (Naqadeh / Solduz)** dialect of **Lishán Didán** (Jewish Azerbaijani Neo-Aramaic).

## Language & Archival Metadata
- **Language**: Lishán Didán (Jewish Neo-Aramaic)
- **Dialect**: Naghada (Naqadeh / Solduz, West Azerbaijan) — distinct from Urmia & Mahabad dialects
- **ISO 639-3**: \`trg\`
- **Glottolog**: [\`lish1246\`](https://glottolog.org/resource/languoid/id/lish1246)
- **BCP 47 Tag**: \`trg-Latn-x-naghada\`
- **Encoding & Normalization**: UTF-8, Unicode **NFC**
- **Current Corpus**: ${wordsCount} lexical entries (\`w####\`), ${rootsCount} verbal roots (\`r####\`), ${attestationsCount} form-exact audio attestations, ${igtCount} Leipzig IGT glosses

## Repository Structure (FAIR / CARE / CLDF / DoBeS Aligned)
- \`glossary/words.yaml\` — Canonical Naghada lexical entries (sorted by Naghada alphabet \`∅, +∅, a, +a … ž, +ž\`, double-quoted YAML values, stable IDs)
- \`glossary/roots.yaml\` — Canonical Naghada verbal roots, stems (\`I\`, \`II\`, \`III\`, \`Q-I\`), bases, transitivity & telicity
- \`cldf/\` — **CLDF v1.0 Dictionary** (W3C CSVW) tables (\`cldf-metadata.json\`, \`languages.csv\`, \`entries.csv\`, \`senses.csv\`, \`forms.csv\`, \`examples.csv\`, \`contributors.csv\`, \`attestations.csv\`)
- \`CITATION.cff\` — Machine-readable academic citation metadata
- \`studio/\` — Curated archival annotations (\`attestations.json\`, \`speakers.json\`, \`igt.json\`, \`academic_meta.json\`, \`transcripts.json\`). Ephemeral local workbench data (unstaged WhatsApp chats, pending staging drafts, detector dismiss flags) is **never** archived or committed.
`;
}

// Generate open CLDF / JSON-LD Preservation Bundle (tool-independent "Forever Bundle")
export function generatePreservationBundle(
  words: WordEntry[],
  roots: RootEntry[],
  transcripts: TranscriptRecording[],
  attestations: Attestation[],
  speakers: SpeakerProfile[] = [],
  igt: IgtGloss[] = [],
  entryMeta: EntryAcademicMeta[] = [],
  excludeFamilyPrivate = false,
): Record<string, unknown> {
  const privateSpeakerNames = new Set(
    speakers.filter((s) => s.accessTier === 'family_private').map((s) => s.name.trim().toLowerCase()),
  );
  const filteredAtts = filterByPrivacyTier(attestations, speakers, excludeFamilyPrivate);
  const filteredSpeakers = excludeFamilyPrivate
    ? speakers.filter((s) => s.accessTier !== 'family_private')
    : speakers;
  const filteredTranscripts = excludeFamilyPrivate
    ? transcripts.filter((tr) => {
        const sp = (tr.speaker || '').trim().toLowerCase();
        if (sp && privateSpeakerNames.has(sp)) return false;
        // Also exclude raw WhatsApp chat logs from public/academic preservation bundles
        if ((tr.source || '').toLowerCase() === 'whatsapp') return false;
        return true;
      })
    : transcripts;
  const allowedRecIds = new Set(filteredTranscripts.map((t) => t.id));
  const filteredIgt = excludeFamilyPrivate
    ? igt.filter((g) => allowedRecIds.has(g.recordingId))
    : igt;

  return {
    '@context': 'https://cldf.clld.org/v1.0/terms.rdf',
    schema: 'naghada-lishan-didan-archive/1.1',
    conformsTo: [
      'CLDF v1.0 Dictionary',
      'SIL FieldWorks LIFT 0.13',
      'MPI ELAN EAF v3.0',
      'Leipzig Glossing Rules',
      'ELDP / CARE Principles',
      'Unicode NFC',
      'ISO 639-3:trg',
      'Glottolog:lish1246',
    ],
    exportedAt: new Date().toISOString(),
    privacyFiltered: excludeFamilyPrivate,
    language: {
      name: 'Naghada Jewish Neo-Aramaic (Lishán Didán)',
      iso639_3: 'trg',
      glottocode: 'lish1246',
      bcp47: 'trg-Latn-x-naghada',
      dialect: 'Naghada (Naqadeh / Solduz)',
      coordinates: { latitude: 36.9553, longitude: 45.388 },
    },
    counts: {
      words: words.length,
      roots: roots.length,
      transcripts: filteredTranscripts.length,
      formExactAttestations: filteredAtts.length,
      speakers: filteredSpeakers.length,
      igtGlosses: filteredIgt.length,
    },
    words,
    roots,
    entryMeta,
    speakers: filteredSpeakers,
    igt: filteredIgt,
    attestations: filteredAtts,
    transcripts: filteredTranscripts,
  };
}
