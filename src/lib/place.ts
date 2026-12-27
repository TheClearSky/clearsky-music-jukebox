/**
 * Where this tab is, kept for a RELOAD (2026-12-20: "if i reload the page ... it should open what i was on, exact page i
 * was on"): the tab, an opened artist or playlist, search words and filters, Now Playing, the Local | Remote side and how
 * far the list was scrolled. sessionStorage, so a new tab starts on Songs as always.
 */
const KEY = 'clearsky-music-jukebox-place';
export type Place = {
  tab?: string;
  artist?: string | null;
  open?: { kind: string; id: string } | null;
  q?: string;
  filters?: Record<string, string[]>;
  /** The open playlist's own search words and filters. */
  list?: { id: string; q: string; f: Record<string, string[]> };
  np?: boolean;
  sentence?: boolean;
  scroll?: number;
  /** Listening together: the chosen side, and what was heard when it was chosen. */
  side?: 'local' | 'remote';
  heard?: 'local' | 'remote';
  /** The remote mix page: whose library is shown (a member id). */
  where?: string | null;
  mixQ?: string;
  /** More like this (a song's key) or Sounds like your words, open over the page. */
  view?: { kind: 'similar'; seedKey: string } | { kind: 'describe'; text: string } | null;
};
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const side = (v: unknown) => (v === 'local' || v === 'remote' ? v : undefined);
const lists = (v: unknown): Record<string, string[]> | undefined =>
  isObj(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string[]] => Array.isArray(e[1]) && e[1].every((x) => typeof x === 'string'))) : undefined;

const viewOf = (v: unknown): Place['view'] =>
  !isObj(v) ? null : v.kind === 'similar' && str(v.seedKey) ? { kind: 'similar', seedKey: v.seedKey as string } : v.kind === 'describe' && str(v.text) ? { kind: 'describe', text: v.text as string } : null;

/** Bad or old data is dropped field by field. */
export function parsePlace(raw: string | null): Place {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? '');
  } catch {
    return {};
  }
  if (!isObj(v)) return {};
  const open = isObj(v.open) && str(v.open.kind) && str(v.open.id) ? { kind: v.open.kind as string, id: v.open.id as string } : null;
  const list = isObj(v.list) && str(v.list.id) !== undefined ? { id: v.list.id as string, q: str(v.list.q) ?? '', f: lists(v.list.f) ?? {} } : undefined;
  return {
    tab: str(v.tab), artist: str(v.artist) ?? null, open, q: str(v.q) ?? '', filters: lists(v.filters), list, np: v.np === true, sentence: v.sentence === true,
    scroll: typeof v.scroll === 'number' && v.scroll > 0 ? v.scroll : undefined, side: side(v.side), heard: side(v.heard), where: str(v.where) ?? null, mixQ: str(v.mixQ) ?? '', view: viewOf(v.view),
  };
}

const store = () => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
};
/** What the reload found (read once); later changes go to `now`. */
const found = parsePlace(store()?.getItem(KEY) ?? null);
let now: Place = found;
let frozen = false;
export const place = {
  found: () => found,
  get: () => now,
  set(p: Partial<Place>) {
    if (frozen) return;
    now = { ...now, ...p };
    try {
      store()?.setItem(KEY, JSON.stringify(now));
    } catch {
      // full or blocked: a reload opens Songs
    }
  },
};

/* ---------------- the scroll position ---------------- */

/** The list that fills the page: the tallest visible scroller. */
function scroller(): HTMLElement | null {
  let best: HTMLElement | null = null;
  for (const el of document.querySelectorAll<HTMLElement>('[data-place] .overflow-y-auto'))
    if (el.clientHeight > 120 && el.scrollHeight > el.clientHeight + 8 && !el.closest('[hidden], [role="dialog"]') && (!best || el.clientHeight * el.clientWidth > best.clientHeight * best.clientWidth)) best = el;
  return best;
}
let watching = false;
/** Once per page: remembers the scroll as the page goes, and puts it back when the list is long enough again (songs load,
 *  a session connects). The user's own scroll, key or tap ends the waiting. */
export function keepScroll(): void {
  if (watching || typeof window === 'undefined') return;
  watching = true;
  window.addEventListener('pagehide', () => {
    place.set({ scroll: scroller()?.scrollTop ?? 0 });
    frozen = true; // (the player stops as the page goes: that is not a choice)
  });
  window.addEventListener('pageshow', () => (frozen = false)); // (back from the browser's back / forward cache)
  const want = found.scroll;
  if (!want) return;
  const stop = () => {
    clearInterval(t);
    for (const e of ['wheel', 'touchstart', 'pointerdown', 'keydown']) window.removeEventListener(e, stop, true);
  };
  const end = Date.now() + 20_000;
  const t = setInterval(() => {
    const el = scroller();
    if (el && el.scrollHeight - el.clientHeight >= want - 60) (el.scrollTo({ top: want }), stop());
    else if (Date.now() > end) stop();
  }, 100);
  for (const e of ['wheel', 'touchstart', 'pointerdown', 'keydown']) window.addEventListener(e, stop, { capture: true, passive: true });
}
