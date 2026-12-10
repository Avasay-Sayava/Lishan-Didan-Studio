import { useMemo } from 'react';
import type { CfItem, EntryAcademicMeta, RootEntry, WordEntry } from '../../shared/types';
import { computeNaghadaIpa } from '../../shared/naghadaIpa';
import { buildEntityIndex } from '../lib/entityResolver';

interface PrintDictionaryProps {
  words: WordEntry[];
  roots: RootEntry[];
  entryMeta?: EntryAcademicMeta[];
}

export function PrintDictionary({ words, roots, entryMeta = [] }: PrintDictionaryProps) {
  const resolver = useMemo(() => buildEntityIndex(words, roots), [words, roots]);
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

  return (
    <div className="hidden print-only p-4 text-[10pt] leading-snug text-black bg-white">
      <header className="border-b border-black pb-2 mb-4 flex items-baseline justify-between">
        <div>
          <h1 className="text-xl font-bold">Naghada Lishán Didán Glossary</h1>
          <p className="text-xs text-neutral-600">
            Jewish Neo-Aramaic (Naqadeh / Solduz · ISO 639-3: trg · Glottolog: lish1246) · {words.length} Words ·{' '}
            {roots.length} Roots
          </p>
        </div>
        <span className="font-mono text-xs">{new Date().toISOString().slice(0, 10)}</span>
      </header>

      <h2 className="text-sm font-bold uppercase tracking-wide border-b border-neutral-300 pb-1 mb-2">
        General Glossary
      </h2>
      <div className="print-columns mb-6">
        {words.map((w) => {
          const em = metaById.get(w.id);
          const ipa = em?.ipaOverride || computeNaghadaIpa(w.word, false);
          const readableRoot = formatReadableRoot(w.root);
          const readableCf = formatReadableCf(w.cf);
          return (
            <div key={w.id} className="print-entry">
              <span className="font-bold">{w.word}</span>
              {ipa && <span className="text-[8.5pt] text-neutral-600"> /{ipa}/</span>}
              {(w.pos || w.gender) && (
                <span className="italic text-[9pt] text-neutral-700">
                  {' '}
                  ({[w.pos, w.gender, w.number].filter(Boolean).join(', ')})
                </span>
              )}
              {readableRoot && <span className="text-[8.5pt] text-neutral-700"> [√ {readableRoot}]</span>}
              {w.forms && (
                <span className="text-[9pt] text-neutral-700">
                  {' '}
                  [
                  {Object.entries(w.forms)
                    .filter(([, v]) => Boolean(v))
                    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
                    .join('; ')}
                  ]
                </span>
              )}
              {' — '}
              {(w.meanings || []).map((m, idx) => (
                <span key={m.id || idx}>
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
              {readableCf && <span className="italic text-[8.5pt] text-neutral-600"> See also: {readableCf}.</span>}
            </div>
          );
        })}
      </div>

      <h2 className="text-sm font-bold uppercase tracking-wide border-b border-neutral-300 pb-1 mb-2 break-before-page">
        Verbal Roots
      </h2>
      <div className="print-columns">
        {roots.map((r) => {
          const em = metaById.get(r.id);
          const ipa = em?.ipaOverride || computeNaghadaIpa(r.root, true);
          const readableCf = formatReadableCf(r.cf);
          return (
            <div key={r.id} className="print-entry">
              <span className="font-mono font-bold">{r.root}</span>
              {ipa && <span className="text-[8.5pt] text-neutral-600"> /{ipa}/</span>}
              {r.from && <span className="italic text-[8.5pt] text-neutral-600"> ({r.from})</span>}
              {(r.stems || []).map((st) => (
                <div key={st.id} className="pl-3 text-[9.5pt]">
                  <span className="font-semibold">{st.stem}</span>
                  {st.bases && (
                    <span className="italic text-[8.5pt] text-neutral-700">
                      {' '}
                      (
                      {Object.entries(st.bases)
                        .filter(([, v]) => Boolean(v))
                        .map(([k, v]) => `${k}: ${v}`)
                        .join(', ')}
                      )
                    </span>
                  )}
                  {' — '}
                  {(st.meanings || []).map((m, idx) => (
                    <span key={m.id || idx}>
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
                </div>
              ))}
              {readableCf && (
                <div className="pl-3 italic text-[8.5pt] text-neutral-600">See also: {readableCf}.</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
