import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Code2,
  Copy,
  Layers,
  Link2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Sliders,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import type {
  AssimilationRule,
  BaseComparisonItem,
  GrammarAffixTable,
  GrammarMorphDef,
  GrammarSchema,
  GrammarTenseDef,
  PhoneticStemMerger,
  RadicalDetectRule,
  RootEntry,
  TenseRuleSpec,
  VerbClassDef,
  VerbMixinDef,
} from '../../shared/types';
import {
  buildVerbSlotKey,
  buildVirtualVerbFormId,
  compareExistingBasesWithClass,
  createDefaultAssimilationRules,
  createDefaultGrammarSchema,
  createDefaultSuffixJoiners,
  createPhonologyHelpers,
  evaluateClassForRoot,
  getMergedStemGroup,
  matchesDetectCondition,
  parseRootRadicals,
} from '../lib/grammarEngine';
import { api } from '../lib/api';

interface GrammarStudioViewProps {
  grammarSchema: GrammarSchema;
  roots: RootEntry[];
  initialClassId?: string;
  onSchemaSaved: (next: GrammarSchema) => void;
  onRootsUpdated: () => Promise<void>;
  onToast: (msg: string) => void;
}

type StudioSubTab = 'classes' | 'mixins' | 'tenses' | 'phonology';

const DETECT_OPS: Array<{ value: RadicalDetectRule['op']; label: string }> = [
  { value: 'equals', label: 'equals' },
  { value: 'in', label: 'in list (comma)' },
  { value: 'includes', label: 'includes' },
  { value: 'length_equals', label: 'char length =' },
  { value: 'voiced', label: 'is voiced' },
  { value: 'unvoiced', label: 'is unvoiced' },
];

