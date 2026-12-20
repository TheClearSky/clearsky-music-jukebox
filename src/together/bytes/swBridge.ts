import { SW_MARK_KEY } from './flag';
import { headFor, parseRange } from './range';

/**
 * M13 WP-B, the page side of the service-worker bridge (public/session-sw.js).
 *
 * `<audio src=".../clearsky-music-jukebox/session/<sid>">` -> the service worker -> here: the Range header is turned
 * into a head (200 / 206 / 416) and then into reads of the session byte cache. A read of bytes that are not here yet
 * waits for them and makes the fetcher get them FIRST (prio 0: a seek or a late join). The element can therefore start
 * and seek anywhere without the whole file (MEASUREMENTS §2: every format the element plays, except fragmented mp4).
 *
 * Where no service worker controls the page (a browser without them, a hard reload, private modes that refuse them),
 * `mediaUrlFor` falls back to the whole verified file as a Blob URL (slower to start; same sound).
 */
const BASE = import.meta.env.BASE_URL; // '/clearsky-music-jukebox/' in dev and on Pages
export const SW_FILE = 'session-sw.js';
const PULL_BYTES = 256 * 1024;

export type ByteProvider = {
  /** Size and MIME type of a song this page can serve (null = unknown here: 404). */
  head(sid: string): { size: number; mime: string } | null;
  /** Up to `max` bytes at `offset` (fewer at a block end); waits for missing bytes. */
  read(sid: string, offset: number, max: number, signal?: AbortSignal): Promise<Uint8Array>;
  /** The whole verified file (the Blob fallback). */
  whole(sid: string): Promise<Blob>;
};

const swApi = () => (typeof navigator !== 'undefined' && 'serviceWorker' in navigator ? navigator.serviceWorker : null);
const isOurs = (w: ServiceWorker | null | undefined) => !!w && new URL(w.scriptURL).pathname === `${BASE}${SW_FILE}`;

/** Register the bridge (flag on only). True once it controls this page. */
export async function registerSessionSw(timeoutMs = 4000): Promise<boolean> {
  const sw = swApi();
  if (!sw || !window.isSecureContext) return false;
  try {
    await sw.register(`${BASE}${SW_FILE}`, { scope: BASE });
    try {
      localStorage.setItem(SW_MARK_KEY, '1');
    } catch {
      // no storage: the flag-off cleanup then cannot know; harmless (the worker only answers /session/ URLs)
    }
    if (isOurs(sw.controller)) return true;
    // First registration: `clients.claim()` in the worker's activate makes it control this page.
    return await new Promise<boolean>((res) => {
      const t = setTimeout(() => (sw.removeEventListener('controllerchange', on), res(isOurs(sw.controller))), timeoutMs);
      const on = () => (clearTimeout(t), sw.removeEventListener('controllerchange', on), res(isOurs(sw.controller)));
      sw.addEventListener('controllerchange', on);
    });
  } catch {
    return false;
  }
}

/** Flag off: remove the worker a former flag-on run left (only called when the mark says there is one). */
export async function unregisterSessionSw(): Promise<number> {
  const sw = swApi();
  let n = 0;
  if (sw) {
    for (const r of await sw.getRegistrations().catch(() => [] as ServiceWorkerRegistration[])) {
      if ([r.active, r.waiting, r.installing].some(isOurs) && (await r.unregister().catch(() => false))) n++;
    }
  }
  try {
    localStorage.removeItem(SW_MARK_KEY);
  } catch {
    // ignore
  }
  return n;
}

export const swControls = () => isOurs(swApi()?.controller);

/** Answer the service worker's requests from `provider`. Returns the off switch. */
export function serveToServiceWorker(provider: ByteProvider, log?: (event: string, data?: Record<string, unknown>) => void): () => void {
  const sw = swApi();
  if (!sw) return () => {};
  const open = new Set<MessagePort>();
  const onMessage = (e: MessageEvent) => {
    const d = e.data as { t?: string; sid?: string; range?: string | null } | null;
    const port = e.ports?.[0];
    if (!d || d.t !== 'jb-open' || !port || typeof d.sid !== 'string') return;
    open.add(port);
    serveOne(provider, port, d.sid, d.range ?? null, log).finally(() => open.delete(port));
  };
  sw.addEventListener('message', onMessage);
  sw.startMessages();
  return () => {
    sw.removeEventListener('message', onMessage);
    for (const p of open) p.close();
    open.clear();
  };
}

