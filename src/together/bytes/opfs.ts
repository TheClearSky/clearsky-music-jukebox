import type { SpillStore } from './cache';

/**
 * M13 WP-B: the OPFS spill store for the session byte cache. One file per block (`jb-session-bytes/<sid>/<i>`): a
 * 1 MiB write commits only that block (one big file would be rewritten whole by every createWritable commit).
 * Session bytes only: wiped at the end of a session and again at the next start (a closed tab cannot clean up).
 */
export const SPILL_DIR = 'jb-session-bytes';

type Dir = FileSystemDirectoryHandle;

async function root(): Promise<Dir | null> {
  try {
    return (await navigator.storage?.getDirectory?.()) ?? null;
  } catch {
    return null;
  }
}

/** Delete the whole spill folder (the next start, and the end of a session). */
export async function wipeSpillDir(): Promise<void> {
  const r = await root();
  if (!r) return;
  await r.removeEntry(SPILL_DIR, { recursive: true }).catch(() => {});
}

/** A spill store, or null where OPFS cannot write from the page (then the cache only drops far blocks). */
export async function opfsSpill(): Promise<SpillStore | null> {
  const r = await root();
  if (!r) return null;
  let dir: Dir;
  try {
    dir = await r.getDirectoryHandle(SPILL_DIR, { create: true });
    // createWritable on a page is newer than OPFS itself (Safari got it late): probe once.
    const probe = await dir.getFileHandle('.probe', { create: true });
    if (typeof (probe as FileSystemFileHandle & { createWritable?: unknown }).createWritable !== 'function') return null;
    await dir.removeEntry('.probe').catch(() => {});
  } catch {
    return null;
  }
  const sidDirs = new Map<string, Promise<Dir>>();
  const sidDir = (sid: string) => {
    let p = sidDirs.get(sid);
    if (!p) {
      p = dir.getDirectoryHandle(sid, { create: true });
      sidDirs.set(sid, p);
      p.catch(() => sidDirs.delete(sid));
    }
    return p;
  };
  const file = async (sid: string, i: number): Promise<File | null> => {
    try {
      return await (await (await sidDir(sid)).getFileHandle(String(i))).getFile();
    } catch {
      return null;
    }
  };
  return {
    async put(sid, i, bytes) {
      try {
        const fh = await (await sidDir(sid)).getFileHandle(String(i), { create: true });
        const w = await fh.createWritable();
        await w.write(bytes as Uint8Array<ArrayBuffer>);
        await w.close();
        return true;
      } catch {
        return false;
      }
    },
    async get(sid, i) {
      const f = await file(sid, i);
      return f ? new Uint8Array(await f.arrayBuffer()) : null;
    },
    blob: file,
    async remove(sid, i) {
      await (await sidDir(sid)).removeEntry(String(i)).catch(() => {});
    },
    async dropSid(sid) {
      sidDirs.delete(sid);
      await dir.removeEntry(sid, { recursive: true }).catch(() => {});
    },
    async wipe() {
      sidDirs.clear();
      for await (const name of (dir as Dir & { keys(): AsyncIterable<string> }).keys()) await dir.removeEntry(name, { recursive: true }).catch(() => {});
    },
  };
}

/** How much the spill may use: the knob (default 2 GB), never more than half the free quota. */
export async function spillBudgetFor(knob: number | undefined): Promise<number> {
  const want = knob ?? 2 * 1024 * 1024 * 1024;
  try {
    const e = await navigator.storage?.estimate?.();
    if (e?.quota) return Math.max(0, Math.min(want, (e.quota - (e.usage ?? 0)) / 2));
  } catch {
    // no estimate: trust the knob
  }
  return want;
}
