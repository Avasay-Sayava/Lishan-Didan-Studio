import { memo, useMemo } from 'react';
import type { CfItem, EntryAcademicMeta, RootEntry, WordEntry } from '../../shared/types';
import { computeNaghadaIpa } from '../../shared/naghadaIpa';
import { buildEntityIndex, type EntityIndex } from '../lib/entityResolver';

interface PrintDictionaryProps {
  words: WordEntry[];
  roots: RootEntry[];
  entryMeta?: EntryAcademicMeta[];
  resolver?: EntityIndex;
}

function letterBucket(raw: string): string {
  const s = (raw || '').normalize('NFC').trim().replace(/^[+*\-–—\s]+/, '');
  if (!s) return '#';
  const ch = Array.from(s)[0] || '#';
  if (ch === '∅' || ch === 'ʔ' || ch === 'ʾ') return '∅';
  const lower = ch.toLowerCase();
  if (lower === 'ā' || lower === 'á' || lower === 'à') return 'A';
  if (lower === 'ē' || lower === 'é' || lower === 'è') return 'E';
  if (lower === 'ī' || lower === 'í' || lower === 'ì') return 'I';
  if (lower === 'ō' || lower === 'ó' || lower === 'ò') return 'O';
  if (lower === 'ū' || lower === 'ú' || lower === 'ù') return 'U';
  if (lower === 'ə' || lower === 'ə́' || lower === 'ə̀') return 'Ə';
  if (lower === 'č') return 'Č';
  if (lower === 'ġ' || lower === 'γ') return 'Ġ';
  if (lower === 'š') return 'Š';
  if (lower === 'ṣ') return 'Ṣ';
  if (lower === 'ṭ') return 'Ṭ';
  if (lower === 'ž') return 'Ž';
  return lower.toUpperCase();
}

