import { useSyncExternalStore } from 'react';
import { applyHead, applyPage, emptyCache, type RowCache } from './remoteQueue';
import { isPower, type AnyPower, type EditOp, type Power } from './powers';
import type { QueueHeadMessage, RemoteRow, RulesMessage } from './protocol';

/**
 * M12 WP4, the GUEST's remote temporary playlist "Remote · from <host>" (D1): the host's queue (Now, Added, List) as
 * rows that load page by page, the host-library search (D1b), and this guest's powers (jb.rules). Not savable yet.
 * Small on purpose: the Playlists tab and the Queue card read it without loading the session engine; the engine
 * (session.ts) fills it and registers the actions (`remoteApi`).
 */

export type FindState = { q: string; songs: readonly RemoteRow[]; more: boolean; refused: boolean; busy: boolean };
export type RemoteState = {
  /** A guest session is live (or was, and its rows are still shown). */
  active: boolean;
  host: string;
  label: string;
  counts: QueueHeadMessage['counts'];
  cache: RowCache;
  /** This guest's powers (null until the host says; an older host never does: then playback follows `allowControl`). */
  rules: (Omit<RulesMessage, 'powers' | 'asked' | 'denied'> & { powers: ReadonlySet<Power>; asked: ReadonlySet<Power>; denied: ReadonlySet<Power> }) | null;
  find: FindState | null;
  /** My name, for "added by you" on rows. */
  me: string;
  /** Picker boards: a sample remote list with no session (edits only toast). */
  demo: boolean;
  /** The session's sound is what this device plays (its own music is not playing over it). */
  heard: boolean;
};
const empty: RemoteState = { active: false, host: '', label: '', counts: { now: 0, again: 0, added: 0, list: 0 }, cache: emptyCache(), rules: null, find: null, me: '', demo: false, heard: true };
let state: RemoteState = empty;
const listeners = new Set<() => void>();
function set(patch: Partial<RemoteState>) {
  state = { ...state, ...patch };
  for (const l of [...listeners]) l();
}

export const remote = {
  get: () => state,
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  /* filled by the engine */
  start: (host: string, me: string) => set({ ...empty, active: true, host, me }),
  setHost: (host: string) => state.host !== host && set({ host }),
  end: () => set(empty),
  setHeard: (heard: boolean) => state.heard !== heard && set({ heard }),
  head(m: QueueHeadMessage) {
    set({ label: m.label, counts: m.counts, cache: applyHead(state.cache, m.rev, m.total, m.head) });
  },
  page(rev: number, from: number, total: number, rows: readonly RemoteRow[]) {
    const cache = applyPage(state.cache, rev, from, total, rows);
    if (cache !== state.cache) set({ cache });
  },
  rules(m: RulesMessage) {
    const ps = (xs: readonly string[]) => new Set(xs.filter(isPower));
    set({ rules: { v: 1, preset: m.preset, exception: m.exception, cap: m.cap, waiting: m.waiting, powers: ps(m.powers), asked: ps(m.asked), denied: ps(m.denied) } });
  },
  findBusy(q: string) {
    set({ find: { q, songs: state.find?.q === q ? state.find.songs : [], more: false, refused: false, busy: true } });
  },
  found(q: string, songs: readonly RemoteRow[], more: boolean, refused: boolean) {
    if (state.find && state.find.q !== q) return; // an older answer
    set({ find: { q, songs, more, refused, busy: false } });
  },
  clearFind: () => state.find && set({ find: null }),
  seedDemo: (s: Partial<RemoteState>) => set({ ...empty, ...s, active: true, demo: true }),
};
export const useRemote = () => useSyncExternalStore(remote.subscribe, remote.get);

/** The actions the remote playlist's UI calls (the engine registers them; boards register demo ones). */
export type RemoteApi = {
  /** Ask the host for rows from `from` (the next page as the list scrolls). */
  page(from: number): void;
  find(q: string): void;
  /** A queue change; false when it could not be sent. The answer arrives as a toast. */
  edit(op: EditOp, keys: readonly string[], opts?: { by?: number; words?: string }): boolean;
  /** Ask the host for a power (D3), with the edit that needed it (the host runs it when it allows). */
  ask(power: AnyPower, what: string, edit?: { op: EditOp; keys: readonly string[]; by?: number }): boolean;
  /** Playback (P1 / P2) through the existing control message. */
  control(a: 'play' | 'pause' | 'next' | 'prev'): boolean;
};
const noop: RemoteApi = { page: () => {}, find: () => {}, edit: () => false, ask: () => false, control: () => false };
let api: RemoteApi = noop;
export const remoteApi = () => api;
export const setRemoteApi = (a: RemoteApi | null) => void (api = a ?? noop);

/** The remote playlist's name (D1: "it shows its a remote playlist"). */
export const remoteName = (host: string) => `Remote · from ${host || 'the host'}`;

/* ---------------- guest notices (toasts the UI shows) ---------------- */

export type GuestNotice = { n: number; text: string; ask?: { power: AnyPower; what: string; edit?: { op: EditOp; keys: readonly string[]; by?: number } } };
let notice: GuestNotice | null = null;
const noticeListeners = new Set<() => void>();
export const guestNotices = {
  get: () => notice,
  subscribe: (l: () => void) => (noticeListeners.add(l), () => void noticeListeners.delete(l)),
  push(text: string, ask?: GuestNotice['ask']) {
    notice = { n: (notice?.n ?? 0) + 1, text, ask };
    for (const l of [...noticeListeners]) l();
  },
};
export const useGuestNotice = () => useSyncExternalStore(guestNotices.subscribe, guestNotices.get);
