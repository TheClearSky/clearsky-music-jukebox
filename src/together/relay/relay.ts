import type { RelayServer, RelaySetting, RelaySettings } from '@theclearsky/easy-peer-room';
import { togetherLog } from '../debugLog';

/**
 * The user's own relay server (TURN) for Listen together (2026-12-22, for networks behind carrier-grade NAT,
 * usually symmetric, so a direct link fails with STUN only). The same as watch-together's. One side's relay is enough:
 * a guest does not need to enter it.
 *
 * Types only from the library here: this file is in the main chunk, and the library is loaded when a session starts
 * (session.ts `loadTogetherLib`) or when the form is shown (RelaySection.tsx: Settings and the session popup, one form). Kept by the library in
 * localStorage `clearsky-jukebox.relay`. Nothing is contacted until a session connects or "Check relay" is pressed.
 */
type Lib = Pick<typeof import('@theclearsky/easy-peer-room'), 'createRelaySettings' | 'createLocalPreferences'>;
export const RELAY_NAMESPACE = 'clearsky-jukebox';

let settings: RelaySettings | null = null;
let inUse: RelaySetting | null = null;
/** The one form (relayForm.ts), once it was shown. `commit` saves what was typed: the field that is wrong, or null. */
type Form = { secrets(): string[]; commit(): string | null; refresh(): void };
let form: Form | null = null;
const listeners = new Set<() => void>();
const tell = () => {
  for (const l of listeners) l();
};

/* ---- "Use a relay server": one switch, shown in Settings and in the session popup (2026-12-23). ---- */
const SAVED_KEY = `${RELAY_NAMESPACE}.relay`;
const OFF_KEY = `${RELAY_NAMESPACE}.relay-off`;
/** Ticked with nothing saved yet: shows the fields, for this visit only. */
let ticked = false;
/** Where storage is blocked. */
let offHere = false;
const isOff = () => {
  try {
    return localStorage.getItem(OFF_KEY) === '1';
  } catch {
    return offHere;
  }
};
const hasSaved = () => {
  try {
    if (settings) return settings.savedRelay() !== null;
    return !['', 'null'].includes(localStorage.getItem(SAVED_KEY) ?? '');
  } catch {
    return false;
  }
};
/** On with a saved relay (also one saved before the switch existed), or just ticked to enter one. */
export const relayOn = () => !isOff() && (ticked || hasSaved());
/** Off keeps the saved relay and does not use it. */
export function setRelayOn(on: boolean) {
  togetherLog.add('app', 'relay server switched', { on, saved: hasSaved() });
  ticked = on;
  offHere = !on;
  try {
    if (on) localStorage.removeItem(OFF_KEY);
    else localStorage.setItem(OFF_KEY, '1');
  } catch {
    // for this visit only
  }
  tell();
}
export const subscribeRelay = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
/** Another tab saved, removed or switched it. */
export function relayChangedElsewhere() {
  if (isOff()) ticked = false;
  form?.refresh();
  tell();
}
if (typeof window !== 'undefined') window.addEventListener('storage', (e) => (e.key === null || e.key === SAVED_KEY || e.key === OFF_KEY) && relayChangedElsewhere());

/** What is set now is not what the session's connections were made with: "Reconnect now". */
export function relayStale(): boolean {
  let want: RelaySetting | null = null;
  try {
    want = isOff() ? null : (settings?.savedRelay() ?? null);
  } catch {
    // no relay
  }
  if (!want || !inUse) return want !== inUse;
  return want.url !== inUse.url || want.username !== inUse.username || want.credential !== inUse.credential;
}
/** Start and Join: saves what was typed when the switch is on. The field to go back to, or null: go on. */
export const commitRelay = (): string | null => (relayOn() ? (form?.commit() ?? null) : null);

export function relaySettingsOf(lib: Lib): RelaySettings {
  return (settings ??= lib.createRelaySettings(lib.createLocalPreferences(RELAY_NAMESPACE)));
}

/** For the room (`turnServers`): read every time it makes its connections, so a saved relay counts from the next ones.
 *  A setting that cannot be read (storage blocked) is no relay: it never stops a session. */
export function relayServersFor(lib: Lib): () => RelayServer[] {
  let s: RelaySettings | null = null;
  try {
    s = relaySettingsOf(lib);
  } catch {
    // no relay
  }
  return () => {
    let list: RelayServer[] = [];
    try {
      list = isOff() ? [] : (s?.relayServers() ?? []);
    } catch {
      // no relay
    }
    inUse = list.length > 0 ? (s?.savedRelay() ?? null) : null;
    tell();
    return list;
  };
}

/** The relay the connections were last made with (null: none). */
export const relayInUse = () => inUse;
/** The form says what was typed in it (never read out of the copied log) and how to save it. */
export const setRelayForm = (f: Form) => void (form = f);

/** Every username and password the log must never show, also as they look inside JSON and inside a URL. */
export function relaySecrets(): string[] {
  const raw = [...(form?.secrets() ?? []), ...(inUse ? [inUse.username, inUse.credential] : [])].filter((x) => x.length > 0);
  return [...new Set(raw.flatMap((x) => [x, JSON.stringify(x).slice(1, -1), encodeURIComponent(x)]))];
}

/** Tests only. */
export function resetRelayForTests() {
  settings = null;
  inUse = null;
  form = null;
  ticked = false;
  offHere = false;
}
