import type { GrammarSchema } from '../../shared/types';
import {
  createDefaultGrammarSchema,
  detectVerbClassForRoot,
  evaluateClassForRoot,
  foldVerbSurface,
} from './grammarEngine';

export interface ParadigmRow {
  tense: string;
  label: string;
  group?: string;
  forms: Array<{ morph: string; morphLabel?: string; slotKey: string; form: string; error?: string }>;
}

const DEFAULT_SCHEMA = createDefaultGrammarSchema();

export function generateNaghadaParadigm(
  rootText: string,
  schema?: GrammarSchema,
  classId?: string,
  stemName = 'I',
): { rows: ParadigmRow[]; detectedClassId?: string; error?: string } {
  const clean = (rootText || '').trim().replace(/ġ/g, 'γ');
  if (!clean || !clean.includes('-')) {
    return { rows: [], error: 'Enter a hyphenated Naghada root (e.g. k-t-b or h-w-y/∅)' };
  }

  const activeSchema = schema || DEFAULT_SCHEMA;
  const effectiveClassId =
    classId && activeSchema.classes[classId]
      ? classId
      : detectVerbClassForRoot(activeSchema, clean, stemName).classId;

  const evaluated = evaluateClassForRoot(activeSchema, effectiveClassId, clean, stemName, {
    includeModifiers: false,
  });

  const morphLabelMap = new Map(activeSchema.morphs.map((m) => [m.id, m.label]));
  const rows: ParadigmRow[] = [];

  for (const tDef of activeSchema.tenses) {
    const tForms = evaluated.forms
      .filter((f) => f.tenseId === tDef.id && !f.negated && !f.objectMorphId)
      .map((f) => ({
        morph: f.morphId || tDef.id,
        morphLabel: f.morphId ? morphLabelMap.get(f.morphId) || f.morphId : tDef.label,
        slotKey: f.slotKey,
        form: f.surface,
        error: f.error,
      }));
    if (tForms.length > 0) {
      rows.push({
        tense: tDef.id,
        label: tDef.label,
        group: tDef.group,
        forms: tForms,
      });
    }
  }

  return {
    rows,
    detectedClassId: effectiveClassId,
    error: rows.length === 0 ? evaluated.error || 'Root pattern not yet handled by active verb class' : evaluated.error,
  };
}

export function stripNuclearStress(input: string): string {
  return (input || '')
    .normalize('NFD')
    .replace(/[\u0300\u030F]/g, '')
    .normalize('NFC');
}

export function foldClientSearch(input: string): string {
  return foldVerbSurface(input);
}

export function guessConsonantSkeleton(word: string): string {
  return (word || '')
    .normalize('NFD')
    .toLowerCase()
    .replace(/[\u0300\u0301\u0304\u0306\u030F\u02C8\u02CC+]/g, '')
    .normalize('NFC')
    .replace(/[āēīōūáéíóúàèìòùăĕĭŏŭḕḗṑṓaeiouə]/g, '')
    .replace(/[^a-zčšṣžġγḥʿʾ∅]/g, '');
}
