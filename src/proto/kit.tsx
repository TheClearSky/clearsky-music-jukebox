import { useRefusal } from '@/together/may';
/**
 * M3 R3 prototype kit: the working pieces every app-shell prototype shares (data, search, rows, queue, preferences,
 * transport, stage). The prototypes differ in layout, navigation and skin; the behaviour lives here once.
 * New code written to the ClearSky rules (design-lessons-clearsky.md); nothing copied.
 */
import { Fold } from '@/ui/Fold';
import { fold as folds, pop, quietly, useBoth } from '@/ui/motion';
import { useBack } from '@/lib/back';
import { NextRound, NowCard, QueueList, type QSong } from './QueueList';
import { QuickKey, QuickKeys } from './quick';
import { paletteVars, useNowPalette } from '@/theme/nowPalette';
import { createContext, Fragment, lazy, Suspense, useCallback, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { canLinkFolders, pickFolder } from '@theclearsky/easy-folder-management-ui';
import { collections, describeSongsWith, useCollections } from '@/collections/collections';
import { settleClosedTabs, tempPlaylists } from '@/collections/tempPlaylists';
import { linkTempPlaylists } from '@/collections/tempPlayerLink';
import { linkQueueHistory } from '@/collections/queueHistoryLink';
import { queueHistory } from '@/collections/queueHistory';
import { MissingRow, playables } from '@/collections/missingRows';
import { infoOf, isMissing } from '@/library/missing';
import { AddToPlaylistDialog } from '@/collections/CollectionsViews';
import { formatDuration } from '@/lib/format';
import type { Track } from '@/library/model';
import type { StageVariant } from '@/stage/variants';
import { searchTracks, trackId } from '@/library/search';
import { KEPT_ID, library, libraryStore, useLibrary, useScanning, useScanProgress, type LinkResult } from '@/library/store';
import { Cover } from '@/library/ui/Cover';
import { groupArtists, sortByTitle, type ArtistGroup } from '@/library/ui/groups';
import { VirtualList } from '@/library/ui/VirtualList';
import type { ListDrag } from '@/library/ui/listDrag';
import type { GroupHead } from '@/library/listOrder';
import { playlistsView } from '@/collections/playlistsView';
import { forgetClosedTabs, handlePlayerKey, player, recoverCheckpoint, restoreResume, useCurrentId, usePlayer, usePlayerSel, usePlaying, useOwnQueue, useQueue, useTrack, type ListOpts } from '@/player/player';
import { queueView, type ListOrigin } from '@/player/queue';
import { listOrders } from '@/library/listOrder';
import { useQueueName } from '@/collections/tempPlayerLink';
import { queueNameText } from '@/player/queueName';
import type { SourceKind } from '@/player/playLog';
import { EqBars } from '@/ui/EqBars';
import { prefs, reducedMotion, usePrefs, type Prefs, type StagePref } from '@/prefs/prefs';
import { LOADERS } from '@/stage/NowPlayingStage';
import { LyricsModelSwitch } from '@/lyrics/settings';
import { understanding } from '@/understand/api';
import { startUnderstanding } from '@/understand/boot';
import { InstallKey } from '@/app/installKey';
import { SoundSettings } from '@/understand/ui/SoundSettings';
import { ChatSettings } from '@/chat/ui/ChatSettings';
import { soundView } from '@/understand/ui/view';
import { StageHost } from '@/stage/StageHost';
import { openDownload } from '@/download/open';
import { openAbout } from '@/understand/ui/openAbout';
import { useDecks, type DeckModes } from './deck';
import { GuestTag } from '@/together/ui/GuestTag';
import { sessionLib, useNoOwnSongs, useRemoteKeys } from '@/together/sessionLib';
import { SESSION_FOLDER } from '@/player/sessionTrack';
import { nextLen } from '@/player/line';
import { RemoteEmptyLink } from '@/together/ui/RemoteCard';
import { setRelayOn } from '@/together/relay/relay';
import { openRecap } from '@/recap/open';
import { DebugLogRow } from '@/app/DebugLogRow';
import { DropRow } from '@/player/drop/DropRow';
import { RELAY_LABEL, RelayStale, relayWords, useRelayOn } from '@/together/relay/RelaySwitch';
import { useStageCovered } from './slots/cover';
import { npMode } from './slots/mode';
import { NpLayers, QueueRows, SettingsParts, SingKeys } from './slots/views';
import '@/proto/variants.css';
import './proto.css';

export { Cover, formatDuration, trackId };
export type { ArtistGroup, Track };

/* ---------------- boot + data ---------------- */

let booted = false;
let named: { tracks: readonly Track[]; by: Map<string, Track> } | null = null;
/** What the library knows of a song (written down with every playlist it is in). */
function songInfo(key: string) {
  const { tracks } = libraryStore.get();
  if (named?.tracks !== tracks) named = { tracks, by: new Map(tracks.map((t) => [t.trackKey, t])) };
  const t = named.by.get(key);
  return t && infoOf(t);
}
/** Load the library, recover a crashed play, restore the paused queue, load likes/playlists; keyboard shortcuts. */
export function useBoot() {
  useEffect(() => {
    if (!booted) {
      booted = true;
      void listOrders.load().then(() => library.load()).then(() => recoverCheckpoint()).then(() => restoreResume()).then(() => void collections().learn()).then(() => startUnderstanding());
      describeSongsWith(songInfo);
      void collections().load();
      void queueHistory().load();
      linkQueueHistory();
      // M5 temporary playlists: stored ones, then follow the player (a List change or its end ends the current one).
      void tempPlaylists().load();
      linkTempPlaylists();
      setTimeout(() => void settleClosedTabs().then(() => forgetClosedTabs()).catch(() => {}), 30_000);
    }
    const onKey = (e: KeyboardEvent) => void handlePlayerKey(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
/** A-Z name: a leading "The " is ignored. Names that start with a quote or symbol (tag leftovers) sort last, as "#". */
export const azName = (n: string) => n.replace(/^the\s+/i, '');
export const azKey = (n: string) => (/^[\p{L}\p{N}]/u.test(azName(n)) ? '0' : '1');
/** The index letter for an artist: A-Z, or # for digits, other scripts and symbols. */
export function azLetter(n: string): string {
  const ch = azName(n).charAt(0).toUpperCase();
  return /[A-Z]/.test(ch) ? ch : '#';
}

/** Escape runs `fn` while `active` (closes drawers, panels, sheets, palettes). */
export function useEscape(active: boolean, fn: () => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!active) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && (e.preventDefault(), ref.current());
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [active]);
}

/**
 * What the screens derive from the library's tracks, worked out ONCE per tracks array however many components call
 * useData (the shell, search, the filter model, the bar and the queue each did it again: M14 item 7 measured it while a
 * scan adds songs about once a second).
 */
type Derived = { songs: Track[]; artists: ArtistGroup[]; artistsAZ: ArtistGroup[]; byId: Map<string, Track>; recent: Track[]; hours: number; totalMs: number };
const derivedCache = new WeakMap<readonly Track[], Derived>();
function derive(tracks: readonly Track[]): Derived {
  let d = derivedCache.get(tracks);
  if (!d) {
    const artists = groupArtists(tracks);
    const totalMs = tracks.reduce((s, t) => s + t.durationMs, 0);
    d = {
      songs: sortByTitle(tracks),
      artists,
      artistsAZ: [...artists].sort((a, b) => azKey(a.artist).localeCompare(azKey(b.artist)) || collator.compare(azName(a.artist), azName(b.artist))),
      byId: new Map(tracks.map((t) => [trackId(t), t])),
      recent: [...tracks].sort((a, b) => b.lastModified - a.lastModified),
      hours: Math.round(totalMs / 3_600_000),
      totalMs,
    };
    derivedCache.set(tracks, d);
  }
  return d;
}

export function useData() {
  const live = useLibrary();
  // While a scan adds songs (about once a second), each join renders in the background, in slices that give way to
  // scrolling and taps, instead of as one long task (M14 item 7). Otherwise the library shows at once, as before.
  const deferred = useDeferredValue(live);
  const lib = live.scan ? deferred : live;
  return { lib, ...derive(lib.tracks) };
}

const artistKeys = new WeakMap<readonly ArtistGroup[], Set<string>>(); // (every row asks)
/** Does this device have a page for that artist? (A song of the remote mix can name one it does not know.) */
export function useHasArtist() {
  const { artists } = useData();
  let keys = artistKeys.get(artists);
  if (!keys) artistKeys.set(artists, (keys = new Set(artists.map((a) => a.key))));
  return (name: string) => keys.has(name.toLowerCase());
}
/** The artist whose page is open: "Go to" leaves that one out. */
export const ArtistOpen = createContext<string | null>(null);

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/** Songs (MiniSearch, fuzzy + prefix) and artists (name contains every word) for a query. */
export function useSearch(query: string) {
  const { lib, artists, byId } = useData();
  return useMemo(() => {
    const q = query.trim();
    if (!q || !lib.index) return { q, songs: [] as Track[], artists: [] as ArtistGroup[] };
    const songs = searchTracks(lib.index, q, Infinity) // (filters and playlists narrow it further; the list draws only what is on screen)
      .map((r) => byId.get(String(r.id)))
      .filter((t): t is Track => Boolean(t));
    const words = fold(q).split(/\s+/);
    const hits = artists.filter((a) => words.every((w) => fold(a.artist).includes(w))).slice(0, 24);
    return { q, songs, artists: hits };
  }, [query, lib.index, artists, byId]);
}

/* ---------------- actions ---------------- */

/** The List's name when a screen gives none (the queue card says "Playing from {label}"). */
const DEFAULT_LABELS: Partial<Record<SourceKind, string>> = { songs: 'All songs', artist: 'This artist', search: 'Search results', playlist: 'Playlist', liked: 'Liked', folder: 'Folder', album: 'Album' };
const DEFAULT_ORIGINS: Partial<Record<SourceKind, ListOrigin>> = { songs: 'all', artist: 'artist', search: 'search', playlist: 'playlist', liked: 'playlist' };
const listOpts = (source: SourceKind, o: ListOpts = {}): ListOpts => ({ label: o.label ?? DEFAULT_LABELS[source] ?? 'This list', origin: o.origin ?? DEFAULT_ORIGINS[source] ?? 'other' });

/** A tap on song `i` of a list. A one-song search tap while music plays is queued next (D4) and says so. */
export function play(all: readonly Track[], at: number, source: SourceKind, o?: ListOpts) {
  const list = playables(all);
  const i = list === all ? at : list.indexOf(all[at]);
  void player.playList(list.map(trackId), i, source, listOpts(source, o)).then((r) => {
    if (r === 'queued' && list[i]) toast(`“${list[i].title}” ${nextWords()}`);
  });
}
/** The Shuffle pill: this list, shuffle on, a random song first. */
export function shufflePlay(all: readonly Track[], source: SourceKind, o?: ListOpts) {
  const list = playables(all);
  if (list.length) void player.playAll(list.map(trackId), true, source, listOpts(source, o));
}
/** The Play pill: this list from the top, shuffle off. */
export function playInOrder(all: readonly Track[], source: SourceKind, o?: ListOpts) {
  const list = playables(all);
  if (list.length) void player.playAll(list.map(trackId), false, source, listOpts(source, o));
}
/** Play next / Add to queue, on the queue this device is on (Local or Remote), and the words for it. */
export function queueSong(t: Track, next: boolean) {
  const o = player.addUpNext([trackId(t)], next);
  if (o.remote) return;
  if (o.playing.length) toast(`“${t.title}” is playing now`);
  else if (next) toast(`“${t.title}” ${nextWords()}`);
  else toast(`${o.moved.length ? 'Moved' : 'Added'} “${t.title}” to the end of the queue`);
}
/** Play next puts a song behind the ones queued that way before: when it has to wait, it says so. */
function nextWords(): string {
  const n = nextLen(player.ownQueue()) - 1;
  return n > 0 ? `plays next, after ${n === 1 ? 'the one' : `the ${n}`} you queued before` : 'plays next';
}
/** All songs of a list on screen, to the end of the queue. */
export function queueMany(all: readonly Track[]) {
  const list = playables(all);
  const { before, remote, n } = player.addMany(list.map(trackId));
  if (remote) return; // (the session says so itself)
  if (!n) return toast('It is playing now');
  toast(`Added ${n === 1 ? '1 song' : `${n} songs`} to the end of the queue`, { label: 'Undo', run: () => player.undoEdit(before) });
}

/**
 * Screen changes go through the View Transitions API when the browser has it (a cross-fade plus any named shared
 * elements morphing), else they happen at once. Reduced motion: at once.
 *
 * Overlays (M4-R4 fix, 2026-12-13: "why is it go glitchy, z index issues on every animation and every
 * selection/deselection"). During a transition every element with its own `view-transition-name` (the title card, the
 * tabs, the player bar) is painted in a layer ABOVE the rest of the page, so it showed through every scrim, sheet, menu
 * and dialog for the length of the transition: the title card and bar flashed bright over the Filters sheet on each
 * tick, and over the dimmed screen while the Queue / Sound cards rose and sank. So:
 *  - while an in-place overlay is open (a menu, a filter popover or sheet, the palette, a dialog), a change happens at
 *    once: a tick there edits the screen under it, it is not a screen change;
 *  - if an overlay is open before or after the change, the chrome gives up its names for that transition
 *    (`px-vt-flat`, proto.css), so it fades with the page under the scrim instead of above it. The Queue / Sound cards
 *    and Now Playing keep their names (their rise and sink) and are painted above the page, where they belong.
 */
// (not one that is on its way out: ui/motion.ts)
const OVERLAY = ':is(.pb-scrim, .cv-add-scrim, .ly-pop, .ly-pop-scrim, .ly-sheet, .fx-pop, .px-menu, .fx-sheet, .fx-palette, .snd-page, [aria-modal="true"]):not(.is-ghost, .is-ghost *)';
const IN_PLACE = ':is(.fx-pop, .px-menu, .fx-sheet, .fx-palette, .cv-add):not(.is-ghost, .is-ghost *)';
const FLAT = 'px-vt-flat';
let running: Promise<unknown> | null = null;
export function go(update: () => void) {
  const d = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<unknown>; ready: Promise<unknown>; skipTransition: () => void } };
  // One transition at a time: a second tap during one applies at once (never queues behind a stalled one).
  if (!d.startViewTransition || reducedMotion() || running || document.visibilityState !== 'visible' || document.querySelector(IN_PLACE)) return update();
  const html = document.documentElement;
  const overlay = () => document.querySelector(OVERLAY) !== null;
  html.classList.toggle(FLAT, overlay());
  const vt = d.startViewTransition(() => {
    quietly(() => flushSync(update)); // (this transition moves everything: nothing unfolds on its own inside it)
    if (overlay()) html.classList.add(FLAT);
  });
  // A skipped transition rejects `ready` ("Transition was skipped"); that is expected, not an error.
  vt.ready.catch(() => {});
  // A transition that has not finished in 1.2 s (a busy main thread, a throttled tab) is skipped to its end state.
  const guard = window.setTimeout(() => vt.skipTransition(), 1200);
  // What moves cannot be pressed: the browser hands such a press to the page itself, which began to select its text. It
  // ends the transition instead, so the next one lands.
  const press = (e: Event) => {
    if (e.target !== html) return;
    e.preventDefault();
    vt.skipTransition();
  };
  window.addEventListener('mousedown', press, true);
  running = vt.finished.catch(() => {}).finally(() => {
    window.clearTimeout(guard);
    window.removeEventListener('mousedown', press, true);
    html.classList.remove(FLAT);
    running = null;
  });
}

/** The now-playing cover morphs from the player bar into the stage. Only one element may carry the name at a time,
 * so the bar's cover gives it up while the overlay is open (see .px-np-src in proto.css). */
export function NpCoverSrc({ children }: { children: ReactNode }) {
  return (
    <span className="px-np-src" style={{ viewTransitionName: 'px-np-cover' }}>
      {children}
    </span>
  );
}

/** A toast line ("Added to queue"), shared by every prototype. With an action ("Undo") it stays 5 s. */
type ToastAction = { label: string; run: () => void };
type ToastMsg = { text: string; action?: ToastAction; n: number };
let toastSet: ((s: ToastMsg | null) => void) | null = null;
let toastN = 0;
if (typeof window !== 'undefined')
  window.addEventListener('jukebox:db-blocked', () => toast('Updating your library: close the other ClearSky Jukebox tabs to finish'));

export function toast(s: string, action?: ToastAction) {
  toastSet?.({ text: s, action, n: ++toastN });
}
/** Long messages stay up long enough to read (about 14 characters a second, 1.8 to 8 s; with a button at least 5 s). */
const toastMs = (m: ToastMsg) => Math.min(8000, Math.max(m.action ? 5000 : 1800, (m.text.length / 14) * 1000));
export function Toaster({ className }: { className?: string }) {
  const [msg, setMsg] = useState<ToastMsg | null>(null);
  const timer = useRef(0);
  const notice = usePlayerSel((s) => s.notice);
  useEffect(() => {
    toastSet = (s) => {
      setMsg(s);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setMsg(null), s ? toastMs(s) : 0);
    };
    return () => void (toastSet = null);
  }, []);
  // Player notes ("Pain couldn't be found, skipped") come through the same line.
  useEffect(() => {
    if (!notice) return;
    const id = notice.folderId;
    toast(notice.text, id ? { label: 'Reconnect', run: () => void library.reconnect(id).then((ok) => toast(ok ? 'Folder connected. Press Play' : 'The folder is still closed')) } : undefined);
  }, [notice]);
  // The library's own troubles (the disk is full, the database does not open, a folder could not be read).
  const libError = useSyncExternalStore(libraryStore.subscribe, () => libraryStore.get().error);
  useEffect(() => {
    if (libError) toast(libError);
  }, [libError]);
  // phoneFit.toastClear (M14 item 13, html.toast-clear): on the phone bar the toast sat over the seek line, which showed
  // through while it faded in and out. It rises to 16 px above the bar's top edge (the seek band reaches 10 px up);
  // never lower than its own CSS place, so PC widths (no phone bar) are unchanged.
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !document.documentElement.classList.contains('toast-clear')) return;
    // the bar's phone row is in the DOM at every width but shown only on phones (phone.css)
    const row = el.closest('.px-root')?.querySelector<HTMLElement>('.pb-phone');
    // ("Queue ends after this song" stands on the bar, on every width: the toast goes above it, its keys stay free)
    const card = el.closest('.px-root')?.querySelector<HTMLElement>('.pb .mlt-end:not([inert])');
    const bar = row?.offsetHeight ? row.parentElement : (card?.closest<HTMLElement>('.pb') ?? null);
    const host = el.offsetParent as HTMLElement | null;
    if (!bar || !host || !bar.offsetHeight || !host.offsetHeight) return;
    const scale = host.getBoundingClientRect().height / host.offsetHeight;
    const clear = (host.getBoundingClientRect().bottom - bar.getBoundingClientRect().top) / scale + 16 + (card ? card.offsetHeight + 12 : 0);
    if (clear > (parseFloat(getComputedStyle(el).bottom) || 0)) el.style.bottom = `${clear}px`;
  }, [msg]);
  const toastRef = useBoth(box, pop);
  if (!msg) return null;
  return (
    <div ref={toastRef} role="status" aria-live="polite" className={`px-toast ${msg.action ? 'has-act' : ''} ${className ?? ''}`} key={msg.n}
      style={{ animationDuration: `${toastMs(msg)}ms` }}>
      {msg.action ? <span className="px-toast-msg">{msg.text}</span> : msg.text}
      {msg.action && (
        <button type="button" className="px-toast-act" onClick={() => (msg.action!.run(), setMsg(null))}>
          {msg.action.label}
        </button>
      )}
    </div>
  );
}

