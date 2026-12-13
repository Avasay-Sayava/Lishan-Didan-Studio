import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Diff, Loader2, RefreshCw, X } from 'lucide-react';
import {
  buildDriveSyncDiff,
  fetchRemoteDriveTexts,
  getDirtyDriveFileKeys,
  type DriveSyncSnapshot,
} from '../lib/googleDrive';
import { localStore } from '../lib/localStore';
import { isAbortError, startTrackedOperation } from '../lib/requestTracker';
import type { SyncDiffReport } from '../lib/syncDiff';

interface SyncDiffPanelProps {
  snapshot: DriveSyncSnapshot | null;
  isNewVault: boolean;
  includeWorkbench: boolean;
  driveConnected?: boolean;
  maxListHeightClass?: string;
  onNotify?: (msg: string, tone?: 'info' | 'error') => void;
}

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SyncDiffPanel({
  snapshot,
  isNewVault,
  includeWorkbench,
  driveConnected = false,
  maxListHeightClass = 'max-h-72',
  onNotify,
}: SyncDiffPanelProps) {
  const [remoteBaseline, setRemoteBaseline] = useState<Record<string, string> | null>(null);
  const [fetchingRemote, setFetchingRemote] = useState(false);
  const [remoteError, setRemoteError] = useState('');
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const cancelRemoteRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cancelRemoteRef.current?.();
    };
  }, []);

  const report: SyncDiffReport | null = useMemo(() => {
    if (!snapshot) return null;
    if (remoteBaseline) {
      return buildDriveSyncDiff(snapshot, isNewVault, includeWorkbench, remoteBaseline, 'remote-drive');
    }
    return buildDriveSyncDiff(snapshot, isNewVault, includeWorkbench, undefined, 'local-baseline');
  }, [snapshot, isNewVault, includeWorkbench, remoteBaseline]);

  // Auto-expand first changed file that has actual diff hunks for immediate scannability
  useEffect(() => {
    if (!report) return;
    const firstWithHunks = report.files.find((f) => f.hunks.length > 0);
    if (firstWithHunks && Object.keys(expandedKeys).length === 0) {
      setExpandedKeys({ [firstWithHunks.key]: true });
    }
  }, [report]);

  const handleCompareWithDrive = async () => {
    if (!snapshot || fetchingRemote) return;
    const keys = getDirtyDriveFileKeys(snapshot, isNewVault, includeWorkbench);
    if (keys.length === 0) {
      onNotify?.('No changed files to compare.');
      return;
    }
    setFetchingRemote(true);
    setRemoteError('');
    const op = startTrackedOperation(`Compare ${keys.length} files with Drive`, 'sync');
    cancelRemoteRef.current = op.cancel;
    try {
      const texts = await fetchRemoteDriveTexts(keys, op.signal);
      setRemoteBaseline(texts);
      if (Object.keys(texts).length > 0) {
        await localStore.saveDriveBaselineTexts(texts);
      }
    } catch (err) {
      if (isAbortError(err)) {
        setRemoteError('');
        onNotify?.('Drive diff comparison cancelled');
      } else {
        setRemoteError(err instanceof Error ? err.message : 'Could not load remote files from Drive');
      }
    } finally {
      cancelRemoteRef.current = null;
      op.finish();
      setFetchingRemote(false);
    }
  };

  if (!report) return null;

  const toggleFile = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="space-y-2 text-xs">
      {/* Diff Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 font-medium text-[#171614] dark:text-[#ECEEEB]">
            <Diff className="w-3.5 h-3.5 text-[#0F5C6E] dark:text-[#38BDF8]" />
            <span>Changes Diff</span>
          </span>
          {report.hasBaseline ? (
            <span className="font-mono text-[11px] tabular-nums flex items-center gap-1.5">
              <span className="text-emerald-700 dark:text-emerald-400 font-semibold">+{report.totalAddedLines}</span>
              <span className="text-red-700 dark:text-red-400 font-semibold">-{report.totalRemovedLines}</span>
              <span className="text-[#6C6960] dark:text-[#8E959E]">
                · {report.source === 'remote-drive' ? 'vs live Drive' : 'vs last sync'}
              </span>
            </span>
          ) : (
            <span className="text-[11px] text-[#6C6960] dark:text-[#8E959E]">
              {isNewVault ? 'Initial vault snapshot' : 'No local baseline cached yet'}
            </span>
          )}
        </div>

        {driveConnected && !isNewVault && report.files.length > 0 && (
          <div className="flex items-center gap-1">
            {fetchingRemote ? (
              <button
                type="button"
                onClick={() => cancelRemoteRef.current?.()}
                className="h-6 px-2 rounded border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>Cancel</span>
                <X className="w-3 h-3" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleCompareWithDrive()}
                className="h-6 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3 h-3" />
                <span>{report.hasBaseline ? 'Compare with Live Drive' : 'Load Diff from Drive'}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {remoteError && (
        <div className="px-2.5 py-1.5 rounded border border-red-300 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-[11px]">
          {remoteError}
        </div>
      )}

      {/* Semantic Summary */}
      {report.semantic.length > 0 && (
        <div className="p-2 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] space-y-1 text-[11px]">
          {report.semantic.map((s) => {
            const parts: string[] = [];
            if (s.added.length) parts.push(`+${s.added.length} added`);
            if (s.modified.length) parts.push(`~${s.modified.length} edited`);
            if (s.removed.length) parts.push(`-${s.removed.length} removed`);
            const previewItems = [
              ...s.added.slice(0, 3).map((x) => `+${x}`),
              ...s.modified.slice(0, 3).map((x) => `~${x}`),
              ...s.removed.slice(0, 2).map((x) => `-${x}`),
            ];
            const extraCount =
              s.added.length + s.modified.length + s.removed.length - previewItems.length;
            return (
              <div key={s.category} className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium text-[#171614] dark:text-[#ECEEEB]">
                  {s.category}:{' '}
                  <span className="font-mono font-normal text-[#57544C] dark:text-[#9CA3AF]">
                    {parts.join(', ')}
                  </span>
                </span>
                <span className="font-mono text-[10.5px] text-[#6C6960] dark:text-[#8E959E] truncate max-w-[340px]">
                  {previewItems.join(', ')}
                  {extraCount > 0 ? ` +${extraCount} more` : ''}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Per-File Expandable Unified Diffs */}
      {report.files.length === 0 ? (
        <div className="p-2.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] text-[11px] text-emerald-700 dark:text-emerald-400">
          No text file changes pending — local workspace matches last synced snapshot.
        </div>
      ) : (
        <div
          className={`${maxListHeightClass} overflow-y-auto rounded border border-[#E4E1D8] dark:border-[#252A30] divide-y divide-[#ECEAE2] dark:divide-[#222730] bg-white dark:bg-[#121519]`}
        >
          {report.files.map((f) => {
            const isOpen = Boolean(expandedKeys[f.key]);
            const canExpand = f.hunks.length > 0;
            return (
              <div key={f.key}>
                <button
                  type="button"
                  disabled={!canExpand}
                  onClick={() => canExpand && toggleFile(f.key)}
                  className={`w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left font-mono text-[11px] transition-colors ${
                    canExpand
                      ? 'hover:bg-[#FAF9F5] dark:hover:bg-[#181C22] cursor-pointer'
                      : 'cursor-default opacity-85'
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    {canExpand ? (
                      isOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-[#6C6960] shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-[#6C6960] shrink-0" />
                      )
                    ) : (
                      <span className="w-3.5 inline-block shrink-0" />
                    )}
                    <span className="truncate text-[#171614] dark:text-[#ECEEEB]">{f.label}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 tabular-nums text-[10.5px]">
                    {f.status === 'no-baseline' ? (
                      <span className="text-[#6C6960] dark:text-[#8E959E]">
                        {fmtBytes(f.newBytes)} · changed
                      </span>
                    ) : (
                      <>
                        {f.addedLines > 0 && (
                          <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                            +{f.addedLines}
                          </span>
                        )}
                        {f.removedLines > 0 && (
                          <span className="text-red-700 dark:text-red-400 font-semibold">
                            -{f.removedLines}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </button>

                {isOpen && f.hunks.length > 0 && (
                  <div className="border-t border-[#ECEAE2] dark:border-[#222730] bg-[#FAF9F5] dark:bg-[#0D1014] overflow-x-auto font-mono text-[10.5px] leading-[1.45]">
                    {f.hunks.map((hunk, hi) => (
                      <div key={hi}>
                        <div className="px-2.5 py-0.5 bg-[#EFECE3]/80 dark:bg-[#19202B] text-[#0F5C6E] dark:text-[#7DD3FC] select-none">
                          {hunk.header}
                        </div>
                        {hunk.lines.map((ln, li) => (
                          <div
                            key={li}
                            className={`flex px-2 whitespace-pre ${
                              ln.type === 'add'
                                ? 'bg-emerald-500/12 dark:bg-emerald-500/16 text-emerald-950 dark:text-emerald-200'
                                : ln.type === 'del'
                                  ? 'bg-red-500/12 dark:bg-red-500/16 text-red-950 dark:text-red-200'
                                  : 'text-[#57544C] dark:text-[#9CA3AF]'
                            }`}
                          >
                            <span className="w-9 pr-1.5 text-right select-none opacity-55 tabular-nums shrink-0">
                              {ln.oldLine ?? ''}
                            </span>
                            <span className="w-9 pr-1.5 text-right select-none opacity-55 tabular-nums shrink-0">
                              {ln.newLine ?? ''}
                            </span>
                            <span className="w-4 select-none font-bold shrink-0">
                              {ln.type === 'add' ? '+' : ln.type === 'del' ? '-' : ' '}
                            </span>
                            <span className="min-w-0">{ln.text}</span>
                          </div>
                        ))}
                      </div>
                    ))}
                    {f.truncated && (
                      <div className="px-2.5 py-1 text-[#6C6960] dark:text-[#8E959E] italic border-t border-[#ECEAE2] dark:border-[#222730]">
                        Diff preview truncated for speed — remaining lines will still sync normally.
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
