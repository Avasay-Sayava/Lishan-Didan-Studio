import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Pause,
  Play,
  RefreshCw,
  Search,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { AILogEntry, BatchJobStatus, TerminalCategory, TerminalMessage } from '../../shared/types';
import { api } from '../lib/api';
import {
  clearClientTerminalLogs,
  getClientTerminalLogs,
  subscribeTerminalLogs,
} from '../lib/terminalLog';

interface TerminalDrawerProps {
  open: boolean;
  onClose: () => void;
  aiEnabled: boolean;
  jobs: BatchJobStatus[];
}

type FilterCat = 'all' | 'message' | 'ai' | 'sync' | 'job' | 'edit' | 'error';

function aiLogToTerminal(log: AILogEntry): TerminalMessage {
  const dur = log.durationMs !== undefined ? ` (${(log.durationMs / 1000).toFixed(2)}s)` : '';
  const slot = log.keySlot ? ` [${log.keySlot}]` : '';
  const model = log.model ? `/${log.model}` : '';
  return {
    id: `srv_ai_${log.id}`,
    ts: log.ts,
    category: log.status === 'error' ? 'error' : 'ai',
    level: log.status === 'error' ? 'error' : log.status === 'retry' ? 'warn' : 'ok',
    source: `${log.provider}${model}${slot}`,
    message: `${log.task}${log.label ? ` · ${log.label}` : ''}${dur}`,
    detail: log.detail,
  };
}