/* ---------------- icons (24 px grid, currentColor) ---------------- */

const svg = (d: ReactNode, fill = false) =>
  function Icon({ size = 20, className }: { size?: number; className?: string }) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className={className} fill={fill ? 'currentColor' : 'none'} stroke={fill ? 'none' : 'currentColor'} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
        {d}
      </svg>
    );
  };
export const I = {
  play: svg(<path d="M7 4.5v15l13-7.5z" />, true),
  sliders: svg(<path d="M6 4v6M6 14v6M12 4v2M12 10v10M18 4v10M18 18v2M3.5 12h5M9.5 8h5M15.5 16h5" />),
  pause: svg(<path d="M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z" />, true),
  next: svg(<path d="M5 5l10 7-10 7zM17 5h2.4v14H17z" />, true),
  prev: svg(<path d="M19 5L9 12l10 7zM4.6 5H7v14H4.6z" />, true),
  shuffle: svg(<path d="M3 7h3.5c2 0 3.3 1 4.4 2.6l2.2 3.3c1.1 1.6 2.4 2.6 4.4 2.6H21M3 16.5h3.5c1.6 0 2.7-.6 3.6-1.6M14 9.1c.9-1 2-1.6 3.5-1.6H21M18.5 5L21 7.5 18.5 10M18.5 13.5L21 16l-2.5 2.5" />),
  repeat: svg(<path d="M4 11V9.5A3.5 3.5 0 0 1 7.5 6H19M16.5 3.5L19 6l-2.5 2.5M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H5M7.5 20.5L5 18l2.5-2.5" />),
  queue: svg(<path d="M4 6h12M4 11h12M4 16h7M15.5 15v5.5l4.5-2.75z" />),
  search: svg(<path d="M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.3 15.3L20 20" />),
  gear: svg(<path d="M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 13.5l1.6 1.2-1.8 3.1-1.9-.7a7 7 0 0 1-2 1.2L15 20.3h-3.6l-.3-2a7 7 0 0 1-2-1.2l-1.9.7-1.8-3.1 1.6-1.2a7 7 0 0 1 0-2.4L5.4 9.9l1.8-3.1 1.9.7a7 7 0 0 1 2-1.2l.3-2h3.6l.3 2a7 7 0 0 1 2 1.2l1.9-.7 1.8 3.1-1.6 1.2a7 7 0 0 1 0 2.4z" />),
  close: svg(<path d="M6 6l12 12M18 6L6 18" />),
  back: svg(<path d="M15 5l-7 7 7 7" />),
  more: svg(<path d="M4 12a2 2 0 1 0 4 0 2 2 0 0 0-4 0zM10 12a2 2 0 1 0 4 0 2 2 0 0 0-4 0zM16 12a2 2 0 1 0 4 0 2 2 0 0 0-4 0z" />, true),
  heart: svg(<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" />),
  heartOn: svg(<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" />, true),
  grip: svg(<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" strokeWidth={2.6} />),
  up: svg(<path d="M12 19V5M6 11l6-6 6 6" />),
  home: svg(<path d="M4 11l8-7 8 7M6 9.5V20h12V9.5" />),
  stage: svg(<path d="M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6zM18.5 16l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" />),
  songs: svg(<path d="M9 18.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM9 18.5V5l11-2v13M20 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z" />),
  artists: svg(<path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5c1-3.6 4-5.5 7.5-5.5s6.5 1.9 7.5 5.5" />),
  chevronDown: svg(<path d="M6 9l6 6 6-6" />),
};

/* ---------------- transport ---------------- */

export function PlayButton({ size = 44, className }: { size?: number; className?: string }) {
  const playing = usePlayerSel((s) => s.playing);
  const has = usePlayerSel((s) => s.track !== null);
  const no = useRefusal()('toggle');
  return (
    <button type="button" aria-label={playing ? 'Pause' : 'Play'} title={no} disabled={!has} onClick={() => void player.toggle()} className={`px-play ${no ? 'is-dim' : ''} ${className ?? ''}`} style={{ width: size, height: size }}>
      {playing ? <I.pause size={size * 0.42} /> : <I.play size={size * 0.42} className="translate-x-[1px]" />}
    </button>
  );
}

/** Shuffle and repeat of the list the controls here drive: this device's own, or the remote mix's. Null: not known yet. */
function useModes(): DeckModes | null {
  const q = useQueue();
  const inSession = usePlayerSel((s) => s.sessionMode);
  const session = useDecks().modes;
  if (inSession) return session;
  return { shuffle: q.shuffle, repeat: q.repeat, may: true, set: (m) => (m.shuffle !== undefined && player.shuffle(m.shuffle), m.repeat && player.repeat(m.repeat)) };
}

/** `extras`: shuffle + repeat. `minimal`: play + next only (phone bars that also hold a title). */
export function Transport({ size = 44, extras = true, minimal = false, className }: { size?: number; extras?: boolean; minimal?: boolean; className?: string }) {
  const m = useModes();
  const next = () => void player.next();
  const prev = () => void player.prev();
  const no = useRefusal()('next-song');
  const skip = `px-ibtn${no ? ' is-dim' : ''}`;
  if (minimal)
    return (
      <div className={`flex items-center gap-1 ${className ?? ''}`}>
        <PlayButton size={size} />
        <button type="button" aria-label="Next" title={no} onClick={next} className={skip}>
          <I.next size={20} />
        </button>
      </div>
    );
  return (
    <div className={`flex items-center gap-1.5 ${className ?? ''}`}>
      {extras && m && (
        <button type="button" aria-label="Shuffle" aria-pressed={m.shuffle} onClick={() => m.set({ shuffle: !m.shuffle })} className={`px-ibtn px-toggle ${m.shuffle ? 'is-on' : ''}${m.may ? '' : ' is-dim'}`}>
          <I.shuffle size={18} />
        </button>
      )}
      <button type="button" aria-label="Previous" title={no} onClick={prev} className={skip}>
        <I.prev size={20} />
      </button>
      <PlayButton size={size} />
      <button type="button" aria-label="Next" title={no} onClick={next} className={skip}>
        <I.next size={20} />
      </button>
      {extras && m && <RepeatButton />}
    </div>
  );
}

/** Repeat cycles off -> all -> one. Repeat one stays on after Next/Previous (D2-A), so it shows loudly: a badge and
 * a label that says the next song will loop too. A 1-song List on Repeat all reads "Repeat (1 song)". */
export function RepeatButton() {
  const q = useQueue();
  const inSession = usePlayerSel((s) => s.sessionMode);
  const own = !inSession;
  const m = useModes();
  const repeat = m?.repeat ?? 'off';
  const one = repeat === 'one';
  const label = one
    ? 'Repeat one is on: every song loops until you turn it off'
    : repeat === 'all'
      ? own && q.items.length === 1
        ? 'Repeat (1 song)'
        : 'Repeat all is on'
      : 'Repeat is off';
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={repeat !== 'off'} onClick={() => m?.set({ repeat: repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off' })} className={`px-ibtn px-toggle relative ${repeat !== 'off' ? 'is-on' : ''} ${one ? 'is-one' : ''}${m && !m.may ? ' is-dim' : ''}`}>
      <I.repeat size={18} />
      {one && <span className="px-rep1" aria-hidden>1</span>}
    </button>
  );
}

/** Seek bar: a gold fill on a night groove; the thumb appears on hover/focus. */
export function Seek({ times = true, className }: { times?: boolean; className?: string }) {
  const p = usePlayer();
  // A drag on a song of the remote mix is sent once, on release (not at every pixel): every seek there stops and
  // starts everybody.
  const [drag, setDrag] = useState<number | null>(null);
  const late = p.sessionMode;
  const no = useRefusal()('seek');
  const commit = () => late && drag !== null && (player.seek(drag), setDrag(null));
  // Before the file loads (a restored, paused song) the element has no duration yet: use the tags'.
  const dur = p.duration || (p.track ? p.track.durationMs / 1000 : 0);
  const pos = Math.min(drag ?? p.position, dur);
  const pct = dur ? (100 * pos) / dur : 0;
  return (
    <div className={`flex items-center gap-2 text-[11px] tabular-nums text-lilac ${className ?? ''}`}>
      {times && <span className="w-9 text-right">{formatDuration(p.position * 1000)}</span>}
      <input type="range" aria-label="Seek" aria-valuetext={`${formatDuration(pos * 1000)} of ${formatDuration(dur * 1000)}`} title={no} min={0} max={dur} step={0.5} value={pos} onChange={(e) => (late ? setDrag(Number(e.target.value)) : player.seek(Number(e.target.value)))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} className={`px-seek flex-1${no ? ' is-dim' : ''}`} style={{ ['--pct' as string]: `${pct}%` }} />
      {times && <span className="w-9">{formatDuration(dur * 1000)}</span>}
    </div>
  );
}

export function Volume({ className }: { className?: string }) {
  const volume = usePlayerSel((s) => (s.muted ? 0 : s.volume));
  return <input type="range" aria-label="Volume" min={0} max={1} step={0.01} value={volume} onChange={(e) => player.setVolume(Number(e.target.value))} className={`px-seek w-24 ${className ?? ''}`} style={{ ['--pct' as string]: `${volume * 100}%` }} />;
}

export function LikeToggle({ t, size = 18 }: { t: Track; size?: number }) {
  const { likes } = useCollections();
  const liked = likes.has(t.trackKey);
  return (
    <button type="button" aria-label={liked ? `Unlike ${t.title}` : `Like ${t.title}`} aria-pressed={liked} onClick={(e) => (e.stopPropagation(), void collections().toggleLike(t.trackKey))} className={`px-ibtn ${liked ? 'is-gold' : ''}`}>
      {liked ? <I.heartOn size={size} /> : <I.heart size={size} />}
    </button>
  );
}

/* ---------------- song rows + menus ---------------- */

/** One shared "Add to playlist" dialog host. */
let openAdd: ((t: Track, opener?: HTMLElement | null) => void) | null = null;
export function AddHost() {
  const [at, setAt] = useState<{ t: Track; opener: HTMLElement | null } | null>(null);
  useEffect(() => {
    openAdd = (t, opener) => setAt({ t, opener: opener ?? null });
    return () => void (openAdd = null);
  }, []);
  // M14 leftovers: closing gives focus back to the opener (the song's ⋯ key; its menu item is gone by then)
  return at ? <AddToPlaylistDialog track={at.t} opener={at.opener} onClose={() => setAt(null)} /> : null;
}
/** Open the shared "Add to playlist" dialog for a song (m4r3 boards' "Open:" row). */
export const openAddToPlaylist = (t: Track, opener?: HTMLElement | null) => openAdd?.(t, opener);

/**
 * The ⋯ menu. It renders into the prototype root (a portal), positioned from the button, so a row's clipping
 * (virtual lists, content-visibility tiles) never cuts it off. Coordinates are divided by the root's scale, so it
 * also lands right inside the picker's scaled device frame.
 */
type MenuAt = { root: HTMLElement; x: number; y: number; up: boolean; room: number };
/** Room for the whole menu (a short one simply leaves some free). */
const MENU_H = 430;
/** Where the menu of this key goes: under it, or over it when there is more room there (it scrolls inside if neither
 *  side holds it all). In the root's own px. */
function menuAt(b: HTMLElement | null): MenuAt | null {
  const root = b?.closest<HTMLElement>('.px-root');
  if (!b || !root) return null;
  const rr = root.getBoundingClientRect();
  const br = b.getBoundingClientRect();
  const k = rr.width / root.offsetWidth || 1;
  const y = (br.bottom - rr.top) / k;
  const below = root.offsetHeight - y;
  const above = (br.top - rr.top) / k;
  const up = below < MENU_H && above > below;
  // (not past the left edge either: a key at the left of the screen, as in the player bar)
  const x = Math.min((rr.right - br.right) / k, Math.max(8, root.offsetWidth - 268));
  return { root, x, y: up ? (rr.bottom - br.top) / k : y, up, room: Math.max(120, (up ? above : below) - 12) };
}
/** Is the key still to be seen inside what was scrolled? */
function inView(b: HTMLElement, box: Element | null) {
  const r = b.getBoundingClientRect();
  const v = box?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight);
  const y = r.top + r.height / 2;
  return y >= v.top && y <= v.bottom;
}

/** A song's menu for any key: `btn` is the key it hangs from. `current`: the song that plays (no "Play now"). */
export function useSongMenu({ t, onArtist, current, btn }: { t: Track | null; onArtist?: (name: string) => void; current?: boolean; btn: React.RefObject<HTMLButtonElement | null> }) {
  const [open, setOpen] = useState<null | MenuAt>(null);
  const { likes, playlists } = useCollections();
  const hasArtist = useHasArtist();
  const artistOpen = useContext(ArtistOpen);
  const menu = useRef<HTMLDivElement>(null);
  const menuRef = useBoth(menu, pop);
  useBack(!!open, () => setOpen(null));
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      const n = e.target as Node;
      if (!menu.current?.contains(n) && !btn.current?.contains(n)) setOpen(null);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), setOpen(null), btn.current?.focus());
    // The list moves under the open menu (the last of a wheel's or a finger's swing, often just after the press): the
    // menu goes along with its key, and closes once the key is out of sight. Anything else that scrolls is not its business.
    const scroll = (e: Event) => {
      const b = btn.current;
      const box = e.target as Node;
      if (!b || !box.contains(b)) return;
      setOpen(inView(b, box instanceof Element ? box : null) ? menuAt(b) : null);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', esc, true);
    window.addEventListener('scroll', scroll, true);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', esc, true);
      window.removeEventListener('scroll', scroll, true);
    };
  }, [!!open]); // eslint-disable-line react-hooks/exhaustive-deps
  // preventScroll: on a short phone the first row could sit outside the shell, and focusing it scrolled the shell
  // (M14 phone survey, 320 x 568).
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [!!open]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = () => setOpen(open ? null : menuAt(btn.current));
  const item = (label: string, fn: () => void) => (
    <button type="button" role="menuitem" onClick={(e) => (e.stopPropagation(), setOpen(null), fn())} className="px-menu-item">
      {label}
    </button>
  );
  // M13 WP-H: in a session with the session library a song can be shared, and a session song has its own lines.
  const ses = open && t ? sessionLib.ui()?.menu(t) : undefined;
  const sesLines = ses?.lines.map((l) => <Fragment key={l.label}>{item(l.label, () => btn.current && l.run(btn.current))}</Fragment>);
  const node = open && t && createPortal(
        <div ref={menuRef} role="menu" aria-label={`Actions for ${t.title}`} className={`px-menu ${open.up ? 'is-up' : ''}`} style={{ ...(open.up ? { right: open.x, top: 'auto', bottom: open.y + 4 } : { right: open.x, top: open.y + 4 }), maxWidth: `calc(100cqw - ${Math.round(open.x) + 8}px)`, maxHeight: open.room, overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
          {ses?.only ? sesLines : <>
          {!current && item('Play now', () => void player.playNow(trackId(t)))}
          {item('Play next', () => queueSong(t, true))}
          {item('Add to queue', () => queueSong(t, false))}
          {item('Add to playlist…', () => openAdd?.(t, btn.current))}
          {(() => {
            const at = playlistsView.get().open;
            const p = at?.kind === 'saved' ? playlists.find((x) => x.id === at.id && x.items.includes(t.trackKey)) : null;
            return p && item(`Remove from “${p.name}”`, () =>
              void collections()
                .removeKey(p.id, t.trackKey)
                .then((was) => was && toast(`Removed “${t.title}” from “${p.name}”`, { label: 'Undo', run: () => void collections().putBack(p.id, t.trackKey, was) })),
            );
          })()}
          {item(likes.has(t.trackKey) ? 'Unlike' : 'Like', () => void collections().toggleLike(t.trackKey))}
          {/* M5: songs that sound like this one, and an endless radio from it. */}
          {item('More like this', () => {
            window.dispatchEvent(new CustomEvent('jukebox:now-playing', { detail: { open: false } })); // (its page lies under Now Playing)
            soundView.openSimilar(t);
          })}
          {item('Start radio', () =>
            void understanding
              .startRadio(t.trackKey)
              .then((r) => !r.asked && toast(r.songs ? `${r.label}: ${r.songs} songs, more as it plays` : `${r.label}: songs join as they are measured`))
              .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e))),
          )}
          {item('Download with effects…', () => openDownload(t, open.root))}
          {item('About this song', () => openAbout(t, btn.current))}
          {sesLines}
          </>}
          {onArtist && [t.artist, ...t.featuring].filter((a) => a.toLowerCase() !== artistOpen && hasArtist(a)).map((a) => <Fragment key={a}>{item(`Go to ${a}`, () => onArtist(a))}</Fragment>)}
        </div>,
          open.root,
        );
  return { open: !!open, toggle, node };
}

