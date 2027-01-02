import { lostPart } from '@/app/installWorker';
import { toast } from '@/proto/kit';

/**
 * Opens a feature's door (scripts/pwaShell.ts, the door rule):
 *
 *   const recap = door(() => import('./session/recap.door'));
 *   recap.open((m) => m.show(note));          // for a press: says it when it cannot, with "Try again"
 *   const m = await recap.get();              // for code: throws DoorShut
 *
 * A browser may keep a failed `import()` for as long as the page lives (Chromium does): a door tried once without internet
 * stayed shut until a reload, and a reload ends the music and the session. So nothing is imported before all its files
 * have really come: they are fetched first (the browser and the service worker keep them, the import takes them from
 * there). A style sheet that did not come is asked for again: Vite asks only once. And nothing is waited for without end: a
 * line that is there and says nothing for STILL_MS counts as no answer (a slow one that still brings something does not).
 */
export class DoorShut extends Error {
  /** `net`: no answer, try again. `gone`: the server no longer has the file (a new release). `broken`: all files came and it
   *  did not start. */
  constructor(readonly why: 'net' | 'gone' | 'broken', cause?: unknown) {
    super(`door: ${why}`, { cause });
  }
}
type Act = { label: string; run: () => void };
const words = (why: DoorShut['why'], again: () => void): [string, Act] => {
  if (why !== 'net') return [lostPart(true).text, { label: 'Reload', run: () => location.reload() }];
  return [navigator.onLine ? 'This part did not arrive. Check your internet.' : lostPart(false).text, { label: 'Try again', run: again }];
};

const STILL_MS = 15_000;
const within = <T>(p: Promise<T>, ms = STILL_MS): Promise<T> =>
  new Promise((ok, no) => {
    const t = setTimeout(() => no(new DoorShut('net')), ms);
    p.then(ok, no).finally(() => clearTimeout(t));
  });

/** The address in a loader that the build has written: `()=>x(()=>import("./recap.door-abc.js"),...)`. Null in the dev server. */
export const fileOf = (loader: string): string | null => /\bimport\(\s*["'`]([^"'`]+-[\w-]+\.js)["'`]/.exec(loader)?.[1] ?? null;
/** What a built file loads at once. */
export const needs = (code: string): string[] => [...code.matchAll(/(?:\bfrom|\bimport)\s*["'](\.\.?\/[^"']+\.js)["']/g)].map((m) => m[1]);

/** Every file of the door, before any of them runs. `has`: files that run in this page already. */
export async function fetchAll(first: string, has: ReadonlySet<string>, get: (url: string, signal: AbortSignal) => Promise<Response> = (u, signal) => fetch(u, { signal })): Promise<void> {
  const seen = new Set(has), stop = new AbortController();
  const one = async (url: string): Promise<void> => {
    if (seen.has(url)) return;
    seen.add(url);
    let code = '';
    try {
      const r = await within(get(url, stop.signal));
      if (!r.ok || !/javascript/.test(r.headers.get('content-type') ?? '')) throw new DoorShut(r.status >= 500 ? 'net' : 'gone');
      const body = r.body!.getReader(), text = new TextDecoder();
      for (let x = await within(body.read()); !x.done; x = await within(body.read())) code += text.decode(x.value, { stream: true });
    } catch (e) {
      stop.abort();
      throw e instanceof DoorShut ? e : new DoorShut('net', e);
    }
    await Promise.all(needs(code).map((x) => one(new URL(x, url).href)));
  };
  await one(first);
}

/** Style sheets that were asked for and never came. (Only their error tells: a failed one has a `sheet` too.) */
const failed = new Set<HTMLLinkElement>();
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('error', (e) => e.target instanceof HTMLLinkElement && e.target.rel === 'stylesheet' && failed.add(e.target), true);
const lostStyles = () => [...failed].filter((l) => l.isConnected);
const again = (old: HTMLLinkElement) => {
  const l = document.createElement('link');
  const came = new Promise<void>((ok, no) => {
    l.rel = 'stylesheet';
    l.href = old.href;
    l.onload = () => (failed.delete(old), old.remove(), ok());
    l.onerror = () => no(new DoorShut('net'));
    old.after(l);
  });
  return within(came).catch((e) => (failed.delete(l), l.remove(), Promise.reject(e as Error)));
};
const running = () => new Set([...document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>('script[type="module"][src], link[rel="modulepreload"]')].map((x) => ('src' in x ? x.src : x.href)));

export type Door<T> = { open(use: (m: T) => unknown): Promise<boolean>; get(): Promise<T> };
export function door<T>(load: () => Promise<T>): Door<T> {
  let mod: Promise<T> | null = null, tried = false;
  const bring = async (): Promise<T> => {
    const file = import.meta.env.PROD ? fileOf(String(load)) : null;
    if (file) await fetchAll(new URL(file, `${location.origin}${import.meta.env.BASE_URL}assets/`).href, running());
    if (tried) await Promise.all(lostStyles().map(again));
    tried = true;
    try {
      // (the files are here already; the dev server makes them only now)
      return await within(load(), file ? STILL_MS : 60_000);
    } catch (e) {
      // (one that never answered is asked for again too)
      if (e instanceof DoorShut) document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]').forEach((l) => !l.sheet && failed.add(l));
      throw new DoorShut(e instanceof DoorShut || lostStyles().length || !navigator.onLine ? 'net' : 'broken', e);
    }
  };
  const d: Door<T> = {
    get: () => (mod ??= bring().catch((e) => ((mod = null), Promise.reject(e as Error)))),
    async open(use) {
      let m: T;
      try {
        m = await d.get();
      } catch (e) {
        const [text, act] = words(e instanceof DoorShut ? e.why : 'broken', () => void d.open(use));
        toast(text, act);
        return false;
      }
      use(m);
      return true;
    },
  };
  return d;
}
