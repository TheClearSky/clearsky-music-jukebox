/**
 * M13 session library: THE switch. On by default since release 4 (2026-12-20); while it is off nothing in
 * `src/together/bytes` runs: no service worker is registered, no byte channel is opened, no cache is made (Listen
 * together then works as it did before M13). On, it all still waits for a session to start or be joined.
 *
 * Turn it off for one browser with Settings > Listen together > "Share songs in a session", which stores '0' under the
 * key below ('1' or no key = on). The next load unregisters the service worker it left behind.
 *
 * Knobs (all optional, one JSON object under KNOBS_KEY; every choice one switch away): see `Knobs` below.
 */
export const sessionLibrary = { enabled: false };

export const SESSION_LIBRARY_KEY = 'clearsky-music-jukebox-session-library';
/** Set while this browser has our service worker registered, so turning the flag off can clean it up (and a browser
 *  that never turned the flag on never touches the service-worker API at all). */
export const SW_MARK_KEY = 'clearsky-music-jukebox-session-sw';
export const KNOBS_KEY = 'clearsky-music-jukebox-session-library-knobs';

export type Knobs = {
  /** Memory budget of the session byte cache (bytes). Default 256 MB (phones ~200-300 MB, GAPS WP-B). */
  memBudget?: number;
  /** Spill to OPFS when memory is over budget (default on where OPFS can write). */
  spill?: boolean;
  /** OPFS budget (bytes). Default 2 GB, and never more than half the free quota. */
  spillBudget?: number;
  /** After the bytes a read needs, keep fetching the rest of the song (default on; the current song buffered in full). */
  fill?: boolean;
  /** Owner side: a per-receiver upload cap (bytes/s), null = none (default). */
  perPeerBps?: number | null;
  /** Owner side: a total upload cap shared by every receiver (bytes/s), null = none (default). */
  totalBps?: number | null;
  /** Owner side: lower the send queue's high-water mark to ~1 s of the measured drain rate (default on; MEASUREMENTS
   *  §1.3 "keep the 4 MiB high-water mark LOWER on slow links"). Off = a fixed 4 MiB / 1 MiB. */
  adaptiveWater?: boolean;
  /** Owner side: the verified block size of files this device offers (default 1 MiB, GAPS WP-A). Smaller = a seek on a
   *  slow uplink waits for less (a block is only handed to the player once its hash matches); bigger = fewer hashes. */
  blockBytes?: number;
  /* M13 WP-C, the session library index (host side unless noted) */
  /** P10 "add songs from your device" for every guest: true / false; absent = by the preset (on in DJ together and
   *  Everything, GAPS Q2 A). A per-guest exception still wins. */
  p10?: boolean;
  /** The Q2 caps in one switch: 50 MB per song, 3 songs waiting per guest (default off). */
  shareCaps?: boolean;
  /** The caps as numbers (override shareCaps): bytes per shared song; songs per guest not played yet. */
  shareSongMaxBytes?: number;
  shareWaitingMax?: number;
  /** Owner side: files up to this size (bytes) get the whole-file hash from one WebCrypto digest (default 64 MiB);
   *  bigger ones stream through the JS hash (constant memory). 0 = always stream. */
  wholeHashMemMax?: number;
  /* M13 WP-D, playing songs the device does not own */
  /** P11 "change the sound" for every guest: true / false; absent = off (the host only, not in any preset). A per-guest
   *  exception still wins. */
  p11?: boolean;
  /* M13 WP-E, the sync engine */
  /** Every device follows the host's timeline (scheduled start, ready gate, drift control). Default on; false = WP-D's
   *  thin behaviour (each device plays session songs on its own clock). */
  sync?: boolean;
  /** A guest follows the session by itself when the host plays session songs (default on). Its own music still wins
   *  while it plays (P5); `__jukeboxSync.leave()` stops following until `rejoin()`. */
  syncFollow?: boolean;
  /** Ready gate at play / seek / resume (ms, Q5 A: 8000). 0 = never wait. */
  syncGateMs?: number;
  /** The smallest schedule-ahead (ms, WT R12: 300); the lead is max(this, 2 x the worst round trip). */
  syncLeadMinMs?: number;
  /** Drift controller: the largest nudge while pitch follows speed (default 0.01 = 17 cents; with pitch kept 0.05). */
  syncNudgeMaxPitchFree?: number;
  /** Drift controller: hard-seek threshold (s, default 1.0) and the dead band (s, default 0.05; watch-together's is 0.1). */
  syncSeekAbove?: number;
  syncInSync?: number;
  /** Add the AudioContext's reported output latency to this device's offset (default on). */
  syncAutoLatency?: boolean;
  /** A seek that had to wait for bytes lands far behind: once it plays steadily, re-aim with one more seek when it is
   *  this far off (s, default 0.2; 0 = off: the nudge closes it, ~10 s per 0.5 s). */
  syncReaimAbove?: number;
  /* M13 WP-G, the lifecycle rules (library/lifecycle.ts has the reasons) */
  /** Host: how long a dropped member's songs stay listed as away before they go (ms, default 30 000). */
  dropGraceMs?: number;
  /** Guest: leave (and wipe) after the host has been unreachable this long (ms, default 600 000; 0 = never). */
  hostAwayEndMs?: number;
  /** Host: the owner is gone and nobody else has the bytes: 'first' = skip before the first device runs dry (default),
   *  'last' = play on while any device can, 'now' = skip at once. */
  ownerGone?: 'first' | 'last' | 'now';
  /** One active tab per session in a browser (default on; needs Web Locks). */
  oneTab?: boolean;
  /** Owner side: check every block against the shared hash before it is sent (F7, default on). */
  ownVerify?: boolean;
  /** A member that has the same file itself plays its own copy instead of fetching it (default on). */
  ownCopy?: boolean;
  /** Keep the index, the timeline and the share list for a reload of this tab (default on). */
  persist?: boolean;
};

/** M13 WP-E: this device's manual output-latency correction in ms (a number; WP-H draws the slider). Positive = this
 *  device's speaker is late, so it plays that much earlier. */
export const LATENCY_KEY = 'clearsky-music-jukebox-session-latency-ms';
export function readLatencyMs(): number {
  const n = Number(readLocal(LATENCY_KEY));
  return Number.isFinite(n) ? Math.max(-500, Math.min(1000, n)) : 0;
}
export function writeLatencyMs(ms: number) {
  try {
    if (Number.isFinite(ms)) localStorage.setItem(LATENCY_KEY, String(Math.round(Math.max(-500, Math.min(1000, ms)))));
  } catch {
    // private mode: this page only
  }
}

function readLocal(key: string): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Is the session library on in this browser? (Never where there is no localStorage at all: not a browser.) */
export function sessionLibraryOn(): boolean {
  return sessionLibrary.enabled || (typeof localStorage !== 'undefined' && readLocal(SESSION_LIBRARY_KEY) !== '0');
}

/** The Settings switch: for this browser, from the next load on. */
export function setSessionLibrary(on: boolean) {
  try {
    localStorage.setItem(SESSION_LIBRARY_KEY, on ? '1' : '0');
  } catch {
    // private mode: it cannot be kept
  }
}

/** Did this browser register our service worker earlier (so flag-off must clean up)? */
export function hadSessionSw(): boolean {
  return readLocal(SW_MARK_KEY) === '1';
}

export function readKnobs(): Knobs {
  const raw = readLocal(KNOBS_KEY);
  if (!raw) return {};
  try {
    const k = JSON.parse(raw) as unknown;
    return k && typeof k === 'object' ? (k as Knobs) : {};
  } catch {
    return {};
  }
}
