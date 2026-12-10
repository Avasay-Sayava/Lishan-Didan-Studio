import type { EntityRef, RootEntry, WordEntry } from '../../shared/types';

export interface EntityIndex {
  byId: Map<string, EntityRef>;
  words: WordEntry[];
  roots: RootEntry[];
  resolve: (id: string) => EntityRef;
  resolveRootField: (rootStr?: string) => Array<{ raw: string; ref?: EntityRef }>;
  search: (query: string, kind?: 'all' | 'word' | 'root' | 'stem', limit?: number) => EntityRef[];
}

function stripDiacritics(s: string): string {
  return (s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[+∅]/g, '')
    .toLowerCase();
}

export function buildEntityIndex(words: WordEntry[], roots: RootEntry[]): EntityIndex {
  const byId = new Map<string, EntityRef>();

  for (const w of words) {
    const firstM = w.meanings?.[0];
    const glossEn = firstM?.meaning_en || '';
    const glossHe = firstM?.meaning_he || '';
    const ref: EntityRef = {
      id: w.id,
      kind: 'word',
      label: w.word,
      glossEn,
      glossHe,
      pos: w.pos || firstM?.pos,
      targetType: 'word',
      targetId: w.id,
    };
    byId.set(w.id, ref);

    (w.meanings || []).forEach((m, idx) => {
      if (!m.id) return;
      byId.set(m.id, {
        id: m.id,
        kind: 'meaning',
        label: w.word,
        sublabel: `Sense ${idx + 1}`,
        glossEn: m.meaning_en || glossEn,
        glossHe: m.meaning_he || glossHe,
        pos: m.pos || w.pos,
        targetType: 'word',
        targetId: w.id,
      });
    });
  }

  for (const r of roots) {
    const firstStem = r.stems?.[0];
    const firstM = firstStem?.meanings?.[0];
    const glossEn = firstM?.meaning_en || '';
    const glossHe = firstM?.meaning_he || '';
    byId.set(r.id, {
      id: r.id,
      kind: 'root',
      label: r.root,
      sublabel: r.stems?.length ? `Stems ${r.stems.map((s) => s.stem).join(', ')}` : undefined,
      glossEn,
      glossHe,
      pos: 'root',
      targetType: 'root',
      targetId: r.id,
    });

    for (const st of r.stems || []) {
      const stM = st.meanings?.[0];
      if (st.id) {
        byId.set(st.id, {
          id: st.id,
          kind: 'stem',
          label: r.root,
          sublabel: `Stem ${st.stem}`,
          glossEn: stM?.meaning_en || glossEn,
          glossHe: stM?.meaning_he || glossHe,
          pos: `verb (${st.stem})`,
          targetType: 'root',
          targetId: r.id,
        });
      }
      (st.meanings || []).forEach((m, idx) => {
        if (!m.id) return;
        byId.set(m.id, {
          id: m.id,
          kind: 'meaning',
          label: r.root,
          sublabel: `Stem ${st.stem} · #${idx + 1}`,
          glossEn: m.meaning_en || glossEn,
          glossHe: m.meaning_he || glossHe,
          pos: 'verb',
          targetType: 'root',
          targetId: r.id,
        });
      });
    }
  }

  const resolve = (id: string): EntityRef => {
    const clean = (id || '').trim();
    const hit = byId.get(clean);
    if (hit) return hit;
    return {
      id: clean || 'unknown',
      kind: 'broken',
      label: clean || '?',
      glossEn: 'Unresolved ID',
      glossHe: '',
      targetType: clean.startsWith('r') || clean.startsWith('s') ? 'root' : 'word',
      targetId: clean,
      broken: true,
    };
  };

  // Parse compound root fields like "r0263" or "r0263 / r0112" or "r0263 (s0401)"
  const resolveRootField = (rootStr?: string): Array<{ raw: string; ref?: EntityRef }> => {
    if (!rootStr || !rootStr.trim()) return [];
    const tokens = rootStr.split(/([wrsm]\d{4})/g).filter(Boolean);
    return tokens.map((part) => {
      if (/^[wrsm]\d{4}$/.test(part)) {
        return { raw: part, ref: resolve(part) };
      }
      return { raw: part };
    });
  };

  const search = (query: string, kind: 'all' | 'word' | 'root' | 'stem' = 'all', limit = 16): EntityRef[] => {
    const q = query.trim().toLowerCase();
    const qNorm = stripDiacritics(query.trim());
    const candidates: Array<{ ref: EntityRef; score: number }> = [];

    for (const ref of byId.values()) {
      if (ref.kind === 'meaning') continue;
      if (kind === 'word' && ref.kind !== 'word') continue;
      if (kind === 'root' && ref.kind !== 'root') continue;
      if (kind === 'stem' && ref.kind !== 'root' && ref.kind !== 'stem') continue;
      if (kind === 'all' && ref.kind === 'stem') continue;

      if (!q) {
        candidates.push({ ref, score: 1 });
        continue;
      }

      const idL = ref.id.toLowerCase();
      const lblL = ref.label.toLowerCase();
      const lblNorm = stripDiacritics(ref.label);
      const enL = ref.glossEn.toLowerCase();
      const heL = ref.glossHe.toLowerCase();

      let score = 0;
      if (idL === q || lblL === q || lblNorm === qNorm) score = 100;
      else if (idL.startsWith(q) || lblL.startsWith(q) || lblNorm.startsWith(qNorm)) score = 75;
      else if (lblNorm.includes(qNorm) || lblL.includes(q)) score = 55;
      else if (enL.includes(q) || heL.includes(q)) score = 40;

      if (score > 0) candidates.push({ ref, score });
    }

    return candidates
      .sort((a, b) => b.score - a.score || a.ref.label.localeCompare(b.ref.label))
      .slice(0, limit)
      .map((x) => x.ref);
  };

  return { byId, words, roots, resolve, resolveRootField, search };
}
