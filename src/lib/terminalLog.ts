import type { TerminalCategory, TerminalMessage } from '../../shared/types';

const MAX_CLIENT_LOGS = 400;
const clientLogs: TerminalMessage[] = [];
const listeners = new Set<() => void>();

function notifyListeners() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getClientTerminalLogs(): TerminalMessage[] {
  return [...clientLogs];
}

export function subscribeTerminalLogs(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function clearClientTerminalLogs(): void {
  clientLogs.length = 0;
  notifyListeners();
  void fetch('/api/terminal/logs', { method: 'DELETE' }).catch(() => {});
}

export function emitTerminalLog(
  message: string,
  options?: {
    category?: TerminalCategory;
    level?: 'info' | 'ok' | 'warn' | 'error';
    source?: string;
    detail?: string;
    mirrorServer?: boolean;
  },
): TerminalMessage {
  const cleanMsg = String(message || '').trim();
  const level = options?.level || 'info';
  const category: TerminalCategory =
    options?.category || (level === 'error' ? 'error' : 'message');
  const source = options?.source || 'studio';
  const entry: TerminalMessage = {
    id: `cterm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    ts: new Date().toISOString(),
    category,
    level,
    source,
    message: cleanMsg,
    detail: options?.detail,
  };

  clientLogs.unshift(entry);
  if (clientLogs.length > MAX_CLIENT_LOGS) clientLogs.length = MAX_CLIENT_LOGS;
  notifyListeners();

  // Mirror to browser DevTools console & Node.js server terminal stdout/stderr
  const prefix = `[${entry.ts.slice(11, 19)}] [${category.toUpperCase()}] (${source})`;
  if (level === 'error') {
    console.error(prefix, cleanMsg, options?.detail || '');
  } else if (level === 'warn') {
    console.warn(prefix, cleanMsg, options?.detail || '');
  } else {
    console.info(prefix, cleanMsg, options?.detail || '');
  }

  if (options?.mirrorServer !== false) {
    void fetch('/api/terminal/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        category,
        level,
        source,
        message: cleanMsg,
        detail: options?.detail,
      }),
    }).catch(() => {});
  }

  return entry;
}
