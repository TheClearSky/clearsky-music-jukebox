import { useSyncExternalStore } from 'react';
import { prefs } from '@/prefs/prefs';
import {
  addRequest, allowRequest, clearMinimised, DEFAULT_RULE, denyRequest, dropMember, emptyBook, isPeoplePower, heldPowers, isLibPower, parseRule, presetHasPeople, ruleOf, setException, togglePower, type Exception, type HeldPower, type PeoplePower, type PeopleRule, type Power, type PowerRequest, type PresetId, type RequestBook, type SessionRule,
} from './powers';

/**
 * M12 WP5, the HOST's side of guest powers (no network here; session.ts sends what changes):
 *   rule        the session rule (preset + powers + cap), remembered across sessions (D2: "remember your last choice")
 *   people      the switches for talking, reacting and singing (powers.ts PEOPLE_INFO), remembered as well
 *   exceptions  per guest (member id), D4 tiers; kept for this tab's session only (sessionStorage: a reload keeps them)
 *   book        open power requests (D3), and the "Not now" memory that minimises repeats
 *   tags        queue item id -> the guest who added it (D5 name tag on the host's queue rows)
 *   events      one line per guest change for the host's toast, with its Undo (D5)
 * Small and dependency-light: the Queue card (tags) and the Together UI read it without loading the session engine.
 */

const RULE_KEY = 'clearsky-music-jukebox-together-rules-v1'; // localStorage: the last choice
const PEOPLE_KEY = 'clearsky-music-jukebox-together-people-v1'; // localStorage: only what differs from the preset
/** Also part of what another tab takes over (session.ts `HANDOFF_KEYS`). */
export const HOST_SESSION_KEY = 'clearsky-music-jukebox-together-host-v1';
const SESSION_KEY = HOST_SESSION_KEY; // sessionStorage: exceptions, denials, tags (this tab)

export type GuestTag = { member: string; name: string };
export type HostRulesState = {
  rule: SessionRule;
  people: PeopleRule;
  exceptions: Readonly<Record<string, Exception>>;
  book: RequestBook;
  tags: ReadonlyMap<string, GuestTag>;
};

function readRule(): SessionRule {
  try {
    const raw = localStorage.getItem(RULE_KEY);
    if (raw) return parseRule(JSON.parse(raw));
  } catch {
    // no storage
  }
  // First time: the old "Let guests control" switch turned off means Listen only; on (its default) is DJ together.
  try {
    return prefs.get().togetherGuestControl === false ? ruleOf('listen') : DEFAULT_RULE;
  } catch {
    return DEFAULT_RULE;
  }
}
function readPeople(): PeopleRule {
  try {
    const raw = JSON.parse(localStorage.getItem(PEOPLE_KEY) ?? '{}') as Record<string, unknown> | null;
    return Object.fromEntries(Object.entries(raw ?? {}).filter(([p, v]) => isPeoplePower(p) && typeof v === 'boolean'));
  } catch {
    return {};
  }
}
type Saved = { exceptions: Record<string, Exception>; denied: string[]; tags: [string, GuestTag][] };
function readSession(): Saved | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Saved) : null;
  } catch {
    return null;
  }
}

let state: HostRulesState = { rule: DEFAULT_RULE, people: {}, exceptions: {}, book: emptyBook(), tags: new Map() };
let loaded = false;
const listeners = new Set<() => void>();
function load() {
  if (loaded || typeof window === 'undefined') return;
  loaded = true;
  const s = readSession();
  state = {
    rule: readRule(),
    people: readPeople(),
    exceptions: s?.exceptions ?? {},
    book: { open: [], denied: Array.isArray(s?.denied) ? s!.denied : [] },
    tags: new Map(Array.isArray(s?.tags) ? s!.tags : []),
  };
}
function persist() {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ exceptions: { ...state.exceptions }, denied: [...state.book.denied], tags: [...state.tags] } satisfies Saved));
  } catch {
    // private mode
  }
}
function set(patch: Partial<HostRulesState>, keep = true) {
  state = { ...state, ...patch };
  if (keep) persist();
  for (const l of [...listeners]) l();
}

