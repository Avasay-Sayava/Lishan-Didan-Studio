import { useEffect, useState } from 'react';
import {
  Check,
  GitMerge,
  Link2,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  BatchJobStatus,
  DetectorReport,
  RootEntry,
  StagingCandidate,
  WordEntry,
} from '../../shared/types';
import { api } from '../lib/api';
import type { EntityIndex } from '../lib/entityResolver';
import { EntityRefLink } from './EntityRefLink';

interface StagingDetectorsViewProps {
  words: WordEntry[];
  roots: RootEntry[];
  staging: StagingCandidate[];
  resolver: EntityIndex;
  jobs: BatchJobStatus[];
  onOpenEntry: (type: 'word' | 'root', id: string) => void;
  onRefreshBootstrap: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export function StagingDetectorsView({
  words,
  roots,
  staging,
  resolver,
  jobs,
  onOpenEntry,
  onRefreshBootstrap,
  onNotify,
}: StagingDetectorsViewProps) {
  const [subTab, setSubTab] = useState<'detectors' | 'staging'>('detectors');
  const [detectorTab, setDetectorTab] = useState<'duplicates' | 'roots' | 'cf' | 'schema' | 'unindexed' | 'dismissed'>('duplicates');
  const [report, setReport] = useState<DetectorReport | null>(null);
  const [dismissedList, setDismissedList] = useState<Array<{ key: string; category: string; created_at: string }>>([]);
  const [loadingDetectors, setLoadingDetectors] = useState(false);

  // WhatsApp extractor state
  const [waText, setWaText] = useState('');
  const [minYear, setMinYear] = useState(2025);
  const [includeHebOnly, setIncludeHebOnly] = useState(false);
  const [waBusy, setWaBusy] = useState(false);
  const [waSummary, setWaSummary] = useState<string>('');

  const loadDetectors = async () => {
    setLoadingDetectors(true);
    try {
      const [rep, dism] = await Promise.all([api.detectors(), api.dismissedList()]);
      setReport(rep);
      setDismissedList(dism);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Detector scan failed', 'error');
    } finally {
      setLoadingDetectors(false);
    }
  };

  useEffect(() => {
    void loadDetectors();
  }, [words.length, roots.length]);

  const handleMerge = async (entryType: 'word' | 'root', keepId: string, dropId: string) => {
    try {
      await api.mergeEntries(entryType, keepId, dropId);
      onRefreshBootstrap();
      await loadDetectors();
      onNotify(`Merged ${dropId} into ${keepId} (⌘Z to undo)`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Merge failed', 'error');
    }
  };

  const handleLinkRoot = async (wordId: string, rootId: string, stem?: string) => {
    const w = words.find((x) => x.id === wordId);
    if (!w) return;
    try {
      const ref = stem ? `${stem} ${rootId}` : rootId;
      await api.saveWord({ ...w, root: ref });
      onRefreshBootstrap();
      await loadDetectors();
      onNotify(`Linked ${w.word} → ${ref}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Link failed', 'error');
    }
  };

  const handleFixCfGap = async (sourceId: string, targetId: string, relation?: string) => {
    const sw = words.find((x) => x.id === sourceId);
    const sr = roots.find((x) => x.id === sourceId);
    const item = relation ? { id: targetId, relation } : targetId;
    try {
      if (sw) {
        const list = sw.cf || [];
        await api.saveWord({ ...sw, cf: [...list, item] });
      } else if (sr) {
        const list = sr.cf || [];
        await api.saveRoot({ ...sr, cf: [...list, item] });
      }
      onRefreshBootstrap();
      await loadDetectors();
      onNotify(`Linked ${sourceId} ↔ ${targetId}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Link failed', 'error');
    }
  };

  const handlePromoteStaging = async (item: StagingCandidate) => {
    try {
      if (item.entryType === 'root') {
        const { root } = await api.saveRoot({
          id: '',
          root: item.word,
          stems: [
            {
              id: '',
              stem: 'I',
              bases: {},
              meanings: [{ id: '', transitivity: 'transitive', meaning_en: item.meaning_en || '', meaning_he: item.meaning_he || '' }],
            },
          ],
        });
        await api.saveStaging({ ...item, status: 'approved' });
        onRefreshBootstrap();
        onNotify(`Promoted root ${root.root} (${root.id})`);
      } else {
        const { word } = await api.saveWord({
          id: '',
          word: item.word,
          pos: item.pos || 'noun',
          gender: item.gender || undefined,
          root: item.rootGuess || undefined,
          meanings: [{ id: '', meaning_en: item.meaning_en || '', meaning_he: item.meaning_he || '' }],
        });
        await api.saveStaging({ ...item, status: 'approved' });
        onRefreshBootstrap();
        onNotify(`Promoted word ${word.word} (${word.id})`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Promote failed', 'error');
    }
  };

  const handleRunWhatsApp = async () => {
    if (!waText.trim()) return;
    setWaBusy(true);
    try {
      const res = await api.extractWhatsApp({
        text: waText,
        minYear,
        includeHebrewOnly: includeHebOnly,
        saveToStaging: true,
      });
      setWaSummary(
        `Parsed ${res.totalMessages} msgs (${res.filteredMessages} since ${minYear}) → added ${res.candidates.length} new candidates (${res.skippedExisting} already in glossary).`,
      );
      setWaText('');
      onRefreshBootstrap();
      onNotify(`Extracted ${res.candidates.length} Naghada candidates into Staging`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'WhatsApp extraction failed', 'error');
    } finally {
      setWaBusy(false);
    }
  };

  const pendingStaging = staging.filter((s) => s.status === 'pending');
  const activeEnrichJobs = jobs.filter((j) => j.kind === 'enrich_staging' && (j.status === 'running' || j.status === 'paused'));

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#F6F5F0] dark:bg-[#111315] overflow-hidden">
      {/* Header Switcher */}
      <div className="px-4 py-2 border-b border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#15181C] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="inline-flex rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#EFECE3] dark:bg-[#1C2026] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setSubTab('detectors')}
            className={`px-3 py-1 rounded-sm font-medium cursor-pointer ${
              subTab === 'detectors' ? 'bg-white dark:bg-[#272D35] text-[#171614] dark:text-white shadow-xs' : 'text-[#6C6960] dark:text-[#8E959E]'
            }`}
          >
            Upgraded Detectors
          </button>
          <button
            type="button"
            onClick={() => setSubTab('staging')}
            className={`px-3 py-1 rounded-sm font-medium cursor-pointer ${
              subTab === 'staging' ? 'bg-white dark:bg-[#272D35] text-[#171614] dark:text-white shadow-xs' : 'text-[#6C6960] dark:text-[#8E959E]'
            }`}
          >
            Staging & WhatsApp <span className="font-mono text-[11px] opacity-75">{pendingStaging.length}</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          {subTab === 'detectors' ? (
            <button
              type="button"
              onClick={() => void loadDetectors()}
              disabled={loadingDetectors}
              className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] text-xs inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingDetectors ? 'animate-spin' : ''}`} />
              Rescan
            </button>
          ) : (
            <div className="flex items-center gap-1.5">
              {staging.length > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await api.clearStaging();
                    onRefreshBootstrap();
                    onNotify(`Cleared ${res.cleared} staged item(s) from local workbench`);
                  }}
                  className="h-7 px-2.5 rounded border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Clear Staging
                </button>
              )}
              <button
                type="button"
                disabled={pendingStaging.length === 0}
                onClick={async () => {
                  await api.startEnrichStagingJob();
                  onRefreshBootstrap();
                  onNotify('Started background AI enrichment for pending staging candidates');
                }}
                className="h-7 px-2.5 rounded bg-[#0F5C6E] disabled:opacity-45 text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" /> AI Batch Enrich ({pendingStaging.length})
              </button>
            </div>
          )}
        </div>
      </div>

      {subTab === 'detectors' ? (
        <>
          {/* Detector Category Strip */}
          <div className="px-4 py-1.5 border-b border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#13161A] flex items-center gap-1.5 overflow-x-auto shrink-0 text-xs">
            {(
              [
                ['duplicates', 'Duplicates & Merge', report?.duplicates.length ?? 0],
                ['roots', 'Multi-Root Matches', report?.rootMatches.length ?? 0],
                ['cf', 'cf & Antonyms', report?.cfGaps.length ?? 0],
                ['schema', 'Schema Audit', report?.schemaIssues.length ?? 0],
                ['unindexed', 'Unindexed Transcript Words', report?.unindexedTokens.length ?? 0],
                ['dismissed', 'Dismissed', dismissedList.length],
              ] as const
            ).map(([k, lbl, cnt]) => (
              <button
                key={k}
                type="button"
                onClick={() => setDetectorTab(k)}
                className={`h-7 px-2.5 rounded border whitespace-nowrap shrink-0 cursor-pointer ${
                  detectorTab === k
                    ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white font-medium'
                    : 'border-[#D8D4C8] dark:border-[#2C323B] text-[#57544C] dark:text-[#9CA3AF] hover:border-[#0F5C6E]'
                }`}
              >
                {lbl} <span className="font-mono text-[10.5px] opacity-80">{cnt}</span>
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-4 max-w-5xl w-full mx-auto space-y-2">
            {!report ? (
              <div className="text-xs text-[#6C6960] py-8 text-center">Running Naghada detectors…</div>
            ) : detectorTab === 'duplicates' ? (
              report.duplicates.length === 0 ? (
                <div className="text-xs text-[#6C6960] py-8 text-center">No duplicate candidates found.</div>
              ) : (
                report.duplicates.map((d) => (
                  <div
                    key={d.key}
                    className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#57544C] dark:text-[#9CA3AF]">
                        {d.reason} · <span className="font-mono">{Math.round(d.similarity * 100)}%</span>
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          await api.dismissFlag(d.key, 'duplicates');
                          await loadDetectors();
                        }}
                        className="text-[#8A867C] hover:text-[#171614] cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="p-2 rounded border border-[#ECEAE2] dark:border-[#232830] flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <EntityRefLink
                            id={d.entryA.id}
                            resolver={resolver}
                            onJump={(t, id) => onOpenEntry(t, id)}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleMerge(d.entryType, d.entryA.id, d.entryB.id)}
                          className="h-7 px-2 rounded bg-[#0F5C6E] text-white text-[11px] inline-flex items-center gap-1 shrink-0 cursor-pointer"
                        >
                          <GitMerge className="w-3 h-3" /> Keep {d.entryA.label}
                        </button>
                      </div>
                      <div className="p-2 rounded border border-[#ECEAE2] dark:border-[#232830] flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <EntityRefLink
                            id={d.entryB.id}
                            resolver={resolver}
                            onJump={(t, id) => onOpenEntry(t, id)}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleMerge(d.entryType, d.entryB.id, d.entryA.id)}
                          className="h-7 px-2 rounded border border-[#0F5C6E]/40 text-[#0F5C6E] dark:text-[#38BDF8] text-[11px] inline-flex items-center gap-1 shrink-0 cursor-pointer"
                        >
                          <GitMerge className="w-3 h-3" /> Keep {d.entryB.label}
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )
            ) : detectorTab === 'roots' ? (
              report.rootMatches.map((rm) => (
                <div
                  key={rm.key}
                  className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <EntityRefLink
                        id={rm.wordId}
                        resolver={resolver}
                        onJump={(t, id) => onOpenEntry(t, id)}
                      />
                      <span className="font-mono text-[11px] text-[#6C6960]">skel: {rm.skeleton}</span>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.dismissFlag(rm.key, 'rootMatches');
                        await loadDetectors();
                      }}
                      className="text-[#8A867C] hover:text-[#171614] cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {rm.candidates.map((c) => (
                      <div key={c.rootId} className="inline-flex items-center gap-1">
                        <EntityRefLink
                          id={c.rootId}
                          resolver={resolver}
                          compact
                          onJump={(t, id) => onOpenEntry(t, id)}
                        />
                        <button
                          type="button"
                          onClick={() => void handleLinkRoot(rm.wordId, c.rootId, c.stems[0])}
                          className="h-6 px-2 rounded bg-[#0F5C6E] text-white text-[10.5px] inline-flex items-center gap-1 cursor-pointer"
                          title={`Link ${rm.word} to ${c.root} (${Math.round(c.score * 100)}%)`}
                        >
                          <Link2 className="w-3 h-3" /> Link ({Math.round(c.score * 100)}%)
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            ) : detectorTab === 'cf' ? (
              report.cfGaps.map((g) => (
                <div
                  key={g.key}
                  className="px-3 py-2 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0 flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[10px] uppercase text-[#0F5C6E] dark:text-[#38BDF8] font-semibold">
                      {g.kind.replace('_', ' ')}
                    </span>
                    <EntityRefLink
                      id={g.sourceId}
                      resolver={resolver}
                      compact
                      onJump={(t, id) => onOpenEntry(t, id)}
                    />
                    <span className="text-[#6C6960]">↔</span>
                    <EntityRefLink
                      id={g.targetId}
                      relation={g.relation}
                      resolver={resolver}
                      compact
                      onJump={(t, id) => onOpenEntry(t, id)}
                    />
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {g.kind !== 'broken_ref' && (
                      <button
                        type="button"
                        onClick={() => void handleFixCfGap(g.sourceId, g.targetId, g.relation)}
                        className="h-6 px-2 rounded bg-[#0F5C6E] text-white text-[11px] cursor-pointer"
                      >
                        Link Both
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        await api.dismissFlag(g.key, 'cfGaps');
                        await loadDetectors();
                      }}
                      className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ))
            ) : detectorTab === 'schema' ? (
              report.schemaIssues.map((iss) => (
                <div
                  key={iss.key}
                  className="px-3 py-2 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <EntityRefLink
                      id={iss.entryId}
                      resolver={resolver}
                      compact
                      onJump={(t, id) => onOpenEntry(t, id)}
                    />
                    <span className="text-[#57544C] dark:text-[#9CA3AF]">{iss.message}</span>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.dismissFlag(iss.key, 'schema');
                      await loadDetectors();
                    }}
                    className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] shrink-0 cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              ))
            ) : detectorTab === 'unindexed' ? (
              report.unindexedTokens.map((tok) => (
                <div
                  key={tok.key}
                  className="px-3 py-2 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <span className="font-semibold mr-2">{tok.token}</span>
                    <span className="font-mono text-[11px] text-[#6C6960] mr-2">×{tok.count}</span>
                    <span className="text-[11px] text-[#6C6960] truncate">{tok.sampleContext}</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={async () => {
                        await api.saveStaging({
                          word: tok.token,
                          entryType: 'word',
                          source: 'transcript',
                          sourceMeta: tok.recordings.join(', '),
                          context: [tok.sampleContext],
                          status: 'pending',
                        });
                        await api.dismissFlag(tok.key, 'unindexed');
                        onRefreshBootstrap();
                        await loadDetectors();
                        onNotify(`Sent "${tok.token}" to Staging`);
                      }}
                      className="h-6 px-2 rounded bg-[#0F5C6E] text-white text-[11px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" /> Stage
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.dismissFlag(tok.key, 'unindexed');
                        await loadDetectors();
                      }}
                      className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[11px] cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ))
            ) : (
              dismissedList.map((d) => {
                const embeddedIds = Array.from(new Set(d.key.match(/\b[wrsm]\d{4}\b/g) || []));
                return (
                  <div
                    key={d.key}
                    className="px-3 py-2 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span className="font-mono text-[10.5px] opacity-65">({d.category})</span>
                      {embeddedIds.length > 0 ? (
                        embeddedIds.map((eid) => (
                          <EntityRefLink
                            key={eid}
                            id={eid}
                            resolver={resolver}
                            compact
                            onJump={(t, id) => onOpenEntry(t, id)}
                          />
                        ))
                      ) : (
                        <span className="font-mono text-[11px] truncate">{d.key}</span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.restoreDismissed(d.key);
                        await loadDetectors();
                      }}
                      className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] inline-flex items-center gap-1 text-[11px] cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" /> Restore
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </>
      ) : (
        /* Staging Queue + Built-In WhatsApp Chat Extractor */
        <div className="flex-1 overflow-y-auto p-4 max-w-5xl w-full mx-auto space-y-4">
          {activeEnrichJobs.map((job) => (
            <div
              key={job.id}
              className="px-3 py-2 rounded bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/12 flex items-center justify-between text-xs"
            >
              <span className="font-mono">
                AI Enrich ({job.status}): {job.completed}/{job.total} · {job.currentLabel}
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => api.controlJob(job.id, job.status === 'running' ? 'pause' : 'resume').then(onRefreshBootstrap)}
                  className="px-2 py-0.5 rounded border border-current cursor-pointer"
                >
                  {job.status === 'running' ? 'Pause' : 'Resume'}
                </button>
                <button
                  type="button"
                  onClick={() => api.controlJob(job.id, 'cancel').then(onRefreshBootstrap)}
                  className="px-2 py-0.5 rounded border border-current cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          ))}

          {/* Built-in WhatsApp Chat Extractor (extract.py port) */}
          <div className="p-3.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[#57544C] dark:text-[#9CA3AF]">
                  WhatsApp Chat Extractor (extract.py port)
                </h3>
                <p className="text-xs text-[#6C6960] dark:text-[#8E959E]">
                  Drop a WhatsApp <code className="font-mono">.txt</code> export or paste messages — normalizes Naghada orthography and deduplicates against your local lexicon.
                </p>
              </div>
              <label className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-xs inline-flex items-center gap-1 cursor-pointer">
                <Upload className="w-3.5 h-3.5" /> Load .txt
                <input
                  type="file"
                  accept=".txt"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) setWaText(await f.text());
                  }}
                />
              </label>
            </div>
            <textarea
              rows={3}
              value={waText}
              onChange={(e) => setWaText(e.target.value)}
              placeholder="Paste WhatsApp chat lines or load a .txt export above…"
              className="w-full p-2 text-xs font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315]"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-3">
                <label className="inline-flex items-center gap-1">
                  From year:
                  <input
                    type="number"
                    value={minYear}
                    onChange={(e) => setMinYear(Number(e.target.value))}
                    className="w-16 h-7 px-1.5 font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                  />
                </label>
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeHebOnly}
                    onChange={(e) => setIncludeHebOnly(e.target.checked)}
                  />
                  Include Hebrew-only Q&A
                </label>
              </div>
              <button
                type="button"
                disabled={waBusy || !waText.trim()}
                onClick={handleRunWhatsApp}
                className="h-7 px-3 rounded bg-[#0F5C6E] disabled:opacity-45 text-white text-xs font-medium cursor-pointer"
              >
                {waBusy ? 'Extracting…' : 'Extract to Staging'}
              </button>
            </div>
            {waSummary && <p className="text-xs text-[#0F5C6E] dark:text-[#38BDF8]">{waSummary}</p>}
          </div>

          {/* Pending Staging Queue */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[#57544C] dark:text-[#9CA3AF]">
                Pending Staging Queue ({pendingStaging.length})
              </h3>
              <span className="text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                Syncs privately across phone &amp; computer via Google Drive (<code className="font-mono">workbench/staging.json</code>) — strictly excluded from exports, archives &amp; GitHub until promoted
              </span>
            </div>
            {pendingStaging.length === 0 ? (
              <div className="text-xs text-[#6C6960] py-6 text-center border border-dashed border-[#D8D4C8] dark:border-[#2C323B] rounded">
                Staging queue is clear. Extract from WhatsApp, stage tokens from Transcripts, or capture answers in Ask Grandma.
              </div>
            ) : (
              pendingStaging.map((item) => (
                <div
                  key={item.id}
                  className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] space-y-2 text-xs"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                    <input
                      value={item.word}
                      onChange={(e) => void api.saveStaging({ ...item, word: e.target.value }).then(onRefreshBootstrap)}
                      className="sm:col-span-3 h-7 px-2 font-semibold rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                    />
                    <input
                      value={item.meaning_en || ''}
                      onChange={(e) => void api.saveStaging({ ...item, meaning_en: e.target.value }).then(onRefreshBootstrap)}
                      placeholder="English gloss"
                      className="sm:col-span-3 h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                    />
                    <input
                      dir="rtl"
                      value={item.meaning_he || ''}
                      onChange={(e) => void api.saveStaging({ ...item, meaning_he: e.target.value }).then(onRefreshBootstrap)}
                      placeholder="פירוש בעברית"
                      className="sm:col-span-3 h-7 px-2 font-hebrew rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315]"
                    />
                    <div className="sm:col-span-3 flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handlePromoteStaging(item)}
                        className="h-7 px-2.5 rounded bg-[#0F5C6E] text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" /> Promote
                      </button>
                      <button
                        type="button"
                        onClick={() => void api.deleteStaging(item.id).then(onRefreshBootstrap)}
                        className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-[#8A867C] hover:text-red-600 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  {item.context?.length ? (
                    <div className="text-[11px] text-[#6C6960] dark:text-[#8E959E] truncate">
                      {item.source} · {item.sourceMeta} — {item.context[0]}
                    </div>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
