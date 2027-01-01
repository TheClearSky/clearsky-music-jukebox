/**
 * M14 (2026-12-18: "suddenly audio becomes really fast, find why"): the player's own small debug log. In memory only
 * (never stored; in a session the other devices get its lines, together/logShare.ts). "Copy debug log" (Listen together) appends it, so one paste carries the session's lines
 * and the player's. Also on `window.__jukeboxAudioLog()` for a desktop console.
 *
 * What goes in: element and AudioContext lifecycle (play / pause / waiting / ended / errors, context state), page
 * lifecycle (hidden / visible / frozen / resumed), output-device changes, Media Session actions, every rate-invariant
 * correction and every clock-watch verdict that was not "ok". PRIVACY: never a title, artist, album, file name or
 * URL: callers pass plain numbers and short words only, and every value is cut short here.
 */
export type AudioLogLine = { t: number; event: string; data?: string };

const MAX_LINES = 400;
const MAX_DATA = 300;

function clean(data: unknown): string | undefined {
  if (data === undefined) return undefined;
  let s: string;
  try {
    s = JSON.stringify(data, (_k, v: unknown) => {
      if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : String(v);
      if (typeof v === 'string') return /^(blob|data|https?):/i.test(v) ? '[url]' : v.slice(0, 60);
      return v;
    });
  } catch {
    s = '"[unreadable]"';
  }
  return s.length > MAX_DATA ? `${s.slice(0, MAX_DATA)}…` : s;
}

export function createAudioLog(max = MAX_LINES) {
  const lines: AudioLogLine[] = [];
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let onLine: ((l: AudioLogLine) => void) | null = null;
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  return {
    add(event: string, data?: unknown) {
      const l = { t: now(), event: String(event).slice(0, 80), data: clean(data) };
      lines.push(l);
      onLine?.(l);
      if (lines.length > max) lines.splice(0, lines.length - max);
    },
    lines: (): readonly AudioLogLine[] => lines,
    /** Told of every new line (the ones so far at once). */
    listen(f: (l: AudioLogLine) => void) {
      lines.forEach(f);
      onLine = f;
    },
    /** One line per entry: seconds since the page started, the event, its data. */
    text(): string {
      return lines.map((l) => `${(l.t / 1000).toFixed(2).padStart(8)} [player] ${l.event}${l.data ? ` ${l.data}` : ''}`).join('\n');
    },
    clear: () => void (lines.length = 0),
  };
}

/** The one player log of this page. */
export const audioLog = createAudioLog();

/** An error nobody caught: its kind and where in the code, never its words (they may hold a file name). */
export function errorPlace(e: unknown): { error: string; at: string } {
  const at = e instanceof Error ? /([\w.-]+\.(?:js|tsx?))(?:\?[^:\s]*)?:(\d+):(\d+)/.exec(e.stack ?? '') : null;
  return { error: e instanceof Error ? e.name : typeof e, at: at ? `${at[1]}:${at[2]}:${at[3]}` : '-' };
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('error', (e) => e.error && audioLog.add('page error', errorPlace(e.error)));
  window.addEventListener('unhandledrejection', (e) => audioLog.add('page error (promise)', errorPlace(e.reason)));
}

if (typeof window !== 'undefined') (window as unknown as { __jukeboxAudioLog?: () => string }).__jukeboxAudioLog = () => audioLog.text();
