export type TrackedOpCategory = 'ai' | 'sync' | 'audio' | 'import' | 'network';

export interface TrackedOperation {
  id: string;
  label: string;
  category: TrackedOpCategory;
  startedAt: number;
  aborting?: boolean;
}

interface InternalOp extends TrackedOperation {
  controller: AbortController;
  onCancel?: () => void;
}

const activeOps = new Map<string, InternalOp>();
const listeners = new Set<(ops: TrackedOperation[]) => void>();
let opSeq = 1;

function snapshot(): TrackedOperation[] {
  return [...activeOps.values()]
    .sort((a, b) => a.startedAt - b.startedAt)
    .map(({ id, label, category, startedAt, aborting }) => ({
      id,
      label,
      category,
      startedAt,
      aborting,
    }));
}

function emit() {
  const list = snapshot();
  listeners.forEach((fn) => fn(list));
}

export function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(aborted|cancelled by user|canceled by user|the user aborted a request)\b/i.test(msg);
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Cancelled by user', 'AbortError');
  }
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Cancelled by user', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Cancelled by user', 'AbortError'));
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function startTrackedOperation(
  label: string,
  category: TrackedOpCategory,
  opts?: {
    controller?: AbortController;
    onCancel?: () => void;
    externalSignal?: AbortSignal;
  },
): {
  id: string;
  signal: AbortSignal;
  update: (nextLabel: string) => void;
  finish: () => void;
  cancel: () => void;
} {
  const id = `op_${Date.now()}_${opSeq++}`;
  const controller = opts?.controller || new AbortController();

  const onExternalAbort = () => {
    controller.abort(new DOMException('Cancelled by user', 'AbortError'));
  };
  if (opts?.externalSignal) {
    if (opts.externalSignal.aborted) {
      controller.abort(new DOMException('Cancelled by user', 'AbortError'));
    } else {
      opts.externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const entry: InternalOp = {
    id,
    label,
    category,
    startedAt: Date.now(),
    controller,
    onCancel: opts?.onCancel,
  };
  activeOps.set(id, entry);
  emit();

  const cancel = () => {
    const cur = activeOps.get(id);
    if (!cur) return;
    cur.aborting = true;
    emit();
    try {
      cur.onCancel?.();
    } catch {
      // ignore
    }
    try {
      cur.controller.abort(new DOMException('Cancelled by user', 'AbortError'));
    } catch {
      // ignore
    }
  };

  const finish = () => {
    opts?.externalSignal?.removeEventListener('abort', onExternalAbort);
    if (activeOps.delete(id)) {
      emit();
    }
  };

  const update = (nextLabel: string) => {
    const cur = activeOps.get(id);
    if (!cur || cur.label === nextLabel) return;
    cur.label = nextLabel;
    emit();
  };

  return { id, signal: controller.signal, update, finish, cancel };
}

export function cancelTrackedOperation(id: string): void {
  const cur = activeOps.get(id);
  if (!cur) return;
  cur.aborting = true;
  emit();
  try {
    cur.onCancel?.();
  } catch {
    // ignore
  }
  try {
    cur.controller.abort(new DOMException('Cancelled by user', 'AbortError'));
  } catch {
    // ignore
  }
}

export function cancelAllTrackedOperations(): void {
  const ids = [...activeOps.keys()];
  for (const id of ids) {
    cancelTrackedOperation(id);
  }
}

export function getTrackedOperations(): TrackedOperation[] {
  return snapshot();
}

export function subscribeTrackedOperations(fn: (ops: TrackedOperation[]) => void): () => void {
  listeners.add(fn);
  fn(snapshot());
  return () => {
    listeners.delete(fn);
  };
}
