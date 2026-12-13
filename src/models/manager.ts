import { useSyncExternalStore } from 'react';
import { bytesOf, filesOf, getModel, listModels, MODEL_CACHE, type ModelFile } from './registry';

export { MODEL_CACHE };

/**
 * M5 WP1 model manager: downloads a model's files ONLY when asked (the Settings switch asks after showing the size),
 * stores them in Cache Storage, reports progress, deletes them on request, and says which models are ready. Once a
 * model is here it works offline: the model workers read it from this cache and are not allowed to fetch model files.
 */

export type ModelState = 'unknown' | 'absent' | 'partial' | 'downloading' | 'ready' | 'error';
export type ModelStatus = {
  id: string;
  state: ModelState;
  /** Bytes already here (cached) or received so far in this download. */
  loaded: number;
  /** Bytes of every file the model needs (its own + shared components). */
  total: number;
  error: string | null;
};

/** What the manager needs from the browser (tests pass fakes). */
export type CacheLike = {
  match(url: string): Promise<Response | undefined>;
  put(url: string, res: Response): Promise<void>;
  delete(url: string): Promise<boolean>;
};
export type ManagerDeps = {
  openCache(): Promise<CacheLike>;
  fetch(url: string, init: { signal: AbortSignal }): Promise<Response>;
  /** Ask the browser not to evict our storage (best effort). */
  persist?(): Promise<unknown>;
};

const cachedBytes = async (c: CacheLike, f: ModelFile): Promise<number> => {
  const r = await c.match(f.url);
  if (!r) return 0;
  const n = Number(r.headers.get('content-length'));
  return n === f.bytes ? f.bytes : 0;
};

