import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Edit3,
  Eye,
  Link2,
  Play,
  RotateCcw,
  Scissors,
  Sliders,
  Wand2,
  X,
} from 'lucide-react';
import type {
  ActiveAttestationPlayback,
  Attestation,
  GrammarSchema,
  RootEntry,
  RootStem,
  VirtualVerbForm,
} from '../../shared/types';
import {
  areStemsPhoneticallyMerged,
  buildVirtualFormsForStem,
  compareExistingBasesWithClass,
  detectVerbClassForRoot,
  foldVerbSurface,
  getMergedStemGroup,
} from '../lib/grammarEngine';
import type { WordClipAlignerInitial } from './WordClipAlignerModal';

interface RootStemParadigmPanelProps {
  root: RootEntry;
  stem: RootStem;
  grammarSchema: GrammarSchema;
  entryAttestations: Attestation[];
  activePlayback?: ActiveAttestationPlayback | null;
  onChangeClass: (classId: string, autoDetected?: boolean) => void;
  onSaveFormOverride: (slotKey: string, surface: string | null, syncMergedStems: boolean) => Promise<void>;
  onOpenGrammarClass?: (classId: string) => void;
  onPlayAttestation: (att: Attestation) => void;
  onStopAttestation?: () => void;
  onOpenWordClipAligner?: (init: WordClipAlignerInitial) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export const RootStemParadigmPanel: React.FC<RootStemParadigmPanelProps> = ({
  root,
  stem,
  grammarSchema,
  entryAttestations,
  activePlayback,
  onChangeClass,
  onSaveFormOverride,
  onOpenGrammarClass,
  onPlayAttestation,
  onStopAttestation,
  onOpenWordClipAligner,
  onNotify,
}) => {
  const [expanded, setExpanded] = useState(true);
  const [groupFilter, setGroupFilter] = useState<'all' | 'core' | 'nominal'>('all');
  const [showNegated, setShowNegated] = useState(false);
  const [objMorphId, setObjMorphId] = useState('');
  const [formSearch, setFormSearch] = useState('');
  const [editingForm, setEditingForm] = useState<VirtualVerbForm | null>(null);
  const [editValue, setEditValue] = useState('');
  const [syncMerged, setSyncMerged] = useState(true);
  const [savingOverride, setSavingOverride] = useState(false);
  const [previewPending, setPreviewPending] = useState(false);

  const basesKey = `${stem.bases?.realis || ''}\u0001${stem.bases?.irrealis || ''}\u0001${stem.bases?.past || ''}\u0001${stem.bases?.imperative || ''}`;
  const customBasesKey = (stem.customBases || []).join(',');
  const overridesKey = stem.formOverrides
    ? Object.entries(stem.formOverrides)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${v}`)
        .join('\u0001')
    : '';
  const deferredRootText = useDeferredValue(root.root);
  const deferredBasesKey = useDeferredValue(basesKey);
  const deferredCustomBasesKey = useDeferredValue(customBasesKey);
  const deferredOverridesKey = useDeferredValue(overridesKey);

  const detected = useMemo(() => {
    const [realis, irrealis, past, imperative] = deferredBasesKey.split('\u0001');
    return detectVerbClassForRoot(grammarSchema, deferredRootText, stem.stem || 'I', {
      realis: realis || undefined,
      irrealis: irrealis || undefined,
      past: past || undefined,
      imperative: imperative || undefined,
    });
  }, [grammarSchema, deferredRootText, stem.stem, deferredBasesKey]);

  const approvedClassId =
    stem.class && grammarSchema.classes[stem.class] ? stem.class : '';

  const [pendingClassId, setPendingClassId] = useState<string>(detected.classId);

  useEffect(() => {
    setPendingClassId(detected.classId);
  }, [root.id, stem.id, detected.classId]);

  const pendingComparison = useMemo(() => {
    if (approvedClassId) return null;
    if (pendingClassId === detected.classId) {
      return {
        matchedBases: detected.matchedBases,
        comparedBases: detected.comparedBases,
        baseComparisons: detected.baseComparisons,
      };
    }
    const [realis, irrealis, past, imperative] = deferredBasesKey.split('\u0001');
    return compareExistingBasesWithClass(
      grammarSchema,
      pendingClassId,
      deferredRootText,
      stem.stem || 'I',
      {
        realis: realis || undefined,
        irrealis: irrealis || undefined,
        past: past || undefined,
        imperative: imperative || undefined,
      },
    );
  }, [approvedClassId, pendingClassId, detected, grammarSchema, deferredRootText, stem.stem, deferredBasesKey]);

  const effectiveClassId = approvedClassId || (previewPending ? pendingClassId : '');

  const activeMerger = useMemo(
    () => getMergedStemGroup(grammarSchema, stem.stem),
    [grammarSchema, stem.stem],
  );
  const rootStemsSig = (root.stems || []).map((s) => `${s.id}:${s.stem}`).join(',');
  const hasMergedSiblingOnRoot = useMemo(
    () =>
      (root.stems || []).some(
        (other) => other.id !== stem.id && areStemsPhoneticallyMerged(grammarSchema, stem.stem, other.stem),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rootStemsSig, stem.id, stem.stem, grammarSchema],
  );

  const virtualForms = useMemo(() => {
    if (!deferredRootText || !deferredRootText.includes('-') || !effectiveClassId) return [];
    const [realis, irrealis, past, imperative] = deferredBasesKey.split('\u0001');
    const stableStem: RootStem = {
      ...stem,
      bases: {
        realis: realis || undefined,
        irrealis: irrealis || undefined,
        past: past || undefined,
        imperative: imperative || undefined,
      },
    };
    const stableRoot: RootEntry = { ...root, root: deferredRootText };
    return buildVirtualFormsForStem(grammarSchema, stableRoot, stableStem, {
      previewClassId: approvedClassId ? undefined : pendingClassId,
      includeModifiers: Boolean(showNegated || objMorphId),
      includeNegation: showNegated,
      objectMorphIds: objMorphId ? [objMorphId] : undefined,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    grammarSchema,
    root.id,
    deferredRootText,
    stem.id,
    stem.stem,
    stem.class,
    deferredBasesKey,
    deferredCustomBasesKey,
    deferredOverridesKey,
    effectiveClassId,
    approvedClassId,
    pendingClassId,
    showNegated,
    objMorphId,
  ]);

  // Fast map of audio cuts linked to this stem's deterministic formIds or surface forms
  const cutsByFormId = useMemo(() => {
    const byId = new Map<string, Attestation[]>();
    const bySurface = new Map<string, Attestation[]>();
    for (const att of entryAttestations) {
      if (att.target.stemId && att.target.stemId !== stem.id) continue;
      if (att.target.formId) {
        const arr = byId.get(att.target.formId) || [];
        arr.push(att);
        byId.set(att.target.formId, arr);
      }
      const fk = foldVerbSurface(att.target.surface);
      if (fk) {
        const arr = bySurface.get(fk) || [];
        arr.push(att);
        bySurface.set(fk, arr);
      }
    }
    return { byId, bySurface };
  }, [entryAttestations, stem.id]);

  const getCutsForForm = (vf: VirtualVerbForm): Attestation[] => {
    const exact = cutsByFormId.byId.get(vf.id);
    if (exact && exact.length > 0) return exact;
    return cutsByFormId.bySurface.get(vf.foldedSurface) || [];
  };

  const attestedOrCustomForms = useMemo(() => {
    return virtualForms.filter((vf) => vf.isOverridden || getCutsForForm(vf).length > 0);
  }, [virtualForms, cutsByFormId]);

  const matchesModifierView = (vf: VirtualVerbForm): boolean => {
    if (showNegated && !vf.negated) return false;
    if (!showNegated && vf.negated) return false;
    if (objMorphId && vf.objectMorphId !== objMorphId) return false;
    if (!objMorphId && vf.objectMorphId) return false;
    return true;
  };

  const displayedFormsCount = useMemo(
    () => virtualForms.filter(matchesModifierView).length,
    [virtualForms, showNegated, objMorphId],
  );

  const filteredTenses = useMemo(() => {
    return grammarSchema.tenses.filter((t) => {
      if (groupFilter === 'core') return t.group === 'core' || t.group === 'derived';
      if (groupFilter === 'nominal') return t.group === 'nominal';
      return true;
    });
  }, [grammarSchema.tenses, groupFilter]);

  const qFold = foldVerbSurface(formSearch);
  const qLower = formSearch.trim().toLowerCase();

  const matchesSearch = (vf: VirtualVerbForm): boolean => {
    if (!qLower) return true;
    return (
      vf.foldedSurface.includes(qFold) ||
      vf.id.toLowerCase().includes(qLower) ||
      vf.slotKey.toLowerCase().includes(qLower) ||
      vf.tenseLabel.toLowerCase().includes(qLower) ||
      (vf.morphLabel || '').toLowerCase().includes(qLower)
    );
  };

  const startEditing = (vf: VirtualVerbForm) => {
    if (!approvedClassId) return;
    setEditingForm(vf);
    setEditValue(vf.surface);
    setSyncMerged(true);
  };

  const commitEdit = async (resetToClass = false) => {
    if (!editingForm) return;
    setSavingOverride(true);
    try {
      await onSaveFormOverride(
        editingForm.slotKey,
        resetToClass ? null : editValue.trim(),
        syncMerged && hasMergedSiblingOnRoot,
      );
      setEditingForm(null);
    } finally {
      setSavingOverride(false);
    }
  };

  const copyFormId = (id: string) => {
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(id);
      onNotify(`Copied virtual form ID: ${id}`);
    }
  };

  const stemGlossaryEn = stem.meanings?.[0]?.meaning_en;
  const stemGlossaryHe = stem.meanings?.[0]?.meaning_he;

  return (
    <div className="mt-2 pt-2.5 border-t border-[#E4E1D8] dark:border-[#252A30] space-y-2.5">
      {/* Unapproved Stem: Suggestion & Approval Panel */}
      {!approvedClassId ? (
        <div className="p-2.5 rounded-lg border border-amber-400/60 dark:border-amber-500/40 bg-amber-50/55 dark:bg-amber-950/20 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-200/70 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 font-semibold">
                Pending Approval
              </span>
              <span className="text-[11px] text-[#57544C] dark:text-[#C5CCD4]">
                Suggested class:
              </span>
              <select
                value={pendingClassId}
                onChange={(e) => setPendingClassId(e.target.value)}
                className="h-7 px-2 font-mono text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
              >
                {Object.values(grammarSchema.classes).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.id} — {c.name}
                  </option>
                ))}
              </select>
              {activeMerger && (
                <span
                  title={activeMerger.description || `${activeMerger.label} are phonetically merged`}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/15 text-[#0F5C6E] dark:text-[#38BDF8] font-mono text-[10.5px]"
                >
                  <Link2 className="w-3 h-3" />
                  {activeMerger.label}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPreviewPending((v) => !v)}
                className={`h-7 px-2 rounded border text-[11px] inline-flex items-center gap-1 cursor-pointer ${
                  previewPending
                    ? 'border-[#0F5C6E] bg-[#0F5C6E]/10 text-[#0F5C6E] dark:border-[#38BDF8] dark:bg-[#38BDF8]/15 dark:text-[#38BDF8]'
                    : 'border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]'
                }`}
              >
                <Eye className="w-3 h-3" />
                {previewPending ? 'Hide Preview' : 'Preview Forms'}
              </button>
              {onOpenGrammarClass && (
                <button
                  type="button"
                  onClick={() => onOpenGrammarClass(pendingClassId)}
                  className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] text-[11px] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Sliders className="w-3 h-3" />
                  Edit Class
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setPreviewPending(false);
                  onChangeClass(pendingClassId, false);
                }}
                className="h-7 px-2.5 rounded bg-[#0F5C6E] text-white dark:bg-[#38BDF8] dark:text-stone-950 font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                Approve Class
              </button>
            </div>
          </div>

          {/* Base Comparison Row (realis / irrealis / past / imperative) */}
          {pendingComparison && pendingComparison.comparedBases > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <span className="text-[10.5px] font-mono text-[#6C6960] dark:text-[#9CA3AF]">
                Base check ({pendingComparison.matchedBases}/{pendingComparison.comparedBases} match):
              </span>
              {pendingComparison.baseComparisons.map((bc) => (
                <span
                  key={bc.baseKey}
                  title={
                    bc.matched
                      ? `${bc.baseKey}: existing "${bc.existing}" matches class ${pendingClassId}`
                      : `${bc.baseKey}: existing "${bc.existing}" differs from class "${bc.generated}" (will stay unlocked as custom irregular form on approve)`
                  }
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-mono text-[10.5px] border ${
                    bc.matched
                      ? 'border-emerald-400/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                      : 'border-amber-400/70 bg-white dark:bg-[#171A1E] text-amber-800 dark:text-amber-300'
                  }`}
                >
                  <span>{bc.baseKey}:</span>
                  <span className="font-lang font-semibold">{bc.existing}</span>
                  {bc.matched ? (
                    <Check className="w-2.5 h-2.5" />
                  ) : (
                    <span className="opacity-75">≠ {bc.generated || '—'}</span>
                  )}
                </span>
              ))}
            </div>
          ) : (
            <div className="text-[11px] text-[#6C6960] dark:text-[#9CA3AF]">
              No existing realis / irrealis / past / imperative bases filled yet — suggested from root pattern ({detected.reason}).
            </div>
          )}

          {previewPending && (
            <div className="text-[10.5px] text-[#0F5C6E] dark:text-[#38BDF8] font-medium">
              Previewing {pendingClassId} forms below — click Approve Class to attach this class to Stem {stem.stem}.
            </div>
          )}
        </div>
      ) : (
        /* Approved Verb Class Bar + Merger Indicator */
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[10.5px] uppercase tracking-wider text-[#6C6960] dark:text-[#8E959E]">
              Verb Class
            </span>
            <select
              value={approvedClassId}
              onChange={(e) => onChangeClass(e.target.value, false)}
              className="h-7 px-2 font-mono text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
            >
              {Object.values(grammarSchema.classes).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.id} — {c.name}
                </option>
              ))}
            </select>
            {detected.classId !== approvedClassId && (
              <button
                type="button"
                title={`Best match from bases/root: ${detected.classId} (${detected.reason})`}
                onClick={() => onChangeClass(detected.classId, false)}
                className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] hover:border-[#0F5C6E] dark:hover:border-[#38BDF8] text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                <Wand2 className="w-3 h-3 text-[#0F5C6E] dark:text-[#38BDF8]" />
                Use {detected.classId}
              </button>
            )}
            {onOpenGrammarClass && (
              <button
                type="button"
                onClick={() => onOpenGrammarClass(approvedClassId)}
                title="Edit this verb class rules in Grammar Studio"
                className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] hover:border-[#0F5C6E] dark:hover:border-[#38BDF8] text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                <Sliders className="w-3 h-3" />
                Edit Class
              </button>
            )}
            <button
              type="button"
              onClick={() => onChangeClass('', false)}
              title="Unassign verb class from this stem (keeps current base forms)"
              className="h-7 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] hover:border-red-500 hover:text-red-600 text-[11px] inline-flex items-center gap-1 cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
            {activeMerger && (
              <span
                title={activeMerger.description || `${activeMerger.label} are phonetically merged`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/15 text-[#0F5C6E] dark:text-[#38BDF8] font-mono text-[10.5px]"
              >
                <Link2 className="w-3 h-3" />
                {activeMerger.label} Merged
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="text-[11px] font-medium text-[#0F5C6E] dark:text-[#38BDF8] hover:underline cursor-pointer"
          >
            {expanded ? `Hide Forms (${displayedFormsCount})` : `Show Inflected Forms (${displayedFormsCount})`}
          </button>
        </div>
      )}

      {/* Attested & Custom Overridden Forms Strip */}
      {attestedOrCustomForms.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded bg-white dark:bg-[#111315] border border-[#E4E1D8] dark:border-[#252A30] text-xs">
          <span className="text-[10px] font-mono uppercase tracking-wider text-[#6C6960] dark:text-[#8E959E] mr-1">
            Attested / Custom:
          </span>
          {attestedOrCustomForms.map((vf) => {
            const cuts = getCutsForForm(vf);
            const isPlaying = Boolean(
              activePlayback?.playing && cuts.some((c) => c.id === activePlayback.attestation.id),
            );
            return (
              <span
                key={vf.id}
                title={`${vf.id} (${vf.tenseLabel}${vf.morphLabel ? ` · ${vf.morphLabel}` : ''})`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#181B20]"
              >
                <span className="font-mono text-[10px] text-stone-400">{vf.slotKey}</span>
                <span className="font-lang font-medium">{vf.surface}</span>
                {vf.isOverridden && (
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500" title="Custom root override" />
                )}
                {cuts.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      isPlaying && onStopAttestation ? onStopAttestation() : onPlayAttestation(cuts[0])
                    }
                    className="text-[#0F5C6E] dark:text-[#38BDF8] inline-flex items-center gap-0.5 font-mono text-[10px] cursor-pointer"
                  >
                    <Play className="w-2.5 h-2.5 fill-current" />
                    {cuts.length}
                  </button>
                )}
              </span>
            );
          })}
        </div>
      )}

      {/* Full Interactive Paradigm Grid (shown when approved & expanded, or when previewing pending class) */}
      {effectiveClassId && (approvedClassId ? expanded : previewPending) && (
        <div className="space-y-2">
          {/* Controls bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1">
              {(['all', 'core', 'nominal'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setGroupFilter(g)}
                  className={`px-2 py-0.5 rounded border cursor-pointer ${
                    groupFilter === g
                      ? 'bg-[#0F5C6E] text-white border-[#0F5C6E] dark:bg-[#38BDF8] dark:text-stone-950'
                      : 'border-[#E4E1D8] dark:border-[#252A30] text-[#6C6960] dark:text-[#9CA3AF]'
                  }`}
                >
                  {g === 'all' ? 'All Tenses' : g === 'core' ? 'Tenses' : 'Nominals'}
                </button>
              ))}
              <label className="ml-1 inline-flex items-center gap-1 cursor-pointer text-[#57544C] dark:text-[#9CA3AF]">
                <input
                  type="checkbox"
                  checked={showNegated}
                  onChange={(e) => setShowNegated(e.target.checked)}
                />
                Negated
              </label>
              <select
                value={objMorphId}
                onChange={(e) => setObjMorphId(e.target.value)}
                className="h-6 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] text-[11px]"
              >
                <option value="">Object: None</option>
                {Object.entries(grammarSchema.affixTables.objectL?.values || {}).map(([mId, suf]) => (
                  <option key={mId} value={mId}>
                    Obj {mId} ({suf ? `-${suf}` : '∅'})
                  </option>
                ))}
              </select>
            </div>

            <input
              type="text"
              value={formSearch}
              onChange={(e) => setFormSearch(e.target.value)}
              placeholder="Filter forms or ID…"
              className="h-6 px-2 w-40 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315] text-[11px]"
            />
          </div>

          {/* Inline Override Editor Bar (when user clicked a form cell) */}
          {editingForm && (
            <div className="p-2.5 rounded border border-amber-500/60 bg-amber-50/70 dark:bg-amber-950/25 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">
                    Edit {editingForm.tenseLabel} {editingForm.morphLabel || ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyFormId(editingForm.id)}
                    className="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-white dark:bg-[#171A1E] border border-[#E4E1D8] dark:border-[#252A30] inline-flex items-center gap-1 cursor-pointer"
                  >
                    {editingForm.id}
                    <Copy className="w-2.5 h-2.5" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingForm(null)}
                  className="text-stone-400 hover:text-stone-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={editValue}
                  onChange={(e) => setEditValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void commitEdit(false);
                    if (e.key === 'Escape') setEditingForm(null);
                  }}
                  autoFocus
                  className="flex-1 min-w-[160px] h-7 px-2 font-lang text-sm rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                />
                {hasMergedSiblingOnRoot && activeMerger && (
                  <label className="text-[11px] inline-flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={syncMerged}
                      onChange={(e) => setSyncMerged(e.target.checked)}
                    />
                    Sync {activeMerger.label}
                  </label>
                )}
                <button
                  type="button"
                  disabled={savingOverride}
                  onClick={() => void commitEdit(false)}
                  className="h-7 px-2.5 rounded bg-[#0F5C6E] text-white dark:bg-[#38BDF8] dark:text-stone-950 font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <Check className="w-3 h-3" /> Save Override
                </button>
                {editingForm.isOverridden && (
                  <button
                    type="button"
                    disabled={savingOverride}
                    onClick={() => void commitEdit(true)}
                    className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> Reset to Class
                  </button>
                )}
              </div>
              {editingForm.generatedSurface && editingForm.generatedSurface !== editValue && (
                <div className="text-[10.5px] text-stone-500">
                  Class generated: <span className="font-lang">{editingForm.generatedSurface}</span>
                </div>
              )}
            </div>
          )}

          {/* Paradigm Rows */}
          {virtualForms.length === 0 ? (
            <p className="text-xs text-[#6C6960] dark:text-[#8E959E] py-1">
              Enter a hyphenated root (e.g. k-t-b or t-lt-l) to generate inflected verb forms from class {effectiveClassId}.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {filteredTenses.map((tDef) => {
                const tForms = virtualForms.filter(
                  (vf) => vf.tenseId === tDef.id && matchesModifierView(vf) && matchesSearch(vf),
                );
                if (tForms.length === 0) return null;
                return (
                  <div
                    key={tDef.id}
                    className="p-2 rounded bg-white dark:bg-[#111315] border border-[#E4E1D8] dark:border-[#252A30]"
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="font-semibold text-[11px] text-[#57544C] dark:text-[#9CA3AF]">
                        {tDef.label}
                      </span>
                      <span className="font-mono text-[10px] text-[#8A867C]">{tDef.id}</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {tForms.map((vf) => {
                        const cuts = getCutsForForm(vf);
                        const isPlaying = Boolean(
                          activePlayback?.playing && cuts.some((c) => c.id === activePlayback.attestation.id),
                        );
                        return (
                          <div
                            key={vf.id}
                            title={`ID: ${vf.id}${vf.isOverridden ? ` · Custom override (class: ${vf.generatedSurface})` : ''} · Click edit to override`}
                            className={`group inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs border transition-colors ${
                              isPlaying
                                ? 'border-[#0F5C6E] bg-[#0F5C6E]/15 dark:border-[#38BDF8] dark:bg-[#38BDF8]/20'
                                : cuts.length > 0
                                  ? 'border-[#0F5C6E]/40 bg-[#0F5C6E]/6 dark:border-[#38BDF8]/40 dark:bg-[#38BDF8]/10'
                                  : vf.isOverridden
                                    ? 'border-amber-400/70 bg-amber-50/60 dark:bg-amber-950/20'
                                    : 'border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5]/70 dark:bg-[#171A1E]'
                            }`}
                          >
                            <span className="font-mono text-[10px] text-[#8A867C]">
                              {vf.morphLabel || vf.slotKey}
                              {vf.objectMorphSlug ? `+${vf.objectMorphSlug}` : ''}
                              {vf.negated ? '¬' : ''}
                            </span>
                            <button
                              type="button"
                              onClick={() => startEditing(vf)}
                              className="font-lang font-medium text-[#171614] dark:text-white hover:underline cursor-pointer"
                            >
                              {vf.surface}
                            </button>
                            {vf.isOverridden && (
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-500" title="Edited override" />
                            )}
                            {cuts.length > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  isPlaying && onStopAttestation ? onStopAttestation() : onPlayAttestation(cuts[0])
                                }
                                title={`Play cut "${cuts[0].target.surface}" (${cuts[0].startSec.toFixed(2)}s–${cuts[0].endSec.toFixed(2)}s)`}
                                className="text-[#0F5C6E] dark:text-[#38BDF8] inline-flex items-center gap-0.5 font-mono text-[10px] cursor-pointer"
                              >
                                <Play className="w-2.5 h-2.5 fill-current" />
                                {cuts.length > 1 ? cuts.length : ''}
                              </button>
                            )}
                            {approvedClassId && (
                              <button
                                type="button"
                                onClick={() => startEditing(vf)}
                                title={`Edit form (${vf.id})`}
                                className="opacity-0 group-hover:opacity-100 text-[#8A867C] hover:text-[#0F5C6E] dark:hover:text-[#38BDF8] cursor-pointer"
                              >
                                <Edit3 className="w-2.5 h-2.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => copyFormId(vf.id)}
                              title={`Copy deterministic ID: ${vf.id}`}
                              className="opacity-0 group-hover:opacity-100 text-[#8A867C] hover:text-[#0F5C6E] dark:hover:text-[#38BDF8] cursor-pointer"
                            >
                              <Copy className="w-2.5 h-2.5" />
                            </button>
                            {approvedClassId && root.id && onOpenWordClipAligner && (
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenWordClipAligner({
                                    attestation: cuts[0],
                                    targetWord: vf.surface,
                                    entryType: 'root',
                                    entryId: root.id,
                                    slotKind: 'root_conjugated',
                                    formKey: vf.slotKey,
                                    formId: vf.id,
                                    stemId: stem.id,
                                    tense: vf.tenseId,
                                    morph: vf.morphId,
                                    objectMorph: vf.objectMorphId,
                                    negated: vf.negated,
                                    contextEn: stemGlossaryEn,
                                    contextHe: stemGlossaryHe,
                                  })
                                }
                                title={cuts[0] ? `Edit audio cut for ${vf.id}` : `Clip audio for ${vf.id}`}
                                className="opacity-0 group-hover:opacity-100 text-[#8A867C] hover:text-[#0F5C6E] dark:hover:text-[#38BDF8] cursor-pointer"
                              >
                                <Scissors className="w-2.5 h-2.5" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