export function SongMenu({ t, onArtist, current, className = '' }: { t: Track; onArtist?: (name: string) => void; current?: boolean; className?: string }) {
  const btn = useRef<HTMLButtonElement>(null);
  const m = useSongMenu({ t, onArtist, current, btn });
  return (
    <div className={`relative ${className}`} onClick={(e) => e.stopPropagation()}>
      <button ref={btn} type="button" aria-label={`More for ${t.title}`} title={current ? 'More for this song' : undefined} aria-haspopup="menu" aria-expanded={m.open} onClick={m.toggle} className="px-ibtn">
        <I.more size={20} />
      </button>
      {m.node}
    </div>
  );
}

/** The dense row (the "Today" pick): number, cover, title/artist, like, more, time. 56 px. */
/** `extra` (M9 m9r4-c boards): a small piece between the title and the like button (the song's shape glyph). */
/** `lead` / `tail` (M13 WP-H, the session's songs): words in the artist line before / after the artist ("Maya ·"). */
/** Two rings (the session's mark) with a plus, or a tick once the song is in the remote mix. */
const RingsIcon = ({ size, on }: { size: number; on: boolean }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" aria-hidden>
    <circle cx="8" cy="10" r="5" />
    <circle cx="14" cy="10" r="5" />
    {on ? <path d="M14.5 19l2 2 4-4.5" /> : <path d="M18 16v6M15 19h6" />}
  </svg>
);
/** While listening together: put this device's song into the remote mix (2026-12-20: "extra buttons everywhere to add to
 *  remote mix, add to remote queue, etc on my local songs and places"). Nothing without a session. */
