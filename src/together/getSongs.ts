import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { toast } from '@/proto/kit';
import { sessionLib, useSessionLib } from './sessionLib';
import type { SessionLibrary } from './library/attach';

/**
 * Unavailable songs of a playlist that the session has: fetched, checked and kept inside the app (keptSongs.ts), one or
 * all at once. They come one after the other, so what is playing keeps the link.
 */
export type GetState = 'waiting' | number /* 0..1 */;
let state: ReadonlyMap<string, GetState> = new Map();
const listeners = new Set<() => void>();
const put = (key: string, s: GetState | null) => {
  const next = new Map(state);
  if (s === null) next.delete(key);
  else next.set(key, s);
  state = next;
  for (const l of listeners) l();
};
export const useGetting = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => state);

/** Songs the session can give now: their key -> where from. */
export function gettable(lib: Pick<SessionLibrary, 'list' | 'me' | 'arrived'> | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of lib?.list().rows ?? []) {
    const from = r.src.find((s) => s.owner !== lib!.me() && (!s.away || s.held?.share === 1 || lib!.arrived(s.sid) === 1));
    if (from && !out.has(r.key)) out.set(r.key, from.sid);
  }
  return out;
}
export function useGettable(): ReadonlyMap<string, string> {
  const lib = useSessionLib();
  useEffect(() => void lib?.loadAll().catch(() => {}), [lib]);
  const l = lib?.list();
  return useMemo(() => gettable(lib), [lib, l?.rev, l?.rows]);
}

/** How many are written at once (the library is read again after each writing). */
const TOGETHER = 6;
let queue: { key: string; title: string }[] = [];
let running = false;
export function getSongs(songs: readonly { key: string; title: string }[]) {
  const fresh = songs.filter((s) => !state.has(s.key));
  for (const s of fresh) put(s.key, 'waiting');
  queue.push(...fresh);
  if (!running && queue.length) void run();
}
/** Those not begun yet are left. */
export function stopGetting() {
  for (const s of queue) put(s.key, null);
  queue = [];
}

async function run() {
  running = true;
  let ok = 0;
  let last = '';
  let why = '';
  const bad: { key: string; title: string }[] = [];
  let ready: { key: string; title: string; artist?: string; blob: Blob; name: string }[] = [];
  const write = async () => {
    const now = ready;
    ready = [];
    if (!now.length) return;
    try {
      const { keepAndName } = await import('@/collections/keepSongs');
      const r = await keepAndName(now);
      ok += r.kept.size;
      if (r.failed) (why = r.full ? 'This device’s storage is full' : 'It could not be written'), bad.push(...now.filter((s) => !r.kept.has(s.key)));
    } catch (e) {
      why = e instanceof Error ? e.message : String(e);
      bad.push(...now);
    }
    for (const s of now) put(s.key, null);
  };
  for (let s = queue.shift(); s; s = queue.shift()) {
    const { key, title } = s;
    const lib = sessionLib.get();
    const sid = gettable(lib).get(key);
    try {
      if (!lib || !sid) throw new Error('The session no longer has it');
      put(key, 0);
      const f = await lib.keepCopy(sid, (x) => Math.abs(x - Number(state.get(key) ?? 0)) >= 0.02 && put(key, x));
      ready.push({ key, title, artist: lib.list().rows.find((r) => r.key === key)?.artist, blob: f.blob, name: f.name });
      last = title;
    } catch (e) {
      why = e instanceof Error ? e.message : String(e);
      bad.push(s);
      put(key, null);
    }
    if (ready.length >= TOGETHER || !queue.length) await write();
  }
  running = false;
  if (ok) toast(ok === 1 && !bad.length ? `“${last}” is in your library now` : `${ok === 1 ? '1 song is' : `${ok} songs are`} in your library now`);
  if (bad.length) toast(`${bad.length === 1 ? `“${bad[0].title}”` : `${bad.length} songs`} did not come: ${why.charAt(0).toLowerCase()}${why.slice(1)}`, { label: 'Try again', run: () => getSongs(bad) });
}
