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
    const vfMatch = /^(r\d+)-(s\d+)-(.+)$/i.exec(clean);
    if (vfMatch) {
      const [, rootId, stemId, slotKey] = vfMatch;
      const stemHit = byId.get(stemId) || byId.get(rootId);
      if (stemHit) {
        return {
          id: clean,
          kind: 'stem',
          label: stemHit.label,
          sublabel: `${stemHit.sublabel || stemId} · ${slotKey}`,
          glossEn: stemHit.glossEn,
          glossHe: stemHit.glossHe,
          pos: stemHit.pos || 'verb form',
          targetType: 'root',
          targetId: rootId,
        };
      }
    }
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

  const searchableRecords: Array<{
    ref: EntityRef;
    idL: string;
    lblL: string;
    lblNorm: string;
    enL: string;
    heL: string;
  }> = [];
  for (const ref of byId.values()) {
    if (ref.kind === 'meaning') continue;
    searchableRecords.push({
      ref,
      idL: ref.id.toLowerCase(),
      lblL: ref.label.toLowerCase(),
      lblNorm: stripDiacritics(ref.label),
      enL: ref.glossEn.toLowerCase(),
      heL: ref.glossHe.toLowerCase(),
    });
  }

  const search = (query: string, kind: 'all' | 'word' | 'root' | 'stem' = 'all', limit = 16): EntityRef[] => {
    const trimmed = query.trim();
    const q = trimmed.toLowerCase();
    const qNorm = q ? stripDiacritics(trimmed) : '';
    const candidates: Array<{ ref: EntityRef; score: number }> = [];

    for (const rec of searchableRecords) {
      const { ref } = rec;
      if (kind === 'word' && ref.kind !== 'word') continue;
      if (kind === 'root' && ref.kind !== 'root') continue;
      if (kind === 'stem' && ref.kind !== 'root' && ref.kind !== 'stem') continue;
      if (kind === 'all' && ref.kind === 'stem') continue;

      if (!q) {
        candidates.push({ ref, score: 1 });
        continue;
      }

      let score = 0;
      if (rec.idL === q || rec.lblL === q || rec.lblNorm === qNorm) score = 100;
      else if (rec.idL.startsWith(q) || rec.lblL.startsWith(q) || rec.lblNorm.startsWith(qNorm)) score = 75;
      else if (rec.lblNorm.includes(qNorm) || rec.lblL.includes(q)) score = 55;
      else if (rec.enL.includes(q) || rec.heL.includes(q)) score = 40;

      if (score > 0) candidates.push({ ref, score });
    }

    return candidates
      .sort((a, b) => b.score - a.score || a.ref.label.localeCompare(b.ref.label))
      .slice(0, limit)
      .map((x) => x.ref);
  };

  return { byId, words, roots, resolve, resolveRootField, search };
}