export function RemoteAdd({ t, size = 18, className = '' }: { t: Track; size?: number; className?: string }) {
  const on = useRemoteKeys();
  const noOwn = useNoOwnSongs();
  if (!on || t.folderId === SESSION_FOLDER) return null;
  const there = on.inMix(t);
  return (
    <button type="button" aria-label={there ? `${t.title} is in the remote mix` : `Add ${t.title} to the remote mix`} title={there ? 'In the remote mix' : 'Add to remote mix'} aria-pressed={there} onClick={(e) => (e.stopPropagation(), on.add([t], there ? null : 'end', e.currentTarget))} className={`px-ibtn ${there ? 'is-gold' : ''} ${noOwn && !there ? 'is-dim' : ''} ${className}`}>
      <RingsIcon size={size} on={there} />
    </button>
  );
}
/** A row's own keys (wide rows; a narrow one has them in its menu). On Remote they are the remote queue's; on Local the
 *  rings put the song there. */
function RowKeys({ t, playing }: { t: Track; playing: boolean }) {
  const on = useRemoteKeys();
  const d = useDecks();
  const noOwn = useNoOwnSongs();
  if (t.folderId === SESSION_FOLDER) return null;
  const far = d.connected && d.side === 'remote';
  const no = useRefusal(true);
  const there = !!on?.inMix(t);
  const out = noOwn && !there;
  return (
    <>
      {(!playing || (on && !far)) && (
        <QuickKeys title={t.title} dim={far ? { now: out || !!no('now'), next: out || !!no('next'), end: out || !!no('add') } : undefined} now={() => void player.playNow(trackId(t))} next={() => queueSong(t, true)} end={() => queueSong(t, false)}>
          {on && !far && <QuickKey icon={<RingsIcon size={18} on={there} />} word={there ? 'In remote mix' : 'Add to remote'} title={t.title} on={there} dim={out} onClick={(el) => on.add([t], there ? null : 'end', el)} />}
        </QuickKeys>
      )}
      {!far && <RemoteAdd t={t} className="ss-narrow" />}
    </>
  );
}

