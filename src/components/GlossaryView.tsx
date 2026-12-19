import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Link2,
  Lock,
  Pause,
  Play,
  Plus,
  Save,
  Scissors,
  Sparkles,
  Trash2,
  Unlock,
  Volume2,
  X,
} from 'lucide-react';
import type {
  ActiveAttestationPlayback,
  Attestation,
  CfItem,
  EntryAcademicMeta,
  EtymologyStratum,
  GrammarSchema,
  RootEntry,
  RootStem,
  WordEntry,
  WordForms,
} from '../../shared/types';
import { computeNaghadaIpa } from '../../shared/naghadaIpa';
import { api } from '../lib/api';
import { CutProgressFill } from '../lib/audioCutContext';
import { prewarmCutAudio } from '../lib/audioSlice';
import { prewarmAttestationCut } from '../lib/prewarmEngine';
import type { EntityIndex } from '../lib/entityResolver';
import { foldClientSearch, generateNaghadaParadigm, guessConsonantSkeleton } from '../lib/conjugator';
import {
  buildVirtualFormsForStem,
  createDefaultGrammarSchema,
  foldVerbSurface,
  getClassGeneratedBasesForStem,
  parseVirtualVerbFormId,
  ROOT_BASE_TO_TENSE,
  type RootBaseKey,
} from '../lib/grammarEngine';
import { EntityRefLink } from './EntityRefLink';
import { EntitySearchPicker } from './EntitySearchPicker';
import { ToggleFilterButton, WindowSearchInput } from './FilterToolbar';
import { RootStemParadigmPanel } from './RootStemParadigmPanel';
import type { WordClipAlignerInitial } from './WordClipAlignerModal';

const POS_OPTIONS = [
  'noun',
  'adjective',
  'adverb',
  'preposition',
  'pronoun',
  'particle',
  'conjunction',
  'numeral',
  'interjection',
  'quantifier',
  'expression',
];

const FORM_KEYS: Array<{ key: keyof WordForms; label: string }> = [
  { key: 'plural', label: 'plural' },
  { key: 'feminine_singular', label: 'fem. sg.' },
  { key: 'feminine_plural', label: 'fem. pl.' },
  { key: 'construct', label: 'construct' },
  { key: 'annexed', label: 'annexed' },
  { key: 'suffixed', label: 'suffixed' },
  { key: 'vocative', label: 'vocative' },
  { key: 'variant', label: 'variant' },
  { key: 'prefix', label: 'prefix' },
];

const STEM_OPTIONS = ['I', 'II', 'III', 'Q-I', 'Q-II', 'Q-III'];

function cfId(item: CfItem): string {
  return typeof item === 'string' ? item : item.id;
}

function cfRel(item: CfItem): string | undefined {
  return typeof item === 'string' ? undefined : item.relation;
}

const ETYMOLOGY_STRATA: EtymologyStratum[] = [
  'Aramaic',
  'Kurdish',
  'Persian',
  'Azeri',
  'Hebrew',
  'Arabic',
  'Mixed',
  'Unknown',
];

const DIALECT_TAG_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'naghada_distinctive', label: 'Naghada-distinctive' },
  { id: 'velarized_plus', label: 'Velarized (+)' },
  { id: 'archaic_elder', label: 'Archaic / Elder-only' },
  { id: 'urmia_contrast', label: 'Contrasts w/ Urmia' },
  { id: 'idiomatic', label: 'Idiomatic' },
  { id: 'code_switch', label: 'Code-switch' },
];

const SEMANTIC_DOMAIN_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'sil_1_universe', label: '1 Universe' },
  { id: 'sil_2_person', label: '2 Person/Body' },
  { id: 'sil_3_language', label: '3 Language/Thought' },
  { id: 'sil_4_social', label: '4 Social/Kinship' },
  { id: 'sil_5_daily', label: '5 Daily Life/Food' },
  { id: 'sil_6_work', label: '6 Work/Craft' },
  { id: 'sil_7_action', label: '7 Motion/Action' },
  { id: 'sil_8_states', label: '8 States/Time' },
  { id: 'sil_9_grammar', label: '9 Grammar/Function' },
  { id: 'nena_shibboleths', label: 'NENA Shibboleths' },
];

