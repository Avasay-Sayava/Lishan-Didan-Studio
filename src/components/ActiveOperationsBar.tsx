import { useEffect, useState } from 'react';
import { Loader2, Pause, Play, X } from 'lucide-react';
import type { BatchJobStatus } from '../../shared/types';
import { api } from '../lib/api';
import {
  cancelAllTrackedOperations,
  cancelTrackedOperation,
  subscribeTrackedOperations,
  type TrackedOperation,
} from '../lib/requestTracker';

interface ActiveOperationsBarProps {
  jobs: BatchJobStatus[];
  onNotify?: (msg: string, tone?: 'info' | 'error') => void;
}

function fmtElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function jobLabel(job: BatchJobStatus): string {
  const base =
    job.kind === 'translate_segments'
      ? 'Translate'
      : job.kind === 'enrich_staging'
        ? 'Enrich staging'
        : job.kind === 'transcribe_whatsapp'
          ? 'Transcribe voice notes'
          : 'Analyze chat';
  return `${base} (${job.completed}/${job.total})${job.currentLabel ? ` · ${job.currentLabel}` : ''}`;
}

/**
 * Renders a compact, high-contrast live activity strip ONLY when one or more
 * requests, uploads, syncs, imports, or batch jobs are actively running.
 * Every running task has an immediate Cancel control.
 */
export function ActiveOperationsBar({ jobs, onNotify }: ActiveOperationsBarProps) {
  const [ops, setOps] = useState<TrackedOperation[]>([]);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => subscribeTrackedOperations(setOps), []);

  const activeJobs = jobs.filter((j) => j.status === 'running' || j.status === 'paused');
  const totalActive = ops.length + activeJobs.length;

  useEffect(() => {
    if (totalActive === 0) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [totalActive]);

  if (totalActive === 0) return null;

  const handleCancelAll = () => {
    cancelAllTrackedOperations();
    for (const job of activeJobs) {
      void api.controlJob(job.id, 'cancel').catch(() => {});
    }
    onNotify?.('Cancelled active operations');
  };

  return (
    <div
      className="no-print px-3 py-1.5 bg-[#FAF9F5] dark:bg-[#15181D] border-b border-[#D8D4C8] dark:border-[#262C36] text-xs flex flex-wrap items-center justify-between gap-2 shrink-0"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
        {ops.map((op) => (
          <div
            key={op.id}
            className="inline-flex items-center gap-2 max-w-full px-2 py-0.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1A1F26] text-[#171614] dark:text-[#ECEEEB]"
          >
            <Loader2 className="w-3 h-3 animate-spin text-[#0F5C6E] dark:text-[#38BDF8] shrink-0" />
            <span className="truncate max-w-[260px] sm:max-w-[380px] font-medium text-[11.5px]">
              {op.aborting ? `Cancelling ${op.label}…` : op.label}
            </span>
            <span className="font-mono text-[10.5px] text-[#6C6960] dark:text-[#8E959E] tabular-nums shrink-0">
              {fmtElapsed(now - op.startedAt)}
            </span>
            <button
              type="button"
              disabled={op.aborting}
              onClick={() => {
                cancelTrackedOperation(op.id);
                onNotify?.(`Cancelling ${op.label}…`);
              }}
              className="h-5 px-1.5 rounded border border-red-300 dark:border-red-800/80 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/50 text-[10.5px] font-medium inline-flex items-center gap-0.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <X className="w-2.5 h-2.5" />
              Cancel
            </button>
          </div>
        ))}

        {activeJobs.map((job) => (
          <div
            key={job.id}
            className="inline-flex items-center gap-2 max-w-full px-2 py-0.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1A1F26] text-[#171614] dark:text-[#ECEEEB]"
          >
            {job.status === 'running' ? (
              <Loader2 className="w-3 h-3 animate-spin text-[#0F5C6E] dark:text-[#38BDF8] shrink-0" />
            ) : (
              <Pause className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
            )}
            <span className="truncate max-w-[260px] sm:max-w-[380px] font-medium text-[11.5px] tabular-nums">
              {jobLabel(job)}
            </span>
            <button
              type="button"
              onClick={() => void api.controlJob(job.id, job.status === 'paused' ? 'resume' : 'pause')}
              className="h-5 px-1.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[10.5px] font-medium inline-flex items-center gap-0.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {job.status === 'paused' ? <Play className="w-2.5 h-2.5" /> : <Pause className="w-2.5 h-2.5" />}
              {job.status === 'paused' ? 'Resume' : 'Pause'}
            </button>
            <button
              type="button"
              onClick={() => {
                void api.controlJob(job.id, 'cancel');
                onNotify?.('Cancelled batch job');
              }}
              className="h-5 px-1.5 rounded border border-red-300 dark:border-red-800/80 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/50 text-[10.5px] font-medium inline-flex items-center gap-0.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <X className="w-2.5 h-2.5" />
              Cancel
            </button>
          </div>
        ))}
      </div>

      {totalActive > 1 && (
        <button
          type="button"
          onClick={handleCancelAll}
          className="h-6 px-2 rounded border border-red-300 dark:border-red-800/80 bg-red-50/70 dark:bg-red-950/40 text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-950/70 text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer"
        >
          Cancel All ({totalActive})
        </button>
      )}
    </div>
  );
}