/** The bars in the playing song's row (their own component: only this row looks at play and pause). */
const RowBars = () => <EqBars playing={usePlaying()} label="Playing" />;

export function SongRow({ t, index, onPlay, onArtist, showIndex = true, extra, lead, tail, current, grip }: { /** The row can be dragged (listDrag.ts). */ grip?: boolean; /** It plays, though not from this row's own entry (the remote mix while the host plays its own playlist). */ current?: boolean; t: Track; index: number; onPlay: () => void; onArtist?: (name: string) => void; showIndex?: boolean; extra?: ReactNode; lead?: ReactNode; tail?: ReactNode }) {
  const isCur = useCurrentId() === trackId(t) || !!current;
  if (isMissing(t)) return <MissingRow t={t} index={index} />;
  return (
    // Enter plays the row; Space is left to the player's play / pause (2026-12-18: a clicked row kept focus and Space replayed it).
    <div role="button" tabIndex={0} onClick={onPlay} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), onPlay())} className={`px-row ${index % 2 ? 'is-odd' : ''} ${isCur ? 'is-current' : ''}`}>
      {showIndex && <span className={`px-row-n${grip ? ' has-grip' : ''}`}>{grip && <Grip title={t.title} />}<span className="px-row-i">{isCur ? <RowBars /> : index + 1}</span></span>}
      <Cover coverId={t.coverId} size={40} label={t.title} />
      <div className="min-w-0 flex-1">
        <p className="px-row-t">{t.title}</p>
        <p className="px-row-a">
          {lead}
          {t.artist}
          {t.featuring.length > 0 && <span className="opacity-75"> · feat. {t.featuring.join(', ')}</span>}
          {tail}
        </p>
      </div>
      {extra ?? <RowKeys t={t} playing={isCur} />}
      <span className="px-row-hide"><LikeToggle t={t} /></span>
      <SongMenu t={t} onArtist={onArtist} />
      <span className="px-row-d">{formatDuration(t.durationMs)}</span>
    </div>
  );
}

type ListItem = { t: Track; i: number } | { h: GroupHead };
/** A group's name above its songs, as tall as a row. */
const GroupRow = ({ h }: { h: GroupHead }) => (
  <div className="px-group">
    <h3>{h.name}</h3>
    {h.note && <span className="px-group-note">{h.note}</span>}
    <span className="px-group-n">{h.n} {h.n === 1 ? 'song' : 'songs'}</span>
  </div>
);

/** `heads`: the groups the songs are in (listOrder.ts `groupSongs`); `tracks` already stand in that order. */
export function SongList({ tracks, source, onArtist, className, empty = 'No songs.', label, origin, head, before, drag, heads }: { heads?: readonly GroupHead[]; drag?: ListDrag; before?: () => void; tracks: readonly Track[]; source: SourceKind; onArtist?: (name: string) => void; className?: string; empty?: string; label?: string; origin?: ListOrigin; /** M14: content that scrolls away with the rows (VirtualList `head`). */ head?: ReactNode }) {
  // While a scan adds songs, a list scrolled down keeps its top row in place (VirtualList `anchor`).
  const scanning = useScanning();
  const items = useMemo<readonly ListItem[]>(() => (heads?.length ? heads.flatMap((h) => [{ h }, ...tracks.slice(h.at, h.at + h.n).map((t, j) => ({ t, i: h.at + j }))]) : tracks.map((t, i) => ({ t, i }))), [tracks, heads]);
  if (tracks.length === 0) return <>{head}<p className="p-6 text-sm text-lilac">{empty}</p></>;
  return <VirtualList items={items} rowHeight={56} className={className ?? 'h-full'} itemKey={(x) => ('h' in x ? `group:${x.h.key}` : trackId(x.t))} anchor={scanning} head={head} drag={drag} render={(x) => 'h' in x ? <GroupRow h={x.h} /> : <SongRow grip={!!drag} t={x.t} index={x.i} onPlay={() => (before?.(), play(tracks, x.i, source, { label, origin }))} onArtist={onArtist} />} />;
}

/** "Play" + "Shuffle" pills for a list header ("Play these N" while the music plays a different List: H3). */
/** `run` (M13 WP-H): the session's songs start in the session's queue instead of this device's. */
export function PlayAll({ tracks, source, className, label, origin, these, run, before }: { tracks: readonly Track[]; source: SourceKind; className?: string; label?: string; origin?: ListOrigin; these?: boolean; run?: (shuffle: boolean) => void; /** Just before it plays (a recent temporary playlist becomes the current one). */ before?: () => void }) {
  const n = playables(tracks).length;
  const o = { label, origin };
  return (
    <div className={`flex gap-2 ${className ?? ''}`}>
      <button type="button" disabled={!n} onClick={() => (run ? run(false) : (before?.(), playInOrder(tracks, source, o)))} className="px-pill is-gold">
        <I.play size={14} /> {these ? `Play these ${n}` : 'Play'}
      </button>
      <button type="button" disabled={!n} onClick={() => (run ? run(true) : (before?.(), shufflePlay(tracks, source, o)))} className="px-pill">
        <I.shuffle size={14} /> {these ? `Shuffle these ${n}` : 'Shuffle'}
      </button>
      {!run && !these && <AddAllRemote tracks={tracks} />}
    </div>
  );
}