export const GrammarStudioView: React.FC<GrammarStudioViewProps> = ({
  grammarSchema,
  roots,
  initialClassId,
  onSchemaSaved,
  onRootsUpdated,
  onToast,
}) => {
  const [draft, setDraft] = useState<GrammarSchema>(() => structuredClone(grammarSchema));
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [subTab, setSubTab] = useState<StudioSubTab>('classes');

  // Class tab state
  const [classSearch, setClassSearch] = useState('');
  const [selectedClassId, setSelectedClassId] = useState<string>(
    initialClassId && grammarSchema.classes[initialClassId]
      ? initialClassId
      : Object.keys(grammarSchema.classes)[0] || '3',
  );
  const [selectedTenseId, setSelectedTenseId] = useState<string>(grammarSchema.tenses[0]?.id || 'pres');
  const [testRootText, setTestRootText] = useState<string>('k-t-b');
  const [testStemName, setTestStemName] = useState<string>('I');
  const [previewNegated, setPreviewNegated] = useState(false);
  const [previewObjMorph, setPreviewObjMorph] = useState<string>('');
  const [newSubgroupTag, setNewSubgroupTag] = useState('f');
  const [newSlotMorphId, setNewSlotMorphId] = useState('m_3s');

  // Mixin tab state
  const [selectedMixinId, setSelectedMixinId] = useState<string>(
    Object.keys(grammarSchema.mixins)[0] || '3_I-∅',
  );

  // Batch review & approval modal state
  const [autoAssignOpen, setAutoAssignOpen] = useState(false);
  const [autoAssignOverwrite, setAutoAssignOverwrite] = useState(false);
  const [autoAssignPreview, setAutoAssignPreview] = useState<
    Array<{
      rootId: string;
      rootText: string;
      stemId: string;
      stemLabel: string;
      currentClass?: string;
      detectedClassId: string;
      detectedClassName: string;
      reason: string;
      confidence: number;
      matchedBases: number;
      comparedBases: number;
      baseComparisons: BaseComparisonItem[];
      willChange: boolean;
    }>
  >([]);
  const [autoAssignOverrides, setAutoAssignOverrides] = useState<Record<string, string>>({});
  const [autoAssignApproved, setAutoAssignApproved] = useState<Set<string>>(() => new Set());
  const [autoAssignBusy, setAutoAssignBusy] = useState(false);

  // Quick Add Tense form
  const [addingTense, setAddingTense] = useState(false);
  const [newTenseDraft, setNewTenseDraft] = useState({
    id: '',
    label: '',
    kind: 'inflected' as 'inflected' | 'tense_level',
    group: 'derived',
    deriveFromTense: '',
    deriveSuffix: '',
  });

  // New Affix Table form
  const [newTableId, setNewTableId] = useState('');
  const [newTableLabel, setNewTableLabel] = useState('');

  // Live morphophonology / assimilation sandbox state
  const [sandhiSampleStem, setSandhiSampleStem] = useState('axlén');
  const [sandhiSampleSuffix, setSandhiSampleSuffix] = useState('la');

  // Sync external schema updates when clean
  useEffect(() => {
    if (!dirty) {
      setDraft(structuredClone(grammarSchema));
    }
  }, [grammarSchema, dirty]);

  useEffect(() => {
    if (initialClassId && draft.classes[initialClassId]) {
      setSelectedClassId(initialClassId);
      setSubTab('classes');
    }
  }, [initialClassId, draft.classes]);

  const updateDraft = (updater: (prev: GrammarSchema) => GrammarSchema) => {
    setDraft((prev) => updater(structuredClone(prev)));
    setDirty(true);
  };

  // Count how many root stems currently have each class explicitly approved
  const classUsageCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of roots) {
      for (const st of r.stems || []) {
        if (!st.class) continue;
        counts.set(st.class, (counts.get(st.class) || 0) + 1);
      }
    }
    return counts;
  }, [roots]);

  const classList = useMemo(() => {
    const q = classSearch.trim().toLowerCase();
    return Object.values(draft.classes)
      .filter((c) => !q || c.id.toLowerCase().includes(q) || c.name.toLowerCase().includes(q) || (c.description || '').toLowerCase().includes(q))
      .sort((a, b) => a.arity - b.arity || a.id.localeCompare(b.id));
  }, [draft.classes, classSearch]);

  const activeClass: VerbClassDef | undefined = draft.classes[selectedClassId] || classList[0];
  const activeMixin: VerbMixinDef | undefined = draft.mixins[selectedMixinId] || Object.values(draft.mixins)[0];

  const activeClassDetectKey = JSON.stringify(activeClass?.detect || null);

  // Fast O(N) sample root picker: checks approved stems + lightweight structural detect rules only (zero paradigm evals while typing!)
  const matchingSampleRoots = useMemo(() => {
    if (!activeClass) return [];
    const helpers = createPhonologyHelpers(draft.phonology);
    const velMark = draft.phonology.velarizationMarker || '+';
    const picked: RootEntry[] = [];
    const seen = new Set<string>();

    // Pass 1: roots with an explicitly approved stem for this class
    for (const r of roots) {
      if (picked.length >= 20) break;
      if ((r.stems || []).some((st) => st.class === activeClass.id)) {
        picked.push(r);
        seen.add(r.id);
      }
    }
    if (picked.length >= 20) return picked;

    // Pass 2: roots structurally matching this class's detect rules (pure string checks, < 0.2ms)
    for (const r of roots) {
      if (picked.length >= 20) break;
      if (seen.has(r.id)) continue;
      const { radicals } = parseRootRadicals(r.root, velMark);
      if (radicals.length !== activeClass.arity) continue;
      const ok =
        activeClass.detect
          ? (r.stems || [{ stem: 'I' }]).some(
              (st) => matchesDetectCondition(activeClass.detect, radicals, st.stem || 'I', draft, helpers).matched,
            )
          : true;
      if (ok) {
        picked.push(r);
        seen.add(r.id);
      }
    }
    return picked;
    // Intentionally scoped to class identity & detect condition so editing tense formulas never rescans all roots
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roots, activeClass?.id, activeClass?.arity, activeClassDetectKey]);

  const deferredDraft = useDeferredValue(draft);
  const deferredTestRoot = useDeferredValue(testRootText);

  const liveEval = useMemo(() => {
    const cls = deferredDraft.classes[selectedClassId] || Object.values(deferredDraft.classes)[0];
    if (!cls) return null;
    return evaluateClassForRoot(deferredDraft, cls.id, deferredTestRoot, testStemName, {
      includeModifiers: Boolean(previewNegated || previewObjMorph),
      includeNegation: previewNegated,
      objectMorphIds: previewObjMorph ? [previewObjMorph] : undefined,
    });
  }, [deferredDraft, selectedClassId, deferredTestRoot, testStemName, previewNegated, previewObjMorph]);

  const handleSaveSchema = async () => {
    setSaving(true);
    try {
      const res = await api.saveGrammarSchema(draft);
      setDraft(structuredClone(res.grammarSchema));
      setDirty(false);
      onSchemaSaved(res.grammarSchema);
      onToast('Saved Naghada grammar schema and rebuilt virtual verb forms.');
    } catch (err) {
      onToast(`Failed to save grammar: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefaults = async () => {
    const def = createDefaultGrammarSchema();
    setDraft(def);
    setDirty(true);
    onToast('Loaded starter Naghada defaults into draft — click Save Grammar to apply.');
  };

  const handleCreateClass = () => {
    const baseNum = Object.keys(draft.classes).length + 1;
    const id = `custom_${baseNum}`;
    const newCls: VerbClassDef = {
      id,
      name: `Custom Class ${baseNum}`,
      description: 'User-defined Naghada verb class',
      arity: 3,
      stems: ['I', 'II'],
      parentClassId: '3',
      mixinIds: [],
      mode: 'template',
      tenseRules: {},
      detect: { arity: 3, stems: ['I', 'II'], radicalRules: [], priority: 30 },
    };
    updateDraft((prev) => {
      prev.classes[id] = newCls;
      return prev;
    });
    setSelectedClassId(id);
  };

  const handleDuplicateClass = (src: VerbClassDef) => {
    const id = `${src.id}_copy_${Date.now().toString().slice(-3)}`;
    const copy: VerbClassDef = {
      ...structuredClone(src),
      id,
      name: `${src.name} (Copy)`,
      builtIn: false,
    };
    updateDraft((prev) => {
      prev.classes[id] = copy;
      return prev;
    });
    setSelectedClassId(id);
  };

  const handleDeleteClass = (id: string) => {
    if (Object.keys(draft.classes).length <= 1) {
      onToast('Keep at least one verb class in the grammar.');
      return;
    }
    updateDraft((prev) => {
      delete prev.classes[id];
      return prev;
    });
    const remaining = Object.keys(draft.classes).filter((k) => k !== id);
    if (remaining.length > 0) setSelectedClassId(remaining[0]);
  };

  const patchActiveClass = (patch: Partial<VerbClassDef>) => {
    if (!activeClass) return;
    const targetId = activeClass.id;
    setDraft((prev) => ({
      ...prev,
      classes: {
        ...prev.classes,
        [targetId]: { ...prev.classes[targetId], ...patch },
      },
    }));
    setDirty(true);
  };

  const patchActiveClassTenseRule = (tenseId: string, patch: Partial<TenseRuleSpec>) => {
    if (!activeClass) return;
    const targetId = activeClass.id;
    setDraft((prev) => {
      const cls = prev.classes[targetId];
      if (!cls) return prev;
      return {
        ...prev,
        classes: {
          ...prev.classes,
          [targetId]: {
            ...cls,
            tenseRules: {
              ...cls.tenseRules,
              [tenseId]: { ...(cls.tenseRules[tenseId] || {}), ...patch },
            },
          },
        },
      };
    });
    setDirty(true);
  };

  const selectExactMatchesFromPreview = (
    list: Array<{
      rootId: string;
      stemId: string;
      matchedBases: number;
      comparedBases: number;
      willChange: boolean;
    }>,
  ) => {
    const next = new Set<string>();
    for (const row of list) {
      if (row.willChange && row.comparedBases > 0 && row.matchedBases === row.comparedBases) {
        next.add(`${row.rootId}:${row.stemId}`);
      }
    }
    return next;
  };

  const openAutoAssignModal = async (overwrite = false) => {
    if (dirty) {
      await handleSaveSchema();
    }
    setAutoAssignOverwrite(overwrite);
    const list = await api.previewAutoAssignClasses(overwrite);
    setAutoAssignPreview(list);
    setAutoAssignOverrides({});
    // Pre-check only exact base matches — user explicitly approves everything else
    setAutoAssignApproved(selectExactMatchesFromPreview(list));
    setAutoAssignOpen(true);
  };

  const refreshAutoAssignPreview = async (overwrite: boolean) => {
    setAutoAssignOverwrite(overwrite);
    const list = await api.previewAutoAssignClasses(overwrite);
    setAutoAssignPreview(list);
    setAutoAssignApproved(selectExactMatchesFromPreview(list));
  };

  const applyAutoAssign = async () => {
    const approvedKeys = Array.from(autoAssignApproved);
    if (approvedKeys.length === 0) return;
    setAutoAssignBusy(true);
    try {
      const res = await api.autoAssignClassesToRoots({
        overwriteExisting: autoAssignOverwrite,
        stemOverrides: autoAssignOverrides,
        approvedKeys,
      });
      await onRootsUpdated();
      setAutoAssignOpen(false);
      onToast(`Approved verb classes for ${res.updatedStems} root stem${res.updatedStems === 1 ? '' : 's'}.`);
    } catch (err) {
      onToast(`Approval failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setAutoAssignBusy(false);
    }
  };

  const handleAddTense = () => {
    const cleanId = newTenseDraft.id.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!cleanId) {
      onToast('Enter a short slug ID for the new tense (e.g. pluperf, hab, fut).');
      return;
    }
    if (draft.tenses.some((t) => t.id === cleanId)) {
      onToast(`Tense "${cleanId}" already exists.`);
      return;
    }
    const baseTense = draft.tenses.find((t) => t.id === newTenseDraft.deriveFromTense);
    const newTense: GrammarTenseDef = {
      id: cleanId,
      label: newTenseDraft.label.trim() || cleanId,
      kind: newTenseDraft.kind,
      group: newTenseDraft.group || 'derived',
      morphIds:
        newTenseDraft.kind === 'tense_level'
          ? []
          : baseTense?.morphIds?.length
            ? [...baseTense.morphIds]
            : ['m_1s', 'f_1s', '1p', 'm_2s', 'f_2s', '2p', 'm_3s', 'f_3s', '3p'],
      supportsObjectSuffixes: newTenseDraft.kind === 'inflected',
      supportsNegation: newTenseDraft.kind === 'inflected',
    };

    updateDraft((prev) => {
      prev.tenses.push(newTense);
      // If user chose "Derive from existing tense + suffix", pre-wire it on root base class '3' (and active class)
      if (newTenseDraft.deriveFromTense) {
        const suffix = newTenseDraft.deriveSuffix || '';
        const targetClassIds = Array.from(new Set(['3', activeClass?.id].filter(Boolean) as string[]));
        for (const cid of targetClassIds) {
          const cls = prev.classes[cid];
          if (!cls) continue;
          if (newTense.kind === 'tense_level') {
            cls.tenseRules[cleanId] = {
              base: suffix
                ? `joinDerived({tense:${newTenseDraft.deriveFromTense}}, ${JSON.stringify(suffix)})`
                : `{tense:${newTenseDraft.deriveFromTense}}`,
            };
          } else {
            cls.tenseRules[cleanId] = {
              base: `{tense:${newTenseDraft.deriveFromTense}}`,
              defaultForm: suffix
                ? `joinDerived({form:${newTenseDraft.deriveFromTense}}, ${JSON.stringify(suffix)})`
                : `{form:${newTenseDraft.deriveFromTense}}`,
              objectForm: 'joinObj({form}, {affix:objectL})',
              negationForm: '"la" + JOINERS.negationPrefix + {form}',
            };
          }
        }
      }
      return prev;
    });

    setSelectedTenseId(cleanId);
    setAddingTense(false);
    setNewTenseDraft({ id: '', label: '', kind: 'inflected', group: 'derived', deriveFromTense: '', deriveSuffix: '' });
  };

  const activeTenseRule: TenseRuleSpec = (activeClass?.tenseRules?.[selectedTenseId] || {}) as TenseRuleSpec;
  const activeTenseDef = draft.tenses.find((t) => t.id === selectedTenseId) || draft.tenses[0];
  const mergedGroupForTestStem = getMergedStemGroup(draft, testStemName);

  const helperSnippets = [
    '{1}',
    '{2}',
    '{3}',
    `{tense:${draft.tenses[0]?.id || 'pres'}}`,
    `{form:${draft.tenses[2]?.id || 'past'}}`,
    '{affix:copula}',
    '{affix:lamadPersonal}',
    's(..., -1)',
    'l(..., -1)',
    'replaceIndex(..., "i", "ə", -1)',
  ];

  const insertHelperIntoField = (field: 'base' | 'defaultForm' | 'objectForm' | 'negationForm', snippet: string) => {
    const cur = activeTenseRule[field] || '';
    patchActiveClassTenseRule(selectedTenseId, { [field]: cur ? `${cur}${snippet}` : snippet });
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#FAF9F5] dark:bg-[#111315] text-stone-900 dark:text-stone-100">
      {/* Top Bar Contract: Breadcrumb + Sub-tabs + Primary Actions */}
      <div className="shrink-0 px-5 py-3 border-b border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2">
            <Sliders className="w-4 h-4 text-[#0F5C6E] dark:text-[#38BDF8]" />
            <h2 className="text-sm font-semibold tracking-tight">Grammar & Verb Classes</h2>
          </div>
          <div className="flex items-center border border-[#E4E1D8] dark:border-[#252A30] rounded-lg overflow-hidden text-xs">
            {(
              [
                ['classes', `Classes (${Object.keys(draft.classes).length})`],
                ['mixins', `Mixins (${Object.keys(draft.mixins).length})`],
                ['tenses', `Tenses, Morphs & Mergers (${draft.tenses.length})`],
                ['phonology', `Phonology & Affixes (${Object.keys(draft.affixTables).length})`],
              ] as Array<[StudioSubTab, string]>
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setSubTab(k)}
                className={`px-3 py-1.5 font-medium transition-colors whitespace-nowrap ${
                  subTab === k
                    ? 'bg-[#0F5C6E] text-white dark:bg-[#38BDF8] dark:text-stone-950'
                    : 'bg-white dark:bg-[#15181C] text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-[#1E2228]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => openAutoAssignModal(false)}
            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#1A1E24] hover:border-[#0F5C6E] dark:hover:border-[#38BDF8] flex items-center gap-1.5 whitespace-nowrap"
          >
            <Wand2 className="w-3.5 h-3.5 text-[#0F5C6E] dark:text-[#38BDF8]" />
            Auto-Assign All Roots
          </button>
          <button
            type="button"
            onClick={handleResetDefaults}
            title="Load editable starter Naghada defaults into draft"
            className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-[#E4E1D8] dark:border-[#252A30] text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-[#1E2228] flex items-center gap-1 whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Defaults
          </button>
          <button
            type="button"
            disabled={!dirty || saving}
            onClick={handleSaveSchema}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg flex items-center gap-1.5 whitespace-nowrap transition-colors ${
              dirty
                ? 'bg-[#0F5C6E] hover:bg-[#0B4A59] text-white dark:bg-[#38BDF8] dark:hover:bg-[#0EA5E9] dark:text-stone-950'
                : 'bg-stone-200 dark:bg-stone-800 text-stone-500 cursor-not-allowed'
            }`}
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving…' : dirty ? 'Save Grammar' : 'Saved'}
          </button>
        </div>
      </div>

      {/* TAB 1: VERB CLASSES */}
      {subTab === 'classes' && (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Catalog Sidebar */}
          <aside className="w-64 shrink-0 border-r border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] flex flex-col min-h-0">
            <div className="p-3 border-b border-[#E4E1D8] dark:border-[#252A30] space-y-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-stone-400" />
                <input
                  type="text"
                  value={classSearch}
                  onChange={(e) => setClassSearch(e.target.value)}
                  placeholder="Filter classes..."
                  className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-md border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] focus:outline-none focus:border-[#0F5C6E] dark:focus:border-[#38BDF8]"
                />
              </div>
              <button
                type="button"
                onClick={handleCreateClass}
                className="w-full py-1.5 px-2.5 text-xs font-medium rounded-md border border-dashed border-[#0F5C6E]/50 dark:border-[#38BDF8]/50 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/5 dark:hover:bg-[#38BDF8]/10 flex items-center justify-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                New Verb Class
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#E4E1D8]/60 dark:divide-[#252A30]/60">
              {classList.map((cls) => {
                const isSel = activeClass?.id === cls.id;
                const count = classUsageCounts.get(cls.id) || 0;
                return (
                  <button
                    key={cls.id}
                    type="button"
                    onClick={() => {
                      setSelectedClassId(cls.id);
                      if (cls.arity === 4 && testRootText.split('-').length !== 4) {
                        setTestRootText('b-r-b-z');
                        setTestStemName(cls.stems[0] || 'Q-I');
                      } else if (cls.arity === 3 && testRootText.split('-').length !== 3) {
                        setTestRootText('k-t-b');
                        setTestStemName(cls.stems[0] || 'I');
                      }
                    }}
                    className={`w-full text-left px-3 py-2.5 transition-colors flex items-start justify-between gap-2 ${
                      isSel
                        ? 'bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/15 border-l-2 border-l-[#0F5C6E] dark:border-l-[#38BDF8]'
                        : 'hover:bg-stone-50 dark:hover:bg-[#1A1E24]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate font-mono">{cls.id}</div>
                      <div className="text-[11px] text-stone-500 dark:text-stone-400 truncate mt-0.5">
                        {cls.name}
                      </div>
                      <div className="text-[10px] text-stone-400 dark:text-stone-500 mt-0.5 flex items-center gap-1.5">
                        <span>{cls.arity}-rad</span>
                        <span>·</span>
                        <span>{cls.mode === 'js' ? 'JS Rule' : 'Template'}</span>
                      </div>
                    </div>
                    <span className="text-[11px] font-mono tabular-nums text-stone-500 dark:text-stone-400 shrink-0">
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right Class Editor + Live Preview */}
          {activeClass && (
            <div className="flex-1 min-w-0 overflow-y-auto p-5 space-y-5">
              {/* Header + Mode Switcher */}
              <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#E4E1D8] dark:border-[#252A30]">
                <div className="space-y-1 flex-1 min-w-[240px]">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs px-2 py-0.5 rounded bg-stone-100 dark:bg-[#1E2228] border border-[#E4E1D8] dark:border-[#252A30]">
                      {activeClass.id}
                    </span>
                    <input
                      type="text"
                      value={activeClass.name}
                      onChange={(e) => patchActiveClass({ name: e.target.value })}
                      className="text-base font-semibold bg-transparent border-b border-transparent focus:border-[#0F5C6E] dark:focus:border-[#38BDF8] focus:outline-none flex-1"
                    />
                  </div>
                  <input
                    type="text"
                    value={activeClass.description || ''}
                    onChange={(e) => patchActiveClass({ description: e.target.value })}
                    placeholder="Add linguistic notes about this verb class..."
                    className="w-full text-xs text-stone-500 dark:text-stone-400 bg-transparent focus:outline-none"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <div className="flex border border-[#E4E1D8] dark:border-[#252A30] rounded-lg overflow-hidden text-xs">
                    <button
                      type="button"
                      onClick={() => patchActiveClass({ mode: 'template' })}
                      className={`px-2.5 py-1.5 font-medium flex items-center gap-1 ${
                        activeClass.mode === 'template'
                          ? 'bg-[#0F5C6E] text-white dark:bg-[#38BDF8] dark:text-stone-950'
                          : 'bg-white dark:bg-[#15181C] text-stone-600 dark:text-stone-300'
                      }`}
                    >
                      <Layers className="w-3.5 h-3.5" />
                      Visual Templates
                    </button>
                    <button
                      type="button"
                      onClick={() => patchActiveClass({ mode: 'js' })}
                      className={`px-2.5 py-1.5 font-medium flex items-center gap-1 ${
                        activeClass.mode === 'js'
                          ? 'bg-[#0F5C6E] text-white dark:bg-[#38BDF8] dark:text-stone-950'
                          : 'bg-white dark:bg-[#15181C] text-stone-600 dark:text-stone-300'
                      }`}
                    >
                      <Code2 className="w-3.5 h-3.5" />
                      JS Rule Mode
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDuplicateClass(activeClass)}
                    title="Duplicate class"
                    className="p-1.5 rounded-md border border-[#E4E1D8] dark:border-[#252A30] hover:bg-stone-100 dark:hover:bg-[#1E2228]"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteClass(activeClass.id)}
                    title="Delete class"
                    className="p-1.5 rounded-md border border-[#E4E1D8] dark:border-[#252A30] text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Composition, Inheritance, Stem Scope & Radical Remapping */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 p-4 rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]">
                <div className="space-y-2">
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    Arity & Parent Class
                  </label>
                  <div className="flex gap-2">
                    <select
                      value={activeClass.arity}
                      onChange={(e) => patchActiveClass({ arity: Number(e.target.value) })}
                      className="w-24 px-2 py-1.5 text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                    >
                      <option value={3}>3 rad</option>
                      <option value={4}>4 rad</option>
                      <option value={2}>2 rad</option>
                    </select>
                    <select
                      value={activeClass.parentClassId || ''}
                      onChange={(e) => patchActiveClass({ parentClassId: e.target.value || undefined })}
                      className="flex-1 px-2 py-1.5 text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                    >
                      <option value="">No Parent (Standalone)</option>
                      {Object.values(draft.classes)
                        .filter((c) => c.id !== activeClass.id)
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            Inherits: {c.id}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div>
                    <div className="text-[11px] text-stone-500 mb-1">Applies to Stems:</div>
                    <div className="flex flex-wrap gap-1">
                      {draft.stems.map((st) => {
                        const on = (activeClass.stems || []).includes(st);
                        return (
                          <button
                            key={st}
                            type="button"
                            onClick={() => {
                              const next = on
                                ? activeClass.stems.filter((x) => x !== st)
                                : [...activeClass.stems, st];
                              patchActiveClass({ stems: next });
                            }}
                            className={`px-2 py-0.5 text-[11px] font-mono rounded border transition-colors ${
                              on
                                ? 'bg-[#0F5C6E] text-white border-[#0F5C6E] dark:bg-[#38BDF8] dark:text-stone-950 dark:border-[#38BDF8]'
                                : 'border-[#E4E1D8] dark:border-[#252A30] text-stone-500'
                            }`}
                          >
                            {st}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Radical Remapping */}
                <div className="space-y-2">
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    Radical Remapping (before inheritance)
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {Array.from({ length: activeClass.arity }).map((_, idx) => {
                      const val = activeClass.radicalRemap?.[idx];
                      return (
                        <div key={idx} className="flex items-center gap-1.5">
                          <span className="text-xs font-mono text-stone-500 w-7">C{idx + 1}→</span>
                          <input
                            type="text"
                            value={val === undefined ? '' : val}
                            placeholder={`keep {${idx + 1}}`}
                            onChange={(e) => {
                              const next = { ...(activeClass.radicalRemap || {}) };
                              if (e.target.value === '' && val === undefined) return;
                              next[idx] = e.target.value;
                              patchActiveClass({ radicalRemap: next });
                            }}
                            className="flex-1 min-w-0 px-2 py-1 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                          />
                          {val !== undefined && (
                            <button
                              type="button"
                              title="Clear remap (keep original radical)"
                              onClick={() => {
                                const next = { ...(activeClass.radicalRemap || {}) };
                                delete next[idx];
                                patchActiveClass({
                                  radicalRemap: Object.keys(next).length ? next : undefined,
                                });
                              }}
                              className="text-stone-400 hover:text-red-500"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <p className="text-[10px] text-stone-400">
                    e.g. C1→empty string for I-∅, C2→w for II-w/∅, C3→y for III-y/∅.
                  </p>
                </div>

                {/* Stacked Feature Mixins */}
                <div className="space-y-2">
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    Stacked Feature Mixins (applied in order)
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {Object.values(draft.mixins).map((mx) => {
                      const active = (activeClass.mixinIds || []).includes(mx.id);
                      return (
                        <button
                          key={mx.id}
                          type="button"
                          onClick={() => {
                            const cur = activeClass.mixinIds || [];
                            const next = active ? cur.filter((x) => x !== mx.id) : [...cur, mx.id];
                            patchActiveClass({ mixinIds: next });
                          }}
                          className={`px-2 py-1 text-[11px] font-mono rounded border transition-colors ${
                            active
                              ? 'bg-emerald-600/15 border-emerald-600 text-emerald-700 dark:text-emerald-300'
                              : 'border-[#E4E1D8] dark:border-[#252A30] text-stone-500 hover:bg-stone-50 dark:hover:bg-[#1E2228]'
                          }`}
                        >
                          {active ? '✓ ' : '+ '}
                          {mx.id}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Auto-Detection Criteria */}
              <div className="p-4 rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    Auto-Detection Rules (for automatic class assignment)
                  </span>
                  <div className="flex items-center gap-2">
                    <label className="text-[11px] text-stone-500 flex items-center gap-1">
                      Priority
                      <input
                        type="number"
                        value={activeClass.detect?.priority ?? 10}
                        onChange={(e) =>
                          patchActiveClass({
                            detect: {
                              ...(activeClass.detect || { arity: activeClass.arity, stems: activeClass.stems }),
                              priority: Number(e.target.value) || 0,
                            },
                          })
                        }
                        className="w-16 px-1.5 py-0.5 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        const prevDet = activeClass.detect || {
                          arity: activeClass.arity,
                          stems: activeClass.stems,
                          radicalRules: [],
                          priority: 20,
                        };
                        patchActiveClass({
                          detect: {
                            ...prevDet,
                            radicalRules: [
                              ...(prevDet.radicalRules || []),
                              { index: 0, op: 'equals', value: '∅' },
                            ],
                          },
                        });
                      }}
                      className="px-2 py-1 text-[11px] font-medium rounded border border-[#E4E1D8] dark:border-[#252A30] hover:bg-stone-100 dark:hover:bg-[#1E2228] flex items-center gap-1"
                    >
                      <Plus className="w-3 h-3" /> Add Radical Condition
                    </button>
                  </div>
                </div>

                {(activeClass.detect?.radicalRules || []).length === 0 ? (
                  <p className="text-xs text-stone-400">
                    Matches any {activeClass.arity}-radical root on stems ({activeClass.stems.join(', ')}) when no more specific class matches.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {(activeClass.detect?.radicalRules || []).map((rule, rIdx) => (
                      <div key={rIdx} className="flex flex-wrap items-center gap-2 text-xs">
                        <select
                          value={rule.index}
                          onChange={(e) => {
                            const nextRules = [...(activeClass.detect?.radicalRules || [])];
                            nextRules[rIdx] = { ...rule, index: Number(e.target.value) };
                            patchActiveClass({ detect: { ...(activeClass.detect || {}), radicalRules: nextRules } });
                          }}
                          className="px-2 py-1 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] font-mono"
                        >
                          {Array.from({ length: activeClass.arity }).map((_, i) => (
                            <option key={i} value={i}>
                              Radical C{i + 1}
                            </option>
                          ))}
                        </select>
                        <select
                          value={rule.op}
                          onChange={(e) => {
                            const nextRules = [...(activeClass.detect?.radicalRules || [])];
                            nextRules[rIdx] = { ...rule, op: e.target.value as RadicalDetectRule['op'] };
                            patchActiveClass({ detect: { ...(activeClass.detect || {}), radicalRules: nextRules } });
                          }}
                          className="px-2 py-1 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                        >
                          {DETECT_OPS.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                        {rule.op !== 'voiced' && rule.op !== 'unvoiced' && (
                          <input
                            type="text"
                            value={rule.value}
                            onChange={(e) => {
                              const nextRules = [...(activeClass.detect?.radicalRules || [])];
                              nextRules[rIdx] = { ...rule, value: e.target.value };
                              patchActiveClass({ detect: { ...(activeClass.detect || {}), radicalRules: nextRules } });
                            }}
                            className="w-36 px-2 py-1 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] font-mono"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const nextRules = (activeClass.detect?.radicalRules || []).filter((_, i) => i !== rIdx);
                            patchActiveClass({ detect: { ...(activeClass.detect || {}), radicalRules: nextRules } });
                          }}
                          className="text-stone-400 hover:text-red-500 p-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* RULE EDITOR: Visual Template Mode OR Advanced JS Rule Mode */}
              {activeClass.mode === 'template' ? (
                <div className="p-4 rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                      Visual Tense & Inflection Formulas
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {draft.tenses.map((t) => {
                        const hasCustom = Boolean(
                          activeClass.tenseRules[t.id] &&
                            Object.values(activeClass.tenseRules[t.id]).some((v) =>
                              typeof v === 'string' ? v.trim().length > 0 : v && Object.keys(v).length > 0,
                            ),
                        );
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => setSelectedTenseId(t.id)}
                            className={`px-2.5 py-1 text-xs rounded-md border transition-colors ${
                              selectedTenseId === t.id
                                ? 'bg-[#0F5C6E] text-white border-[#0F5C6E] dark:bg-[#38BDF8] dark:text-stone-950 dark:border-[#38BDF8]'
                                : 'border-[#E4E1D8] dark:border-[#252A30] text-stone-600 dark:text-stone-300 hover:bg-stone-50 dark:hover:bg-[#1E2228]'
                            }`}
                          >
                            {t.label}
                            {hasCustom && <span className="ml-1 text-[10px] opacity-80">●</span>}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Clickable Helper Chips */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] bg-[#FAF9F5] dark:bg-[#111315] px-3 py-2 rounded border border-[#E4E1D8] dark:border-[#252A30]">
                    <span className="text-stone-400 mr-1">Insert into Base:</span>
                    {helperSnippets.map((snip) => (
                      <button
                        key={snip}
                        type="button"
                        onClick={() => insertHelperIntoField('base', snip)}
                        className="px-1.5 py-0.5 font-mono rounded bg-white dark:bg-[#1A1E24] border border-[#E4E1D8] dark:border-[#252A30] hover:border-[#0F5C6E] dark:hover:border-[#38BDF8]"
                      >
                        {snip}
                      </button>
                    ))}
                  </div>

                  {activeTenseDef && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-medium mb-1">
                          {activeTenseDef.label} Base Formula{' '}
                          <span className="text-[11px] text-stone-400 font-normal">
                            ({activeTenseDef.kind === 'tense_level' ? 'final invariant form' : `referenced as {tense:${activeTenseDef.id}}`})
                          </span>
                        </label>
                        <input
                          type="text"
                          value={activeTenseRule.base || ''}
                          onChange={(e) => patchActiveClassTenseRule(activeTenseDef.id, { base: e.target.value })}
                          placeholder="Leave blank to inherit from parent/mixins"
                          className="w-full px-2.5 py-1.5 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                        />
                      </div>

                      {activeTenseDef.kind === 'inflected' && (
                        <div>
                          <label className="block text-xs font-medium mb-1">
                            Default Conjugated Formula{' '}
                            <span className="text-[11px] text-stone-400 font-normal">
                              ({activeTenseDef.id}_base)
                            </span>
                          </label>
                          <input
                            type="text"
                            value={activeTenseRule.defaultForm || ''}
                            onChange={(e) => patchActiveClassTenseRule(activeTenseDef.id, { defaultForm: e.target.value })}
                            placeholder='e.g. s({tense:past}, -1) + {affix:lamadPersonal}'
                            className="w-full px-2.5 py-1.5 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                          />
                        </div>
                      )}

                      {activeTenseDef.supportsObjectSuffixes && (
                        <div>
                          <label className="block text-xs font-medium mb-1">
                            Object Suffix Formula{' '}
                            <span className="text-[11px] text-stone-400 font-normal">
                              (uses {'{form}'}, {'{affix:objectL}'}, {'{affix:objectE}'})
                            </span>
                          </label>
                          <input
                            type="text"
                            value={activeTenseRule.objectForm || ''}
                            onChange={(e) => patchActiveClassTenseRule(activeTenseDef.id, { objectForm: e.target.value })}
                            placeholder='e.g. {form} + {affix:objectL}'
                            className="w-full px-2.5 py-1.5 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                          />
                        </div>
                      )}

                      {activeTenseDef.supportsNegation && (
                        <div>
                          <label className="block text-xs font-medium mb-1">
                            Negation Formula{' '}
                            <span className="text-[11px] text-stone-400 font-normal">
                              (uses {'{form}'}, {'{form:irr}'})
                            </span>
                          </label>
                          <input
                            type="text"
                            value={activeTenseRule.negationForm || ''}
                            onChange={(e) => patchActiveClassTenseRule(activeTenseDef.id, { negationForm: e.target.value })}
                            placeholder='e.g. "la " + {form}'
                            className="w-full px-2.5 py-1.5 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {/* Subgroup Overrides (_f_base, _pl_base, etc.) & Slot Overrides (_m_3s, _3p, _2p) */}
                  {activeTenseDef && activeTenseDef.kind === 'inflected' && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-[#E4E1D8] dark:border-[#252A30]">
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium">Subgroup Overrides (by morph tag e.g. f, pl)</span>
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              value={newSubgroupTag}
                              onChange={(e) => setNewSubgroupTag(e.target.value)}
                              className="w-12 px-1.5 py-0.5 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const tag = newSubgroupTag.trim();
                                if (!tag) return;
                                patchActiveClassTenseRule(activeTenseDef.id, {
                                  subgroupForms: { ...(activeTenseRule.subgroupForms || {}), [tag]: '' },
                                });
                              }}
                              className="px-2 py-0.5 text-[11px] rounded border border-[#E4E1D8] dark:border-[#252A30] hover:bg-stone-100 dark:hover:bg-[#1E2228]"
                            >
                              + Tag
                            </button>
                          </div>
                        </div>
                        {Object.entries(activeTenseRule.subgroupForms || {}).map(([tag, expr]) => (
                          <div key={tag} className="flex items-center gap-2">
                            <span className="text-xs font-mono text-stone-500 w-20 shrink-0">_{tag}_base</span>
                            <input
                              type="text"
                              value={expr}
                              onChange={(e) =>
                                patchActiveClassTenseRule(activeTenseDef.id, {
                                  subgroupForms: { ...(activeTenseRule.subgroupForms || {}), [tag]: e.target.value },
                                })
                              }
                              className="flex-1 px-2 py-1 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const next = { ...(activeTenseRule.subgroupForms || {}) };
                                delete next[tag];
                                patchActiveClassTenseRule(activeTenseDef.id, { subgroupForms: next });
                              }}
                              className="text-stone-400 hover:text-red-500"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium">Exact Morph Slot Overrides</span>
                          <div className="flex items-center gap-1">
                            <select
                              value={newSlotMorphId}
                              onChange={(e) => setNewSlotMorphId(e.target.value)}
                              className="px-1.5 py-0.5 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                            >
                              {draft.morphs.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.id} ({m.label})
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={() => {
                                patchActiveClassTenseRule(activeTenseDef.id, {
                                  slotForms: { ...(activeTenseRule.slotForms || {}), [newSlotMorphId]: '' },
                                });
                              }}
                              className="px-2 py-0.5 text-[11px] rounded border border-[#E4E1D8] dark:border-[#252A30] hover:bg-stone-100 dark:hover:bg-[#1E2228]"
                            >
                              + Slot
                            </button>
                          </div>
                        </div>
                        {Object.entries(activeTenseRule.slotForms || {}).map(([mId, expr]) => (
                          <div key={mId} className="flex items-center gap-2">
                            <span className="text-xs font-mono text-stone-500 w-20 shrink-0">_{mId}</span>
                            <input
                              type="text"
                              value={expr}
                              onChange={(e) =>
                                patchActiveClassTenseRule(activeTenseDef.id, {
                                  slotForms: { ...(activeTenseRule.slotForms || {}), [mId]: e.target.value },
                                })
                              }
                              className="flex-1 px-2 py-1 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const next = { ...(activeTenseRule.slotForms || {}) };
                                delete next[mId];
                                patchActiveClassTenseRule(activeTenseDef.id, { slotForms: next });
                              }}
                              className="text-stone-400 hover:text-red-500"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                /* ADVANCED JS RULE MODE */
                <div className="p-4 rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">Advanced JavaScript Rule Body</span>
                    <span className="text-[11px] text-stone-500 font-mono">
                      Available: templates, [I, II, III, IV], s(), l(), replaceIndex(), affixes, VOWELS, VOICED, UNVOICED, parent(), applyMixin()
                    </span>
                  </div>
                  <textarea
                    rows={12}
                    spellCheck={false}
                    value={activeClass.jsCode || ''}
                    onChange={(e) => patchActiveClass({ jsCode: e.target.value })}
                    placeholder={`// Example (same style as your Naghada script):\n// templates.irr = () => \`\${I}a\${II}e\`;\n// templates.irr_f_base = ({ copula }) => \`\${I}a\${II}y\` + s(copula, 0);\n// templates.past = () => replaceIndex(templates.perf(), "i", "ə", -1);\n// templates.ger = () => templates.pres() + "é";`}
                    className="w-full p-3 text-xs font-mono leading-relaxed rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] focus:outline-none focus:border-[#0F5C6E] dark:focus:border-[#38BDF8]"
                  />
                </div>
              )}

              {/* LIVE PARADIGM PREVIEW */}
              <div className="p-4 rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Sparkles className="w-4 h-4 text-[#0F5C6E] dark:text-[#38BDF8]" />
                    <span className="text-xs font-semibold">Live Preview</span>
                    <input
                      type="text"
                      value={testRootText}
                      onChange={(e) => setTestRootText(e.target.value)}
                      placeholder="k-t-b"
                      className="w-32 px-2 py-1 text-xs font-lang rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                    />
                    {matchingSampleRoots.length > 0 && (
                      <select
                        value=""
                        onChange={(e) => {
                          if (e.target.value) setTestRootText(e.target.value);
                        }}
                        className="px-2 py-1 text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                      >
                        <option value="">Pick glossary root ({matchingSampleRoots.length})…</option>
                        {matchingSampleRoots.map((r) => (
                          <option key={r.id} value={r.root}>
                            {r.root} ({r.id})
                          </option>
                        ))}
                      </select>
                    )}
                    <select
                      value={testStemName}
                      onChange={(e) => setTestStemName(e.target.value)}
                      className="px-2 py-1 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                    >
                      {draft.stems.map((st) => (
                        <option key={st} value={st}>
                          Stem {st}
                        </option>
                      ))}
                    </select>
                    {mergedGroupForTestStem && (
                      <span className="text-[11px] font-mono text-[#0F5C6E] dark:text-[#38BDF8]">
                        ({mergedGroupForTestStem.label} phonetically merged)
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 text-xs">
                    <label className="flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={previewNegated}
                        onChange={(e) => setPreviewNegated(e.target.checked)}
                      />
                      Negated
                    </label>
                    <select
                      value={previewObjMorph}
                      onChange={(e) => setPreviewObjMorph(e.target.value)}
                      className="px-2 py-1 text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                    >
                      <option value="">Object: None</option>
                      {Object.entries(draft.affixTables.objectL?.values || {}).map(([mId, suf]) => (
                        <option key={mId} value={mId}>
                          Obj {mId} ({suf ? `-${suf}` : '∅'})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {liveEval?.error && (
                  <div className="p-2.5 text-xs rounded bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 font-mono">
                    {liveEval.error}
                  </div>
                )}

                {liveEval && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-[#E4E1D8] dark:border-[#252A30] text-left text-[11px] text-stone-500">
                          <th className="py-1.5 pr-3 font-medium">Tense / Form</th>
                          <th className="py-1.5 pr-3 font-medium">Base</th>
                          <th className="py-1.5 font-medium">
                            {previewNegated || previewObjMorph
                              ? `Showing Only: ${[
                                  previewNegated ? 'Negated' : '',
                                  previewObjMorph ? `Object ${previewObjMorph}` : '',
                                ]
                                  .filter(Boolean)
                                  .join(' + ')}`
                              : 'Generated Virtual Forms (with deterministic IDs)'}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E4E1D8]/60 dark:divide-[#252A30]/60">
                        {draft.tenses.map((tDef) => {
                          const tForms = liveEval.forms.filter((f) => {
                            if (f.tenseId !== tDef.id) return false;
                            if (previewNegated && !f.negated) return false;
                            if (!previewNegated && f.negated) return false;
                            if (previewObjMorph && f.objectMorphId !== previewObjMorph) return false;
                            if (!previewObjMorph && f.objectMorphId) return false;
                            return true;
                          });
                          if ((previewNegated || previewObjMorph) && tForms.length === 0) return null;
                          return (
                            <tr key={tDef.id} className="align-top">
                              <td className="py-2 pr-3 whitespace-nowrap font-medium">{tDef.label}</td>
                              <td className="py-2 pr-3 font-lang text-stone-500 whitespace-nowrap">
                                {liveEval.tenseBases[tDef.id] || '—'}
                              </td>
                              <td className="py-2">
                                <div className="flex flex-wrap gap-1.5">
                                  {tForms.length === 0 ? (
                                    <span className="text-stone-400">—</span>
                                  ) : (
                                    tForms.map((f) => {
                                      const demoId = buildVirtualVerbFormId('r0001', 's0001', f.slotKey);
                                      return (
                                        <span
                                          key={f.slotKey}
                                          title={`Deterministic ID: ${demoId}`}
                                          className={`inline-flex items-baseline gap-1 px-2 py-0.5 rounded border text-xs ${
                                            f.error
                                              ? 'border-red-300 bg-red-50 text-red-700'
                                              : 'border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]'
                                          }`}
                                        >
                                          <span className="text-[10px] font-mono text-stone-400">
                                            {f.slotKey}
                                          </span>
                                          <span className="font-lang font-medium">
                                            {f.error ? 'ERR' : f.surface}
                                          </span>
                                        </span>
                                      );
                                    })
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: REUSABLE MIXINS */}
      {subTab === 'mixins' && (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <aside className="w-64 shrink-0 border-r border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] flex flex-col">
            <div className="p-3 border-b border-[#E4E1D8] dark:border-[#252A30]">
              <button
                type="button"
                onClick={() => {
                  const id = `mixin_${Object.keys(draft.mixins).length + 1}`;
                  updateDraft((prev) => {
                    prev.mixins[id] = {
                      id,
                      name: `Feature Mixin ${Object.keys(prev.mixins).length + 1}`,
                      description: 'Reusable phonological or weak-radical override layer',
                      arity: 3,
                      mode: 'template',
                      tenseRules: {},
                    };
                    return prev;
                  });
                  setSelectedMixinId(id);
                }}
                className="w-full py-1.5 px-2.5 text-xs font-medium rounded-md border border-dashed border-[#0F5C6E]/50 dark:border-[#38BDF8]/50 text-[#0F5C6E] dark:text-[#38BDF8] flex items-center justify-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" /> New Feature Mixin
              </button>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-[#E4E1D8]/60 dark:divide-[#252A30]/60">
              {Object.values(draft.mixins).map((mx) => (
                <button
                  key={mx.id}
                  type="button"
                  onClick={() => setSelectedMixinId(mx.id)}
                  className={`w-full text-left px-3 py-2.5 ${
                    activeMixin?.id === mx.id
                      ? 'bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/15 border-l-2 border-l-[#0F5C6E] dark:border-l-[#38BDF8]'
                      : 'hover:bg-stone-50 dark:hover:bg-[#1A1E24]'
                  }`}
                >
                  <div className="text-xs font-semibold font-mono">{mx.id}</div>
                  <div className="text-[11px] text-stone-500 truncate">{mx.name}</div>
                </button>
              ))}
            </div>
          </aside>

          {activeMixin && (
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#E4E1D8] dark:border-[#252A30]">
                <div className="flex-1">
                  <input
                    type="text"
                    value={activeMixin.name}
                    onChange={(e) =>
                      updateDraft((prev) => {
                        prev.mixins[activeMixin.id].name = e.target.value;
                        return prev;
                      })
                    }
                    className="text-base font-semibold bg-transparent focus:outline-none w-full"
                  />
                  <input
                    type="text"
                    value={activeMixin.description || ''}
                    onChange={(e) =>
                      updateDraft((prev) => {
                        prev.mixins[activeMixin.id].description = e.target.value;
                        return prev;
                      })
                    }
                    placeholder="Description..."
                    className="text-xs text-stone-500 bg-transparent focus:outline-none w-full"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={activeMixin.mode}
                    onChange={(e) =>
                      updateDraft((prev) => {
                        prev.mixins[activeMixin.id].mode = e.target.value as 'template' | 'js';
                        return prev;
                      })
                    }
                    className="px-2 py-1 text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                  >
                    <option value="template">Visual Template</option>
                    <option value="js">JS Rule Mode</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      updateDraft((prev) => {
                        delete prev.mixins[activeMixin.id];
                        return prev;
                      });
                    }}
                    className="p-1.5 rounded border border-[#E4E1D8] dark:border-[#252A30] text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {activeMixin.mode === 'js' ? (
                <textarea
                  rows={12}
                  spellCheck={false}
                  value={activeMixin.jsCode || ''}
                  onChange={(e) =>
                    updateDraft((prev) => {
                      prev.mixins[activeMixin.id].jsCode = e.target.value;
                      return prev;
                    })
                  }
                  placeholder='// Example:\n// templates.pres = () => `i${II}a${III}`;'
                  className="w-full p-3 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                />
              ) : (
                <div className="space-y-3">
                  {draft.tenses.map((t) => {
                    const rule = activeMixin.tenseRules[t.id] || {};
                    return (
                      <div
                        key={t.id}
                        className="p-3 rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] grid grid-cols-1 md:grid-cols-3 gap-2 items-center"
                      >
                        <div className="text-xs font-medium">
                          {t.label} <span className="font-mono text-[10px] text-stone-400">({t.id})</span>
                        </div>
                        <input
                          type="text"
                          value={rule.base || ''}
                          placeholder="Base override..."
                          onChange={(e) =>
                            updateDraft((prev) => {
                              const mx = prev.mixins[activeMixin.id];
                              mx.tenseRules[t.id] = { ...(mx.tenseRules[t.id] || {}), base: e.target.value };
                              return prev;
                            })
                          }
                          className="px-2 py-1 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                        />
                        <input
                          type="text"
                          value={rule.defaultForm || ''}
                          placeholder="Default form override..."
                          onChange={(e) =>
                            updateDraft((prev) => {
                              const mx = prev.mixins[activeMixin.id];
                              mx.tenseRules[t.id] = { ...(mx.tenseRules[t.id] || {}), defaultForm: e.target.value };
                              return prev;
                            })
                          }
                          className="px-2 py-1 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: TENSES, MORPHS & PHONETIC STEM MERGERS */}
      {subTab === 'tenses' && (
        <div className="flex-1 overflow-y-auto p-5 space-y-6 max-w-5xl">
          {/* Phonetic Stem Mergers (I ≡ II) */}
          <section className="p-4 rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold flex items-center gap-1.5">
                  <Link2 className="w-4 h-4 text-[#0F5C6E] dark:text-[#38BDF8]" />
                  Phonetic Stem Mergers (e.g. Stem I ≡ Stem II)
                </h3>
                <p className="text-xs text-stone-500 dark:text-stone-400">
                  Merged stems share phonetic verb classes and pronunciation across all words while keeping separate semantic meanings, deterministic IDs, and meaning-disambiguated audio cuts.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  updateDraft((prev) => {
                    prev.phoneticMergers.push({
                      id: `merge_${Date.now().toString().slice(-4)}`,
                      label: 'Q-I ≡ Q-II',
                      stems: ['Q-I', 'Q-II'],
                      description: 'Custom phonetic stem merger',
                      enabled: true,
                    });
                    return prev;
                  })
                }
                className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-[#E4E1D8] dark:border-[#252A30] hover:bg-stone-100 dark:hover:bg-[#1E2228] flex items-center gap-1 shrink-0"
              >
                <Plus className="w-3.5 h-3.5" /> Add Merger
              </button>
            </div>

            <div className="space-y-2">
              {draft.phoneticMergers.map((mg: PhoneticStemMerger, idx: number) => (
                <div
                  key={mg.id}
                  className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <input
                      type="checkbox"
                      checked={mg.enabled}
                      onChange={(e) =>
                        updateDraft((prev) => {
                          prev.phoneticMergers[idx].enabled = e.target.checked;
                          return prev;
                        })
                      }
                    />
                    <input
                      type="text"
                      value={mg.label}
                      onChange={(e) =>
                        updateDraft((prev) => {
                          prev.phoneticMergers[idx].label = e.target.value;
                          return prev;
                        })
                      }
                      className="w-24 px-2 py-1 text-xs font-mono font-semibold rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                    />
                    <div className="flex flex-wrap gap-1">
                      {draft.stems.map((st) => {
                        const included = mg.stems.includes(st);
                        return (
                          <button
                            key={st}
                            type="button"
                            onClick={() =>
                              updateDraft((prev) => {
                                const cur = prev.phoneticMergers[idx].stems;
                                prev.phoneticMergers[idx].stems = included
                                  ? cur.filter((x) => x !== st)
                                  : [...cur, st];
                                return prev;
                              })
                            }
                            className={`px-2 py-0.5 text-[11px] font-mono rounded border ${
                              included
                                ? 'bg-[#0F5C6E] text-white border-[#0F5C6E] dark:bg-[#38BDF8] dark:text-stone-950'
                                : 'border-[#E4E1D8] dark:border-[#252A30] text-stone-500'
                            }`}
                          >
                            {st}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      updateDraft((prev) => {
                        prev.phoneticMergers = prev.phoneticMergers.filter((_, i) => i !== idx);
                        return prev;
                      })
                    }
                    className="text-stone-400 hover:text-red-500 p-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </section>

          {/* Editable Tenses & Verbal Categories */}
          <section className="p-4 rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold">Tenses & Verbal Forms (Add, Edit, Reorder, or Remove)</h3>
                <p className="text-xs text-stone-500 dark:text-stone-400">
                  Define Naghada&apos;s exact tense inventory — derive any new tense from an existing tense + suffix or build from scratch.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAddingTense((v) => !v)}
                className="px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#0F5C6E] text-white dark:bg-[#38BDF8] dark:text-stone-950 flex items-center gap-1 shrink-0"
              >
                <Plus className="w-3.5 h-3.5" /> Add Tense / Form
              </button>
            </div>

            {addingTense && (
              <div className="p-3 rounded-lg border border-[#0F5C6E]/40 dark:border-[#38BDF8]/40 bg-[#0F5C6E]/5 dark:bg-[#38BDF8]/10 grid grid-cols-1 md:grid-cols-6 gap-2 items-end">
                <div>
                  <label className="block text-[10px] font-semibold text-stone-500 mb-0.5">Slug ID</label>
                  <input
                    type="text"
                    value={newTenseDraft.id}
                    onChange={(e) => setNewTenseDraft((d) => ({ ...d, id: e.target.value }))}
                    placeholder="pluperf"
                    className="w-full px-2 py-1 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold text-stone-500 mb-0.5">Label</label>
                  <input
                    type="text"
                    value={newTenseDraft.label}
                    onChange={(e) => setNewTenseDraft((d) => ({ ...d, label: e.target.value }))}
                    placeholder="Pluperfect"
                    className="w-full px-2 py-1 text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold text-stone-500 mb-0.5">Kind</label>
                  <select
                    value={newTenseDraft.kind}
                    onChange={(e) => setNewTenseDraft((d) => ({ ...d, kind: e.target.value as 'inflected' | 'tense_level' }))}
                    className="w-full px-2 py-1 text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                  >
                    <option value="inflected">Inflected (person/num)</option>
                    <option value="tense_level">Invariant (single form)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-semibold text-stone-500 mb-0.5">Derive from Tense</label>
                  <select
                    value={newTenseDraft.deriveFromTense}
                    onChange={(e) => setNewTenseDraft((d) => ({ ...d, deriveFromTense: e.target.value }))}
                    className="w-full px-2 py-1 text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                  >
                    <option value="">(None / custom)</option>
                    {draft.tenses.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label} ({t.id})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-semibold text-stone-500 mb-0.5">+ Suffix</label>
                  <input
                    type="text"
                    value={newTenseDraft.deriveSuffix}
                    onChange={(e) => setNewTenseDraft((d) => ({ ...d, deriveSuffix: e.target.value }))}
                    placeholder="wa"
                    className="w-full px-2 py-1 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleAddTense}
                  className="px-3 py-1.5 text-xs font-semibold rounded bg-[#0F5C6E] text-white dark:bg-[#38BDF8] dark:text-stone-950"
                >
                  Create
                </button>
              </div>
            )}

            <div className="divide-y divide-[#E4E1D8]/70 dark:divide-[#252A30]/70">
              {draft.tenses.map((t, idx) => (
                <div key={t.id} className="py-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-stone-100 dark:bg-[#1E2228]">
                        {t.id}
                      </span>
                      <input
                        type="text"
                        value={t.label}
                        onChange={(e) =>
                          updateDraft((prev) => {
                            prev.tenses[idx].label = e.target.value;
                            return prev;
                          })
                        }
                        className="px-2 py-0.5 text-xs font-semibold rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                      />
                      <select
                        value={t.kind}
                        onChange={(e) =>
                          updateDraft((prev) => {
                            prev.tenses[idx].kind = e.target.value as 'inflected' | 'tense_level';
                            return prev;
                          })
                        }
                        className="px-2 py-0.5 text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                      >
                        <option value="inflected">Inflected</option>
                        <option value="tense_level">Invariant</option>
                      </select>
                      <select
                        value={t.group}
                        onChange={(e) =>
                          updateDraft((prev) => {
                            prev.tenses[idx].group = e.target.value;
                            return prev;
                          })
                        }
                        className="px-2 py-0.5 text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                      >
                        <option value="core">Core Tense</option>
                        <option value="derived">Derived Tense</option>
                        <option value="nominal">Nominal / Verbal</option>
                      </select>
                      <label className="text-[11px] flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={t.supportsObjectSuffixes}
                          onChange={(e) =>
                            updateDraft((prev) => {
                              prev.tenses[idx].supportsObjectSuffixes = e.target.checked;
                              return prev;
                            })
                          }
                        />
                        Obj
                      </label>
                      <label className="text-[11px] flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={t.supportsNegation}
                          onChange={(e) =>
                            updateDraft((prev) => {
                              prev.tenses[idx].supportsNegation = e.target.checked;
                              return prev;
                            })
                          }
                        />
                        Neg
                      </label>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() =>
                          updateDraft((prev) => {
                            const [item] = prev.tenses.splice(idx, 1);
                            prev.tenses.splice(idx - 1, 0, item);
                            return prev;
                          })
                        }
                        className="p-1 text-stone-400 hover:text-stone-700 disabled:opacity-30"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === draft.tenses.length - 1}
                        onClick={() =>
                          updateDraft((prev) => {
                            const [item] = prev.tenses.splice(idx, 1);
                            prev.tenses.splice(idx + 1, 0, item);
                            return prev;
                          })
                        }
                        className="p-1 text-stone-400 hover:text-stone-700 disabled:opacity-30"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateDraft((prev) => {
                            prev.tenses = prev.tenses.filter((x) => x.id !== t.id);
                            return prev;
                          })
                        }
                        className="p-1 text-stone-400 hover:text-red-500"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {t.kind === 'inflected' && (
                    <div className="flex flex-wrap gap-1 pl-1">
                      {draft.morphs.map((m) => {
                        const on = t.morphIds.includes(m.id);
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() =>
                              updateDraft((prev) => {
                                const cur = prev.tenses[idx].morphIds;
                                prev.tenses[idx].morphIds = on
                                  ? cur.filter((x) => x !== m.id)
                                  : [...cur, m.id];
                                return prev;
                              })
                            }
                            className={`px-1.5 py-0.5 text-[10px] font-mono rounded border ${
                              on
                                ? 'bg-[#0F5C6E]/15 border-[#0F5C6E] text-[#0F5C6E] dark:bg-[#38BDF8]/15 dark:border-[#38BDF8] dark:text-[#38BDF8]'
                                : 'border-[#E4E1D8] dark:border-[#252A30] text-stone-400'
                            }`}
                          >
                            {m.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>

          {/* Morph Slots */}
          <section className="p-4 rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Person / Gender / Number Morph Slots</h3>
              <button
                type="button"
                onClick={() =>
                  updateDraft((prev) => {
                    const n = prev.morphs.length + 1;
                    prev.morphs.push({ id: `m_${n}`, slug: `m${n}`, label: `Slot ${n}`, tags: [] });
                    return prev;
                  })
                }
                className="px-2.5 py-1 text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] flex items-center gap-1"
              >
                <Plus className="w-3 h-3" /> Add Morph
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {draft.morphs.map((m: GrammarMorphDef, idx: number) => (
                <div
                  key={m.id}
                  className="flex items-center gap-1.5 p-2 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] text-xs"
                >
                  <span className="font-mono text-stone-500 w-12 shrink-0">{m.id}</span>
                  <input
                    type="text"
                    value={m.slug}
                    title="ID slug (e.g. 3ms)"
                    onChange={(e) =>
                      updateDraft((prev) => {
                        prev.morphs[idx].slug = e.target.value;
                        return prev;
                      })
                    }
                    className="w-14 px-1.5 py-0.5 font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                  />
                  <input
                    type="text"
                    value={m.label}
                    title="Display label"
                    onChange={(e) =>
                      updateDraft((prev) => {
                        prev.morphs[idx].label = e.target.value;
                        return prev;
                      })
                    }
                    className="w-16 px-1.5 py-0.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                  />
                  <input
                    type="text"
                    value={m.tags.join(',')}
                    title="Subgroup tags (comma separated e.g. 3,f,sg)"
                    onChange={(e) =>
                      updateDraft((prev) => {
                        prev.morphs[idx].tags = e.target.value
                          .split(',')
                          .map((x) => x.trim())
                          .filter(Boolean);
                        return prev;
                      })
                    }
                    placeholder="tags: f,sg"
                    className="flex-1 min-w-0 px-1.5 py-0.5 font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      updateDraft((prev) => {
                        prev.morphs = prev.morphs.filter((_, i) => i !== idx);
                        return prev;
                      })
                    }
                    className="text-stone-400 hover:text-red-500"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 4: PHONOLOGY & AFFIX TABLES */}
      {subTab === 'phonology' && (
        <div className="flex-1 overflow-y-auto p-5 space-y-6 max-w-5xl">
          <section className="p-4 rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] space-y-3">
            <h3 className="text-sm font-semibold">Editable Phonology Sets (Drive s()/stress(), l()/lengthen(), isVoiced(), isUnvoiced())</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block text-[11px] font-medium text-stone-500 mb-1">VOWELS (space/comma separated)</label>
                <input
                  type="text"
                  value={draft.phonology.vowels.join(' ')}
                  onChange={(e) =>
                    updateDraft((prev) => {
                      prev.phonology.vowels = e.target.value.split(/[\s,]+/).filter(Boolean);
                      return prev;
                    })
                  }
                  className="w-full px-2.5 py-1.5 font-lang rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-stone-500 mb-1">UNVOICED CONSONANTS</label>
                <input
                  type="text"
                  value={draft.phonology.unvoiced.join(' ')}
                  onChange={(e) =>
                    updateDraft((prev) => {
                      prev.phonology.unvoiced = e.target.value.split(/[\s,]+/).filter(Boolean);
                      return prev;
                    })
                  }
                  className="w-full px-2.5 py-1.5 font-lang rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-stone-500 mb-1">VOICED CONSONANTS</label>
                <input
                  type="text"
                  value={draft.phonology.voiced.join(' ')}
                  onChange={(e) =>
                    updateDraft((prev) => {
                      prev.phonology.voiced = e.target.value.split(/[\s,]+/).filter(Boolean);
                      return prev;
                    })
                  }
                  className="w-full px-2.5 py-1.5 font-lang rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                />
              </div>
            </div>
          </section>

          {/* Stress Orthography, Suffix Joiners / Hyphenation & Assimilation Rules */}
          {(() => {
            const joiners = {
              ...createDefaultSuffixJoiners(),
              ...(draft.phonology.suffixJoiners || {}),
            };
            const assimilations: AssimilationRule[] = Array.isArray(draft.phonology.assimilations)
              ? draft.phonology.assimilations
              : createDefaultAssimilationRules();
            const dropFinal = draft.phonology.dropFinalStress !== false;
            const liveHelpers = createPhonologyHelpers(draft.phonology);
            const sampleStandalone = dropFinal
              ? liveHelpers.dropFinalStress(liveHelpers.applyAssimilations(sandhiSampleStem, { context: 'suffix' }))
              : liveHelpers.applyAssimilations(sandhiSampleStem, { context: 'suffix' });
            const sampleJoinedRaw = liveHelpers.joinObj(sandhiSampleStem, sandhiSampleSuffix);
            const sampleJoined = dropFinal ? liveHelpers.dropFinalStress(sampleJoinedRaw) : sampleJoinedRaw;
            const maqrexExampleRaw = liveHelpers.joinObj('maqrḗxwa', 'lan');
            const maqrexExample = dropFinal ? liveHelpers.dropFinalStress(maqrexExampleRaw) : maqrexExampleRaw;
            const axlenExampleRaw = liveHelpers.joinObj('axlén', 'la');
            const axlenExample = dropFinal ? liveHelpers.dropFinalStress(axlenExampleRaw) : axlenExampleRaw;

            return (
              <section className="p-4 rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold">
                      Stress Orthography, Suffix Hyphenation &amp; Assimilation Rules
                    </h3>
                    <p className="text-xs text-stone-500 dark:text-stone-400">
                      Control word-final stress dropping, whether suffixes join with a hyphen (e.g.{' '}
                      <span className="font-lang">maqrḗxwa-lan</span> vs{' '}
                      <span className="font-lang">maqrḗxwalan</span>), and ordered sandhi rules (e.g.{' '}
                      <span className="font-lang">axlén + la → axlénna</span>).
                    </p>
                  </div>
                </div>

                {/* Final Stress + Suffix Joiners */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] space-y-2.5">
                    <div className="font-semibold text-stone-700 dark:text-stone-200">Stress Marking</div>
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={dropFinal}
                        onChange={(e) =>
                          updateDraft((prev) => {
                            prev.phonology.dropFinalStress = e.target.checked;
                            return prev;
                          })
                        }
                        className="mt-0.5 accent-[#0F5C6E]"
                      />
                      <span>
                        <span className="font-medium">Drop stress mark on final syllable</span>
                        <span className="block text-[11px] text-stone-500">
                          Final stress is unmarked by default (<span className="font-lang">axlén → axlen</span>), while
                          non-final stress stays marked when suffixes attach (
                          <span className="font-lang">{axlenExample}</span>).
                        </span>
                      </span>
                    </label>
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={joiners.assimilateAcrossHyphen}
                        onChange={(e) =>
                          updateDraft((prev) => {
                            prev.phonology.suffixJoiners = {
                              ...createDefaultSuffixJoiners(),
                              ...(prev.phonology.suffixJoiners || {}),
                              assimilateAcrossHyphen: e.target.checked,
                            };
                            return prev;
                          })
                        }
                        className="mt-0.5 accent-[#0F5C6E]"
                      />
                      <span>
                        <span className="font-medium">Assimilate across hyphen boundary</span>
                        <span className="block text-[11px] text-stone-500">
                          When hyphenated, assimilated clusters fuse (<span className="font-lang">axlén-la → axlénna</span>)
                          while non-assimilating forms keep the hyphen (<span className="font-lang">maqrḗxwa-lan</span>).
                        </span>
                      </span>
                    </label>
                  </div>

                  <div className="p-3 rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] space-y-2.5">
                    <div className="font-semibold text-stone-700 dark:text-stone-200">
                      Suffix Joiner / Hyphenation Policy
                    </div>
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] text-stone-600 dark:text-stone-300">Object Suffixes:</span>
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              updateDraft((prev) => {
                                prev.phonology.suffixJoiners = {
                                  ...createDefaultSuffixJoiners(),
                                  ...(prev.phonology.suffixJoiners || {}),
                                  objectSuffix: '',
                                };
                                return prev;
                              })
                            }
                            className={`px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                              joiners.objectSuffix === ''
                                ? 'bg-[#0F5C6E] text-white border-[#0F5C6E] dark:bg-[#38BDF8] dark:text-stone-950'
                                : 'border-[#E4E1D8] dark:border-[#252A30]'
                            }`}
                          >
                            Joined (<span className="font-lang">maqrḗxwalan</span>)
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateDraft((prev) => {
                                prev.phonology.suffixJoiners = {
                                  ...createDefaultSuffixJoiners(),
                                  ...(prev.phonology.suffixJoiners || {}),
                                  objectSuffix: '-',
                                };
                                return prev;
                              })
                            }
                            className={`px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                              joiners.objectSuffix === '-'
                                ? 'bg-[#0F5C6E] text-white border-[#0F5C6E] dark:bg-[#38BDF8] dark:text-stone-950'
                                : 'border-[#E4E1D8] dark:border-[#252A30]'
                            }`}
                          >
                            Hyphen (<span className="font-lang">maqrḗxwa-lan</span>)
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        <label className="block text-[10.5px]">
                          <span className="block text-stone-500 mb-0.5">Derived (-wa) joiner</span>
                          <input
                            type="text"
                            value={joiners.derivedSuffix}
                            onChange={(e) =>
                              updateDraft((prev) => {
                                prev.phonology.suffixJoiners = {
                                  ...createDefaultSuffixJoiners(),
                                  ...(prev.phonology.suffixJoiners || {}),
                                  derivedSuffix: e.target.value,
                                };
                                return prev;
                              })
                            }
                            placeholder="empty or -"
                            className="w-full px-2 py-1 font-mono text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                          />
                        </label>
                        <label className="block text-[10.5px]">
                          <span className="block text-stone-500 mb-0.5">Object joiner</span>
                          <input
                            type="text"
                            value={joiners.objectSuffix}
                            onChange={(e) =>
                              updateDraft((prev) => {
                                prev.phonology.suffixJoiners = {
                                  ...createDefaultSuffixJoiners(),
                                  ...(prev.phonology.suffixJoiners || {}),
                                  objectSuffix: e.target.value,
                                };
                                return prev;
                              })
                            }
                            placeholder="empty or -"
                            className="w-full px-2 py-1 font-mono text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                          />
                        </label>
                        <label className="block text-[10.5px]">
                          <span className="block text-stone-500 mb-0.5">Negation sep</span>
                          <input
                            type="text"
                            value={joiners.negationPrefix}
                            onChange={(e) =>
                              updateDraft((prev) => {
                                prev.phonology.suffixJoiners = {
                                  ...createDefaultSuffixJoiners(),
                                  ...(prev.phonology.suffixJoiners || {}),
                                  negationPrefix: e.target.value,
                                };
                                return prev;
                              })
                            }
                            placeholder="space or -"
                            className="w-full px-2 py-1 font-mono text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                          />
                        </label>
                      </div>
                      <div className="text-[11px] text-stone-500 flex flex-wrap gap-3 pt-0.5">
                        <span>
                          Live: <strong className="font-lang text-stone-800 dark:text-stone-100">{axlenExample}</strong>
                        </span>
                        <span>
                          Live: <strong className="font-lang text-stone-800 dark:text-stone-100">{maqrexExample}</strong>
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Ordered Assimilation Rules */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">
                      Ordered Assimilation / Sandhi Rules ({assimilations.filter((r) => r.enabled).length} active)
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updateDraft((prev) => {
                          const list = Array.isArray(prev.phonology.assimilations)
                            ? [...prev.phonology.assimilations]
                            : createDefaultAssimilationRules();
                          list.push({
                            id: `assim_${Date.now().toString(36)}`,
                            label: 'New Rule',
                            pattern: '',
                            replacement: '',
                            isRegex: false,
                            scope: 'all',
                            enabled: true,
                          });
                          prev.phonology.assimilations = list;
                          return prev;
                        })
                      }
                      className="px-2.5 py-1 text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] hover:border-[#0F5C6E] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" /> Add Assimilation Rule
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {assimilations.map((rule, rIdx) => (
                      <div
                        key={rule.id}
                        className="p-2 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] flex flex-wrap items-center gap-2 text-xs"
                      >
                        <input
                          type="checkbox"
                          checked={rule.enabled}
                          title="Enable or disable this assimilation rule"
                          onChange={(e) =>
                            updateDraft((prev) => {
                              const list = Array.isArray(prev.phonology.assimilations)
                                ? [...prev.phonology.assimilations]
                                : createDefaultAssimilationRules();
                              list[rIdx] = { ...list[rIdx], enabled: e.target.checked };
                              prev.phonology.assimilations = list;
                              return prev;
                            })
                          }
                          className="accent-[#0F5C6E]"
                        />
                        <input
                          type="text"
                          value={rule.label}
                          onChange={(e) =>
                            updateDraft((prev) => {
                              const list = Array.isArray(prev.phonology.assimilations)
                                ? [...prev.phonology.assimilations]
                                : createDefaultAssimilationRules();
                              list[rIdx] = { ...list[rIdx], label: e.target.value };
                              prev.phonology.assimilations = list;
                              return prev;
                            })
                          }
                          placeholder="Label"
                          className="w-28 px-2 py-0.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                        />
                        <input
                          type="text"
                          value={rule.pattern}
                          onChange={(e) =>
                            updateDraft((prev) => {
                              const list = Array.isArray(prev.phonology.assimilations)
                                ? [...prev.phonology.assimilations]
                                : createDefaultAssimilationRules();
                              list[rIdx] = { ...list[rIdx], pattern: e.target.value };
                              prev.phonology.assimilations = list;
                              return prev;
                            })
                          }
                          placeholder="Match (e.g. nl)"
                          className="w-24 px-2 py-0.5 font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                        />
                        <span className="text-stone-400">→</span>
                        <input
                          type="text"
                          value={rule.replacement}
                          onChange={(e) =>
                            updateDraft((prev) => {
                              const list = Array.isArray(prev.phonology.assimilations)
                                ? [...prev.phonology.assimilations]
                                : createDefaultAssimilationRules();
                              list[rIdx] = { ...list[rIdx], replacement: e.target.value };
                              prev.phonology.assimilations = list;
                              return prev;
                            })
                          }
                          placeholder="Replace (e.g. nn)"
                          className="w-24 px-2 py-0.5 font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                        />
                        <select
                          value={rule.scope}
                          onChange={(e) =>
                            updateDraft((prev) => {
                              const list = Array.isArray(prev.phonology.assimilations)
                                ? [...prev.phonology.assimilations]
                                : createDefaultAssimilationRules();
                              list[rIdx] = {
                                ...list[rIdx],
                                scope: e.target.value as AssimilationRule['scope'],
                              };
                              prev.phonology.assimilations = list;
                              return prev;
                            })
                          }
                          className="px-2 py-0.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                        >
                          <option value="all">All forms</option>
                          <option value="suffix">Suffixes only</option>
                          <option value="object_suffix">Object suffixes only</option>
                        </select>
                        <label className="inline-flex items-center gap-1 text-[11px] text-stone-500 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(rule.isRegex)}
                            onChange={(e) =>
                              updateDraft((prev) => {
                                const list = Array.isArray(prev.phonology.assimilations)
                                  ? [...prev.phonology.assimilations]
                                  : createDefaultAssimilationRules();
                                list[rIdx] = { ...list[rIdx], isRegex: e.target.checked };
                                prev.phonology.assimilations = list;
                                return prev;
                              })
                            }
                          />
                          Regex
                        </label>
                        <div className="ml-auto flex items-center gap-0.5">
                          <button
                            type="button"
                            disabled={rIdx === 0}
                            onClick={() =>
                              updateDraft((prev) => {
                                const list = Array.isArray(prev.phonology.assimilations)
                                  ? [...prev.phonology.assimilations]
                                  : createDefaultAssimilationRules();
                                const [item] = list.splice(rIdx, 1);
                                list.splice(rIdx - 1, 0, item);
                                prev.phonology.assimilations = list;
                                return prev;
                              })
                            }
                            className="p-1 text-stone-400 hover:text-stone-700 disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={rIdx === assimilations.length - 1}
                            onClick={() =>
                              updateDraft((prev) => {
                                const list = Array.isArray(prev.phonology.assimilations)
                                  ? [...prev.phonology.assimilations]
                                  : createDefaultAssimilationRules();
                                const [item] = list.splice(rIdx, 1);
                                list.splice(rIdx + 1, 0, item);
                                prev.phonology.assimilations = list;
                                return prev;
                              })
                            }
                            className="p-1 text-stone-400 hover:text-stone-700 disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateDraft((prev) => {
                                const list = Array.isArray(prev.phonology.assimilations)
                                  ? [...prev.phonology.assimilations]
                                  : createDefaultAssimilationRules();
                                prev.phonology.assimilations = list.filter((_, i) => i !== rIdx);
                                return prev;
                              })
                            }
                            className="p-1 text-stone-400 hover:text-red-500 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Live Morphophonology Sandbox */}
                  <div className="p-2.5 rounded border border-[#0F5C6E]/30 dark:border-[#38BDF8]/30 bg-[#0F5C6E]/5 dark:bg-[#38BDF8]/8 flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono text-[10.5px] uppercase text-[#0F5C6E] dark:text-[#38BDF8]">
                      Live Test:
                    </span>
                    <input
                      type="text"
                      value={sandhiSampleStem}
                      onChange={(e) => setSandhiSampleStem(e.target.value)}
                      placeholder="Stem (e.g. axlén)"
                      className="w-28 px-2 py-0.5 font-lang rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                    />
                    <span>+</span>
                    <input
                      type="text"
                      value={sandhiSampleSuffix}
                      onChange={(e) => setSandhiSampleSuffix(e.target.value)}
                      placeholder="Suffix (e.g. la)"
                      className="w-20 px-2 py-0.5 font-lang rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                    />
                    <span className="text-stone-400">→</span>
                    <span>
                      Standalone:{' '}
                      <strong className="font-lang text-stone-900 dark:text-white">{sampleStandalone}</strong>
                    </span>
                    <span className="text-stone-400">·</span>
                    <span>
                      Suffixed:{' '}
                      <strong className="font-lang text-[#0F5C6E] dark:text-[#38BDF8]">{sampleJoined}</strong>
                    </span>
                  </div>
                </div>
              </section>
            );
          })()}

          <section className="p-4 rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Named Affix / Suffix Tables (Reference via {'{affix:tableId}'})</h3>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={newTableId}
                  onChange={(e) => setNewTableId(e.target.value)}
                  placeholder="tableId"
                  className="w-28 px-2 py-1 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                />
                <input
                  type="text"
                  value={newTableLabel}
                  onChange={(e) => setNewTableLabel(e.target.value)}
                  placeholder="Label"
                  className="w-32 px-2 py-1 text-xs rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                />
                <button
                  type="button"
                  onClick={() => {
                    const clean = newTableId.trim().replace(/[^a-zA-Z0-9_]/g, '');
                    if (!clean || draft.affixTables[clean]) return;
                    updateDraft((prev) => {
                      prev.affixTables[clean] = {
                        id: clean,
                        label: newTableLabel.trim() || clean,
                        values: {},
                      };
                      return prev;
                    });
                    setNewTableId('');
                    setNewTableLabel('');
                  }}
                  className="px-2.5 py-1 text-xs font-medium rounded bg-[#0F5C6E] text-white dark:bg-[#38BDF8] dark:text-stone-950"
                >
                  + Add Table
                </button>
              </div>
            </div>

            <div className="space-y-4">
              {Object.values(draft.affixTables).map((tbl: GrammarAffixTable) => (
                <div
                  key={tbl.id}
                  className="p-3 rounded-lg border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-[#0F5C6E] dark:text-[#38BDF8]">
                        {'{affix:'}
                        {tbl.id}
                        {'}'}
                      </span>
                      <span className="text-xs font-medium">{tbl.label}</span>
                    </div>
                    {!tbl.builtIn && (
                      <button
                        type="button"
                        onClick={() =>
                          updateDraft((prev) => {
                            delete prev.affixTables[tbl.id];
                            return prev;
                          })
                        }
                        className="text-stone-400 hover:text-red-500"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
                    {draft.morphs.map((m) => (
                      <label key={m.id} className="block text-[11px]">
                        <span className="block font-mono text-[10px] text-stone-400">{m.label}</span>
                        <input
                          type="text"
                          value={tbl.values[m.id] ?? ''}
                          onChange={(e) =>
                            updateDraft((prev) => {
                              prev.affixTables[tbl.id].values[m.id] = e.target.value;
                              return prev;
                            })
                          }
                          className="w-full px-2 py-1 text-xs font-lang rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C]"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* BATCH REVIEW & APPROVE VERB CLASSES MODAL */}
      {autoAssignOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-4xl max-h-[85vh] bg-white dark:bg-[#15181C] rounded-xl border border-[#E4E1D8] dark:border-[#252A30] flex flex-col overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E4E1D8] dark:border-[#252A30] flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold">Review & Approve Verb Class Suggestions</h3>
                <p className="text-xs text-stone-500">
                  Classes are suggested by comparing each stem&apos;s existing realis, irrealis, past, and imperative forms. Nothing is applied until you check and approve it; differing bases stay unlocked as irregular overrides.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAutoAssignOpen(false)}
                className="p-1 text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-4 py-2.5 border-b border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoAssignOverwrite}
                    onChange={(e) => refreshAutoAssignPreview(e.target.checked)}
                  />
                  Include stems already approved
                </label>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setAutoAssignApproved(selectExactMatchesFromPreview(autoAssignPreview))}
                    className="px-2 py-0.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] text-[11px] hover:border-[#0F5C6E] cursor-pointer"
                  >
                    Exact Base Matches
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = new Set<string>();
                      for (const row of autoAssignPreview) {
                        if (row.willChange || autoAssignOverrides[`${row.rootId}:${row.stemId}`]) {
                          next.add(`${row.rootId}:${row.stemId}`);
                        }
                      }
                      setAutoAssignApproved(next);
                    }}
                    className="px-2 py-0.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] text-[11px] hover:border-[#0F5C6E] cursor-pointer"
                  >
                    Select All Pending
                  </button>
                  <button
                    type="button"
                    onClick={() => setAutoAssignApproved(new Set())}
                    className="px-2 py-0.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#15181C] text-[11px] hover:border-[#0F5C6E] cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
              </div>
              <span className="font-mono tabular-nums text-stone-500">
                {autoAssignApproved.size} of {autoAssignPreview.length} approved
              </span>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#E4E1D8]/60 dark:divide-[#252A30]/60">
              {autoAssignPreview.map((row) => {
                const key = `${row.rootId}:${row.stemId}`;
                const chosen = autoAssignOverrides[key] || row.detectedClassId;
                const isApproved = autoAssignApproved.has(key);
                const rootObj = roots.find((r) => r.id === row.rootId);
                const stemObj = rootObj?.stems?.find((s) => s.id === row.stemId);
                const liveCmp =
                  chosen !== row.detectedClassId && rootObj && stemObj
                    ? compareExistingBasesWithClass(draft, chosen, rootObj.root, stemObj.stem || 'I', stemObj.bases)
                    : {
                        matchedBases: row.matchedBases,
                        comparedBases: row.comparedBases,
                        baseComparisons: row.baseComparisons,
                      };
                const isExact = liveCmp.comparedBases > 0 && liveCmp.matchedBases === liveCmp.comparedBases;

                return (
                  <div
                    key={key}
                    className={`px-4 py-2.5 flex items-start justify-between gap-3 text-xs ${
                      isApproved ? 'bg-[#0F5C6E]/5 dark:bg-[#38BDF8]/8' : ''
                    }`}
                  >
                    <label className="flex items-start gap-2.5 min-w-0 flex-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isApproved}
                        onChange={(e) => {
                          setAutoAssignApproved((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(key);
                            else next.delete(key);
                            return next;
                          });
                        }}
                        className="mt-1 shrink-0"
                      />
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-lang font-semibold">{row.rootText}</span>
                          <span className="font-mono text-[11px] text-stone-400">
                            {row.rootId} · Stem {row.stemLabel}
                          </span>
                          {liveCmp.comparedBases > 0 ? (
                            <span
                              className={`font-mono text-[10px] px-1.5 py-0.5 rounded ${
                                isExact
                                  ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300'
                                  : 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                              }`}
                            >
                              {liveCmp.matchedBases}/{liveCmp.comparedBases} bases match
                            </span>
                          ) : (
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800 text-stone-500">
                              root letters only
                            </span>
                          )}
                          {row.currentClass && (
                            <span className="font-mono text-[10px] text-stone-400">
                              current: {row.currentClass}
                            </span>
                          )}
                        </div>
                        {liveCmp.baseComparisons.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {liveCmp.baseComparisons.map((bc) => (
                              <span
                                key={bc.baseKey}
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-mono text-[10px] border ${
                                  bc.matched
                                    ? 'border-emerald-300/70 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/25 text-emerald-800 dark:text-emerald-300'
                                    : 'border-amber-300/70 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/25 text-amber-800 dark:text-amber-300'
                                }`}
                              >
                                <span>{bc.baseKey}:</span>
                                <span className="font-lang font-medium">{bc.existing}</span>
                                {bc.matched ? (
                                  <Check className="w-2.5 h-2.5" />
                                ) : (
                                  <span className="opacity-75">≠ {bc.generated || '—'}</span>
                                )}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </label>

                    <div className="flex items-center gap-2 shrink-0">
                      <select
                        value={chosen}
                        onChange={(e) => {
                          const val = e.target.value;
                          setAutoAssignOverrides((prev) => ({ ...prev, [key]: val }));
                          setAutoAssignApproved((prev) => {
                            const next = new Set(prev);
                            next.add(key);
                            return next;
                          });
                        }}
                        className="px-2 py-1 text-xs font-mono rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315]"
                      >
                        {Object.values(draft.classes).map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.id}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="px-4 py-3 border-t border-[#E4E1D8] dark:border-[#252A30] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setAutoAssignOpen(false)}
                className="px-3 py-1.5 text-xs rounded-lg border border-[#E4E1D8] dark:border-[#252A30] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={autoAssignBusy || autoAssignApproved.size === 0}
                onClick={applyAutoAssign}
                className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-[#0F5C6E] text-white dark:bg-[#38BDF8] dark:text-stone-950 disabled:opacity-45 flex items-center gap-1.5 cursor-pointer"
              >
                {autoAssignBusy ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                Approve Selected ({autoAssignApproved.size})
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