export const PrintDictionary = memo(function PrintDictionary({
  words,
  roots,
  entryMeta = [],
  resolver: passedResolver,
}: PrintDictionaryProps) {
  const resolver = useMemo(() => passedResolver ?? buildEntityIndex(words, roots), [passedResolver, words, roots]);
  const metaById = useMemo(() => new Map(entryMeta.map((m) => [m.entryId, m])), [entryMeta]);

  const formatReadableCf = (cfs?: CfItem[]): string => {
    if (!cfs?.length) return '';
    const labels: string[] = [];
    for (const c of cfs) {
      const id = typeof c === 'string' ? c : c.id;
      const rel = typeof c === 'object' ? c.relation : undefined;
      const ref = resolver.resolve(id);
      if (ref.broken) continue;
      labels.push(rel ? `${rel}: ${ref.label}` : ref.label);
    }
    return labels.join(', ');
  };

  const formatReadableRoot = (rootField?: string): string => {
    if (!rootField) return '';
    return rootField
      .replace(/\b([wrsm]\d{4})\b/g, (id) => {
        const ref = resolver.resolve(id);
        return ref.broken ? '' : ref.label;
      })
      .replace(/\s+/g, ' ')
      .trim();
  };

  const wordGroups = useMemo(() => {
    const byLetter = new Map<string, WordEntry[]>();
    for (const w of words) {
      const letter = letterBucket(w.word);
      const bucket = byLetter.get(letter);
      if (bucket) bucket.push(w);
      else byLetter.set(letter, [w]);
    }
    return Array.from(byLetter.entries()).map(([letter, items]) => ({ letter, items }));
  }, [words]);

  const rootGroups = useMemo(() => {
    const byLetter = new Map<string, RootEntry[]>();
    for (const r of roots) {
      const letter = letterBucket(r.root);
      const bucket = byLetter.get(letter);
      if (bucket) bucket.push(r);
      else byLetter.set(letter, [r]);
    }
    return Array.from(byLetter.entries()).map(([letter, items]) => ({ letter, items }));
  }, [roots]);

  const englishIndex = useMemo(() => {
    const map = new Map<string, string[]>();
    const add = (gloss: string | undefined, ld: string) => {
      if (!gloss) return;
      for (const p of gloss.split(/[;,/]+/)) {
        const clean = p.replace(/\([^)]*\)/g, '').trim().toLowerCase();
        if (clean.length < 2) continue;
        const arr = map.get(clean) || [];
        if (!arr.includes(ld)) arr.push(ld);
        map.set(clean, arr);
      }
    };
    for (const w of words) {
      for (const m of w.meanings || []) add(m.meaning_en, w.word);
    }
    for (const r of roots) {
      for (const st of r.stems || []) {
        for (const m of st.meanings || []) add(m.meaning_en, `${r.root} (${st.stem})`);
      }
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], 'en'));
  }, [words, roots]);

  return (
    <div className="hidden print-only font-lang p-4 text-[9.5pt] leading-snug text-black bg-white">
      <header className="border-b-2 border-black pb-2 mb-4 flex items-baseline justify-between">
        <div>
          <h1 className="text-xl font-bold">Naghada Lishán Didán Dictionary</h1>
          <p className="text-xs text-neutral-600">
            Jewish Neo-Aramaic (Naqadeh / Solduz · ISO 639-3: trg · Glottolog: lish1246) · {words.length} Words ·{' '}
            {roots.length} Roots
          </p>
        </div>
        <span className="font-mono text-xs">{new Date().toISOString().slice(0, 10)}</span>
      </header>

      <h2 className="text-sm font-bold uppercase tracking-wide border-b border-neutral-400 pb-1 mb-2">
        Part I · General Glossary
      </h2>
      <div className="print-columns mb-6">
        {wordGroups.map((grp) => (
          <div key={grp.letter}>
            <div className="font-bold text-sm border-b border-neutral-800 mt-3 mb-1.5 break-after-avoid">
              {grp.letter}
            </div>
            {grp.items.map((w) => {
              const em = metaById.get(w.id);
              const ipa = em?.ipaOverride || computeNaghadaIpa(w.word, false);
              const readableRoot = formatReadableRoot(w.root);
              const readableCf = formatReadableCf(w.cf);
              return (
                <div key={w.id} className="print-entry mb-1.5">
                  <span className="font-bold">{w.word}</span>
                  {ipa && <span className="text-[8.5pt] text-neutral-600"> /{ipa}/</span>}
                  {(w.pos || w.gender || w.from) && (
                    <span className="italic text-[8.5pt] text-neutral-700">
                      {' '}
                      ({[w.pos, w.gender, w.number, w.from].filter(Boolean).join(', ')})
                    </span>
                  )}
                  {readableRoot && <span className="text-[8.5pt] text-neutral-700"> [√ {readableRoot}]</span>}
                  {w.forms && (
                    <span className="text-[8.5pt] text-neutral-700">
                      {' '}
                      [
                      {Object.entries(w.forms)
                        .filter(([, v]) => Boolean(v))
                        .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${Array.isArray(v) ? v.join(', ') : v}`)
                        .join('; ')}
                      ]
                    </span>
                  )}
                  {' — '}
                  {(w.meanings || []).map((m, idx) => (
                    <span key={`${w.id}_m_${m.id || ''}_${idx}`}>
                      {idx > 0 ? '; ' : ''}
                      {(w.meanings || []).length > 1 ? <b>{idx + 1}. </b> : null}
                      {m.meaning_en}
                      {m.meaning_he ? (
                        <>
                          {' '}
                          <bdi dir="rtl" className="font-hebrew">
                            {m.meaning_he}
                          </bdi>
                        </>
                      ) : null}
                    </span>
                  ))}
                  {readableCf && (
                    <span className="italic text-[8.5pt] text-neutral-600"> See also: {readableCf}.</span>
                  )}
                  {(w.examples || []).map((ex, i) => (
                    <div key={i} className="pl-3 text-[8.5pt] text-neutral-700">
                      • <span className="italic">{ex.lishan_didan}</span>
                      {ex.meaning_en ? ` — “${ex.meaning_en}”` : ''}
                      {ex.meaning_he ? (
                        <>
                          {' '}
                          <bdi dir="rtl" className="font-hebrew">
                            {ex.meaning_he}
                          </bdi>
                        </>
                      ) : null}
                    </div>
                  ))}
                  {(w.idioms || []).map((idm, i) => (
                    <div key={`i${i}`} className="pl-3 text-[8.5pt] text-neutral-800">
                      ◆ <span className="font-semibold">{idm.lishan_didan}</span> — {idm.meaning_en}{' '}
                      {idm.meaning_he && (
                        <bdi dir="rtl" className="font-hebrew">
                          {idm.meaning_he}
                        </bdi>
                      )}
                    </div>
                  ))}
                  {em?.academicNote && (
                    <div className="pl-3 text-[8pt] italic text-neutral-600">Note: {em.academicNote}</div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <h2 className="text-sm font-bold uppercase tracking-wide border-b border-neutral-400 pb-1 mb-2 break-before-page">
        Part II · Verbal Roots
      </h2>
      <div className="print-columns mb-6">
        {rootGroups.map((grp) => (
          <div key={grp.letter}>
            <div className="font-bold text-sm border-b border-neutral-800 mt-3 mb-1.5 break-after-avoid">
              {grp.letter}
            </div>
            {grp.items.map((r) => {
              const em = metaById.get(r.id);
              const ipa = em?.ipaOverride || computeNaghadaIpa(r.root, true);
              const readableCf = formatReadableCf(r.cf);
              return (
                <div key={r.id} className="print-entry mb-1.5">
                  <span className="font-lang font-bold tracking-wider">{r.root}</span>
                  {ipa && <span className="text-[8.5pt] text-neutral-600"> /{ipa}/</span>}
                  {r.from && <span className="italic text-[8.5pt] text-neutral-600"> ({r.from})</span>}
                  {(r.stems || []).map((st, stIdx) => (
                    <div key={`${r.id}_st_${st.id || ''}_${stIdx}`} className="pl-3 text-[9pt]">
                      <span className="font-semibold">Stem {st.stem}</span>
                      {(st.transitivity || st.telicity) && (
                        <span className="italic text-[8pt] text-neutral-600">
                          {' '}
                          ({[st.transitivity, st.telicity].filter(Boolean).join(', ')})
                        </span>
                      )}
                      {st.bases && (
                        <span className="italic text-[8.5pt] text-neutral-700">
                          {' '}
                          [
                          {Object.entries(st.bases)
                            .filter(([, v]) => Boolean(v))
                            .map(([k, v]) => `${k}: ${v}`)
                            .join(', ')}
                          ]
                        </span>
                      )}
                      {' — '}
                      {(st.meanings || []).map((m, idx) => (
                        <span key={`${r.id}_${stIdx}_m_${m.id || ''}_${idx}`}>
                          {idx > 0 ? '; ' : ''}
                          {m.meaning_en}
                          {m.meaning_he ? (
                            <>
                              {' '}
                              <bdi dir="rtl" className="font-hebrew">
                                {m.meaning_he}
                              </bdi>
                            </>
                          ) : null}
                        </span>
                      ))}
                      {(st.examples || []).map((ex, i) => (
                        <div key={i} className="pl-3 text-[8pt] text-neutral-700">
                          • <span className="italic">{ex.lishan_didan}</span>
                          {ex.meaning_en ? ` — “${ex.meaning_en}”` : ''}
                        </div>
                      ))}
                    </div>
                  ))}
                  {readableCf && (
                    <div className="pl-3 italic text-[8.5pt] text-neutral-600">See also: {readableCf}.</div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {englishIndex.length > 0 && (
        <>
          <h2 className="text-sm font-bold uppercase tracking-wide border-b border-neutral-400 pb-1 mb-2 break-before-page">
            Part III · English → Lishán Didán Index
          </h2>
          <div className="print-columns text-[8.5pt]">
            {englishIndex.map(([en, lds]) => (
              <div key={en} className="print-entry">
                <span>{en}</span> — <span className="font-semibold">{lds.join(', ')}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
});