/** While listening together: a whole list into the remote mix. Nothing without a session. */
export function AddAllRemote({ tracks, className = 'px-pill shrink-0', short }: { tracks: readonly Track[]; className?: string; short?: boolean }) {
  const rem = useRemoteKeys();
  const noOwn = useNoOwnSongs();
  if (!rem) return null;
  const here = playables(tracks);
  const dim = noOwn && here.some((t) => !rem.inMix(t));
  return (
    <button type="button" disabled={!here.length} onClick={(e) => (e.stopPropagation(), rem.add([...here], 'end', e.currentTarget))} className={`${className}${dim ? ' is-dim' : ''}`} title="Everyone in the session can then play these">
      <RingsIcon size={16} on={false} /> {short ? 'To remote' : 'Add all to remote'}
    </button>
  );
}

/**
 * Every artist of a song as its own link: "Verity, Glass Harbor, ZOA". 2026-12-12: "on stage clicking multi
 * artists selects first artist". Each name opens its own artist page.
 */
export function ArtistLinks({ t, onArtist, className = '' }: { t: Track; onArtist?: (name: string) => void; className?: string }) {
  const names = [t.artist, ...t.featuring];
  const hasArtist = useHasArtist();
  return (
    <span className={className}>
      {names.map((a, i) => (
        <Fragment key={a}>
          {i > 0 && ', '}
          {onArtist && hasArtist(a) ? (
            <button type="button" onClick={() => onArtist(a)} className="px-alink" aria-label={`Go to ${a}`}>
              {a}
            </button>
          ) : (
            a
          )}
        </Fragment>
      ))}
    </span>
  );
}

/* ---------------- queue ---------------- */

/**
 * The queue card (council spec H6, with the D1-D5 decisions): where the music comes from, the mode line, the Repeat one
 * line, "Play next", "Next from {List}", "added to the queue", what happens at the end (the list ends, or round N with its songs), and
 * the removed footer. The card shows exactly what will play, in that order.
 */
const PREVIEW_CAP = 20;

/** The handle a queue row is dragged by (dragRows.ts); Up and Down move the row from the keyboard. `no`: not allowed. */
export const Grip = ({ title, no }: { title: string; no?: string }) => (
  <button type="button" className={`dr-grip${no ? ' is-dim' : ''}`} aria-label={no ? `Move ${title}: ${no}` : `Move ${title}: drag it, or use Up and Down`} title={no}>
    <I.grip size={18} />
  </button>
);

