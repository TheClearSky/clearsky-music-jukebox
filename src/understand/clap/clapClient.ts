import type { ClapReply, ClapRequest } from './clap.worker';

/**
 * The CLAP worker, from the main thread. One worker, kept while it has work (loading the model takes seconds) and
 * closed 45 s after its last request (frees the model's memory, about 300 MB). Callers must make sure the model is
 * downloaded first (the worker refuses to download).
 */
export type ClapResult = { vecs: Float32Array[]; ms: number; loadMs: number };
type Pending = { resolve: (r: ClapResult) => void; reject: (e: Error) => void };

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();
let idleTimer: ReturnType<typeof setTimeout> | undefined;
const IDLE_MS = 45_000;

function ensure(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL('./clap.worker.ts', import.meta.url), { type: 'module', name: 'clap' });
  w.onmessage = (e: MessageEvent<ClapReply>) => {
    const r = e.data;
    const p = pending.get(r.id);
    pending.delete(r.id);
    if (!p) return;
    if (r.type === 'vecs') p.resolve({ vecs: r.vecs, ms: r.ms, loadMs: r.loadMs });
    else if (r.type === 'released') p.resolve({ vecs: [], ms: 0, loadMs: 0 });
    else p.reject(new Error(r.blocked.length ? `${r.message} (not downloaded: ${r.blocked.map((u) => u.split('/').pop()).join(', ')})` : r.message));
    armIdle();
  };
  w.onerror = (e) => {
    const err = new Error(e.message || 'The sound model stopped unexpectedly.');
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    terminateClap();
  };
  return (worker = w);
}

function armIdle() {
  clearTimeout(idleTimer);
  if (pending.size === 0) idleTimer = setTimeout(terminateClap, IDLE_MS);
}

/** Close the worker now (models are freed). The next request starts a new one. */
export function terminateClap(): void {
  clearTimeout(idleTimer);
  worker?.terminate();
  worker = null;
  for (const p of pending.values()) p.reject(new DOMException('Cancelled', 'AbortError') as unknown as Error);
  pending.clear();
}

function call(req: Omit<Extract<ClapRequest, { type: 'audio' }>, 'id'> | Omit<Extract<ClapRequest, { type: 'text' }>, 'id'>, transfer: Transferable[] = []): Promise<ClapResult> {
  clearTimeout(idleTimer);
  const w = ensure();
  const id = nextId++;
  return new Promise<ClapResult>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ ...req, id } as ClapRequest, transfer);
  });
}

/** 512-number embeddings for 10 s windows of 48 kHz mono audio (the windows are transferred, not copied). */
export const embedAudioWindows = (windows: Float32Array[]) => call({ type: 'audio', windows }, windows.map((w) => w.buffer));
/** 512-number embeddings for short texts (same space as the audio). */
export const embedTexts = (texts: string[]) => call({ type: 'text', texts });
