import { useSyncExternalStore } from 'react';
import { guestHasPeople, isPeoplePower, isPower, type AnyPower, type HeldPower, type PeoplePower } from './powers';
import type { RulesMessage } from './protocol';

/**
 * M12 WP5, the GUEST's side of the host's rules: this guest's powers (jb.rules), the host's name, and the requests it
 * can make (`remoteApi`). Small on purpose: the Playlists tab and the Queue card read it without loading the session
 * engine; the engine (session.ts) fills it. (2026-12-22: the host's own queue as a "remote playlist" is gone with the
 * stream-only session; everything flows through the remote mix.)
 */

export type RemoteState = {
  /** A guest session is live. */
  active: boolean;
  host: string;
  /** This guest's powers (null until the host says; an older host never does: then playback follows `allowControl`). */
  rules: (Omit<RulesMessage, 'powers' | 'asked' | 'denied'> & { powers: ReadonlySet<HeldPower>; asked: ReadonlySet<HeldPower>; denied: ReadonlySet<HeldPower> }) | null;
  /** The version the host's app speaks (wire.ts), once it said it: an older one says nothing about newer powers. */
  hostProto: number | null;
  /** My name. */
  me: string;
  /** The session's sound is what this device plays (its own music is not playing over it). */
  heard: boolean;
};
const empty: RemoteState = { active: false, host: '', rules: null, hostProto: null, me: '', heard: true };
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
  setHostProto: (hostProto: number) => state.hostProto !== hostProto && set({ hostProto }),
  end: () => set(empty),
  setHeard: (heard: boolean) => state.heard !== heard && set({ heard }),
  rules(m: RulesMessage) {
    const ps = (xs: readonly string[]) => new Set<HeldPower>(xs.filter((p) => isPower(p) || isPeoplePower(p)) as HeldPower[]);
    set({ rules: { v: 1, preset: m.preset, exception: m.exception, cap: m.cap, waiting: m.waiting, powers: ps(m.powers), asked: ps(m.asked), denied: ps(m.denied) } });
  },
};
export const useRemote = () => useSyncExternalStore(remote.subscribe, remote.get);

/** May this person talk, react or sing? The host always; a guest once the host has said so. */
export const mayPeople = (p: PeoplePower, r: RemoteState = state): boolean => !r.active || (!!r.rules && guestHasPeople(p, r.rules.powers, r.hostProto));

/** The requests a guest's UI makes (the engine registers them). */
export type RemoteApi = {
  /** Ask the host for a power (D3). */
  ask(power: AnyPower, what: string): boolean;
  /** Playback (P1 / P2) through the control message. */
  control(a: 'play' | 'pause' | 'next' | 'prev'): boolean;
};
const noop: RemoteApi = { ask: () => false, control: () => false };
let api: RemoteApi = noop;
export const remoteApi = () => api;
export const setRemoteApi = (a: RemoteApi | null) => void (api = a ?? noop);

/* ---------------- guest notices (toasts the UI shows) ---------------- */

export type GuestNotice = { n: number; text: string; ask?: { power: AnyPower; what: string }; undo?: () => void };
let notice: GuestNotice | null = null;
const noticeListeners = new Set<() => void>();
export const guestNotices = {
  get: () => notice,
  subscribe: (l: () => void) => (noticeListeners.add(l), () => void noticeListeners.delete(l)),
  push(text: string, ask?: GuestNotice['ask']) {
    notice = { n: (notice?.n ?? 0) + 1, text, ask };
    for (const l of [...noticeListeners]) l();
  },
  /** Something of this device was changed by somebody else: it can be put back. */
  changed(text: string, undo: () => void) {
    notice = { n: (notice?.n ?? 0) + 1, text, undo };
    for (const l of [...noticeListeners]) l();
  },
};
export const useGuestNotice = () => useSyncExternalStore(guestNotices.subscribe, guestNotices.get);