/** `from` (M5): replaces the "Playing from ‹label›" line (the Queue card's button that opens the playlist). */
export function QueuePanel({ onArtist, compact, from, bare, find = '' }: { /** Only the songs that match (they cannot be dragged). */ find?: string; onArtist?: (name: string) => void; compact?: boolean; from?: ReactNode; /** Only the rows: inside the Queue card's Remote side. */ bare?: boolean }) {
  const q = useOwnQueue();
  const t = useTrack();
  const { byId } = useData();
  const v = useMemo(() => queueView(q), [q]);
  const playing = usePlaying();
  // (the queue knows its song before the player has loaded it: the card does not come late and push the rows down)
  const cur = (v.current && byId.get(v.current)) || t;
  const name = queueNameText(useQueueName());
  const title = (id: string | null) => (id && byId.get(id)?.title) || 'This song';
  const repeatWord = v.end.kind === 'one' || q.repeat === 'one' ? 'Repeat one' : q.repeat === 'all' ? 'Repeat all' : 'Repeat off';
  const song = (id: string): QSong[] => {
    const s = byId.get(id);
    return s ? [{ id, only: v.ended && id === v.current, title: s.title, artist: s.artist, coverId: s.coverId, lead: <GuestTag id={id} />, end: <RemoteAdd t={s} size={17} className="px-q-act" /> }] : [];
  };
  const undo = (before: typeof q, words: string) => toast(words, { label: 'Undo', run: () => player.undoEdit(before) });
  const songs = (n: number) => (n === 1 ? '1 song' : `${n} songs`);
  if (!v.current && !v.upNextCount) return bare ? null : <p className="px-4 py-3 text-sm text-lilac">Play a song and its list shows here.</p>;
  const end = v.end;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {t && !compact && (
        <div className="px-q-now">
          <Cover coverId={t.coverId} size={56} label={t.title} className="ring-1 ring-gold-500/50" />
          <div className="min-w-0 flex-1">
            <p className="px-cap px-now">Now playing</p>
            <p className="truncate text-[15px] text-paper">{t.title}</p>
            <ArtistLinks t={t} onArtist={onArtist} className="block truncate text-left text-xs text-lilac" />
          </div>
          <LikeToggle t={t} />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {!bare && !find.trim() && (
          <div ref={folds} className="px-qhead">
            {from ?? (
              <p className="px-qfrom">
                Playing from <b>{name}</b>
              </p>
            )}
            <p className="px-qmeta">
              {q.shuffle ? 'Shuffled' : 'In order'} · {v.upNextCount} left of {q.items.length} · {repeatWord}
            </p>
            {q.repeat === 'one' && v.current && (
              <p ref={folds} className="px-qone">
                Repeat one is on: <b>{title(v.current)}</b> loops
              </p>
            )}
            <DropRow />
            <QueueRows />
          </div>
        )}
        {v.ended && <p ref={folds} className="px-qend is-stop">End of the queue · Press play to start again</p>}
        <QueueList
          prev={(v.ended && v.current ? [...v.prev, v.current] : v.prev).flatMap(song)} // (it has played: tapping it plays it again)
          next={v.next.flatMap(song)}
          rest={v.rest.flatMap(song)}
          restName="After that"
          find={find}
          hands={{
            now: (s) => void player.playNowHere(s.id),
            next: (list) => (list.length === 1 && v.next.includes(list[0].id) ? player.promote(list[0].id) : void player.addUpNext(list.map((s) => s.id), true)),
            remove: (list) => (player.removeSongs(list.map((s) => s.id)), player.ownQueue() !== q && undo(q, list.length === 1 ? `Removed “${list[0].title}”` : `Removed ${songs(list.length)}`)),
            move: (ids, spot) => player.moveSongs(ids, spot),
            clearNext: () => undo(player.clearUpNext(), `Cleared ${songs(v.next.length)}`),
          }}
          nowWords={cur ? { title: cur.title, artist: [cur.artist, ...cur.featuring].join(' ') } : null}
          now={!v.ended && compact && cur && <NowCard title={cur.title} artist={[cur.artist, ...cur.featuring].join(', ')} coverId={cur.coverId} playing={playing} />}
          end={
            !v.ended &&
            v.current && (
              <>
                <p className="px-qend">
                  {end.kind === 'stops' ? 'Then the music stops' : end.kind === 'one' ? `Then ${title(v.current)} again` : end.kind === 'loop1' ? `Then ${title(v.current)} again (only 1 song)` : `Then the whole queue again${end.shuffled ? ', shuffled' : ' from the top'} (round ${end.round})`}
                </p>
                {end.kind === 'round' && <NextRound songs={end.ids.slice(0, PREVIEW_CAP).flatMap((id) => byId.get(id) ?? []).map((t) => ({ id: trackId(t), title: t.title, artist: t.artist, coverId: t.coverId }))} more={end.ids.length - PREVIEW_CAP} />}
              </>
            )
          }
        />
      </div>
    </div>
  );
}

/* ---------------- preferences ---------------- */

function Toggle({ label, hint, value, onChange }: { label: string; hint: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="px-pref">
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-paper">{label}</span>
        <span className="block text-xs leading-snug text-lilac">{hint}</span>
      </span>
      <input type="checkbox" role="switch" checked={value} onChange={(e) => onChange(e.target.checked)} className="px-switch" />
    </label>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="px-pref">
      <span className="flex-1 text-sm text-paper">{label}</span>
      <div className="px-seg" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button key={o.id} type="button" role="radio" aria-checked={value === o.id} onClick={() => onChange(o.id)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

const STAGE_INFO: Record<StagePref, { name: string; idea: string }> = {
  turntable: { name: 'Celestial turntable', idea: 'A gold record; the cover is its label' },
  orrery: { name: 'Orrery', idea: 'Gold rings, one per band of the music' },
  constellation: { name: 'Constellation', idea: 'Each song draws its own star figure' },
  off: { name: 'Off', idea: 'Just the cover; no 3D (saves battery)' },
};

/** Say what linking did when it was not a plain add (same folder again, a folder already inside one, a parent folder). */
function linkToast(r: LinkResult) {
  if (r.kind === 'same') toast(`“${r.name}” is already in your library: rescanning it instead`);
  else if (r.kind === 'inside') toast(`Those songs are already in your library (inside “${r.name}”)`);
  else if (r.kind === 'replaced') toast(`Linked; it holds ${r.names.map((n) => `“${n}”`).join(', ')}, so that folder now comes through this one`);
}

export function FolderButtons({ className }: { className?: string }) {
  const lib = useLibrary();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className={`flex flex-wrap gap-2 ${className ?? ''}`}>
      {canLinkFolders() && (
        <button type="button" onClick={() => void pickFolder({ access: 'read', id: 'music' }).then(async (h) => h && linkToast(await library.linkFolder(h)))} className="px-pill is-gold">
          Link music folder
        </button>
      )}
      <button type="button" onClick={() => input.current?.click()} className="px-pill">
        Open a folder for this visit
      </button>
      {lib.folders.map((f) =>
        f.access === 'prompt' ? (
          <button key={f.id} type="button" onClick={() => void library.reconnect(f.id)} className="px-pill is-crystal">
            Reconnect “{f.name}”
          </button>
        ) : null,
      )}
      <input
        ref={input}
        type="file"
        multiple
        hidden
        {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          void library.openFiles(files);
        }}
      />
    </div>
  );
}

const RelaySection = lazy(() => import('@/together/relay/RelaySection'));

export function PrefsPanel() {
  const [removing, setRemoving] = useState<string | null>(null);
  const p = usePrefs();
  const relay = useRelayOn();
  const lib = useLibrary();
  const set = (patch: Partial<Prefs>) => prefs.set(patch);
  return (
    <div className="px-prefs">
      <section>
        <h3 className="px-cap">Now playing stage</h3>
        <div className="px-stage-grid" role="radiogroup" aria-label="Now playing stage">
          {(['turntable', 'orrery', 'constellation', 'off'] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={p.stage === s} onClick={() => set({ stage: s })} className={`px-stage-opt is-${s}`}>
              <span className="px-stage-glyph" aria-hidden />
              <span className="block text-sm text-paper">{STAGE_INFO[s].name}</span>
              <span className="block text-[11px] leading-snug text-lilac">{STAGE_INFO[s].idea}</span>
            </button>
          ))}
        </div>
        <Segmented label="Motion" value={p.motion} onChange={(v) => set({ motion: v })} options={[{ id: 'system', label: 'System' }, { id: 'full', label: 'Full' }, { id: 'reduced', label: 'Reduced' }]} />
        <Segmented label="3D quality" value={p.quality} onChange={(v) => set({ quality: v })} options={[{ id: 'auto', label: 'Auto' }, { id: 'low', label: 'Low' }, { id: 'medium', label: 'Mid' }, { id: 'high', label: 'High' }]} />
        <SettingsParts at="stage" />
      </section>
      <section>
        <h3 className="px-cap">Song sections</h3>
        {/* m9r1-a: "have a toggle for sections, if turned off it shows current way" */}
        <Toggle label="Show sections on the seek bar" hint="Colours the progress line by intro, verse, chorus and drop, worked out on this device. Tap a colour to jump there. Off: the plain progress line." value={p.seekSections} onChange={(v) => set({ seekSections: v })} />
        <SettingsParts at="sections" />
      </section>
      <section>
        <h3 className="px-cap">Lyrics</h3>
        {/* M4: what each one sends or downloads is said before it is used (Q3 standing rule). */}
        <Toggle label="Look up lyrics online (LRCLIB)" hint="Sends the song’s title, artist, album and length to lrclib.net, only for songs without timed lyrics in your files, once per song (answers are kept on this device). Off: only lyrics inside your files." value={p.lyricsOnline} onChange={(v) => set({ lyricsOnline: v })} />
        <LyricsModelSwitch />
        <SettingsParts at="lyrics" />
      </section>
      <section>
        <h3 className="px-cap">Recommendations</h3>
        {/* M5: the three switches, real: sizes before any download, progress, delete when turned off. */}
        <SoundSettings />
        <SettingsParts at="sound" />
      </section>
      <section>
        <h3 className="px-cap">Ask the jukebox</h3>
        {/* M8: the switch made real: size first, the model offered (never downloaded unasked), delete when off. */}
        <ChatSettings />
        <SettingsParts at="chat" />
      </section>
      <section>
        <h3 className="px-cap">Your year</h3>
        <p className="mb-2 text-xs leading-snug text-lilac">Your listening on this device as a set of cards: minutes, top songs, your day, your streaks. It is counted here and sent nowhere.</p>
        <button type="button" className="px-pill" onClick={(e) => void openRecap(e.currentTarget)}>Show my year</button>
        <SettingsParts at="year" />
      </section>
      <SettingsParts at="own" />
      <section>
        <h3 className="px-cap">Relay server</h3>
        {/* 2026-12-22: a relay (TURN) server of one's own for Listen together; the same switch and form as
            in the session popup. */}
        <Toggle label={RELAY_LABEL} hint={relayWords(relay)} value={relay} onChange={setRelayOn} />
        <Fold open={relay}>
          <Suspense fallback={<p className="text-xs text-lilac">Loading…</p>}>
            <RelaySection />
          </Suspense>
        </Fold>
        <RelayStale className="text-xs leading-snug text-lilac" keyClass="underline" />
        <SettingsParts at="relay" />
      </section>
      <section>
        <h3 className="px-cap">Music folders</h3>
        <ul className="mb-2 grid gap-1">
          {lib.folders.map((f) => (
            <li ref={folds} key={f.id} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-sm">
              {/* M14 (2026-12-19): on a phone the row (name, count, Rescan or "Scanning n/m", Remove or Stop) was wider than the screen; the keys wrap under the name. */}
              <span className="min-w-0 flex-1 basis-32 truncate text-paper">{f.name}</span>
              {/* M14: during a scan the saved count is the old one (0 for a new folder); the row counts the songs joined so far. */}
              <span className="shrink-0 text-xs text-lilac">{lib.scan?.folderId === f.id ? <FolderSoFar n={lib.tracks.reduce((k, t) => k + (t.folderId === f.id ? 1 : 0), 0)} /> : `${f.trackCount} songs`} · {f.access === 'granted' ? 'linked' : f.access === 'prompt' ? 'needs a tap' : f.access === 'session' ? 'this visit' : 'closed'}</span>
              {/* Re-read the folder: new songs, removed ones, and better artist/title parsing after an app update.
                  Likes, playlists and stats stay (a known file keeps its identity). */}
              {removing === f.id ? (
                <span className="flex shrink-0 items-center gap-1">
                  <button type="button" autoFocus onClick={() => (setRemoving(null), void library.removeFolder(f.id).then(() => toast(f.id === KEPT_ID ? `Deleted the songs kept from sessions. Your playlists still list them` : `Removed “${f.name}”. Your likes and playlists are kept`)))} className="px-pill shrink-0 !px-3 !py-1 text-xs">
                    {f.id === KEPT_ID ? 'Delete' : 'Remove'} {f.trackCount} songs
                  </button>
                  <button type="button" onClick={() => setRemoving(null)} className="px-pill shrink-0 !px-3 !py-1 text-xs">
                    Keep
                  </button>
                </span>
              ) : (
                <>
                  {(f.access === 'granted' || f.access === 'prompt' || f.access === 'session') && (
                    <button
                      type="button"
                      disabled={!!lib.scan}
                      onClick={() => void (async () => ((f.access !== 'prompt' || (await library.reconnect(f.id))) ? library.rescan(f.id) : undefined))()}
                      className="px-pill shrink-0 !px-3 !py-1 text-xs"
                    >
                      {lib.scan?.folderId === f.id ? <ScanCount /> : 'Rescan'}
                    </button>
                  )}
                  {/* 2026-12-12: "you cant remove a folder once added". Two taps: Remove, then confirm. While this folder
                      is scanned, Stop takes Remove's place (songs saved so far stay). */}
                  {lib.scan?.folderId === f.id ? (
                    <button type="button" onClick={library.cancelScan} aria-label={`Stop scanning ${f.name}`} className="px-pill shrink-0 !px-3 !py-1 text-xs">
                      Stop
                    </button>
                  ) : (
                    <button type="button" onClick={() => setRemoving(f.id)} aria-label={`Remove ${f.name} from the library`} className="px-pill shrink-0 !px-3 !py-1 text-xs">
                      Remove
                    </button>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
        <FolderButtons />
        <SettingsParts at="folders" />
      </section>
      <InstallKey />
      <p className="px-4 pb-4 text-[11px] text-lilac/70">Everything here stays in this browser. Nothing is uploaded.</p>
      <DebugLogRow />
      <section>
        <h3 className="px-cap">About this app</h3>
        <p className="text-sm text-lilac">
          Free and open source, under the GNU AGPL v3.{' '}
          <a className="text-paper underline" href="https://github.com/TheClearSky/clearsky-music-jukebox" target="_blank" rel="noreferrer">
            Source code
          </a>
          {import.meta.env.PROD && (
            <>
              {' · '}
              <a className="text-paper underline" href={`${import.meta.env.BASE_URL}THIRD_PARTY_LICENSES.txt`} target="_blank" rel="noreferrer">
                Licenses of what it is built with
              </a>
            </>
          )}
        </p>
      </section>
    </div>
  );
}

/* ---------------- stage ---------------- */

/** The chosen 3D stage, or the big framed cover when the stage is off. */
export function Stage({ paused, className, variant }: { paused?: boolean; className?: string; variant?: StageVariant }) {
  const { stage, quality } = usePrefs();
  const covered = useStageCovered();
  const t = useTrack();
  const load = useCallback(() => LOADERS[stage === 'off' ? 'turntable' : stage](), [stage]);
  if (stage === 'off')
    return (
      <div className={`flex items-center justify-center bg-[radial-gradient(ellipse_at_50%_35%,#1a1450,#00001c_60%,#000)] ${className ?? ''}`}>
        {t && (
          <div className="ve-frame w-[min(60%,340px)]">
            <div>
              <Cover coverId={t.coverId} size={340} label={t.title} fill />
            </div>
          </div>
        )}
      </div>
    );
  return (
    <div className={`bg-[radial-gradient(ellipse_at_50%_35%,#1a1450,#00001c_60%,#000)] ${className ?? ''}`}>
      <StageHost key={`${stage}-${quality}-${variant ?? ''}`} load={load} paused={paused || covered} variant={variant} />
    </div>
  );
}

/* ---------------- empty library ---------------- */

/**
 * The title card's kicker while a folder is scanned (2026-12-18: "when i link a folder newly, there's no indication that
 * anything is getting scanned"): "Library · Looking for songs · 340 found" while the folder is listed, then
 * "Library · Scanning 120 of 864". Phone cards (under 768 px, shells.css) have room for about 24 letters of it, so they
 * show the short form ("340 songs found", "Scanning 120 of 864") and the kicker stays one line down to 320 px.
 */
export function ScanKicker() {
  const p = useScanProgress()?.progress;
  if (!p) return <>Library</>;
  if (p.phase === 'listing')
    return (
      <>
        <span className="ax-scan-long">Library · Looking for songs{p.found > 0 && ` · ${p.found} found`}</span>
        <span className="ax-scan-short">{p.found > 0 ? `${p.found} songs found` : 'Looking for songs'}</span>
      </>
    );
  return (
    <>
      <span className="ax-scan-long">Library · </span>Scanning {Math.min(p.done, p.found)} of {p.found}
    </>
  );
}

/** A thin line on the title card's bottom rule: how much of the folder is read. No motion; never moves anything. */
export function ScanLine() {
  const p = useScanProgress()?.progress;
  const pct = !p || p.phase === 'listing' || !p.found ? 0 : Math.min(100, (100 * p.done) / p.found);
  return <span className="ax-scanline" aria-hidden style={{ width: `${pct}%` }} />;
}

/** Settings' folder row while that folder is scanned: the songs joined so far, or "Scanning…" before the first ones. */
function FolderSoFar({ n }: { n: number }) {
  return <>{n ? `${n} songs so far` : 'Scanning…'}</>;
}

/** Settings' Rescan button while its folder is scanned: "Scanning 120/864" (live, re-renders alone). */
function ScanCount() {
  const p = useScanProgress()?.progress;
  return <>{`Scanning ${p?.done ?? 0}/${p?.found || '…'}`}</>;
}

/** The empty library while its first folder is scanned: says so (folder name, count) instead of "No music yet". */
export function ScanningLibrary({ name }: { name: string }) {
  const p = useScanProgress()?.progress ?? { phase: 'listing', found: 0, done: 0 };
  return (
    <div className="flex h-full items-center justify-center p-8 text-center">
      <div className="max-w-md">
        <p role="status" className="font-[Cormorant_Garamond,serif] text-2xl font-semibold text-gold-100">
          Reading “{name}”
        </p>
        <p className="mt-3 text-sm text-lilac">
          {p.phase === 'listing' ? (p.found ? `Looking for songs · ${p.found} found so far` : 'Looking for songs…') : `${Math.min(p.done, p.found)} of ${p.found} songs read`}
        </p>
        <p className="mt-1 text-sm text-lilac">Songs show here as they are read.</p>
      </div>
    </div>
  );
}

export function EmptyLibrary() {
  return (
    <div className="flex h-full items-center justify-center p-8 text-center">
      <div className="max-w-md">
        <RemoteEmptyLink />
        <p className="font-[Cormorant_Garamond,serif] text-2xl font-semibold text-gold-100">No music yet</p>
        <p className="mt-3 text-sm text-lilac">Link the folder where your songs live. Nothing is uploaded: the app reads the files on this device.</p>
        <FolderButtons className="mt-5 justify-center" />
      </div>
    </div>
  );
}

/** Motion preference as a data attribute on a prototype root (CSS turns animations off under it). */
export function useMotionAttr(): { 'data-motion': 'reduced' | 'full' } {
  const p = usePrefs();
  return { 'data-motion': reducedMotion(p) ? 'reduced' : 'full' };
}

/* ---------------- long lists inside a scrolling page ---------------- */

/** Every row in the DOM, but off-screen rows skip layout and paint (content-visibility), so a song list can live
 * inside a page that also scrolls shelves above it. */
export function FlowSongs({ tracks, source, onArtist }: { tracks: readonly Track[]; source: SourceKind; onArtist?: (name: string) => void }) {
  if (tracks.length === 0) return <p className="p-6 text-sm text-lilac">No songs.</p>;
  return (
    <div role="list">
      {tracks.map((t, i) => (
        <div key={trackId(t)} role="listitem" className="px-flow-row">
          <SongRow t={t} index={i} onPlay={() => play(tracks, i, source)} onArtist={onArtist} />
        </div>
      ))}
    </div>
  );
}

/* ---------------- now playing (full screen over the app) ---------------- */

/** `addon` (M9 WP4 boards): drawn between the title and the seek bar; absent = the overlay as before.
 * `layer` (M4 lyrics): drawn over the stage, under the top bar; `topExtra`: buttons beside Queue in the top bar.
 * What later features add (singing, reactions, its key) comes through slots/, from below: stage, lyrics or singing,
 * reactions, keys and transport. */
export function NowPlayingOverlay({ onClose, onQueue, onArtist, stageVariant, addon, layer, topExtra }: { onClose: () => void; onQueue?: () => void; onArtist?: (name: string) => void; stageVariant?: StageVariant; addon?: ReactNode; layer?: ReactNode; topExtra?: ReactNode }) {
  const own = useTrack();
  const t = own;
  const pal = useNowPalette();
  useLayoutEffect(() => {
    document.documentElement.dataset.npOpen = '';
    return () => void delete document.documentElement.dataset.npOpen;
  }, []);
  useBack(true, onClose);
  useEffect(() => {
    // (a menu or a dialog over the stage closes first, by itself)
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('[aria-modal="true"]:not(.is-ghost *)') && (npMode.get() === 'singing' ? npMode.set('none') : onClose());
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="px-np" role="dialog" aria-label="Now playing" style={{ ...paletteVars(pal), ['--px-seek-fill' as string]: 'var(--cv-accent)' }}>
      <Stage className="absolute inset-0" variant={stageVariant} />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-72 bg-gradient-to-t from-black via-black/85 to-transparent" />
      {layer}
      <NpLayers />
      <div className="absolute inset-x-0 top-0 z-[2] flex items-center justify-between p-3">
        <button type="button" aria-label="Close now playing" onClick={onClose} className="px-ibtn bg-black/50">
          <I.chevronDown size={22} />
        </button>
        {(onQueue || topExtra) && (
          <span className="px-np-keys flex items-center gap-2">
            {topExtra}
            <SingKeys />
            {onQueue && (
              <button type="button" onClick={onQueue} className="px-pill bg-black/50">
                <I.queue size={16} /> Queue
              </button>
            )}
          </span>
        )}
      </div>
      <div className="px-np-deck absolute inset-x-0 bottom-0 p-5 @3xl:px-10 @3xl:pb-8">
        {t ? (
          <>
            <div className="flex items-end gap-4">
              <div style={{ viewTransitionName: 'px-np-cover' }} className="shrink-0">
                <Cover coverId={t.coverId} size={72} label={t.title} className="ring-1 ring-gold-500/60 shadow-[0_10px_30px_rgb(0_0_0/.6)]" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="px-cap px-now">Now playing</p>
                <p className="truncate font-[Cormorant_Garamond,serif] text-3xl font-semibold leading-tight text-gold-100 @3xl:text-4xl">{t.title}</p>
                {!own ? <p className="block max-w-full truncate text-left text-sm text-paper/85">{t.artist}</p> : <ArtistLinks t={own} onArtist={onArtist} className="block max-w-full truncate text-left text-sm text-paper/85" />}
              </div>
              {own && <><RemoteAdd t={own} size={22} /><LikeToggle t={own} size={22} /><SongMenu t={own} onArtist={onArtist} current /></>}
            </div>
            {addon}
            <Seek className="mt-4" />
            <Transport size={56} className="mt-2 justify-center" />
          </>
        ) : (
          <p className="text-sm text-lilac">Play a song and the stage reacts to it. Drag to look around.</p>
        )}
      </div>
    </div>
  );
}

/* ---------------- artist page ---------------- */

export function ArtistHeader({ a, onBack, skin }: { a: ArtistGroup; onBack: () => void; skin: 'deck' | 'gallery' | 'plain' }) {
  const n = a.tracks.length;
  return (
    <div className={`px-artist-head is-${skin}`}>
      <button type="button" aria-label="Back" onClick={onBack} className="px-ibtn">
        <I.back size={20} />
      </button>
      <div className={skin === 'gallery' ? 've-frame w-24 shrink-0 @3xl:w-32' : 'w-20 shrink-0 @3xl:w-28'}>
        <div>
          <Cover coverId={a.coverId} size={128} label={a.artist} fill className={skin === 'deck' ? 'rounded-md outline outline-1 outline-black' : ''} />
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <p className="px-cap opacity-80">Artist</p>
        <h2 className="px-artist-name">{a.artist}</h2>
        <p className="text-xs opacity-75">
          {n} {n === 1 ? 'song' : 'songs'} · {formatDuration(a.tracks.reduce((s, t) => s + t.durationMs, 0))}
        </p>
        <PlayAll tracks={a.tracks} source="artist" label={a.artist} className="mt-3" />
      </div>
    </div>
  );
}