async function serveOne(provider: ByteProvider, port: MessagePort, sid: string, range: string | null, log?: (event: string, data?: Record<string, unknown>) => void) {
  const info = provider.head(sid);
  if (!info) {
    port.postMessage({ t: 'head', status: 404, headers: {} });
    port.close();
    return;
  }
  const head = headFor(parseRange(range, info.size), info.size, info.mime);
  log?.('bytes: sw open', { sid: sid.slice(0, 6), range, status: head.status });
  port.postMessage({ t: 'head', status: head.status, headers: head.headers });
  if (head.status !== 200 && head.status !== 206) return void port.close();
  let pos = head.start;
  let closed = false;
  const abort = new AbortController(); // the element dropped this response: its pending read goes too
  await new Promise<void>((done) => {
    port.onmessage = async (m: MessageEvent) => {
      const t = (m.data as { t?: string } | null)?.t;
      if (t === 'cancel') {
        closed = true;
        abort.abort();
        port.close();
        return done();
      }
      if (t !== 'pull' || closed) return;
      if (pos > head.end) {
        port.postMessage({ t: 'end' });
        port.close();
        closed = true;
        return done();
      }
      try {
        const got = await provider.read(sid, pos, Math.min(PULL_BYTES, head.end + 1 - pos), abort.signal);
        if (closed) return;
        if (!got.byteLength) throw new Error('no bytes');
        pos += got.byteLength;
        const copy = got.slice(); // never transfer (detach) the cache's own buffer
        port.postMessage({ t: 'bytes', bytes: copy.buffer }, [copy.buffer]);
      } catch (err) {
        if (closed) return;
        port.postMessage({ t: 'err', why: err instanceof Error ? err.message : 'read failed' });
        port.close();
        closed = true;
        done();
      }
    };
  });
}

export type MediaSource_ = { url: string; kind: 'sw' | 'blob'; revoke: () => void };

/**
 * The URL an `<audio>` element plays a session song from: the service-worker URL when the bridge controls this page,
 * else a Blob URL of the whole verified file. (MSE path for fragmented mp4: see `playbackPathFor`.)
 */
export async function mediaUrlFor(sid: string, provider: ByteProvider): Promise<MediaSource_> {
  if (swControls()) return { url: `${location.origin}${BASE}session/${encodeURIComponent(sid)}`, kind: 'sw', revoke: () => {} };
  const url = URL.createObjectURL(await provider.whole(sid));
  return { url, kind: 'blob', revoke: () => URL.revokeObjectURL(url) };
}

/**
 * Which way a song can play progressively (EDGE-CASES F10): fragmented mp4 makes Chrome's element wait for the WHOLE
 * file through the service worker (measured 24 s at 250 KB/s), so it belongs to MSE. TODO(M13 WP-B, MSE branch): not
 * built yet: 'mse' currently plays through the whole-file Blob fallback (watch-together MseSource.ts is the model).
 */
export function playbackPathFor(head: Uint8Array): 'sw' | 'mse' {
  return isFragmentedMp4(head) ? 'mse' : 'sw';
}

/** A top-level `moof` box, or `mvex` inside `moov`, in the first bytes = fragmented mp4. */
export function isFragmentedMp4(head: Uint8Array): boolean {
  const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const type = (at: number) => String.fromCharCode(head[at], head[at + 1], head[at + 2], head[at + 3]);
  if (head.byteLength < 8 || type(4) !== 'ftyp') return false;
  const walk = (from: number, to: number, depth: number): boolean => {
    let at = from;
    while (at + 8 <= to) {
      let size = dv.getUint32(at);
      const t = type(at + 4);
      if (size === 1 && at + 16 <= to) size = Number(dv.getBigUint64(at + 8));
      if (size === 0) size = to - at;
      if (size < 8) return false;
      if (t === 'moof' || t === 'mvex') return true;
      if (t === 'moov' && depth === 0 && walk(at + 8, Math.min(to, at + size), 1)) return true;
      at += size;
    }
    return false;
  };
  return walk(0, head.byteLength, 0);
}
