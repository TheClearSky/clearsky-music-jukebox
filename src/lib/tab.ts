/**
 * Several tabs of this app at once (2026-12-20: "can we fix the 2 tabs open issue, is there a tab id or something like
 * that"). All tabs share one database, so what belongs to ONE tab (its queue, its temporary playlist, the play it is
 * logging) is stored under that tab's id, and what is shared (likes, playlists, saved filters, recent lists) is changed
 * in place and told to the others.
 *
 *   tabId()      this tab's id; the same after a reload. It lives in sessionStorage only while the page is hidden or
 *                going away: "Duplicate tab" copies sessionStorage, and a copy must not get the same id.
 *   otherTabs()  the ids of the other open tabs: each page holds a Web Lock named after its tab for as long as it lives,
 *                and the browser lets go of it however the page ends (closed, crashed, discarded).
 *   tellTabs / onTabs   "this shared thing changed, read it again".
 *
 * Without Web Locks or sessionStorage `tabId()` is '' and everything is stored as for one tab.
 */
const KEY = 'clearsky-music-jukebox-tab';
const LOCK = 'clearsky-music-jukebox-tab:';
const CHANNEL = 'clearsky-music-jukebox-tabs';

let id: string | null = null;
export function tabId(): string {
  return (id ??= start());
}

function start(): string {
  try {
    if (typeof window === 'undefined' || typeof sessionStorage === 'undefined' || typeof navigator === 'undefined' || !navigator.locks?.query) return '';
    const mine = sessionStorage.getItem(KEY) ?? crypto.randomUUID();
    const keep = (on: boolean) => {
      try {
        if (on) sessionStorage.setItem(KEY, mine);
        else sessionStorage.removeItem(KEY);
      } catch {
        // storage blocked: a reload counts as a new tab
      }
    };
    keep(document.hidden);
    document.addEventListener('visibilitychange', () => keep(document.hidden));
    window.addEventListener('pagehide', () => keep(true));
    window.addEventListener('pageshow', () => keep(document.hidden));
    // (after a reload the page before may still hold it for a moment: this request then waits its turn)
    void navigator.locks.request(LOCK + mine, () => new Promise<void>(() => {})).catch(() => {});
    return mine;
  } catch {
    return '';
  }
}

/** The ids of the other tabs open now. */
export async function otherTabs(): Promise<Set<string>> {
  if (!tabId()) return new Set();
  const q = await navigator.locks.query();
  const ids = [...(q.held ?? []), ...(q.pending ?? [])].map((l) => l.name ?? '').filter((n) => n.startsWith(LOCK)).map((n) => n.slice(LOCK.length));
  return new Set(ids.filter((x) => x !== tabId()));
}

/** A storage key of this tab's own (`name` itself when there are no tab ids). */
export const tabKey = (name: string, tab = tabId()) => (tab ? `${name}:${tab}` : name);

/** Run `fn` while no other tab runs the same job. */
export function oneTabAtATime<T>(job: string, fn: () => Promise<T>): Promise<T> {
  return tabId() ? (navigator.locks.request(`clearsky-music-jukebox-job:${job}`, fn) as Promise<T>) : fn();
}

/** Another tab wrote this localStorage key. */
export function onOtherTabWrite(key: string, fn: () => void): void {
  if (typeof window !== 'undefined') window.addEventListener?.('storage', (e) => e.key === key && fn());
}

/* ---------------- telling the other tabs ---------------- */

export type Shared = 'temps' | 'filters' | 'lists' | 'listOrders' | 'queues';
let channel: BroadcastChannel | null | undefined;
const heard = new Map<Shared, Set<() => void>>();
function open(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  channel = tabId() && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL) : null;
  if (channel) channel.onmessage = (e: MessageEvent<Shared>) => heard.get(e.data)?.forEach((f) => f());
  return channel;
}
export const tellTabs = (what: Shared): void => open()?.postMessage(what);
export function onTabs(what: Shared, fn: () => void): void {
  open();
  const set = heard.get(what) ?? new Set();
  heard.set(what, set.add(fn));
}