export const hostRules = {
  get: () => (load(), state),
  /** This tab took the session over: what the other tab had stored counts now. */
  reread() {
    loaded = false;
    load();
    for (const l of [...listeners]) l();
  },
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  /** A preset key (one tap). The cap stays. */
  setPreset(p: PresetId) {
    load();
    const rule = { ...ruleOf(p), cap: state.rule.cap };
    saveRule(rule);
  },
  setPower(p: Power, on: boolean) {
    load();
    saveRule(togglePower(state.rule, p, on));
  },
  setCap(cap: number | null) {
    load();
    saveRule({ ...state.rule, cap });
  },
  /** Talking, reacting or singing, for everybody. What the preset says anyway is not kept. */
  setPeople(p: PeoplePower, on: boolean) {
    load();
    const people = { ...state.people };
    if (on === presetHasPeople(p, state.rule.preset)) delete people[p];
    else people[p] = on;
    try {
      localStorage.setItem(PEOPLE_KEY, JSON.stringify(people));
    } catch {
      // stays for this page
    }
    set({ people });
  },
  /** What a guest may (P10 / P11 apart: the session library knows). */
  held: (member: string) => heldPowers(hostRules.get(), state.exceptions[member]),
  /** D4: one guest's exception for one power: allow, block, or back to the session rule. */
  setGuestPower(member: string, p: HeldPower, v: boolean | 'session') {
    load();
    const e = setException(state.exceptions[member], p, v);
    const exceptions = { ...state.exceptions };
    if (Object.keys(e).length) exceptions[member] = e;
    else delete exceptions[member];
    set({ exceptions });
  },
  clearGuest(member: string) {
    load();
    const exceptions = { ...state.exceptions };
    delete exceptions[member];
    set({ exceptions });
  },
  /* requests (D3) */
  request(r: Parameters<typeof addRequest>[1]) {
    load();
    set({ book: addRequest(state.book, r) }, false);
  },
  /** "Allow for this guest": the power becomes an exception (allowed) for that guest. Returns the card. */
  allow(key: string): PowerRequest | null {
    load();
    const card = state.book.open.find((x) => x.key === key) ?? null;
    if (!card) return null;
    // M13 WP-H: P10 / P11 live in the session library's own exceptions (session.ts sets them there).
    if (isLibPower(card.power)) return (set({ book: allowRequest(state.book, key) }), card);
    const e = setException(state.exceptions[card.member], card.power, true);
    set({ book: allowRequest(state.book, key), exceptions: { ...state.exceptions, [card.member]: e } });
    return card;
  },
  deny(key: string): PowerRequest | null {
    load();
    const card = state.book.open.find((x) => x.key === key) ?? null;
    set({ book: denyRequest(state.book, key) });
    return card;
  },
  clearMinimised() {
    load();
    set({ book: clearMinimised(state.book) });
  },
  dropMember(member: string) {
    load();
    if (state.book.open.some((x) => x.member === member)) set({ book: dropMember(state.book, member) });
  },
  /* tags (D5) */
  tag(ids: readonly string[], t: GuestTag) {
    load();
    const tags = new Map(state.tags);
    for (const id of ids) tags.set(id, t);
    set({ tags });
  },
  untag(ids: readonly string[]) {
    load();
    if (!ids.some((id) => state.tags.has(id))) return;
    const tags = new Map(state.tags);
    for (const id of ids) tags.delete(id);
    set({ tags });
  },
  /** The session ended: exceptions, requests, denials and tags go (the rule stays: it is the last choice). */
  endSession() {
    load();
    set({ exceptions: {}, book: emptyBook(), tags: new Map() }, false);
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore
    }
  },
  /** Picker boards: show sample requests without a session (never stored). */
  seedDemo(patch: Partial<HostRulesState>) {
    load();
    set(patch, false);
  },
};
function saveRule(rule: SessionRule) {
  try {
    localStorage.setItem(RULE_KEY, JSON.stringify({ powers: rule.powers, cap: rule.cap }));
  } catch {
    // stays for this page
  }
  set({ rule });
}

export const useHostRules = () => useSyncExternalStore(hostRules.subscribe, hostRules.get);
/** D5: the guest's name on a host queue row it added (null when none or no session). */
export const useGuestTag = (id: string): GuestTag | null => useSyncExternalStore(hostRules.subscribe, () => hostRules.get().tags.get(id) ?? null);

/* ---------------- the host's toasts (D5) ---------------- */

export type HostEvent = { n: number; text: string; undo?: () => void };
let lastEvent: HostEvent | null = null;
const eventListeners = new Set<() => void>();
export const hostEvents = {
  get: () => lastEvent,
  subscribe: (l: () => void) => (eventListeners.add(l), () => void eventListeners.delete(l)),
  push(text: string, undo?: () => void) {
    lastEvent = { n: (lastEvent?.n ?? 0) + 1, text, undo };
    for (const l of [...eventListeners]) l();
  },
};
export const useHostEvent = () => useSyncExternalStore(hostEvents.subscribe, hostEvents.get);