interface GlossaryViewProps {
  words: WordEntry[];
  roots: RootEntry[];
  attestations: Attestation[];
  resolver: EntityIndex;
  entryMetaMap: Map<string, EntryAcademicMeta>;
  grammarSchema?: GrammarSchema;
  selectedEntry: { type: 'word' | 'root'; id: string } | null;
  aiEnabled?: boolean;
  onSelectEntry: (sel: { type: 'word' | 'root'; id: string } | null) => void;
  onWordSaved: (w: WordEntry) => void;
  onRootSaved: (r: RootEntry) => void;
  onEntryMetaSaved: (em: EntryAcademicMeta) => void;
  onEntryDeleted: (type: 'word' | 'root', id: string) => void;
  activePlayback?: ActiveAttestationPlayback | null;
  onPlayAttestation: (att: Attestation) => void;
  onStopAttestation?: () => void;
  onOpenWordClipAligner?: (init: WordClipAlignerInitial) => void;
  onDeleteAttestation?: (id: string) => void;
  onJumpToTranscript: (recordingId: string, segmentId?: string, startSec?: number) => void;
  onOpenGrammarClass?: (classId: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export function GlossaryView({
  words,
  roots,
  attestations,
  resolver,
  entryMetaMap,
  grammarSchema,
  selectedEntry,
  aiEnabled = true,
  onSelectEntry,
  onWordSaved,
  onRootSaved,
  onEntryMetaSaved,
  onEntryDeleted,
  activePlayback,
  onPlayAttestation,
  onStopAttestation,
  onOpenWordClipAligner,
  onDeleteAttestation,
  onJumpToTranscript,
  onOpenGrammarClass,
  onNotify,
}: GlossaryViewProps) {
  const fallbackSchema = useMemo(() => createDefaultGrammarSchema(), []);
  const activeGrammarSchema = grammarSchema || fallbackSchema;
  const [mode, setMode] = useState<'word' | 'root'>(selectedEntry?.type || 'word');
  const [search, setSearch] = useState('');
  const [posFilters, setPosFilters] = useState<string[]>([]);
  const [audioFilter, setAudioFilter] = useState<'all' | 'has_audio' | 'no_audio'>('all');
  const [missingGlossOnly, setMissingGlossOnly] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(80);

  // Isolated draft state (fixes leaked draftEntry bug!)
  const [draftWord, setDraftWord] = useState<WordEntry | null>(null);
  const [draftRoot, setDraftRoot] = useState<RootEntry | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [showConjugator, setShowConjugator] = useState(false);
  const [cfRelInput, setCfRelInput] = useState<string>('');
  const [newFormKey, setNewFormKey] = useState<string>('plural');
  const [newFormVal, setNewFormVal] = useState('');
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [showRawRootInput, setShowRawRootInput] = useState(false);
  const [confirmDeleteEntry, setConfirmDeleteEntry] = useState(false);

  // Academic entry metadata draft (IPA override, dialect tags, stratum, SIL RWC domains)
  const [metaDraft, setMetaDraft] = useState<Omit<EntryAcademicMeta, 'entryId' | 'updatedAt'>>({
    ipaOverride: '',
    dialectTags: [],
    etymologyStratum: undefined,
    semanticDomains: [],
    comparativeUrmia: '',
    academicNote: '',
  });
  const [metaDirty, setMetaDirty] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);

  // Sync mode when externally navigated (e.g. clicking a cf link or detector item)
  useEffect(() => {
    if (selectedEntry) {
      setMode(selectedEntry.type);
      setMobileDetailOpen(true);
    }
  }, [selectedEntry?.type, selectedEntry?.id]);

  // Fast lookups & backlinks
  const wordById = useMemo(() => new Map(words.map((w) => [w.id, w])), [words]);
  const rootById = useMemo(() => new Map(roots.map((r) => [r.id, r])), [roots]);

  const attestationsByEntry = useMemo(() => {
    const map = new Map<string, Attestation[]>();
    for (const a of attestations) {
      const arr = map.get(a.target.entryId) || [];
      arr.push(a);
      map.set(a.target.entryId, arr);
    }
    return map;
  }, [attestations]);

  const backlinks = useMemo(() => {
    const map = new Map<string, Array<{ id: string; type: 'word' | 'root'; label: string; kind: string }>>();
    const add = (targetId: string, item: { id: string; type: 'word' | 'root'; label: string; kind: string }) => {
      const arr = map.get(targetId) || [];
      if (!arr.some((x) => x.id === item.id && x.kind === item.kind)) {
        arr.push(item);
        map.set(targetId, arr);
      }
    };
    for (const w of words) {
      if (w.root) {
        const m = /\b(r\d{4})\b/.exec(w.root);
        if (m) add(m[1], { id: w.id, type: 'word', label: w.word, kind: 'derived word' });
      }
      for (const c of w.cf || []) {
        add(cfId(c), { id: w.id, type: 'word', label: w.word, kind: cfRel(c) || 'cf' });
      }
    }
    for (const r of roots) {
      for (const c of r.cf || []) {
        add(cfId(c), { id: r.id, type: 'root', label: r.root, kind: cfRel(c) || 'cf' });
      }
    }
    return map;
  }, [words, roots]);

  const availablePosCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const w of words) {
      if (w.pos) counts.set(w.pos, (counts.get(w.pos) || 0) + 1);
    }
    return POS_OPTIONS.filter((p) => (counts.get(p) || 0) > 0).map((p) => ({
      pos: p,
      count: counts.get(p) || 0,
    }));
  }, [words]);

  const deferredSearch = useDeferredValue(search);

  // Precomputed folded search records so keystrokes do zero Unicode NFD/regex work per entry
  const wordSearchIndex = useMemo(() => {
    const map = new Map<
      string,
      { idL: string; wordFold: string; formsFold: string[]; enLower: string[]; heRaw: string[]; hasMissing: boolean }
    >();
    for (const w of words) {
      const formsFold: string[] = [];
      if (w.forms) {
        for (const v of Object.values(w.forms)) {
          if (!v) continue;
          const arr = Array.isArray(v) ? v : [v];
          for (const s of arr) {
            if (s) formsFold.push(foldClientSearch(s));
          }
        }
      }
      const enLower: string[] = [];
      const heRaw: string[] = [];
      let hasMissing = false;
      for (const m of w.meanings || []) {
        if (!m.meaning_en || !m.meaning_he) hasMissing = true;
        if (m.meaning_en) enLower.push(m.meaning_en.toLowerCase());
        if (m.meaning_he) heRaw.push(m.meaning_he);
      }
      map.set(w.id, {
        idL: w.id.toLowerCase(),
        wordFold: foldClientSearch(w.word),
        formsFold,
        enLower,
        heRaw,
        hasMissing,
      });
    }
    return map;
  }, [words]);

  const rootSearchIndex = useMemo(() => {
    const map = new Map<
      string,
      {
        idL: string;
        rootFold: string;
        basesFold: string[];
        virtualFormsFold: string[];
        enLower: string[];
        heRaw: string[];
        hasMissing: boolean;
      }
    >();
    for (const r of roots) {
      const basesFold: string[] = [];
      const virtualFormsSet = new Set<string>();
      const enLower: string[] = [];
      const heRaw: string[] = [];
      let hasMissing = false;
      for (const st of r.stems || []) {
        for (const b of Object.values(st.bases || {})) {
          if (b) basesFold.push(foldClientSearch(b));
        }
        for (const m of st.meanings || []) {
          if (!m.meaning_en || !m.meaning_he) hasMissing = true;
          if (m.meaning_en) enLower.push(m.meaning_en.toLowerCase());
          if (m.meaning_he) heRaw.push(m.meaning_he);
        }
        const vForms = buildVirtualFormsForStem(activeGrammarSchema, r, st);
        for (const vf of vForms) {
          const f = foldClientSearch(vf.surface);
          if (f) virtualFormsSet.add(f);
        }
      }
      map.set(r.id, {
        idL: r.id.toLowerCase(),
        rootFold: foldClientSearch(r.root),
        basesFold,
        virtualFormsFold: Array.from(virtualFormsSet),
        enLower,
        heRaw,
        hasMissing,
      });
    }
    return map;
  }, [roots, activeGrammarSchema]);

  // Filtered lists (matching headwords, inflected sub-forms like axni, roots, English & Hebrew glosses, and IDs)
  const filteredWords = useMemo(() => {
    const trimmed = deferredSearch.trim();
    const q = trimmed ? foldClientSearch(trimmed) : '';
    const rawQ = trimmed.toLowerCase();
    return words.filter((w) => {
      if (posFilters.length > 0 && !posFilters.includes(w.pos || '')) return false;
      const idx = wordSearchIndex.get(w.id);
      if (missingGlossOnly && !idx?.hasMissing) return false;
      if (audioFilter === 'has_audio' && !attestationsByEntry.has(w.id)) return false;
      if (audioFilter === 'no_audio' && attestationsByEntry.has(w.id)) return false;
      if (!rawQ) return true;
      if (!idx) return false;
      if (idx.idL.includes(rawQ)) return true;
      if (idx.wordFold.includes(q)) return true;
      if (idx.formsFold.some((s) => s.includes(q))) return true;
      if (idx.enLower.some((s) => s.includes(rawQ))) return true;
      if (idx.heRaw.some((s) => s.includes(trimmed))) return true;
      return false;
    });
  }, [words, wordSearchIndex, deferredSearch, posFilters, audioFilter, missingGlossOnly, attestationsByEntry]);

  const filteredRoots = useMemo(() => {
    const trimmed = deferredSearch.trim();
    const q = trimmed ? foldClientSearch(trimmed) : '';
    const rawQ = trimmed.toLowerCase();
    const parsedVirtualId = trimmed ? parseVirtualVerbFormId(trimmed) : null;
    return roots.filter((r) => {
      const idx = rootSearchIndex.get(r.id);
      if (missingGlossOnly && !idx?.hasMissing) return false;
      if (audioFilter === 'has_audio' && !attestationsByEntry.has(r.id)) return false;
      if (audioFilter === 'no_audio' && attestationsByEntry.has(r.id)) return false;
      if (!rawQ) return true;
      if (!idx) return false;
      if (parsedVirtualId && parsedVirtualId.rootId === r.id) return true;
      if (idx.idL.includes(rawQ)) return true;
      if (idx.rootFold.includes(q)) return true;
      if (idx.basesFold.some((b) => b.includes(q))) return true;
      if (idx.virtualFormsFold.some((vf) => vf.includes(q))) return true;
      if (idx.enLower.some((s) => s.includes(rawQ))) return true;
      if (idx.heRaw.some((s) => s.includes(trimmed))) return true;
      return false;
    });
  }, [roots, rootSearchIndex, deferredSearch, audioFilter, missingGlossOnly, attestationsByEntry]);

  // Load clean copy into draft whenever selectedEntry changes
  useEffect(() => {
    if (!selectedEntry) {
      if (mode === 'word' && words[0]) {
        setDraftWord(structuredClone(words[0]));
        setDraftRoot(null);
      } else if (mode === 'root' && roots[0]) {
        setDraftRoot(structuredClone(roots[0]));
        setDraftWord(null);
      }
      setDirty(false);
      return;
    }
    if (selectedEntry.type === 'word') {
      const found = wordById.get(selectedEntry.id);
      if (found) {
        setDraftWord(structuredClone(found));
        setDraftRoot(null);
        setDirty(false);
      }
    } else {
      const found = rootById.get(selectedEntry.id);
      if (found) {
        setDraftRoot(structuredClone(found));
        setDraftWord(null);
        setDirty(false);
      }
    }
  }, [selectedEntry?.id, selectedEntry?.type, wordById, rootById]);

  // Sync academic metadata draft when active entry changes
  const activeEntryIdForMeta = mode === 'word' ? draftWord?.id : draftRoot?.id;
  useEffect(() => {
    const existing = activeEntryIdForMeta ? entryMetaMap.get(activeEntryIdForMeta) : undefined;
    setMetaDraft({
      ipaOverride: existing?.ipaOverride || '',
      dialectTags: existing?.dialectTags || [],
      etymologyStratum: existing?.etymologyStratum,
      semanticDomains: existing?.semanticDomains || [],
      comparativeUrmia: existing?.comparativeUrmia || '',
      academicNote: existing?.academicNote || '',
    });
    setMetaDirty(false);
  }, [activeEntryIdForMeta, entryMetaMap]);

  const confirmSwitch = (next: () => void) => {
    if (dirty) {
      // Inline non-blocking safeguard using browser-safe confirm state? Remember no window.alert/confirm if avoidable;
      // use a crisp inline banner check or auto-guard:
      setPendingSwitch(() => next);
      return;
    }
    next();
  };
  const [pendingSwitch, setPendingSwitch] = useState<(() => void) | null>(null);

  const selectWord = (id: string) =>
    confirmSwitch(() => {
      setMode('word');
      onSelectEntry({ type: 'word', id });
      setMobileDetailOpen(true);
    });

  const selectRoot = (id: string) =>
    confirmSwitch(() => {
      setMode('root');
      onSelectEntry({ type: 'root', id });
      setMobileDetailOpen(true);
    });

  const startNewWord = () =>
    confirmSwitch(() => {
      setMode('word');
      onSelectEntry(null);
      setDraftRoot(null);
      setDraftWord({
        id: '',
        word: '',
        pos: 'noun',
        gender: 'masculine',
        meanings: [{ id: '', meaning_en: '', meaning_he: '' }],
      });
      setDirty(true);
      setMobileDetailOpen(true);
    });

  const startNewRoot = () =>
    confirmSwitch(() => {
      setMode('root');
      onSelectEntry(null);
      setDraftWord(null);
      setDraftRoot({
        id: '',
        root: '',
        stems: [
          {
            id: '',
            stem: 'I',
            bases: { realis: '', irrealis: '', past: '', imperative: '' },
            meanings: [{ id: '', transitivity: 'transitive', meaning_en: '', meaning_he: '' }],
          },
        ],
      });
      setDirty(true);
      setMobileDetailOpen(true);
    });

  // Live root candidates for current draft word (auto-root inference!)
  const inferredRootCandidates = useMemo(() => {
    if (!draftWord || !draftWord.word || draftWord.root) return [];
    const skel = guessConsonantSkeleton(draftWord.word);
    if (skel.length < 2) return [];
    return roots
      .filter((r) => {
        const rs = r.root.replace(/[+\-∅/\s]/g, '').toLowerCase().replace(/γ/g, 'ġ');
        return rs.length >= 2 && (skel === rs || skel.includes(rs) || rs.includes(skel));
      })
      .slice(0, 5);
  }, [draftWord?.word, draftWord?.root, roots]);

  // Live Naghada verb conjugation paradigm preview for current draftRoot
  const paradigm = useMemo(() => {
    if (!showConjugator || !draftRoot?.root) return null;
    const firstStem = draftRoot.stems?.[0];
    return generateNaghadaParadigm(draftRoot.root, activeGrammarSchema, firstStem?.class, firstStem?.stem);
  }, [showConjugator, draftRoot?.root, draftRoot?.stems, activeGrammarSchema]);

  const handleSave = async () => {
    setSaving(true);
    try {
      let savedId = '';
      if (mode === 'word' && draftWord) {
        if (!draftWord.word.trim()) {
          onNotify('Headword cannot be empty', 'error');
          return;
        }
        const { word } = await api.saveWord(draftWord);
        savedId = word.id;
        setDraftWord(structuredClone(word));
        setDirty(false);
        onWordSaved(word);
        onSelectEntry({ type: 'word', id: word.id });
        onNotify(`Saved ${word.word} (${word.id})`);
      } else if (mode === 'root' && draftRoot) {
        if (!draftRoot.root.trim()) {
          onNotify('Root skeleton cannot be empty', 'error');
          return;
        }
        const { root } = await api.saveRoot(draftRoot);
        savedId = root.id;
        setDraftRoot(structuredClone(root));
        setDirty(false);
        onRootSaved(root);
        onSelectEntry({ type: 'root', id: root.id });
        onNotify(`Saved ${root.root} (${root.id})`);
      }
      if (savedId && metaDirty) {
        const res = await api.saveEntryMeta(savedId, {
          ...metaDraft,
          ipaOverride: metaDraft.ipaOverride?.trim() || undefined,
          comparativeUrmia: metaDraft.comparativeUrmia?.trim() || undefined,
          academicNote: metaDraft.academicNote?.trim() || undefined,
        });
        setMetaDirty(false);
        onEntryMetaSaved(res.entryMeta);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAcademicMetaOnly = async () => {
    const id = mode === 'word' ? draftWord?.id : draftRoot?.id;
    if (!id) {
      onNotify('Save the entry first before saving academic metadata.', 'error');
      return;
    }
    try {
      const res = await api.saveEntryMeta(id, {
        ...metaDraft,
        ipaOverride: metaDraft.ipaOverride?.trim() || undefined,
        comparativeUrmia: metaDraft.comparativeUrmia?.trim() || undefined,
        academicNote: metaDraft.academicNote?.trim() || undefined,
      });
      setMetaDirty(false);
      onEntryMetaSaved(res.entryMeta);
      onNotify('Saved academic metadata & Naghada IPA');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save metadata', 'error');
    }
  };

  const handleDelete = async () => {
    try {
      if (mode === 'word' && draftWord?.id) {
        await api.deleteWord(draftWord.id);
        onEntryDeleted('word', draftWord.id);
        setDirty(false);
        setConfirmDeleteEntry(false);
        setMobileDetailOpen(false);
        onNotify(`Deleted ${draftWord.word} (⌘Z to undo)`);
      } else if (mode === 'root' && draftRoot?.id) {
        await api.deleteRoot(draftRoot.id);
        onEntryDeleted('root', draftRoot.id);
        setDirty(false);
        setConfirmDeleteEntry(false);
        setMobileDetailOpen(false);
        onNotify(`Deleted ${draftRoot.root} (⌘Z to undo)`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Delete failed', 'error');
    }
  };

  const handleAiAutofill = async () => {
    setAiBusy(true);
    try {
      if (mode === 'word' && draftWord) {
        const res = await api.aiAutofill('word', draftWord as unknown as Record<string, unknown>);
        const d = res.data;
        setDraftWord((prev) => {
          if (!prev) return prev;
          const next = structuredClone(prev);
          if (!next.pos && d.pos) next.pos = d.pos;
          if (!next.gender && d.gender && next.number !== 'plural' && next.number !== 'plurale_tantum') {
            next.gender = d.gender;
          }
          if (!next.pattern && d.pattern) next.pattern = d.pattern;
          if (!next.from && d.from) next.from = d.from;
          if (d.plural && !next.forms?.plural) {
            next.forms = { ...(next.forms || {}), plural: d.plural };
          }
          if (!next.meanings.length) next.meanings = [{ id: '', meaning_en: '', meaning_he: '' }];
          if (!next.meanings[0].meaning_en && d.meaning_en) next.meanings[0].meaning_en = d.meaning_en;
          if (!next.meanings[0].meaning_he && d.meaning_he) next.meanings[0].meaning_he = d.meaning_he;
          if (d.example_ld && !(next.examples || []).length) {
            next.examples = [{ lishan_didan: d.example_ld, meaning_en: d.example_en, meaning_he: d.example_he }];
          }
          return next;
        });
        setDirty(true);
        onNotify(`Auto-filled via ${res.provider} (${res.model})`);
      } else if (mode === 'root' && draftRoot) {
        const res = await api.aiAutofill('root', draftRoot as unknown as Record<string, unknown>);
        const d = res.data;
        setDraftRoot((prev) => {
          if (!prev) return prev;
          const next = structuredClone(prev);
          if (!next.from && d.from) next.from = d.from;
          if (!next.stems.length) next.stems = [{ id: '', stem: 'I', bases: {}, meanings: [] }];
          const st = next.stems[0];
          st.bases = st.bases || {};
          if (!st.bases.realis && d.realis) st.bases.realis = d.realis;
          if (!st.bases.irrealis && d.irrealis) st.bases.irrealis = d.irrealis;
          if (!st.bases.past && d.past) st.bases.past = d.past;
          if (!st.bases.imperative && d.imperative) st.bases.imperative = d.imperative;
          st.meanings = st.meanings?.length ? st.meanings : [{ id: '', transitivity: d.transitivity || 'transitive' }];
          if (!st.meanings[0].meaning_en && d.meaning_en) st.meanings[0].meaning_en = d.meaning_en;
          if (!st.meanings[0].meaning_he && d.meaning_he) st.meanings[0].meaning_he = d.meaning_he;
          if (st.meanings[0].transitivity === 'intransitive' && !st.meanings[0].telicity && d.telicity) {
            st.meanings[0].telicity = d.telicity;
          }
          return next;
        });
        setDirty(true);
        onNotify(`Auto-filled via ${res.provider} (${res.model})`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'AI auto-fill failed', 'error');
    } finally {
      setAiBusy(false);
    }
  };

  // Keyboard shortcuts (Cmd/Ctrl+S to save, j/k or Up/Down when not typing)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (dirty) void handleSave();
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'n') {
        e.preventDefault();
        mode === 'word' ? startNewWord() : startNewRoot();
      } else if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault();
        if (mode === 'word') {
          const idx = filteredWords.findIndex((w) => w.id === draftWord?.id);
          const next = filteredWords[Math.min(filteredWords.length - 1, idx + 1)];
          if (next) selectWord(next.id);
        } else {
          const idx = filteredRoots.findIndex((r) => r.id === draftRoot?.id);
          const next = filteredRoots[Math.min(filteredRoots.length - 1, idx + 1)];
          if (next) selectRoot(next.id);
        }
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        if (mode === 'word') {
          const idx = filteredWords.findIndex((w) => w.id === draftWord?.id);
          const prev = filteredWords[Math.max(0, idx - 1)];
          if (prev) selectWord(prev.id);
        } else {
          const idx = filteredRoots.findIndex((r) => r.id === draftRoot?.id);
          const prev = filteredRoots[Math.max(0, idx - 1)];
          if (prev) selectRoot(prev.id);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dirty, mode, filteredWords, filteredRoots, draftWord?.id, draftRoot?.id]);

  // Helper to get form-exact audio attestations for a specific slot (e.g. axni under w0385.forms.plural!)
  const getSlotAttestations = (
    entryId: string,
    kind: string,
    surface: string,
    formKey?: string,
    stemId?: string,
    baseKey?: string,
  ): Attestation[] => {
    const list = attestationsByEntry.get(entryId) || [];
    const targetFold = foldClientSearch(surface);
    return list.filter(
      (a) =>
        a.target.kind === kind &&
        (!formKey || a.target.formKey === formKey) &&
        (!stemId || !a.target.stemId || a.target.stemId === stemId) &&
        (!baseKey || !a.target.baseKey || a.target.baseKey === baseKey) &&
        foldClientSearch(a.target.surface) === targetFold,
    );
  };

  const getBestEntryCut = (entryId: string, preferredHeadword?: string): Attestation | undefined => {
    const list = attestationsByEntry.get(entryId);
    if (!list || list.length === 0) return undefined;
    if (preferredHeadword) {
      const f = foldClientSearch(preferredHeadword);
      const exact = list.find((a) => foldClientSearch(a.target.surface) === f);
      if (exact) return exact;
    }
    return list.find((a) => a.target.kind === 'word_head') || list.find((a) => a.verified) || list[0];
  };

  const activeList = mode === 'word' ? filteredWords : filteredRoots;
  const activeEntryId = mode === 'word' ? draftWord?.id : draftRoot?.id;
  useEffect(() => {
    setConfirmDeleteEntry(false);
  }, [activeEntryId]);
  const entryAttestations = activeEntryId ? attestationsByEntry.get(activeEntryId) || [] : [];
  const entryBacklinks = activeEntryId ? backlinks.get(activeEntryId) || [] : [];

  // Prewarm decoded & trimmed AudioBuffers for the active entry's first 3 cuts so Play is 0ms instant & zero-bleed
  useEffect(() => {
    if (!entryAttestations.length) return;
    let cancelled = false;
    void (async () => {
      for (const att of entryAttestations.slice(0, 3)) {
        if (cancelled) break;
        const stored = await api
          .getAudioBlobByRef({
            audioUrl: att.audioUrl,
            filename: att.audioFilename,
            driveFileId: att.driveFileId,
          })
          .catch(() => null);
        if (cancelled || !stored?.blob) continue;
        await prewarmCutAudio(stored.blob, stored.filename || att.recordingId, att.startSec, att.endSec);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeEntryId, entryAttestations.length]);

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden">
      {/* Left Master Rail */}
      <aside
        className={`${
          mobileDetailOpen ? 'hidden md:flex' : 'flex'
        } w-full md:w-[320px] lg:w-[350px] shrink-0 flex-col border-r border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#14171A]`}
      >
        {/* Mode switcher + New button */}
        <div className="px-2.5 py-2 border-b border-[#E4E1D8] dark:border-[#252A30] flex items-center justify-between gap-2">
          <div className="inline-flex rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#EFECE3] dark:bg-[#1C2026] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => confirmSwitch(() => setMode('word'))}
              className={`px-2.5 py-1 rounded-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                mode === 'word'
                  ? 'bg-white dark:bg-[#272D35] text-[#171614] dark:text-white shadow-xs'
                  : 'text-[#6C6960] dark:text-[#8E959E]'
              }`}
            >
              Words <span className="font-mono text-[11px] opacity-75">{filteredWords.length}</span>
            </button>
            <button
              type="button"
              onClick={() => confirmSwitch(() => setMode('root'))}
              className={`px-2.5 py-1 rounded-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                mode === 'root'
                  ? 'bg-white dark:bg-[#272D35] text-[#171614] dark:text-white shadow-xs'
                  : 'text-[#6C6960] dark:text-[#8E959E]'
              }`}
            >
              Roots <span className="font-mono text-[11px] opacity-75">{filteredRoots.length}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={mode === 'word' ? startNewWord : startNewRoot}
            className="h-7 px-2.5 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            New {mode === 'word' ? 'Word' : 'Root'}
          </button>
        </div>

        {/* Per-Window Search + Toggle Filters */}
        <div className="px-2.5 py-2 border-b border-[#E4E1D8] dark:border-[#252A30] space-y-2">
          <WindowSearchInput
            value={search}
            onChange={(v) => {
              setSearch(v);
              setVisibleLimit(80);
            }}
            placeholder="Search LD, forms, EN, עברית…"
            resultCount={mode === 'word' ? filteredWords.length : filteredRoots.length}
          />

          <div className="flex flex-wrap items-center gap-1">
            <ToggleFilterButton
              active={audioFilter === 'has_audio'}
              onClick={() => {
                setAudioFilter((cur) => (cur === 'has_audio' ? 'all' : 'has_audio'));
                setVisibleLimit(80);
              }}
            >
              With audio
            </ToggleFilterButton>
            <ToggleFilterButton
              active={audioFilter === 'no_audio'}
              onClick={() => {
                setAudioFilter((cur) => (cur === 'no_audio' ? 'all' : 'no_audio'));
                setVisibleLimit(80);
              }}
            >
              No audio
            </ToggleFilterButton>
            <ToggleFilterButton
              active={missingGlossOnly}
              onClick={() => {
                setMissingGlossOnly((v) => !v);
                setVisibleLimit(80);
              }}
            >
              Missing gloss
            </ToggleFilterButton>
            {(audioFilter !== 'all' || missingGlossOnly || posFilters.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  setAudioFilter('all');
                  setMissingGlossOnly(false);
                  setPosFilters([]);
                  setVisibleLimit(80);
                }}
                className="h-6 px-1.5 text-[10.5px] text-[#0F5C6E] dark:text-[#38BDF8] hover:underline cursor-pointer whitespace-nowrap"
              >
                Reset
              </button>
            )}
          </div>

          {mode === 'word' && availablePosCounts.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {availablePosCounts.map(({ pos, count }) => {
                const active = posFilters.includes(pos);
                return (
                  <ToggleFilterButton
                    key={pos}
                    active={active}
                    count={count}
                    onClick={() => {
                      setPosFilters((prev) =>
                        prev.includes(pos) ? prev.filter((p) => p !== pos) : [...prev, pos],
                      );
                      setVisibleLimit(80);
                    }}
                  >
                    {pos}
                  </ToggleFilterButton>
                );
              })}
            </div>
          )}
        </div>

        {/* Windowed High-Density List */}
        <div
          ref={listRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            if (el.scrollTop + el.clientHeight > el.scrollHeight - 240 && visibleLimit < activeList.length) {
              setVisibleLimit((n) => n + 80);
            }
          }}
          className="flex-1 overflow-y-auto divide-y divide-[#ECEAE2] dark:divide-[#1F242B]"
        >
          {mode === 'word'
            ? filteredWords.slice(0, visibleLimit).map((w) => {
                const isActive = draftWord?.id === w.id;
                const wCuts = attestationsByEntry.get(w.id) || [];
                const bestCut = wCuts.length > 0 ? getBestEntryCut(w.id, w.word) : undefined;
                const isRowPlaying =
                  Boolean(activePlayback?.playing) &&
                  wCuts.some((a) => a.id === activePlayback?.attestation.id);
                const firstM = w.meanings?.[0];
                return (
                  <div
                    key={w.id}
                    role="button"
                    tabIndex={0}
                    onMouseEnter={() => {
                      if (bestCut) void prewarmAttestationCut(bestCut);
                    }}
                    onClick={() => selectWord(w.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectWord(w.id);
                      }
                    }}
                    className={`w-full text-left px-3 py-2 flex items-start justify-between gap-2 transition-colors cursor-pointer ${
                      isRowPlaying
                        ? 'bg-[#0F5C6E]/14 dark:bg-[#38BDF8]/16'
                        : isActive
                          ? 'bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/12'
                          : 'hover:bg-[#EFECE3]/60 dark:hover:bg-[#1C2026]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-1.5">
                        <span className="font-lang font-semibold text-[14px] text-[#171614] dark:text-white truncate">
                          {w.word}
                        </span>
                        <span className="text-[11px] text-[#6C6960] dark:text-[#8E959E] truncate">
                          {[w.pos, w.gender?.[0]].filter(Boolean).join(' · ')}
                        </span>
                      </div>
                      <div className="text-[11.5px] text-[#57544C] dark:text-[#9CA3AF] truncate flex items-center gap-1.5 mt-0.5">
                        {firstM?.meaning_en && <span className="truncate">{firstM.meaning_en}</span>}
                        {firstM?.meaning_he && (
                          <bdi dir="rtl" className="font-hebrew text-[#0F5C6E] dark:text-[#7DD3FC] shrink-0">
                            {firstM.meaning_he}
                          </bdi>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-0.5 shrink-0">
                      <span className="font-mono text-[10px] text-[#8A867C] dark:text-[#6B7280]">{w.id}</span>
                      {bestCut && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isRowPlaying && onStopAttestation) onStopAttestation();
                            else onPlayAttestation(bestCut);
                          }}
                          title={`Play cut "${bestCut.target.surface}" (${bestCut.speaker}, ${bestCut.startSec.toFixed(2)}s–${bestCut.endSec.toFixed(2)}s · ${wCuts.length} cut${wCuts.length > 1 ? 's' : ''})`}
                          className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded font-mono text-[10px] cursor-pointer transition-colors ${
                            isRowPlaying
                              ? 'bg-[#0F5C6E] text-white'
                              : 'bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/15 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E] hover:text-white'
                          }`}
                        >
                          {isRowPlaying ? (
                            <span className="flex items-end gap-[1.5px] h-2.5 w-2.5">
                              <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-1" />
                              <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-2" />
                              <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-3" />
                            </span>
                          ) : (
                            <Play className="w-2.5 h-2.5 fill-current" />
                          )}
                          {wCuts.length}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            : filteredRoots.slice(0, visibleLimit).map((r) => {
                const isActive = draftRoot?.id === r.id;
                const rCuts = attestationsByEntry.get(r.id) || [];
                const bestCut = rCuts.length > 0 ? getBestEntryCut(r.id, r.root) : undefined;
                const isRowPlaying =
                  Boolean(activePlayback?.playing) &&
                  rCuts.some((a) => a.id === activePlayback?.attestation.id);
                const firstM = r.stems?.[0]?.meanings?.[0];
                const stemLabels = (r.stems || []).map((s) => s.stem).join('/');
                return (
                  <div
                    key={r.id}
                    role="button"
                    tabIndex={0}
                    onMouseEnter={() => {
                      if (bestCut) void prewarmAttestationCut(bestCut);
                    }}
                    onClick={() => selectRoot(r.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectRoot(r.id);
                      }
                    }}
                    className={`w-full text-left px-3 py-2 flex items-start justify-between gap-2 transition-colors cursor-pointer ${
                      isRowPlaying
                        ? 'bg-[#0F5C6E]/14 dark:bg-[#38BDF8]/16'
                        : isActive
                          ? 'bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/12'
                          : 'hover:bg-[#EFECE3]/60 dark:hover:bg-[#1C2026]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-1.5">
                        <span className="font-lang tracking-wide font-semibold text-[14px] text-[#171614] dark:text-white">
                          {r.root}
                        </span>
                        {stemLabels && (
                          <span className="font-mono text-[10.5px] text-[#6C6960] dark:text-[#8E959E]">
                            {stemLabels}
                          </span>
                        )}
                      </div>
                      <div className="text-[11.5px] text-[#57544C] dark:text-[#9CA3AF] truncate flex items-center gap-1.5 mt-0.5">
                        {firstM?.meaning_en && <span className="truncate">{firstM.meaning_en}</span>}
                        {firstM?.meaning_he && (
                          <bdi dir="rtl" className="font-hebrew text-[#0F5C6E] dark:text-[#7DD3FC] shrink-0">
                            {firstM.meaning_he}
                          </bdi>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-0.5 shrink-0">
                      <span className="font-mono text-[10px] text-[#8A867C] dark:text-[#6B7280]">{r.id}</span>
                      {bestCut && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isRowPlaying && onStopAttestation) onStopAttestation();
                            else onPlayAttestation(bestCut);
                          }}
                          title={`Play cut "${bestCut.target.surface}" (${bestCut.speaker}, ${bestCut.startSec.toFixed(2)}s–${bestCut.endSec.toFixed(2)}s · ${rCuts.length} cut${rCuts.length > 1 ? 's' : ''})`}
                          className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded font-mono text-[10px] cursor-pointer transition-colors ${
                            isRowPlaying
                              ? 'bg-[#0F5C6E] text-white'
                              : 'bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/15 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E] hover:text-white'
                          }`}
                        >
                          {isRowPlaying ? (
                            <span className="flex items-end gap-[1.5px] h-2.5 w-2.5">
                              <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-1" />
                              <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-2" />
                              <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-3" />
                            </span>
                          ) : (
                            <Play className="w-2.5 h-2.5 fill-current" />
                          )}
                          {rCuts.length}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
          {visibleLimit < activeList.length && (
            <button
              type="button"
              onClick={() => setVisibleLimit((n) => n + 100)}
              className="w-full py-2 text-xs text-[#0F5C6E] dark:text-[#38BDF8] hover:underline cursor-pointer"
            >
              Show more ({activeList.length - visibleLimit} remaining)
            </button>
          )}
        </div>
      </aside>

      {/* Right Detail & Editor Pane */}
      <section
        className={`${
          mobileDetailOpen ? 'flex' : 'hidden md:flex'
        } flex-1 min-w-0 flex-col bg-white dark:bg-[#111315] overflow-hidden`}
      >
        {/* Unsaved Changes Guard Banner */}
        {pendingSwitch && (
          <div className="px-4 py-2 bg-[#FEF3C7] dark:bg-[#451A03] border-b border-[#F59E0B]/40 flex items-center justify-between gap-3 text-xs">
            <span className="text-[#92400E] dark:text-[#FDE68A] font-medium">
              Unsaved edits on this entry. Save or discard before switching?
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={async () => {
                  await handleSave();
                  const fn = pendingSwitch;
                  setPendingSwitch(null);
                  fn();
                }}
                className="px-2.5 py-1 rounded bg-[#0F5C6E] text-white font-medium cursor-pointer"
              >
                Save & Switch
              </button>
              <button
                type="button"
                onClick={() => {
                  const fn = pendingSwitch;
                  setDirty(false);
                  setPendingSwitch(null);
                  fn();
                }}
                className="px-2.5 py-1 rounded border border-[#D97706]/50 text-[#92400E] dark:text-[#FDE68A] cursor-pointer"
              >
                Discard
              </button>
              <button
                type="button"
                onClick={() => setPendingSwitch(null)}
                className="px-2 py-1 text-[#6C6960] dark:text-[#9CA3AF] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Editor Action Bar */}
        <div className="px-4 py-2 border-b border-[#E4E1D8] dark:border-[#252A30] flex items-center justify-between gap-2 shrink-0 bg-[#FAF9F5] dark:bg-[#15181C]">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileDetailOpen(false)}
              className="md:hidden p-1 rounded border border-[#D8D4C8] dark:border-[#2C323B] cursor-pointer"
              aria-label="Back to list"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <span className="font-mono text-xs text-[#6C6960] dark:text-[#8E959E]">
              {mode === 'word' ? draftWord?.id || 'NEW WORD' : draftRoot?.id || 'NEW ROOT'}
            </span>
            {dirty && (
              <span className="text-[11px] font-medium text-[#B45309] dark:text-[#FBBF24]">
                · Unsaved
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {aiEnabled && (
              <button
                type="button"
                onClick={handleAiAutofill}
                disabled={aiBusy}
                className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] hover:border-[#0F5C6E] text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#0F5C6E] dark:text-[#38BDF8]" />
                {aiBusy ? 'Filling…' : 'AI Auto-Fill'}
              </button>
            )}
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || (!dirty && !metaDirty)}
              className="h-7 px-3 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] disabled:opacity-45 text-white text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? 'Saving…' : 'Save'}
            </button>
            {((mode === 'word' && draftWord?.id) || (mode === 'root' && draftRoot?.id)) &&
              (confirmDeleteEntry ? (
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={handleDelete}
                    className="h-7 px-2.5 rounded bg-red-600 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
                  >
                    Confirm Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteEntry(false)}
                    className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-xs cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteEntry(true)}
                  title="Delete entry (undoable with ⌘Z)"
                  className="h-7 px-2.5 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete
                </button>
              ))}
          </div>
        </div>

        {/* Scrollable Editor Body */}
        <div className="flex-1 overflow-y-auto p-4 md:p-5 space-y-5">
          {mode === 'word' && draftWord ? (
            <>
              {/* Word Header & Headword Audio */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-5">
                  <label className="block text-[11px] font-medium text-[#6C6960] dark:text-[#8E959E] mb-1">
                    Naghada Headword
                  </label>
                  <div className="flex items-center gap-1.5">
                    {(() => {
                      const headAtts = draftWord.id
                        ? getSlotAttestations(draftWord.id, 'word_head', draftWord.word)
                        : [];
                      const activeHead = headAtts.find(
                        (a) => activePlayback?.playing && activePlayback.attestation.id === a.id,
                      );
                      return (
                        <>
                          <div className="relative flex-1 overflow-hidden rounded">
                            {activeHead && activePlayback && (
                              <CutProgressFill
                                attestationId={activePlayback.attestation.id}
                                className="pointer-events-none absolute inset-y-0 left-0 bg-[#0F5C6E]/18 dark:bg-[#38BDF8]/22"
                              />
                            )}
                            <input
                              value={draftWord.word}
                              onChange={(e) => {
                                setDraftWord({ ...draftWord, word: e.target.value });
                                setDirty(true);
                              }}
                              placeholder="e.g. āna, bēla, +arʾa"
                              className={`relative w-full h-9 px-2.5 text-base font-semibold rounded border bg-white/90 dark:bg-[#171A1E]/90 focus:outline-none focus:border-[#0F5C6E] transition-all ${
                                activeHead
                                  ? 'border-[#0F5C6E] dark:border-[#38BDF8]'
                                  : 'border-[#D8D4C8] dark:border-[#2C323B]'
                              }`}
                            />
                          </div>
                          {headAtts.map((att) => {
                            const isThisPlaying =
                              Boolean(activePlayback?.playing) && activePlayback?.attestation.id === att.id;
                            return (
                              <button
                                key={att.id}
                                type="button"
                                onClick={() =>
                                  isThisPlaying && onStopAttestation ? onStopAttestation() : onPlayAttestation(att)
                                }
                                title={`Play "${att.target.surface}" (${att.speaker}, ${att.startSec.toFixed(2)}s–${att.endSec.toFixed(2)}s)`}
                                className={`h-9 px-2 rounded border inline-flex items-center gap-1 text-xs font-mono shrink-0 cursor-pointer transition-all ${
                                  isThisPlaying
                                    ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white'
                                    : 'border-[#0F5C6E]/40 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10'
                                }`}
                              >
                                {isThisPlaying ? (
                                  <span className="flex items-end gap-[2px] h-3.5 w-3.5">
                                    <span className="w-[2.5px] h-full rounded-full bg-white animate-eq-bar-1" />
                                    <span className="w-[2.5px] h-full rounded-full bg-white animate-eq-bar-2" />
                                    <span className="w-[2.5px] h-full rounded-full bg-white animate-eq-bar-3" />
                                  </span>
                                ) : (
                                  <Play className="w-3 h-3 fill-current" />
                                )}
                              </button>
                            );
                          })}
                          {draftWord.id && onOpenWordClipAligner && (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenWordClipAligner({
                                  targetWord: draftWord.word,
                                  entryType: 'word',
                                  entryId: draftWord.id,
                                  slotKind: 'word_head',
                                  contextEn: draftWord.meanings[0]?.meaning_en,
                                  contextHe: draftWord.meanings[0]?.meaning_he,
                                })
                              }
                              title="Define & link spoken audio boundaries for this word (AI / Waveform)"
                              className="h-9 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[#6C6960] hover:text-[#0F5C6E] dark:text-[#9CA3AF] dark:hover:text-[#38BDF8] inline-flex items-center shrink-0 cursor-pointer"
                            >
                              <Scissors className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </>
                      );
                    })()}
                  </div>
                </div>

                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-medium text-[#6C6960] dark:text-[#8E959E] mb-1">
                    Part of Speech
                  </label>
                  <select
                    value={draftWord.pos || ''}
                    onChange={(e) => {
                      setDraftWord({ ...draftWord, pos: e.target.value || undefined });
                      setDirty(true);
                    }}
                    className="w-full h-9 px-2 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                  >
                    <option value="">—</option>
                    {POS_OPTIONS.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-medium text-[#6C6960] dark:text-[#8E959E] mb-1">
                    Gender
                  </label>
                  <select
                    value={draftWord.gender || ''}
                    disabled={draftWord.number === 'plural' || draftWord.number === 'plurale_tantum'}
                    onChange={(e) => {
                      setDraftWord({ ...draftWord, gender: e.target.value || undefined });
                      setDirty(true);
                    }}
                    className="w-full h-9 px-2 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] disabled:opacity-45"
                  >
                    <option value="">—</option>
                    <option value="masculine">masculine</option>
                    <option value="feminine">feminine</option>
                    <option value="common">common</option>
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-medium text-[#6C6960] dark:text-[#8E959E] mb-1">
                    Number
                  </label>
                  <select
                    value={draftWord.number || ''}
                    onChange={(e) => {
                      const val = e.target.value || undefined;
                      setDraftWord({
                        ...draftWord,
                        number: val,
                        gender: val === 'plural' || val === 'plurale_tantum' ? undefined : draftWord.gender,
                      });
                      setDirty(true);
                    }}
                    className="w-full h-9 px-2 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                  >
                    <option value="">singular</option>
                    <option value="plural">plural</option>
                    <option value="plurale_tantum">plurale_tantum</option>
                  </select>
                </div>
              </div>

              {/* Live Naghada IPA Strip */}
              <div className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 rounded bg-[#FAF9F5] dark:bg-[#15181C] border border-[#E4E1D8] dark:border-[#252A30] text-xs">
                <span className="font-mono text-[10.5px] uppercase tracking-wider text-[#6C6960] dark:text-[#8E959E]">
                  Naghada IPA
                </span>
                <span className="font-mono text-sm text-[#0F5C6E] dark:text-[#38BDF8] font-medium">
                  /{metaDraft.ipaOverride?.trim() || computeNaghadaIpa(draftWord.word, false) || '—'}/
                </span>
                {metaDraft.ipaOverride?.trim() ? (
                  <span className="text-[10px] font-mono text-amber-700 dark:text-amber-400">(override)</span>
                ) : (
                  <span className="text-[10px] text-[#8A867C]">(auto)</span>
                )}
                <input
                  value={metaDraft.ipaOverride || ''}
                  onChange={(e) => {
                    setMetaDraft((p) => ({ ...p, ipaOverride: e.target.value }));
                    setMetaDirty(true);
                  }}
                  placeholder="Optional custom IPA override…"
                  className="ml-auto h-6 px-2 text-[11px] font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315] w-48"
                />
              </div>

              {/* Root, Pattern, Etymology & Resolved Root Picker */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-5 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[11px] font-medium text-[#6C6960] dark:text-[#8E959E]">
                      Linked Verbal Root
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowRawRootInput((v) => !v)}
                      className="text-[10.5px] text-[#0F5C6E] dark:text-[#38BDF8] hover:underline cursor-pointer"
                    >
                      {showRawRootInput ? 'Hide raw' : 'Edit raw'}
                    </button>
                  </div>

                  {/* Always show resolved root headword + gloss inline */}
                  {draftWord.root && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {resolver.resolveRootField(draftWord.root).map((part, i) =>
                        part.ref ? (
                          <EntityRefLink
                            key={`${part.raw}-${i}`}
                            id={part.raw}
                            resolver={resolver}
                            onJump={(t, id) => (t === 'root' ? selectRoot(id) : selectWord(id))}
                            onRemove={() => {
                              const next = draftWord.root!
                                .replace(part.raw, '')
                                .replace(/\s+/g, ' ')
                                .trim();
                              setDraftWord({ ...draftWord, root: next || undefined });
                              setDirty(true);
                            }}
                          />
                        ) : (
                          <span key={i} className="font-mono text-[11px] text-[#6C6960]">
                            {part.raw}
                          </span>
                        ),
                      )}
                    </div>
                  )}

                  <EntitySearchPicker
                    resolver={resolver}
                    kind="root"
                    placeholder="Search root skeleton, gloss, or ID…"
                    onSelect={(ref) => {
                      setDraftWord({ ...draftWord, root: ref.id });
                      setDirty(true);
                    }}
                  />

                  {showRawRootInput && (
                    <input
                      value={draftWord.root || ''}
                      onChange={(e) => {
                        setDraftWord({ ...draftWord, root: e.target.value || undefined });
                        setDirty(true);
                      }}
                      placeholder="e.g. r0263 or II r0263"
                      className="w-full h-7 px-2 text-xs font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                    />
                  )}

                  {inferredRootCandidates.length > 0 && (
                    <div className="flex flex-wrap gap-1 items-center text-[11px]">
                      <span className="text-[#6C6960] dark:text-[#8E959E]">Suggested:</span>
                      {inferredRootCandidates.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => {
                            setDraftWord({ ...draftWord, root: r.id });
                            setDirty(true);
                          }}
                          className="px-1.5 py-0.5 rounded border border-[#0F5C6E]/40 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 cursor-pointer inline-flex items-center gap-1"
                        >
                          <span className="font-mono font-semibold">{r.root}</span>
                          {r.stems?.[0]?.meanings?.[0]?.meaning_en && (
                            <span className="opacity-80 truncate max-w-[100px]">
                              “{r.stems[0].meanings[0].meaning_en}”
                            </span>
                          )}
                          <span className="font-mono text-[10px] opacity-65">{r.id}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-medium text-[#6C6960] dark:text-[#8E959E] mb-1">
                    Pattern
                  </label>
                  <input
                    value={draftWord.pattern || ''}
                    onChange={(e) => {
                      setDraftWord({ ...draftWord, pattern: e.target.value || undefined });
                      setDirty(true);
                    }}
                    placeholder="CaCoCa, CCīCa…"
                    className="w-full h-8 px-2 text-xs font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                  />
                </div>

                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-medium text-[#6C6960] dark:text-[#8E959E] mb-1">
                    Etymology / From
                  </label>
                  <input
                    value={draftWord.from || ''}
                    onChange={(e) => {
                      setDraftWord({ ...draftWord, from: e.target.value || undefined });
                      setDirty(true);
                    }}
                    placeholder="Persian, Kurdish, Hebrew…"
                    className="w-full h-8 px-2 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-medium text-[#6C6960] dark:text-[#8E959E] mb-1">
                    Countability
                  </label>
                  <select
                    value={draftWord.countability || ''}
                    onChange={(e) => {
                      setDraftWord({ ...draftWord, countability: e.target.value || undefined });
                      setDirty(true);
                    }}
                    className="w-full h-8 px-2 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                  >
                    <option value="">countable</option>
                    <option value="mass">mass</option>
                    <option value="collective">collective</option>
                  </select>
                </div>
              </div>

              {/* Inflected Forms & Variations with Form-Exact Audio Cuts (e.g. axni -> w0385.forms.plural.axni!) */}
              <div className="border-t border-[#ECEAE2] dark:border-[#22272E] pt-3">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-semibold text-[#57544C] dark:text-[#9CA3AF]">
                    Inflected Forms & Variations (Form-Exact Audio)
                  </h3>
                </div>

                <div className="space-y-2">
                  {/* Input Row FIRST (h-8) */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      value={newFormKey}
                      onChange={(e) => setNewFormKey(e.target.value)}
                      className="h-8 px-2.5 text-xs rounded-md border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] text-[#171614] dark:text-[#ECEEEB]"
                    >
                      {FORM_KEYS.map((fk) => (
                        <option key={fk.key} value={fk.key}>
                          {fk.label}
                        </option>
                      ))}
                    </select>
                    <input
                      value={newFormVal}
                      onChange={(e) => setNewFormVal(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && newFormVal.trim()) {
                          e.preventDefault();
                          const nextForms = { ...(draftWord.forms || {}) };
                          const existing = nextForms[newFormKey];
                          const merged = existing
                            ? [...(Array.isArray(existing) ? existing : [existing]), newFormVal.trim()]
                            : [newFormVal.trim()];
                          nextForms[newFormKey] = merged.length === 1 ? merged[0] : merged;
                          setDraftWord({ ...draftWord, forms: nextForms });
                          setNewFormVal('');
                          setDirty(true);
                        }
                      }}
                      placeholder="Add inflected form (e.g. axni)…"
                      className="h-8 px-2.5 text-xs rounded-md border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] flex-1 min-w-[180px] max-w-sm focus:outline-none focus:border-[#0F5C6E]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newFormVal.trim()) return;
                        const nextForms = { ...(draftWord.forms || {}) };
                        const existing = nextForms[newFormKey];
                        const merged = existing
                          ? [...(Array.isArray(existing) ? existing : [existing]), newFormVal.trim()]
                          : [newFormVal.trim()];
                        nextForms[newFormKey] = merged.length === 1 ? merged[0] : merged;
                        setDraftWord({ ...draftWord, forms: nextForms });
                        setNewFormVal('');
                        setDirty(true);
                      }}
                      className="h-8 px-3 text-xs font-medium rounded-md border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] hover:border-[#0F5C6E] hover:text-[#0F5C6E] dark:hover:text-[#38BDF8] transition-colors cursor-pointer whitespace-nowrap"
                    >
                      Add
                    </button>
                  </div>

                  {/* Saved Form Cards AFTER input row, matching exact h-8 height */}
                  {Object.entries(draftWord.forms || {}).some(([, v]) => Boolean(v)) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {Object.entries(draftWord.forms || {}).flatMap(([fKey, fVal]) => {
                        if (!fVal) return [];
                        const vals = Array.isArray(fVal) ? fVal : [fVal];
                        const fkLabel = FORM_KEYS.find((f) => f.key === fKey)?.label || fKey;
                        return vals.map((surface, idx) => {
                          const formAtts = draftWord.id
                            ? getSlotAttestations(draftWord.id, 'word_form', surface, fKey)
                            : [];
                          const isFormPlaying =
                            Boolean(activePlayback?.playing) &&
                            formAtts.some((a) => a.id === activePlayback?.attestation.id);
                          return (
                            <div
                              key={`${fKey}-${idx}`}
                              className={`relative overflow-hidden h-8 inline-flex items-center gap-1.5 px-2.5 rounded-md border text-xs transition-all ${
                                isFormPlaying
                                  ? 'border-[#0F5C6E] dark:border-[#38BDF8] bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/12'
                                  : 'border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#181B20]'
                              }`}
                            >
                              {isFormPlaying && activePlayback && (
                                <CutProgressFill
                                  attestationId={activePlayback.attestation.id}
                                  className="pointer-events-none absolute inset-y-0 left-0 bg-[#0F5C6E]/18 dark:bg-[#38BDF8]/22"
                                />
                              )}
                              <span className="relative font-mono text-[10.5px] text-[#7A766C] dark:text-[#8E959E] select-none">
                                {fkLabel}
                              </span>
                              <span className="relative text-[#D8D4C8] dark:text-[#2C323B] select-none">·</span>
                              <span className="relative font-lang font-medium text-[13px] text-[#171614] dark:text-white">
                                {surface}
                              </span>
                              {formAtts.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    isFormPlaying && onStopAttestation
                                      ? onStopAttestation()
                                      : onPlayAttestation(formAtts[0])
                                  }
                                  title={`Play exact form "${surface}" (${formAtts[0].speaker}, ${formAtts.length} cut${formAtts.length > 1 ? 's' : ''})`}
                                  className="relative inline-flex items-center gap-0.5 text-[#0F5C6E] dark:text-[#38BDF8] font-mono text-[10.5px] tabular-nums hover:underline cursor-pointer"
                                >
                                  {isFormPlaying ? (
                                    <span className="flex items-end gap-[1.5px] h-3 w-3">
                                      <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-1" />
                                      <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-2" />
                                      <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-3" />
                                    </span>
                                  ) : (
                                    <Play className="w-2.5 h-2.5 fill-current" />
                                  )}
                                  {formAtts.length}
                                </button>
                              )}
                              {draftWord.id && onOpenWordClipAligner && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenWordClipAligner({
                                      targetWord: surface,
                                      entryType: 'word',
                                      entryId: draftWord.id,
                                      slotKind: 'word_form',
                                      formKey: fKey,
                                      contextEn: draftWord.meanings[0]?.meaning_en,
                                      contextHe: draftWord.meanings[0]?.meaning_he,
                                    })
                                  }
                                  title={`Clip & link audio for form "${surface}"`}
                                  className="relative text-[#8A867C] hover:text-[#0F5C6E] dark:hover:text-[#38BDF8] cursor-pointer"
                                >
                                  <Scissors className="w-3 h-3" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  const nextForms = { ...(draftWord.forms || {}) };
                                  const rem = vals.filter((_, i) => i !== idx);
                                  if (rem.length === 0) delete nextForms[fKey];
                                  else nextForms[fKey] = rem.length === 1 ? rem[0] : rem;
                                  setDraftWord({
                                    ...draftWord,
                                    forms: Object.keys(nextForms).length ? nextForms : undefined,
                                  });
                                  setDirty(true);
                                }}
                                className="relative text-[#8A867C] hover:text-red-600 cursor-pointer"
                                aria-label={`Remove ${surface}`}
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          );
                        });
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Meanings (with meaning-level POS override) */}
              <div className="border-t border-[#ECEAE2] dark:border-[#22272E] pt-3">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[#57544C] dark:text-[#9CA3AF]">
                    Meanings ({draftWord.meanings.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      setDraftWord({
                        ...draftWord,
                        meanings: [...draftWord.meanings, { id: '', meaning_en: '', meaning_he: '' }],
                      });
                      setDirty(true);
                    }}
                    className="text-xs text-[#0F5C6E] dark:text-[#38BDF8] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add meaning
                  </button>
                </div>

                <div className="space-y-2">
                  {draftWord.meanings.map((m, idx) => (
                    <div
                      key={m.id || `m-${idx}`}
                      className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center p-2 rounded border border-[#ECEAE2] dark:border-[#232830] bg-[#FAF9F5]/60 dark:bg-[#15181C]"
                    >
                      <span className="sm:col-span-1 font-mono text-[10.5px] text-[#8A867C]">
                        {m.id || `#${idx + 1}`}
                      </span>
                      <input
                        value={m.meaning_en || ''}
                        onChange={(e) => {
                          const next = [...draftWord.meanings];
                          next[idx] = { ...m, meaning_en: e.target.value };
                          setDraftWord({ ...draftWord, meanings: next });
                          setDirty(true);
                        }}
                        placeholder="English gloss"
                        className="sm:col-span-5 h-7 px-2 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                      />
                      <input
                        dir="rtl"
                        value={m.meaning_he || ''}
                        onChange={(e) => {
                          const next = [...draftWord.meanings];
                          next[idx] = { ...m, meaning_he: e.target.value };
                          setDraftWord({ ...draftWord, meanings: next });
                          setDirty(true);
                        }}
                        placeholder="פירוש בעברית"
                        className="sm:col-span-4 h-7 px-2 text-xs font-hebrew rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                      />
                      <select
                        value={m.pos || ''}
                        title="Optional meaning-level POS override"
                        onChange={(e) => {
                          const next = [...draftWord.meanings];
                          next[idx] = { ...m, pos: e.target.value || undefined };
                          setDraftWord({ ...draftWord, meanings: next });
                          setDirty(true);
                        }}
                        className="sm:col-span-1 h-7 px-1 text-[11px] rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                      >
                        <option value="">POS</option>
                        {POS_OPTIONS.map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          setDraftWord({
                            ...draftWord,
                            meanings: draftWord.meanings.filter((_, i) => i !== idx),
                          });
                          setDirty(true);
                        }}
                        className="sm:col-span-1 justify-self-end text-[#8A867C] hover:text-red-600 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Examples */}
              <div className="border-t border-[#ECEAE2] dark:border-[#22272E] pt-3">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[#57544C] dark:text-[#9CA3AF]">
                    Examples ({(draftWord.examples || []).length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      setDraftWord({
                        ...draftWord,
                        examples: [...(draftWord.examples || []), { lishan_didan: '', meaning_en: '', meaning_he: '' }],
                      });
                      setDirty(true);
                    }}
                    className="text-xs text-[#0F5C6E] dark:text-[#38BDF8] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add example
                  </button>
                </div>
                <div className="space-y-2">
                  {(draftWord.examples || []).map((ex, idx) => (
                    <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center text-xs">
                      <input
                        value={ex.lishan_didan || ''}
                        onChange={(e) => {
                          const arr = [...(draftWord.examples || [])];
                          arr[idx] = { ...ex, lishan_didan: e.target.value };
                          setDraftWord({ ...draftWord, examples: arr });
                          setDirty(true);
                        }}
                        placeholder="Naghada sentence…"
                        className="sm:col-span-4 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                      />
                      <input
                        value={ex.meaning_en || ''}
                        onChange={(e) => {
                          const arr = [...(draftWord.examples || [])];
                          arr[idx] = { ...ex, meaning_en: e.target.value };
                          setDraftWord({ ...draftWord, examples: arr });
                          setDirty(true);
                        }}
                        placeholder="English translation…"
                        className="sm:col-span-4 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                      />
                      <input
                        dir="rtl"
                        value={ex.meaning_he || ''}
                        onChange={(e) => {
                          const arr = [...(draftWord.examples || [])];
                          arr[idx] = { ...ex, meaning_he: e.target.value };
                          setDraftWord({ ...draftWord, examples: arr });
                          setDirty(true);
                        }}
                        placeholder="תרגום עברי…"
                        className="sm:col-span-3 h-7 px-2 font-hebrew rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setDraftWord({
                            ...draftWord,
                            examples: (draftWord.examples || []).filter((_, i) => i !== idx),
                          });
                          setDirty(true);
                        }}
                        className="sm:col-span-1 justify-self-end text-[#8A867C] hover:text-red-600 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </>
          ) : mode === 'root' && draftRoot ? (
            <>
              {/* Root Header & Root Audio Cuts */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-5">
                  <label className="block text-[11px] font-medium text-[#6C6960] dark:text-[#8E959E] mb-1">
                    Naghada Root Skeleton
                  </label>
                  <div className="flex items-center gap-1.5">
                    {(() => {
                      const rootCuts = draftRoot.id ? attestationsByEntry.get(draftRoot.id) || [] : [];
                      const bestRootCut = rootCuts[0];
                      const isRootPlaying = Boolean(
                        activePlayback?.playing && rootCuts.some((a) => a.id === activePlayback.attestation.id),
                      );
                      return (
                        <>
                          <div className="relative flex-1 overflow-hidden rounded">
                            {isRootPlaying && activePlayback && (
                              <CutProgressFill
                                attestationId={activePlayback.attestation.id}
                                className="pointer-events-none absolute inset-y-0 left-0 bg-[#0F5C6E]/18 dark:bg-[#38BDF8]/22"
                              />
                            )}
                            <input
                              value={draftRoot.root}
                              onChange={(e) => {
                                setDraftRoot({ ...draftRoot, root: e.target.value });
                                setDirty(true);
                              }}
                              placeholder="e.g. ∅-d-y, +r-x-š, h-w-y/∅"
                              className={`relative w-full h-9 px-2.5 text-base font-lang tracking-wide font-semibold rounded border bg-white/90 dark:bg-[#171A1E]/90 ${
                                isRootPlaying
                                  ? 'border-[#0F5C6E] dark:border-[#38BDF8]'
                                  : 'border-[#D8D4C8] dark:border-[#2C323B]'
                              }`}
                            />
                          </div>
                          {bestRootCut && (
                            <button
                              type="button"
                              onClick={() =>
                                isRootPlaying && onStopAttestation
                                  ? onStopAttestation()
                                  : onPlayAttestation(bestRootCut)
                              }
                              title={`Play cut "${bestRootCut.target.surface}" (${bestRootCut.speaker}, ${bestRootCut.startSec.toFixed(2)}s–${bestRootCut.endSec.toFixed(2)}s)`}
                              className={`h-9 px-2 rounded border inline-flex items-center gap-1 text-xs font-mono shrink-0 cursor-pointer transition-all ${
                                isRootPlaying
                                  ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white'
                                  : 'border-[#0F5C6E]/40 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10'
                              }`}
                            >
                              {isRootPlaying ? (
                                <span className="flex items-end gap-[2px] h-3.5 w-3.5">
                                  <span className="w-[2.5px] h-full rounded-full bg-white animate-eq-bar-1" />
                                  <span className="w-[2.5px] h-full rounded-full bg-white animate-eq-bar-2" />
                                  <span className="w-[2.5px] h-full rounded-full bg-white animate-eq-bar-3" />
                                </span>
                              ) : (
                                <Play className="w-3 h-3 fill-current" />
                              )}
                              <span>{rootCuts.length}</span>
                            </button>
                          )}
                          {draftRoot.id && onOpenWordClipAligner && (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenWordClipAligner({
                                  targetWord: draftRoot.stems?.[0]?.bases?.realis || draftRoot.root,
                                  entryType: 'root',
                                  entryId: draftRoot.id,
                                  slotKind: 'root_conjugated',
                                  stemId: draftRoot.stems?.[0]?.id,
                                  contextEn: draftRoot.stems?.[0]?.meanings?.[0]?.meaning_en,
                                  contextHe: draftRoot.stems?.[0]?.meanings?.[0]?.meaning_he,
                                })
                              }
                              title="Define & link spoken audio cut for this root (AI / Waveform)"
                              className="h-9 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[#6C6960] hover:text-[#0F5C6E] dark:text-[#9CA3AF] dark:hover:text-[#38BDF8] inline-flex items-center shrink-0 cursor-pointer"
                            >
                              <Scissors className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </>
                      );
                    })()}
                  </div>
                </div>
                <div className="sm:col-span-5">
                  <label className="block text-[11px] font-medium text-[#6C6960] dark:text-[#8E959E] mb-1">
                    Etymology / From
                  </label>
                  <input
                    value={draftRoot.from || ''}
                    onChange={(e) => {
                      setDraftRoot({ ...draftRoot, from: e.target.value || undefined });
                      setDirty(true);
                    }}
                    placeholder="Aramaic, Persian, Kurdish…"
                    className="w-full h-9 px-2.5 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <button
                    type="button"
                    onClick={() => setShowConjugator((v) => !v)}
                    className="w-full h-9 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-xs font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
                  >
                    {showConjugator ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    Conjugator
                  </button>
                </div>
              </div>

              {/* Live Naghada Root IPA Strip */}
              <div className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 rounded bg-[#FAF9F5] dark:bg-[#15181C] border border-[#E4E1D8] dark:border-[#252A30] text-xs">
                <span className="font-mono text-[10.5px] uppercase tracking-wider text-[#6C6960] dark:text-[#8E959E]">
                  Root IPA
                </span>
                <span className="font-mono text-sm text-[#0F5C6E] dark:text-[#38BDF8] font-medium">
                  /{metaDraft.ipaOverride?.trim() || computeNaghadaIpa(draftRoot.root, true) || '—'}/
                </span>
                <input
                  value={metaDraft.ipaOverride || ''}
                  onChange={(e) => {
                    setMetaDraft((p) => ({ ...p, ipaOverride: e.target.value }));
                    setMetaDirty(true);
                  }}
                  placeholder="Optional custom IPA override…"
                  className="ml-auto h-6 px-2 text-[11px] font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315] w-48"
                />
              </div>

              {/* Embedded Live Naghada Conjugator Preview (with Recording Cut Playback & Clipping) */}
              {showConjugator && paradigm && (
                <div className="p-3 rounded border border-[#0F5C6E]/30 bg-[#0F5C6E]/5 dark:bg-[#38BDF8]/8 text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#0F5C6E] dark:text-[#7DD3FC]">
                      Live Naghada Conjugation Paradigm ({draftRoot.root})
                    </span>
                    <span className="font-mono text-[10px] text-[#6C6960] dark:text-[#8E959E]">
                      lishan-conjugation.js
                    </span>
                  </div>
                  {paradigm.error ? (
                    <p className="text-[#6C6960] dark:text-[#9CA3AF]">{paradigm.error}</p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {paradigm.rows.map((row) => (
                        <div
                          key={row.tense}
                          className="p-2 rounded bg-white dark:bg-[#15181C] border border-[#E4E1D8] dark:border-[#252A30]"
                        >
                          <div className="font-semibold text-[11px] text-[#57544C] dark:text-[#9CA3AF] mb-1">
                            {row.label}
                          </div>
                          <div className="flex flex-wrap gap-x-2.5 gap-y-1 font-mono text-[11.5px]">
                            {row.forms.map((f) => {
                              const fFold = foldClientSearch(f.form);
                              const formCut = entryAttestations.find(
                                (a) => foldClientSearch(a.target.surface) === fFold,
                              );
                              const isFormCutPlaying = Boolean(
                                formCut && activePlayback?.playing && activePlayback.attestation.id === formCut.id,
                              );
                              return (
                                <span
                                  key={f.morph}
                                  className={`group inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors ${
                                    isFormCutPlaying
                                      ? 'bg-[#0F5C6E]/20 dark:bg-[#38BDF8]/25 ring-1 ring-[#0F5C6E] dark:ring-[#38BDF8]'
                                      : formCut
                                        ? 'bg-[#0F5C6E]/8 dark:bg-[#38BDF8]/12'
                                        : ''
                                  }`}
                                >
                                  <span className="text-[#8A867C]">{f.morph}:</span>
                                  <span className="text-[#171614] dark:text-white">{f.form}</span>
                                  {formCut && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        isFormCutPlaying && onStopAttestation
                                          ? onStopAttestation()
                                          : onPlayAttestation(formCut)
                                      }
                                      title={`Play recording cut "${formCut.target.surface}" (${formCut.startSec.toFixed(2)}s–${formCut.endSec.toFixed(2)}s)`}
                                      className="text-[#0F5C6E] dark:text-[#38BDF8] inline-flex items-center cursor-pointer"
                                    >
                                      {isFormCutPlaying ? (
                                        <span className="flex items-end gap-[1px] h-2.5 w-2.5">
                                          <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-1" />
                                          <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-2" />
                                          <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-3" />
                                        </span>
                                      ) : (
                                        <Play className="w-2.5 h-2.5 fill-current" />
                                      )}
                                    </button>
                                  )}
                                  {draftRoot.id && onOpenWordClipAligner && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onOpenWordClipAligner({
                                          attestation: formCut,
                                          targetWord: f.form,
                                          entryType: 'root',
                                          entryId: draftRoot.id,
                                          slotKind: 'root_conjugated',
                                          stemId: draftRoot.stems?.[0]?.id,
                                          contextEn: draftRoot.stems?.[0]?.meanings?.[0]?.meaning_en,
                                          contextHe: draftRoot.stems?.[0]?.meanings?.[0]?.meaning_he,
                                        })
                                      }
                                      title={formCut ? `Edit cut for "${f.form}"` : `Clip audio for "${f.form}"`}
                                      className="opacity-0 group-hover:opacity-100 text-[#8A867C] hover:text-[#0F5C6E] dark:hover:text-[#38BDF8] transition-opacity cursor-pointer"
                                    >
                                      <Scissors className="w-2.5 h-2.5" />
                                    </button>
                                  )}
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Stems */}
              <div className="border-t border-[#ECEAE2] dark:border-[#22272E] pt-3 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[#57544C] dark:text-[#9CA3AF]">
                    Stems ({draftRoot.stems.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      const nextStem: RootStem = {
                        id: '',
                        stem: 'II',
                        bases: { realis: '', irrealis: '', past: '', imperative: '' },
                        meanings: [{ id: '', transitivity: 'transitive', meaning_en: '', meaning_he: '' }],
                      };
                      setDraftRoot({ ...draftRoot, stems: [...draftRoot.stems, nextStem] });
                      setDirty(true);
                    }}
                    className="text-xs text-[#0F5C6E] dark:text-[#38BDF8] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add stem
                  </button>
                </div>

                {draftRoot.stems.map((st, sIdx) => (
                  <div
                    key={st.id || `st-${sIdx}`}
                    className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5]/60 dark:bg-[#15181C] space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <select
                          value={st.stem}
                          onChange={(e) => {
                            const stems = structuredClone(draftRoot.stems);
                            stems[sIdx].stem = e.target.value;
                            setDraftRoot({ ...draftRoot, stems });
                            setDirty(true);
                          }}
                          className="h-7 px-2 font-mono font-semibold text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                        >
                          {STEM_OPTIONS.map((o) => (
                            <option key={o} value={o}>
                              Stem {o}
                            </option>
                          ))}
                        </select>
                        <input
                          value={st.pretendant || ''}
                          onChange={(e) => {
                            const stems = structuredClone(draftRoot.stems);
                            stems[sIdx].pretendant = e.target.value || undefined;
                            setDraftRoot({ ...draftRoot, stems });
                            setDirty(true);
                          }}
                          placeholder="pretendant (e.g. m-d-y)"
                          className="h-7 px-2 font-mono text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] w-40"
                        />
                        <span className="font-mono text-[10.5px] text-[#8A867C]">{st.id || 'NEW'}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setDraftRoot({
                            ...draftRoot,
                            stems: draftRoot.stems.filter((_, i) => i !== sIdx),
                          });
                          setDirty(true);
                        }}
                        className="text-[#8A867C] hover:text-red-600 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Bases (realis, irrealis, past, imperative) — locked (unlockable) when verb class is approved */}
                    {(() => {
                      const approvedClassId =
                        st.class && activeGrammarSchema.classes[st.class] ? st.class : undefined;
                      const classGeneratedBases = approvedClassId
                        ? getClassGeneratedBasesForStem(
                            activeGrammarSchema,
                            approvedClassId,
                            draftRoot.root,
                            st.stem || 'I',
                          )
                        : null;
                      return (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          {(['realis', 'irrealis', 'past', 'imperative'] as const).map((bk) => {
                            const isCustom = Boolean(st.customBases?.includes(bk));
                            const isLocked = Boolean(approvedClassId && !isCustom);
                            const classVal = classGeneratedBases?.[bk] || '';
                            const val = isLocked ? classVal || st.bases?.[bk] || '' : st.bases?.[bk] || '';
                            const baseAtts =
                              draftRoot.id && val
                                ? getSlotAttestations(draftRoot.id, 'root_base', val, undefined, st.id, bk)
                                : [];
                            const isBasePlaying =
                              Boolean(activePlayback?.playing) &&
                              baseAtts.some((a) => a.id === activePlayback?.attestation.id);
                            return (
                              <div key={bk}>
                                <div className="flex items-center justify-between mb-0.5 gap-1">
                                  <div className="flex items-center gap-1 min-w-0">
                                    <label className="text-[10.5px] font-mono text-[#6C6960] dark:text-[#8E959E]">
                                      {bk}
                                    </label>
                                    {approvedClassId && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const stems = structuredClone(draftRoot.stems);
                                          const prevCustom = new Set<RootBaseKey>(stems[sIdx].customBases || []);
                                          if (isLocked) {
                                            // Unlock for irregular editing
                                            prevCustom.add(bk);
                                            stems[sIdx].bases = {
                                              ...(stems[sIdx].bases || {}),
                                              [bk]: val,
                                            };
                                          } else {
                                            // Re-lock and reset to class-generated base
                                            prevCustom.delete(bk);
                                            stems[sIdx].bases = {
                                              ...(stems[sIdx].bases || {}),
                                              [bk]: classVal,
                                            };
                                          }
                                          const nextCustom = Array.from(prevCustom);
                                          stems[sIdx].customBases =
                                            nextCustom.length > 0 ? nextCustom : undefined;
                                          setDraftRoot({ ...draftRoot, stems });
                                          setDirty(true);
                                        }}
                                        title={
                                          isLocked
                                            ? `Locked to class ${approvedClassId} — click to unlock & edit irregular form`
                                            : `Unlocked irregular base (class: ${classVal || '—'}) — click to re-lock to class`
                                        }
                                        className={`inline-flex items-center gap-0.5 px-1 py-0.2 rounded text-[9.5px] font-mono cursor-pointer transition-colors ${
                                          isLocked
                                            ? 'text-[#6C6960] dark:text-[#8E959E] hover:text-[#0F5C6E] dark:hover:text-[#38BDF8]'
                                            : 'text-amber-700 dark:text-amber-400 bg-amber-100/80 dark:bg-amber-950/50 hover:bg-amber-200/70'
                                        }`}
                                      >
                                        {isLocked ? (
                                          <Lock className="w-2.5 h-2.5" />
                                        ) : (
                                          <>
                                            <Unlock className="w-2.5 h-2.5" />
                                            <span>custom</span>
                                          </>
                                        )}
                                      </button>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    {baseAtts.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          isBasePlaying && onStopAttestation
                                            ? onStopAttestation()
                                            : onPlayAttestation(baseAtts[0])
                                        }
                                        className="text-[#0F5C6E] dark:text-[#38BDF8] font-mono text-[10px] inline-flex items-center gap-0.5 cursor-pointer"
                                      >
                                        {isBasePlaying ? (
                                          <span className="flex items-end gap-[1.5px] h-2.5 w-3">
                                            <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-1" />
                                            <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-2" />
                                            <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-3" />
                                          </span>
                                        ) : (
                                          <Play className="w-2.5 h-2.5 fill-current" />
                                        )}
                                        {baseAtts.length}
                                      </button>
                                    )}
                                    {draftRoot.id && val && onOpenWordClipAligner && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onOpenWordClipAligner({
                                            targetWord: val,
                                            entryType: 'root',
                                            entryId: draftRoot.id,
                                            slotKind: 'root_base',
                                            stemId: st.id,
                                            baseKey: bk,
                                            contextEn: st.meanings?.[0]?.meaning_en,
                                            contextHe: st.meanings?.[0]?.meaning_he,
                                          })
                                        }
                                        title={`Clip & link audio for ${bk} "${val}"`}
                                        className="text-[#8A867C] hover:text-[#0F5C6E] dark:hover:text-[#38BDF8] cursor-pointer"
                                      >
                                        <Scissors className="w-2.5 h-2.5" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                                <div className="relative overflow-hidden rounded">
                                  {isBasePlaying && activePlayback && (
                                    <CutProgressFill
                                      attestationId={activePlayback.attestation.id}
                                      className="pointer-events-none absolute inset-y-0 left-0 bg-[#0F5C6E]/20 dark:bg-[#38BDF8]/22"
                                    />
                                  )}
                                  <input
                                    value={val}
                                    readOnly={isLocked}
                                    title={
                                      isLocked
                                        ? `Generated by class ${approvedClassId}. Click the lock icon to unlock for irregular roots.`
                                        : approvedClassId && isCustom && classVal
                                          ? `Custom irregular form (class generates: ${classVal})`
                                          : undefined
                                    }
                                    onChange={(e) => {
                                      if (isLocked) return;
                                      const stems = structuredClone(draftRoot.stems);
                                      stems[sIdx].bases = {
                                        ...(stems[sIdx].bases || {}),
                                        [bk]: e.target.value,
                                      };
                                      setDraftRoot({ ...draftRoot, stems });
                                      setDirty(true);
                                    }}
                                    className={`relative w-full h-7 px-2 text-xs font-lang rounded border ${
                                      isBasePlaying
                                        ? 'border-[#0F5C6E] dark:border-[#38BDF8] bg-white/90 dark:bg-[#171A1E]/90'
                                        : isLocked
                                          ? 'border-[#E4E1D8] dark:border-[#252A30] bg-[#F3F1EB]/90 dark:bg-[#14171B] text-[#4A4740] dark:text-[#B9C0C9] cursor-default'
                                          : approvedClassId && isCustom
                                            ? 'border-amber-400/80 dark:border-amber-500/70 bg-amber-50/50 dark:bg-amber-950/20'
                                            : 'border-[#D8D4C8] dark:border-[#2C323B] bg-white/90 dark:bg-[#171A1E]/90'
                                    }`}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })()}

                    {/* Verb Class Engine, Deterministic Virtual Forms, Overrides & Audio Cuts */}
                    <RootStemParadigmPanel
                      root={draftRoot}
                      stem={st}
                      grammarSchema={activeGrammarSchema}
                      entryAttestations={entryAttestations}
                      activePlayback={activePlayback}
                      onChangeClass={(classId, autoDetected) => {
                        const nextRoot = structuredClone(draftRoot);
                        const targetStem = nextRoot.stems[sIdx];
                        if (classId && activeGrammarSchema.classes[classId]) {
                          const genBases = getClassGeneratedBasesForStem(
                            activeGrammarSchema,
                            classId,
                            nextRoot.root,
                            targetStem.stem || 'I',
                          );
                          const nextBases = { ...(targetStem.bases || {}) };
                          const nextCustom: RootBaseKey[] = [];
                          for (const { baseKey } of ROOT_BASE_TO_TENSE) {
                            const existing = (targetStem.bases?.[baseKey] || '').trim();
                            const generated = (genBases[baseKey] || '').trim();
                            if (
                              existing &&
                              generated &&
                              foldVerbSurface(existing) !== foldVerbSurface(generated)
                            ) {
                              // Keep existing irregular base unlocked!
                              nextBases[baseKey] = existing;
                              nextCustom.push(baseKey);
                            } else if (generated) {
                              nextBases[baseKey] = generated;
                            }
                          }
                          targetStem.class = classId;
                          targetStem.classAutoDetected = Boolean(autoDetected);
                          targetStem.bases = nextBases;
                          targetStem.customBases = nextCustom.length > 0 ? nextCustom : undefined;
                        } else {
                          // Unassigning class: preserve visible base forms and clear lock state
                          if (targetStem.class && activeGrammarSchema.classes[targetStem.class]) {
                            const prevGen = getClassGeneratedBasesForStem(
                              activeGrammarSchema,
                              targetStem.class,
                              nextRoot.root,
                              targetStem.stem || 'I',
                            );
                            const snapshotBases = { ...(targetStem.bases || {}) };
                            for (const { baseKey } of ROOT_BASE_TO_TENSE) {
                              if (!targetStem.customBases?.includes(baseKey) && prevGen[baseKey]) {
                                snapshotBases[baseKey] = prevGen[baseKey];
                              }
                            }
                            targetStem.bases = snapshotBases;
                          }
                          targetStem.class = undefined;
                          targetStem.classAutoDetected = undefined;
                          targetStem.customBases = undefined;
                        }
                        setDraftRoot(nextRoot);
                        if (nextRoot.id && !dirty) {
                          void api
                            .saveRoot(nextRoot)
                            .then(({ root: saved }) => {
                              setDraftRoot(structuredClone(saved));
                              onRootSaved(saved);
                              onNotify(
                                classId
                                  ? `Approved Stem ${st.stem} verb class: ${activeGrammarSchema.classes[classId]?.name || classId}`
                                  : `Cleared verb class on Stem ${st.stem}`,
                              );
                            })
                            .catch((err) =>
                              onNotify(err instanceof Error ? err.message : 'Failed to update verb class', 'error'),
                            );
                        } else {
                          setDirty(true);
                        }
                      }}
                      onSaveFormOverride={async (slotKey, surface, syncMergedStems) => {
                        if (draftRoot.id && st.id) {
                          const { root: updated } = await api.updateRootStemOverride(
                            draftRoot.id,
                            st.id,
                            slotKey,
                            surface,
                            syncMergedStems,
                          );
                          setDraftRoot(structuredClone(updated));
                          onRootSaved(updated);
                        } else {
                          const nextRoot = structuredClone(draftRoot);
                          const overrides = { ...(nextRoot.stems[sIdx].formOverrides || {}) };
                          if (surface === null || !surface.trim()) {
                            delete overrides[slotKey];
                          } else {
                            overrides[slotKey] = surface.trim();
                          }
                          nextRoot.stems[sIdx].formOverrides =
                            Object.keys(overrides).length > 0 ? overrides : undefined;
                          setDraftRoot(nextRoot);
                          setDirty(true);
                        }
                      }}
                      onOpenGrammarClass={onOpenGrammarClass}
                      onPlayAttestation={onPlayAttestation}
                      onStopAttestation={onStopAttestation}
                      onOpenWordClipAligner={onOpenWordClipAligner}
                      onNotify={onNotify}
                    />

                    {/* Stem Meanings */}
                    <div className="space-y-1.5">
                      {(st.meanings || []).map((m, mIdx) => (
                        <div key={m.id || `sm-${mIdx}`} className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center">
                          <select
                            value={m.transitivity || 'transitive'}
                            onChange={(e) => {
                              const stems = structuredClone(draftRoot.stems);
                              const list = stems[sIdx].meanings || [];
                              list[mIdx] = {
                                ...m,
                                transitivity: e.target.value,
                                telicity: e.target.value === 'intransitive' ? m.telicity || 'telic' : undefined,
                              };
                              stems[sIdx].meanings = list;
                              setDraftRoot({ ...draftRoot, stems });
                              setDirty(true);
                            }}
                            className="sm:col-span-2 h-7 px-1 text-[11px] rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                          >
                            <option value="transitive">trans.</option>
                            <option value="intransitive">intrans.</option>
                          </select>
                          {m.transitivity === 'intransitive' ? (
                            <select
                              value={m.telicity || ''}
                              onChange={(e) => {
                                const stems = structuredClone(draftRoot.stems);
                                const list = stems[sIdx].meanings || [];
                                list[mIdx] = { ...m, telicity: e.target.value || undefined };
                                stems[sIdx].meanings = list;
                                setDraftRoot({ ...draftRoot, stems });
                                setDirty(true);
                              }}
                              className="sm:col-span-2 h-7 px-1 text-[11px] rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                            >
                              <option value="">telicity?</option>
                              <option value="telic">telic</option>
                              <option value="atelic">atelic</option>
                            </select>
                          ) : (
                            <div className="hidden sm:block sm:col-span-2 text-[10.5px] font-mono text-[#8A867C] px-1">
                              {m.id || `#${mIdx + 1}`}
                            </div>
                          )}
                          <input
                            value={m.meaning_en || ''}
                            onChange={(e) => {
                              const stems = structuredClone(draftRoot.stems);
                              const list = stems[sIdx].meanings || [];
                              list[mIdx] = { ...m, meaning_en: e.target.value };
                              stems[sIdx].meanings = list;
                              setDraftRoot({ ...draftRoot, stems });
                              setDirty(true);
                            }}
                            placeholder="to … (English)"
                            className="sm:col-span-4 h-7 px-2 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                          />
                          <input
                            dir="rtl"
                            value={m.meaning_he || ''}
                            onChange={(e) => {
                              const stems = structuredClone(draftRoot.stems);
                              const list = stems[sIdx].meanings || [];
                              list[mIdx] = { ...m, meaning_he: e.target.value };
                              stems[sIdx].meanings = list;
                              setDraftRoot({ ...draftRoot, stems });
                              setDirty(true);
                            }}
                            placeholder="ל…"
                            className="sm:col-span-3 h-7 px-2 text-xs font-hebrew rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const stems = structuredClone(draftRoot.stems);
                              stems[sIdx].meanings = (stems[sIdx].meanings || []).filter((_, i) => i !== mIdx);
                              setDraftRoot({ ...draftRoot, stems });
                              setDirty(true);
                            }}
                            className="sm:col-span-1 justify-self-end text-[#8A867C] hover:text-red-600 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          const stems = structuredClone(draftRoot.stems);
                          stems[sIdx].meanings = [
                            ...(stems[sIdx].meanings || []),
                            { id: '', transitivity: 'transitive', meaning_en: '', meaning_he: '' },
                          ];
                          setDraftRoot({ ...draftRoot, stems });
                          setDirty(true);
                        }}
                        className="text-[11px] text-[#0F5C6E] dark:text-[#38BDF8] hover:underline cursor-pointer"
                      >
                        + Meaning on Stem {st.stem}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="py-12 text-center text-sm text-[#6C6960]">Select a word or root to inspect and edit.</div>
          )}

          {/* Cross-References (Auto-Reciprocal cf) + Backlinks — Universal ID Resolution */}
          {((mode === 'word' && draftWord) || (mode === 'root' && draftRoot)) && (
            <div className="border-t border-[#ECEAE2] dark:border-[#22272E] pt-3 space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[#57544C] dark:text-[#9CA3AF]">
                Cross-References (Auto-Reciprocal) & Backlinks
              </h3>
              <div className="flex flex-wrap gap-1.5 items-center text-xs">
                {((mode === 'word' ? draftWord?.cf : draftRoot?.cf) || []).map((c, idx) => {
                  const id = cfId(c);
                  const rel = cfRel(c);
                  return (
                    <EntityRefLink
                      key={`${id}-${idx}`}
                      id={id}
                      relation={rel}
                      resolver={resolver}
                      onJump={(t, tid) => (t === 'word' ? selectWord(tid) : selectRoot(tid))}
                      onRemove={() => {
                        if (mode === 'word' && draftWord) {
                          setDraftWord({ ...draftWord, cf: (draftWord.cf || []).filter((_, i) => i !== idx) });
                        } else if (mode === 'root' && draftRoot) {
                          setDraftRoot({ ...draftRoot, cf: (draftRoot.cf || []).filter((_, i) => i !== idx) });
                        }
                        setDirty(true);
                      }}
                    />
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={cfRelInput}
                  onChange={(e) => setCfRelInput(e.target.value)}
                  className="h-7 px-2 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                >
                  <option value="">related (cf)</option>
                  <option value="synonym">synonym</option>
                  <option value="antonym">antonym</option>
                </select>
                <EntitySearchPicker
                  resolver={resolver}
                  kind="all"
                  excludeIds={activeEntryId ? [activeEntryId] : []}
                  placeholder="Search word or root by headword, gloss, or ID to link…"
                  onSelect={(ref) => {
                    const item: CfItem = cfRelInput ? { id: ref.id, relation: cfRelInput } : ref.id;
                    if (mode === 'word' && draftWord) {
                      setDraftWord({ ...draftWord, cf: [...(draftWord.cf || []), item] });
                    } else if (mode === 'root' && draftRoot) {
                      setDraftRoot({ ...draftRoot, cf: [...(draftRoot.cf || []), item] });
                    }
                    setDirty(true);
                  }}
                />
              </div>

              {entryBacklinks.length > 0 && (
                <div className="text-[11.5px] text-[#6C6960] dark:text-[#8E959E] flex flex-wrap gap-1.5 items-center pt-1">
                  <span>Referenced by:</span>
                  {entryBacklinks.map((bl) => (
                    <EntityRefLink
                      key={`${bl.id}-${bl.kind}`}
                      id={bl.id}
                      relation={bl.kind === 'cf' ? undefined : bl.kind}
                      resolver={resolver}
                      compact
                      onJump={(t, tid) => (t === 'word' ? selectWord(tid) : selectRoot(tid))}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Academic Metadata: Etymology Stratum, Naghada Dialect Feature Tags & SIL RWC Domains */}
          {((mode === 'word' && draftWord) || (mode === 'root' && draftRoot)) && (
            <div className="border-t border-[#ECEAE2] dark:border-[#22272E] pt-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[#57544C] dark:text-[#9CA3AF]">
                  Academic Classification (Naghada Dialectology & SIL RWC)
                </h3>
                {metaDirty && activeEntryId && (
                  <button
                    type="button"
                    onClick={() => void handleSaveAcademicMetaOnly()}
                    className="h-6 px-2.5 rounded bg-[#0F5C6E] text-white text-[11px] font-medium cursor-pointer"
                  >
                    Save Metadata
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 text-xs">
                <div className="sm:col-span-4">
                  <label className="block text-[11px] text-[#6C6960] dark:text-[#8E959E] mb-1">
                    Etymological Stratum
                  </label>
                  <select
                    value={metaDraft.etymologyStratum || ''}
                    onChange={(e) => {
                      setMetaDraft((p) => ({
                        ...p,
                        etymologyStratum: (e.target.value || undefined) as EtymologyStratum | undefined,
                      }));
                      setMetaDirty(true);
                    }}
                    className="w-full h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                  >
                    <option value="">Auto / Unspecified</option>
                    {ETYMOLOGY_STRATA.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-4">
                  <label className="block text-[11px] text-[#6C6960] dark:text-[#8E959E] mb-1">
                    Comparative Urmia / Mahabad Cognate
                  </label>
                  <input
                    value={metaDraft.comparativeUrmia || ''}
                    onChange={(e) => {
                      setMetaDraft((p) => ({ ...p, comparativeUrmia: e.target.value }));
                      setMetaDirty(true);
                    }}
                    placeholder="e.g. Urmia form if different…"
                    className="w-full h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                  />
                </div>

                <div className="sm:col-span-4">
                  <label className="block text-[11px] text-[#6C6960] dark:text-[#8E959E] mb-1">
                    Linguistic Note
                  </label>
                  <input
                    value={metaDraft.academicNote || ''}
                    onChange={(e) => {
                      setMetaDraft((p) => ({ ...p, academicNote: e.target.value }));
                      setMetaDirty(true);
                    }}
                    placeholder="Phonological / register note…"
                    className="w-full h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E]"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] text-[#6C6960] dark:text-[#8E959E]">Naghada Dialect Feature Tags</div>
                <div className="flex flex-wrap gap-1">
                  {DIALECT_TAG_OPTIONS.map((tag) => {
                    const active = metaDraft.dialectTags.includes(tag.id);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        onClick={() => {
                          setMetaDraft((p) => ({
                            ...p,
                            dialectTags: active
                              ? p.dialectTags.filter((x) => x !== tag.id)
                              : [...p.dialectTags, tag.id],
                          }));
                          setMetaDirty(true);
                        }}
                        className={`px-2 py-0.5 rounded border text-[11px] transition-colors cursor-pointer ${
                          active
                            ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white font-medium'
                            : 'border-[#D8D4C8] dark:border-[#2C323B] text-[#57544C] dark:text-[#9CA3AF] hover:border-[#0F5C6E]'
                        }`}
                      >
                        {tag.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] text-[#6C6960] dark:text-[#8E959E]">SIL Semantic Domains (RWC / NENA)</div>
                <div className="flex flex-wrap gap-1">
                  {SEMANTIC_DOMAIN_OPTIONS.map((dom) => {
                    const active = metaDraft.semanticDomains.includes(dom.id);
                    return (
                      <button
                        key={dom.id}
                        type="button"
                        onClick={() => {
                          setMetaDraft((p) => ({
                            ...p,
                            semanticDomains: active
                              ? p.semanticDomains.filter((x) => x !== dom.id)
                              : [...p.semanticDomains, dom.id],
                          }));
                          setMetaDirty(true);
                        }}
                        className={`px-2 py-0.5 rounded border text-[11px] transition-colors cursor-pointer ${
                          active
                            ? 'border-[#0F5C6E] bg-[#0F5C6E]/15 text-[#0F5C6E] dark:text-[#38BDF8] font-medium'
                            : 'border-[#D8D4C8] dark:border-[#2C323B] text-[#57544C] dark:text-[#9CA3AF] hover:border-[#0F5C6E]'
                        }`}
                      >
                        {dom.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Form-Exact Audio Attestations Panel for This Entry */}
          {activeEntryId && (
            <div className="border-t border-[#ECEAE2] dark:border-[#22272E] pt-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[#57544C] dark:text-[#9CA3AF]">
                  Spoken Audio Attestations ({entryAttestations.length})
                </h3>
                {onOpenWordClipAligner && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenWordClipAligner({
                        targetWord: mode === 'word' ? draftWord?.word || '' : draftRoot?.root || '',
                        entryType: mode,
                        entryId: activeEntryId,
                        slotKind: mode === 'word' ? 'word_head' : 'root_conjugated',
                        contextEn:
                          mode === 'word'
                            ? draftWord?.meanings[0]?.meaning_en
                            : draftRoot?.stems[0]?.meanings?.[0]?.meaning_en,
                        contextHe:
                          mode === 'word'
                            ? draftWord?.meanings[0]?.meaning_he
                            : draftRoot?.stems[0]?.meanings?.[0]?.meaning_he,
                      })
                    }
                    className="h-7 px-2.5 rounded border border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Scissors className="w-3 h-3" /> Link Word Clip (AI)
                  </button>
                )}
              </div>

              {entryAttestations.length === 0 ? (
                <div className="px-3 py-2.5 rounded border border-dashed border-[#D8D4C8] dark:border-[#2C323B] text-[11.5px] text-[#6C6960] dark:text-[#8E959E]">
                  No word-level audio cuts linked yet. Click <strong>Link Word Clip (AI)</strong> to detect where this
                  word starts &amp; ends in any recording or voice note.
                </div>
              ) : (
                <div className="divide-y divide-[#ECEAE2] dark:divide-[#22272E] border border-[#E4E1D8] dark:border-[#252A30] rounded overflow-hidden">
                  {entryAttestations.map((att) => {
                    const isThisPlaying =
                      Boolean(activePlayback?.playing) && activePlayback?.attestation.id === att.id;
                    const sSec = Number.isFinite(att.startSec) ? att.startSec : 0;
                    const eSec = Number.isFinite(att.endSec) ? att.endSec : 0;
                    return (
                      <div
                        key={att.id}
                        className={`relative px-3 py-2 flex items-center justify-between gap-2 text-xs transition-colors ${
                          isThisPlaying ? 'bg-[#0F5C6E]/8 dark:bg-[#38BDF8]/10' : ''
                        }`}
                      >
                        {isThisPlaying && (
                          <CutProgressFill
                            attestationId={att.id}
                            className="pointer-events-none absolute inset-y-0 left-0 bg-[#0F5C6E]/12 dark:bg-[#38BDF8]/16"
                          />
                        )}
                        <div className="relative min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            {isThisPlaying && (
                              <span className="flex items-end gap-[2px] h-3.5 w-4 shrink-0">
                                <span className="w-[2.5px] h-full rounded-full bg-[#0F5C6E] dark:bg-[#38BDF8] animate-eq-bar-1" />
                                <span className="w-[2.5px] h-full rounded-full bg-[#0F5C6E] dark:bg-[#38BDF8] animate-eq-bar-2" />
                                <span className="w-[2.5px] h-full rounded-full bg-[#0F5C6E] dark:bg-[#38BDF8] animate-eq-bar-3" />
                                <span className="w-[2.5px] h-full rounded-full bg-[#0F5C6E] dark:bg-[#38BDF8] animate-eq-bar-4" />
                              </span>
                            )}
                            <span
                              className={`font-semibold transition-colors ${
                                isThisPlaying
                                  ? 'text-[#0F5C6E] dark:text-[#38BDF8]'
                                  : 'text-[#171614] dark:text-white'
                              }`}
                            >
                              {att.target.surface}
                            </span>
                            <span className="font-mono text-[10.5px] text-[#6C6960] dark:text-[#8E959E]">
                              {att.target.formKey ? `${att.target.formKey}` : att.target.baseKey || att.target.kind} ·{' '}
                              {att.speaker} · {sSec.toFixed(2)}s–{eSec.toFixed(2)}s
                            </span>
                          </div>
                          {att.contextLd && (
                            <p className="text-[11.5px] text-[#57544C] dark:text-[#9CA3AF] truncate mt-0.5">
                              {att.contextLd}
                            </p>
                          )}
                        </div>
                        <div className="relative flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              isThisPlaying && onStopAttestation ? onStopAttestation() : onPlayAttestation(att)
                            }
                            className={`h-6 px-2 rounded inline-flex items-center gap-1 font-mono text-[11px] cursor-pointer ${
                              isThisPlaying ? 'bg-red-600 text-white' : 'bg-[#0F5C6E] text-white'
                            }`}
                          >
                            {isThisPlaying ? (
                              <>
                                <Pause className="w-2.5 h-2.5 fill-current" /> Stop
                              </>
                            ) : (
                              <>
                                <Play className="w-2.5 h-2.5 fill-current" /> Play
                              </>
                            )}
                          </button>
                          {onOpenWordClipAligner && (
                            <button
                              type="button"
                              onClick={() => onOpenWordClipAligner({ attestation: att })}
                              title="Adjust start/end word boundaries (AI / Waveform)"
                              className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Scissors className="w-2.5 h-2.5" /> Trim / AI
                            </button>
                          )}
                          {att.recordingId && (
                            <button
                              type="button"
                              onClick={() => onJumpToTranscript(att.recordingId, att.segmentId, att.startSec)}
                              className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                            >
                              Context
                            </button>
                          )}
                          {onDeleteAttestation && (
                            <button
                              type="button"
                              onClick={() => onDeleteAttestation(att.id)}
                              title="Remove linked word cut"
                              className="h-6 px-1.5 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                            >
                              <Trash2 className="w-2.5 h-2.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