export function createModelManager(deps: ManagerDeps) {
  const status = new Map<string, ModelStatus>();
  const running = new Map<string, AbortController>();
  /** Bytes of each file known to be in the cache (or arriving), by URL: shared files are counted once. */
  const have = new Map<string, number>();
  const listeners = new Set<() => void>();
  let snapshot: ReadonlyMap<string, ModelStatus> = new Map();
  const emit = () => {
    snapshot = new Map(status);
    for (const l of listeners) l();
  };
  const noteHave = (url: string, bytes: number) => void have.set(url, bytes);
  const totalOf = (id: string) => bytesOf(filesOf([id]));
  const setStatus = (id: string, patch: Partial<ModelStatus>) => {
    const cur = status.get(id) ?? { id, state: 'unknown' as ModelState, loaded: 0, total: totalOf(id), error: null };
    status.set(id, { ...cur, ...patch });
    emit();
  };

  async function refresh(id: string): Promise<ModelStatus> {
    if (running.has(id)) return status.get(id)!;
    const c = await deps.openCache();
    const files = filesOf([id]);
    let have = 0;
    for (const f of files) {
      const b = await cachedBytes(c, f);
      noteHave(f.url, b);
      have += b;
    }
    const total = bytesOf(files);
    setStatus(id, { state: have === total ? 'ready' : have > 0 ? 'partial' : 'absent', loaded: have, total, error: null });
    return status.get(id)!;
  }

  async function download(id: string): Promise<boolean> {
    if (!getModel(id)) throw new Error(`Unknown model ${id}`);
    if (running.has(id)) return false;
    const ac = new AbortController();
    running.set(id, ac);
    const files = filesOf([id]);
    const total = bytesOf(files);
    try {
      await deps.persist?.().catch(() => {});
      const c = await deps.openCache();
      let done = 0;
      for (const f of files) done += await cachedBytes(c, f);
      setStatus(id, { state: 'downloading', loaded: done, total, error: null });
      for (const f of files) {
        if ((await cachedBytes(c, f)) === f.bytes) continue;
        const res = await deps.fetch(f.url, { signal: ac.signal });
        if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${f.url.split('/').pop()}`);
        let got = 0, lastEmit = 0;
        const base = done;
        const counted = res.body.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, ctl) {
              got += chunk.byteLength;
              // At most ~7 progress updates a second (a 127 MB file arrives in thousands of chunks).
              const now = Date.now();
              if (now - lastEmit > 150) (lastEmit = now), noteHave(f.url, got), setStatus(id, { loaded: base + got });
              ctl.enqueue(chunk);
            },
          }),
        );
        const type = res.headers.get('content-type') ?? 'application/octet-stream';
        // Stored with the registry's exact length, so a later check can tell a whole file from a cut one.
        await c.put(f.url, new Response(counted, { headers: { 'content-type': type, 'content-length': String(f.bytes) } }));
        if (got !== f.bytes) {
          await c.delete(f.url);
          throw new Error(`Download incomplete: ${f.url.split('/').pop()} has ${got} of ${f.bytes} bytes`);
        }
        noteHave(f.url, got);
        done = base + got;
      }
      setStatus(id, { state: 'ready', loaded: total, total, error: null });
      // Other models sharing these files may be complete now too.
      for (const m of listModels()) if (m.id !== id && status.has(m.id)) void refresh(m.id);
      return true;
    } catch (e) {
      const aborted = ac.signal.aborted;
      running.delete(id);
      await refresh(id).catch(() => {});
      if (!aborted) setStatus(id, { state: 'error', error: e instanceof Error ? e.message : String(e) });
      return false;
    } finally {
      running.delete(id);
    }
  }

  function cancel(id: string) {
    running.get(id)?.abort();
  }

  /**
   * Delete a model's files. Files another model still needs (and is ready with, or downloading) are kept, so (a model
   * left 'partial' by an interrupted download does not hold shared files)
   * deleting the text model never breaks the audio model's shared engine.
   */
  async function remove(id: string): Promise<number> {
    cancel(id);
    const c = await deps.openCache();
    // Know every other model's state first (one never looked at this visit may still need a shared file).
    for (const m of listModels()) if (m.id !== id && !m.component && !status.has(m.id)) await refresh(m.id).catch(() => {});
    const keep = new Set<string>();
    for (const m of listModels()) {
      if (m.id === id || m.component) continue;
      const st = status.get(m.id)?.state;
      if (st === 'ready' || st === 'downloading') for (const f of filesOf([m.id])) keep.add(f.url);
    }
    let freed = 0;
    for (const f of filesOf([id])) {
      if (keep.has(f.url)) continue;
      const had = await cachedBytes(c, f);
      if (await c.delete(f.url)) freed += had;
      noteHave(f.url, 0);
    }
    await refresh(id);
    for (const m of listModels()) if (m.id !== id && status.has(m.id)) await refresh(m.id);
    return freed;
  }

  /** Download progress of `ids` taken together (each shared file once): bytes still missing, and the whole. */
  function progress(ids: readonly string[]): { got: number; total: number; missing: number } {
    const files = filesOf(ids);
    const total = bytesOf(files);
    const got = files.reduce((n, f) => n + Math.min(f.bytes, have.get(f.url) ?? 0), 0);
    return { got, total, missing: total - got };
  }

  /** Bytes that deleting `ids` together would free (files another kept model still uses stay, so they do not count). */
  function freeable(ids: readonly string[]): number {
    const keep = new Set<string>();
    for (const m of listModels()) {
      if (ids.includes(m.id) || m.component) continue;
      const st = status.get(m.id)?.state;
      if (st === 'ready' || st === 'downloading') for (const f of filesOf([m.id])) keep.add(f.url);
    }
    return filesOf(ids).reduce((n, f) => n + (keep.has(f.url) ? 0 : f.bytes), 0);
  }

  return {
    refresh,
    download,
    cancel,
    freeable,
    progress,
    remove,
    /** Bytes the model's files take (or would take). */
    sizeOf: totalOf,
    status: (id: string): ModelStatus => status.get(id) ?? { id, state: 'unknown', loaded: 0, total: totalOf(id), error: null },
    isReady: (id: string) => status.get(id)?.state === 'ready',
    snapshot: () => snapshot,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}
export type ModelManager = ReturnType<typeof createModelManager>;

const browserDeps: ManagerDeps = {
  openCache: async () => {
    const c = await caches.open(MODEL_CACHE);
    return { match: (u) => c.match(u), put: (u, r) => c.put(u, r), delete: (u) => c.delete(u) };
  },
  fetch: (url, init) => fetch(url, { ...init, credentials: 'omit', cache: 'no-store' }),
  persist: () => navigator.storage?.persist?.() ?? Promise.resolve(false),
};

let manager: ModelManager | null = null;
/** The app's model manager (browser only). */
export function models(): ModelManager {
  return (manager ??= createModelManager(browserDeps));
}

const asked = new Set<string>();
/** A model's status, live; checks Cache Storage the first time it is asked about. */
export function useModelStatus(id: string): ModelStatus {
  const m = models();
  const snap = useSyncExternalStore(m.subscribe, m.snapshot);
  const st = snap.get(id);
  if (!st && !asked.has(id) && typeof caches !== 'undefined') {
    asked.add(id);
    queueMicrotask(() => void m.refresh(id).catch(() => asked.delete(id)));
  }
  return st ?? m.status(id);
}