export function TerminalDrawer({ open, onClose, aiEnabled, jobs }: TerminalDrawerProps) {
  const [clientMsgs, setClientMsgs] = useState<TerminalMessage[]>(() => getClientTerminalLogs());
  const [aiLogs, setAiLogs] = useState<AILogEntry[]>([]);
  const [filter, setFilter] = useState<FilterCat>('all');
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [paused, setPaused] = useState(false);
  const [copied, setCopied] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const syncClient = () => {
      if (!paused) setClientMsgs(getClientTerminalLogs());
    };
    const unsub = subscribeTerminalLogs(syncClient);
    syncClient();
    return unsub;
  }, [paused]);

  const pollServerLogs = async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const res = await api.getTerminalLogs();
      if (!paused) {
        setAiLogs(res.aiLogs || []);
      }
    } catch {
      // offline or stateless endpoint unavailable
    } finally {
      if (!silent) setRefreshing(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void pollServerLogs(true);
    const id = window.setInterval(() => {
      if (!paused) void pollServerLogs(true);
    }, 2000);
    return () => window.clearInterval(id);
  }, [open, paused]);

  const mergedLogs = useMemo<TerminalMessage[]>(() => {
    const aiMapped = aiLogs.map(aiLogToTerminal);
    const all = [...clientMsgs, ...aiMapped];
    all.sort((a, b) => b.ts.localeCompare(a.ts));
    return all;
  }, [clientMsgs, aiLogs]);

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return mergedLogs.filter((entry) => {
      if (filter === 'error' && entry.level !== 'error' && entry.category !== 'error') return false;
      if (filter !== 'all' && filter !== 'error') {
        if (filter === 'message' && entry.category !== 'message' && entry.category !== 'audio') return false;
        if (filter !== 'message' && entry.category !== filter) return false;
      }
      if (!q) return true;
      return (
        entry.message.toLowerCase().includes(q) ||
        entry.source.toLowerCase().includes(q) ||
        (entry.detail || '').toLowerCase().includes(q) ||
        entry.category.toLowerCase().includes(q)
      );
    });
  }, [mergedLogs, filter, search]);

  if (!open) return null;

  const activeJobs = jobs.filter((j) => j.status === 'running' || j.status === 'paused');

  const handleCopyAll = async () => {
    const lines = filteredLogs
      .map(
        (l) =>
          `[${l.ts.slice(11, 19)}] [${l.category.toUpperCase()}/${l.level.toUpperCase()}] (${l.source}) ${l.message}${
            l.detail ? ` — ${l.detail}` : ''
          }`,
      )
      .join('\n');
    try {
      await navigator.clipboard.writeText(lines);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // clipboard unavailable
    }
  };

  const handleClear = async () => {
    clearClientTerminalLogs();
    setClientMsgs([]);
    if (aiEnabled) {
      await api.clearAiLogs().catch(() => {});
      setAiLogs([]);
    }
  };

  const badgeStyle = (cat: TerminalCategory, level: TerminalMessage['level']) => {
    if (level === 'error' || cat === 'error') return 'bg-red-500/20 text-red-300 border-red-500/40';
    if (level === 'warn') return 'bg-amber-500/20 text-amber-300 border-amber-500/40';
    if (cat === 'ai') return 'bg-sky-500/20 text-sky-300 border-sky-500/40';
    if (cat === 'sync') return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
    if (cat === 'job') return 'bg-violet-500/20 text-violet-300 border-violet-500/40';
    if (cat === 'edit') return 'bg-teal-500/20 text-teal-300 border-teal-500/40';
    return 'bg-slate-500/20 text-slate-300 border-slate-500/40';
  };

  return (
    <section
      aria-label="Studio Terminal"
      className={`no-print border-t border-[#26303D] bg-[#0D1117] text-[#E6EDF3] flex flex-col shrink-0 transition-[height] duration-150 ${
        expanded ? 'h-[52vh]' : 'h-[220px]'
      }`}
    >
      {/* Terminal Toolbar */}
      <div className="px-3 py-1.5 border-b border-[#1E2631] bg-[#131922] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-[#38BDF8]">
            <Terminal className="w-3.5 h-3.5" />
            Terminal
          </span>
          <span className="font-mono text-[10.5px] text-[#8B949E] tabular-nums">
            {filteredLogs.length}/{mergedLogs.length}
          </span>

          <div className="flex items-center gap-1 font-mono text-[10.5px]">
            {(
              [
                ['all', 'All'],
                ['message', 'Messages'],
                ['ai', 'AI'],
                ['sync', 'Sync'],
                ['job', 'Jobs'],
                ['edit', 'Edits'],
                ['error', 'Errors'],
              ] as Array<[FilterCat, string]>
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter(k)}
                className={`h-5 px-1.5 rounded cursor-pointer transition-colors ${
                  filter === k
                    ? 'bg-[#0F5C6E] text-white font-semibold'
                    : 'text-[#8B949E] hover:text-white hover:bg-white/5'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <div className="relative">
            <Search className="w-3 h-3 absolute left-1.5 top-1/2 -translate-y-1/2 text-[#6E7681]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter logs…"
              className="h-6 w-32 sm:w-44 pl-6 pr-2 rounded bg-[#0D1117] border border-[#26303D] text-[11px] font-mono text-[#E6EDF3] placeholder:text-[#6E7681] focus:outline-none focus:border-[#38BDF8]"
            />
          </div>

          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            title={paused ? 'Resume live stream' : 'Pause live stream'}
            className={`h-6 px-2 rounded border text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer ${
              paused
                ? 'border-amber-500/50 text-amber-300 bg-amber-500/10'
                : 'border-[#26303D] text-[#8B949E] hover:text-white'
            }`}
          >
            {paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
            {paused ? 'Paused' : 'Live'}
          </button>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void pollServerLogs(false)}
            title="Refresh server logs"
            className="h-6 w-6 rounded border border-[#26303D] text-[#8B949E] hover:text-white inline-flex items-center justify-center cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            onClick={() => void handleCopyAll()}
            title="Copy visible logs"
            className="h-6 px-2 rounded border border-[#26303D] text-[#8B949E] hover:text-white text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer"
          >
            <Copy className="w-3 h-3" /> {copied ? 'Copied' : 'Copy'}
          </button>

          <button
            type="button"
            onClick={() => void handleClear()}
            title="Clear terminal"
            className="h-6 px-2 rounded border border-[#26303D] text-[#8B949E] hover:text-red-300 text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" /> Clear
          </button>

          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? 'Compact height' : 'Expand height'}
            className="h-6 w-6 rounded border border-[#26303D] text-[#8B949E] hover:text-white inline-flex items-center justify-center cursor-pointer"
          >
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={onClose}
            title="Close terminal"
            className="h-6 w-6 rounded border border-[#26303D] text-[#8B949E] hover:text-white inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Active Batch Job Strip inside Terminal */}
      {activeJobs.length > 0 && (
        <div className="px-3 py-1 border-b border-[#1E2631] bg-[#0F5C6E]/20 flex flex-wrap items-center gap-3 font-mono text-[11px] text-[#7DD3FC] shrink-0">
          {activeJobs.map((j) => (
            <span key={j.id} className="truncate">
              ▶ {j.kind} [{j.status}] {j.completed}/{j.total}
              {j.failed ? ` (${j.failed} err)` : ''}
              {j.currentLabel ? ` · ${j.currentLabel}` : ''}
            </span>
          ))}
        </div>
      )}

      {/* Scrolling Terminal Output */}
      <div
        ref={scrollRef}
        className="flex-1 min-h-0 overflow-y-auto px-3 py-1.5 font-mono text-[11.5px] leading-5 space-y-0.5 select-text"
      >
        {filteredLogs.length === 0 ? (
          <div className="py-6 text-center text-[#6E7681]">
            Terminal ready. Notifications, edits, deletions, Drive sync steps, AI calls, and timestamping messages stream here and to the server console.
          </div>
        ) : (
          filteredLogs.map((entry) => (
            <div
              key={entry.id}
              className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-0.5 border-b border-white/[0.04] hover:bg-white/[0.03] px-1 rounded"
            >
              <span className="text-[#6E7681] tabular-nums shrink-0">
                {entry.ts.slice(11, 19)}
              </span>
              <span
                className={`px-1 rounded border text-[9.5px] font-semibold uppercase tracking-wide shrink-0 ${badgeStyle(
                  entry.category,
                  entry.level,
                )}`}
              >
                {entry.category}
              </span>
              <span className="text-[#7DD3FC] shrink-0">{entry.source}</span>
              <span
                className={`break-words ${
                  entry.level === 'error'
                    ? 'text-red-300'
                    : entry.level === 'warn'
                      ? 'text-amber-200'
                      : entry.level === 'ok'
                        ? 'text-emerald-200'
                        : 'text-[#E6EDF3]'
                }`}
              >
                {entry.message}
              </span>
              {entry.detail && (
                <div className="w-full pl-16 text-[10.5px] text-[#8B949E] break-words">
                  └─ {entry.detail}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
