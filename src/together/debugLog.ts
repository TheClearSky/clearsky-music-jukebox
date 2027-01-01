/**
 * M12 WP2: the Listen together debug log. In memory only (never stored): the peer library's own logger and the session's
 * events go in; "Copy debug log" copies it as plain text for a bug report, with those of the other devices of the
 * session: they send each other their lines, cleaned the same way (logShare.ts).
 *
 * Since easy-peer-room 0.0.3 the store is the library's `createLogBuffer` (ask #13). It is made when the library's
 * lazy chunk loads (`attach`), so this module never imports the library and the app's early chunks do not grow;
 * nothing is logged before that (a session needs the library anyway).
 *
 * PRIVACY (binding): the copied text holds no song titles, artists or album names, no cover or lyrics text and no full
 * IP address. The session never logs those by design; on top of that every line is cleaned twice here:
 *   - when it goes in: IPv4 / IPv6 addresses keep only their last part (`*.*.*.84`, `*:9f3c`), data URLs and long
 *     strings (SDP, base64) are cut (the library's own buffer masks IPv4 only, when it writes the text);
 *   - when it is copied: every title / artist / album / up-next name the session has seen is replaced by `[song]`.
 */
import type { LogBuffer, LogBufferOptions } from '@theclearsky/easy-peer-room';
import { audioLog } from '@/player/audioLog';
import { createJournal } from './logShare';

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
// Not after `Name/` (a browser version in the user agent, e.g. Chrome/143.0.0.0, is not an address).
const IPV4 = new RegExp(`(?<![\\d.]|[A-Za-z]/)${OCTET}\\.${OCTET}\\.${OCTET}\\.(${OCTET})(?![\\d.])`, 'g');
const H = '[0-9a-fA-F]{1,4}';
// Full (4+ groups, so a clock like 10:00:00 never matches) or compressed with `::`.
const IPV6 = new RegExp(`(?<![\\w:])(?:(?:${H}:){3,7}${H}|(?:${H}:){1,6}:(?:${H}(?::${H}){0,5})?|::(?:${H}(?::${H}){0,6})?)(?![\\w:])`, 'g');

/** Keep only the last part of every IP address in a text. */
export function maskIps(text: string): string {
  return text.replace(IPV4, (_m, last: string) => `*.*.*.${last}`).replace(IPV6, (m) => {
    const parts = m.split(':').filter(Boolean);
    return `*:${parts[parts.length - 1] ?? ''}`;
  });
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replace every secret (3+ characters; longest first, any case) with `[song]`, and mask IPs. */
export function redact(text: string, secrets: Iterable<string> = []): string {
  const list = [...new Set([...secrets].map((s) => s.trim()).filter((s) => s.length >= 3))].sort((a, b) => b.length - a.length);
  let out = maskIps(text);
  for (const s of list) out = out.replace(new RegExp(escapeRe(s), 'gi'), '[song]');
  return out;
}

const MAX_STRING = 160;
/** Plain data as short JSON: long strings and data URLs cut, errors as their message. */
export function cleanData(data: unknown): string | undefined {
  if (data === undefined) return undefined;
  let json: string | undefined;
  const replacer = (seen: WeakSet<object> | null) => (_k: string, v: unknown) => {
      if (v instanceof Error) return `${v.name}: ${v.message}`;
      if (typeof v === 'string') {
        if (/^data:/i.test(v)) return '[data url]';
        return v.length > MAX_STRING ? `${v.slice(0, MAX_STRING)}…(+${v.length - MAX_STRING})` : v;
      }
      if (typeof v === 'bigint') return String(v);
      if (seen && v && typeof v === 'object') {
        if (seen.has(v)) return '[seen]';
        seen.add(v);
      }
      return v;
    };
  try {
    json = JSON.stringify(data, replacer(null));
  } catch {
    // a real cycle: every object once
    try {
      json = JSON.stringify(data, replacer(new WeakSet()));
    } catch {
      json = '"[unreadable]"';
    }
  }
  return json === undefined ? undefined : maskIps(json).slice(0, 600);
}

/** What `attach` needs from the library: its `createLogBuffer`. */
type MakeBuffer = (options?: LogBufferOptions) => LogBuffer;

export type DebugLog = ReturnType<typeof createDebugLog>;

export function createDebugLog(opts: { maxEntries?: number; title?: string; player?: Pick<typeof audioLog, 'lines' | 'text'>; onLine?: (scope: string, event: string, data?: string) => void } = {}) {
  let buf: LogBuffer | null = null;
  let startedAt: number | null = null;
  const add = (scope: string, event: string, data?: unknown) => {
    const d = cleanData(data);
    const [s, e] = [maskIps(String(scope)).slice(0, 24), maskIps(String(event)).slice(0, 120)];
    buf?.log(s, e, d);
    if (buf) opts.onLine?.(s, e, d);
  };
  return {
    /** The library chunk loaded: make the buffer (once). */
    attach(make: MakeBuffer) {
      if (buf) return;
      buf = make({ maxEntries: opts.maxEntries ?? 2000, title: opts.title ?? 'debug log' });
      startedAt = Date.now();
    },
    get attached() {
      return buf !== null;
    },
    /** Pass as the room's `logger` (the library's own events, cleaned like ours). */
    logger: (scope: string, event: string, data?: Record<string, unknown>) => add(scope, event, data),
    add,
    size: () => buf?.size() ?? 0,
    clear: () => buf?.clear(),
    /**
     * The log as text: the library's header (title + time, page, ua, entries), our header lines, then one line per
     * entry ("seconds since the log started [scope] event data"); every IP masked and every secret replaced.
     */
    format(header: Record<string, string | number | boolean | null | undefined>, secrets: Iterable<string> = []): string {
      // M14: the player's own log (speed checks, clock watch, element / context / page lifecycle) always follows, so
      // one paste carries both, also when no session ever started on this page.
      const player = opts.player ?? audioLog;
      const playerPart = ['', `player log (${player.lines().length} lines; times = seconds since the page opened):`, player.text() || '(empty)'];
      const ours = [`log started: ${startedAt ? new Date(startedAt).toISOString() : '-'}`, ...Object.entries(header).map(([k, v]) => `${k}: ${v ?? '-'}`)];
      const here = typeof window === 'undefined' ? [] : [`page: ${location.pathname}`, `ua: ${navigator.userAgent}`];
      if (!buf) return redact([`Debug log: ${new Date().toISOString()}`, 'nothing yet from Listen together (it has not started on this page)', ...here, ...ours, ...playerPart].join('\n'), secrets) + '\n';
      const text = buf.text().split('\n');
      const blank = text.indexOf('');
      const libHead = blank < 0 ? text : text.slice(0, blank);
      const lines = blank < 0 ? [] : text.slice(blank + 1);
      return redact([...libHead, ...ours, '', ...lines, ...playerPart].join('\n'), secrets) + '\n';
    },
  };
}

/** The one log of this page (Listen together). */
export const togetherLog = createDebugLog({ maxEntries: 2000, title: 'Listen together debug log', onLine: (scope, event, data) => note(performance.now(), scope, event, data) });

/** Both logs in one, in order, as the other devices of a session get it (times = seconds since the page opened). */
export const journal = createJournal();
const note = (t: number, scope: string, event: string, data?: string) => journal.add(`${(t / 1000).toFixed(2).padStart(8)}s [${scope}] ${event}${data ? ` ${data}` : ''}`);
audioLog.listen((l) => note(l.t, 'player', l.event, l.data));
