import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODEL_CACHE } from '@/models/registry';
import { HEAVY_BYTES, WORKER_MARK, sortFiles, writeWorker } from '../../scripts/pwaShell';

/** The real public/session-sw.js, run against a small browser made here (caches, windows, a server). */
const SOURCE = readFileSync(new URL('../../public/session-sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://music.example';
const SCOPE = `${ORIGIN}/clearsky-music-jukebox/`;
const KEEP = 'clearsky-music-jukebox-app-';
type Build = { id: string; entry: string; shell: string[]; later: string[]; doors?: string[][] };
const release = (n: number): Build => ({ id: `2027010100000${n}-aaaaaaa${n}`, entry: `assets/index-entry00${n}.js`, shell: [`assets/index-entry00${n}.js`, 'assets/same-samesame.css', 'app.webmanifest'], later: [`assets/engine-engine0${n}.wasm`] });
const files = (b: Build) => new Map<string, string>([['', `<script src="/clearsky-music-jukebox/${b.entry}">`], ...[...b.shell, ...b.later].map((n) => [n, `${n} of ${b.id}`] as [string, string])]);

type Win = { url: string; answer: { entry: string; busy: boolean } | null };
function world() {
  const stores = new Map<string, Map<string, Response>>();
  const full = (k: string | { url: string }) => new URL(typeof k === 'string' ? k : k.url, ORIGIN).href;
  const open = (name: string) => {
    const m = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, m);
    return { match: async (k: string) => m.get(full(k))?.clone(), put: async (k: string, r: Response) => { if (w.full?.(full(k))) throw new DOMException('full', 'QuotaExceededError'); m.set(full(k), r); }, keys: async () => [...m.keys()].map((url) => ({ url })) };
  };
  const works = () => { if (w.broken) throw new DOMException('Internal error', 'UnknownError'); };
  const w = {
    stores,
    site: new Map<string, string>(), // what the server has now
    online: true,
    full: null as ((url: string) => boolean) | null, // no room for these
    broken: false, // the browser's storage gives errors
    slow: null as Promise<void> | null,
    asked: [] as string[],
    windows: [] as Win[],
    caches: { open: async (n: string) => (works(), open(n)), keys: async () => (works(), [...stores.keys()]), delete: async (n: string) => stores.delete(n), match: async (k: string, o: { cacheName: string }) => (works(), stores.get(o.cacheName)?.get(full(k))?.clone()) },
  };
  const fetch = async (r: string | { url: string }) => {
    const name = full(r).slice(SCOPE.length);
    w.asked.push(name);
    if (w.slow) await w.slow;
    if (!w.online) throw new TypeError('offline');
    const body = w.site.get(name);
    return new Response(body ?? 'gone', { status: body === undefined ? 404 : 200 });
  };
  const worker = (build: Build | null, active: object | null = null) => {
    const on: Record<string, (e: unknown) => void> = {};
    const self = {
      registration: { scope: SCOPE, active },
      location: new URL(SCOPE),
      addEventListener: (t: string, f: (e: unknown) => void) => void (on[t] = f),
      skipWaiting: vi.fn(async () => {}),
      clients: {
        claim: async () => {},
        get: async () => null,
        matchAll: async () => w.windows.map((x) => ({ url: x.url, postMessage: (m: { t: string }, ports: MessagePort[]) => void (m.t === 'jb-page' && x.answer && ports[0].postMessage(x.answer)) })),
      },
    };
    runInNewContext(build ? writeWorker(SOURCE, build) : SOURCE, { self, caches: w.caches, fetch, URL, Response, MessageChannel, ReadableStream, Uint8Array, setTimeout: (...a: Parameters<typeof setTimeout>) => setTimeout(...a), clearTimeout: (t: number) => clearTimeout(t), console });
    const fire = async (t: string, e: Record<string, unknown> = {}) => {
      const waits: Promise<unknown>[] = [];
      let answer: Promise<Response> | null = null;
      on[t]?.({ ...e, waitUntil: (p: Promise<unknown>) => waits.push(p), respondWith: (p: Promise<Response>) => (answer = p) });
      const r = (await answer) as Response | null;
      await Promise.all(waits);
      return r;
    };
    const get = (name: string, o: { mode?: string; method?: string; range?: string } = {}) => fire('fetch', { request: { url: SCOPE + name, method: o.method ?? 'GET', mode: o.mode ?? 'cors', headers: new Headers(o.range ? { range: o.range } : {}) } });
    return { self, install: () => fire('install'), hello: (waiting = false) => fire('message', { data: { t: 'jb-hello', waiting } }), get, page: () => get('', { mode: 'navigate' }) };
  };
  return { w, worker };
}
const text = async (r: Response | null) => (r ? await r.text() : null);
const [one, two, three] = [release(1), release(2), release(3)];
const win = (b: Build, busy = false): Win => ({ url: `${SCOPE}#/`, answer: { entry: b.entry, busy } });
afterEach(() => void vi.useRealTimers());

describe('start without internet: the worker', () => {
  it('a feature that was opened comes along whole with the next release, one that was not stays away', async () => {
    const { w, worker } = world();
    const tune = (h: string, more: string[] = []) => ['tune.door', 'tuneNet', ...more].map((n) => `assets/${n}-${h}.js`);
    const a: Build = { ...one, later: [...one.later, ...tune('aaaaaaaa'), 'assets/dots.game-aaaaaaaa.js'], doors: [tune('aaaaaaaa'), ['assets/dots.game-aaaaaaaa.js']] };
    // (the next release has a new part, and a part of the unused game that is called like a file of the page)
    const game = ['assets/dots.game-bbbbbbbb.js', 'assets/same-bbbbbbbb.css'];
    const b: Build = { ...two, later: [...two.later, ...tune('bbbbbbbb', ['tuneNew']), ...game], doors: [tune('bbbbbbbb', ['tuneNew']), game] };
    w.site = files(a);
    const old = worker(a);
    await old.hello();
    expect(w.asked.filter((n) => /tune|dots/.test(n))).toEqual([]);
    await old.get(tune('aaaaaaaa')[0]);
    w.site = files(b);
    await worker(b).hello();
    w.online = false;
    for (const n of tune('bbbbbbbb', ['tuneNew'])) expect(await text(await worker(b).get(n))).toBe(`${n} of ${b.id}`);
    expect(w.asked.filter((n) => game.includes(n))).toEqual([]);
  });

  it('opens offline after one visit; heavy files only once they were used', async () => {
    const { w, worker } = world();
    w.site = files(one);
    const sw = worker(one);
    await sw.install();
    expect(sw.self.skipWaiting).toHaveBeenCalled(); // (the song pipe of a session does not wait for the files)
    expect(w.asked).toEqual([]);
    w.windows = [win(one)];
    await sw.hello();
    expect(w.asked).not.toContain(one.later[0]);
    w.online = false;
    expect(await text(await sw.page())).toContain(one.entry);
    expect(await text(await sw.get(one.entry))).toBe(`${one.entry} of ${one.id}`);
    expect(await text(await sw.get('app.webmanifest'))).toContain('app.webmanifest');
    await expect(sw.get(one.later[0])).rejects.toThrow('offline');
    w.online = true;
    await sw.get(one.later[0]);
    w.online = false;
    expect(await text(await sw.get(one.later[0]))).toBe(`${one.later[0]} of ${one.id}`);
  });

  it('never answers or keeps a session song like a file, nor other addresses, parts of files or other methods', async () => {
    const { w, worker } = world();
    w.site = files(one);
    const sw = worker(one);
    const r = await sw.get('session/song0001', { range: 'bytes=0-' });
    expect(r?.status).toBe(503); // (the pipe's own answer: there is no page to ask)
    expect(w.asked).toEqual([]);
    expect(await sw.get('other.json')).toBeNull();
    expect(await sw.get(one.entry, { range: 'bytes=0-9' })).toBeNull();
    expect(await sw.get(one.entry, { method: 'HEAD' })).toBeNull();
    expect(w.stores.size).toBe(0);
  });

  it('without a list (the dev server) only the pipe is there', async () => {
    const { w, worker } = world();
    const sw = worker(null, {});
    await sw.install();
    expect(sw.self.skipWaiting).toHaveBeenCalled();
    await sw.hello();
    expect(await sw.page()).toBeNull();
    expect(await sw.get('assets/x-xxxxxxxx.js')).toBeNull();
    expect((await sw.get('session/song0001'))?.status).toBe(503);
    expect([w.asked, w.stores.size]).toEqual([[], 0]);
  });

  it('a page opened online is the newest one; on a hanging line the kept one comes after a short limit', async () => {
    const { w, worker } = world();
    w.site = files(one);
    const sw = worker(one);
    await sw.hello();
    w.site = files(two);
    expect(await text(await sw.page())).toContain(two.entry);
    vi.useFakeTimers();
    w.slow = new Promise(() => {});
    const r = sw.page();
    await vi.advanceTimersByTimeAsync(2600);
    expect(await text(await r)).toContain(one.entry);
  });

  it('a server error shows the kept page', async () => {
    const { w, worker } = world();
    w.site = files(one);
    const sw = worker(one);
    await sw.hello();
    w.site.delete('');
    expect(await text(await sw.page())).toContain(one.entry);
  });

  it('a new release keeps the files of an open old page, and deletes them once nobody runs it', async () => {
    const { w, worker } = world();
    w.site = files(one);
    await worker(one).hello();
    w.stores.set(MODEL_CACHE, new Map()); // the app's models: a name that starts like ours
    w.stores.set('another-app-v1', new Map());
    w.site = files(two);
    w.windows = [win(one), { url: `${ORIGIN}/another-app/`, answer: null }]; // (a window of another app is not asked)
    const sw = worker(two, {});
    await sw.install();
    expect(sw.self.skipWaiting).toHaveBeenCalled();
    await sw.hello();
    expect(await text(await sw.get(one.entry))).toBe(`${one.entry} of ${one.id}`); // (gone from the server)
    w.windows = [win(two), { ...win(one), answer: null }]; // asleep: nobody knows what it runs
    vi.useFakeTimers();
    const h = sw.hello();
    await vi.advanceTimersByTimeAsync(3100);
    await h;
    vi.useRealTimers();
    expect([...w.stores.keys()]).toContain(KEEP + one.id);
    w.windows = [win(two)];
    await sw.hello();
    expect([...w.stores.keys()].sort()).toEqual(['another-app-v1', KEEP + two.id, MODEL_CACHE].sort());
  });

  it('does not take over while a page is in a session, or does not answer', async () => {
    const { w, worker } = world();
    w.site = files(two);
    w.windows = [win(one, true)];
    const sw = worker(two, {});
    await sw.install();
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
    w.windows = [{ ...win(one), answer: null }];
    vi.useFakeTimers();
    const h = sw.hello(true);
    await vi.advanceTimersByTimeAsync(3100);
    await h;
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
    w.windows = [win(one)];
    await sw.hello(true);
    expect(sw.self.skipWaiting).toHaveBeenCalled();
  });

  it('a download that breaks off is not a whole release: the one before it still opens, and it goes on next time', async () => {
    const { w, worker } = world();
    w.site = files(one);
    await worker(one).hello();
    w.site = files(two);
    w.site.delete('app.webmanifest');
    const sw = worker(two, {});
    await sw.install();
    await sw.hello();
    w.online = false;
    expect(await text(await sw.page())).toContain(one.entry);
    w.online = true;
    w.site = files(two);
    w.asked = [];
    await sw.hello();
    expect(w.asked).not.toContain(two.entry); // (already here)
    w.online = false;
    expect(await text(await sw.page())).toContain(two.entry);
  });

  it('never keeps the page of another release beside its own files', async () => {
    const { w, worker } = world();
    w.site = files(two);
    w.site.set('', files(one).get('')!); // the server in the middle of a release
    const sw = worker(two);
    await sw.hello();
    w.online = false;
    await expect(sw.page()).rejects.toThrow();
  });

  it('the same file is not fetched twice, and a heavy part in use comes along to the next release', async () => {
    const { w, worker } = world();
    w.site = files(one);
    const a = worker(one);
    await a.hello();
    await a.get(one.later[0]);
    w.site = files(two);
    w.asked = [];
    await worker(two, {}).install();
    expect(w.asked).not.toContain('assets/same-samesame.css');
    expect(w.asked).toContain(two.later[0]);
    // …and a device that never used it does not get it
    const fresh = world();
    fresh.w.site = files(three);
    await fresh.worker(three).hello();
    expect(fresh.w.asked).not.toContain(three.later[0]);
  });

  it('storage that gives errors: everything comes from the server as if there were no worker', async () => {
    const { w, worker } = world();
    w.site = files(one);
    const sw = worker(one);
    w.broken = true;
    await sw.hello();
    expect(await text(await sw.get(one.entry))).toContain(one.id);
    expect(await text(await sw.page())).toContain(one.entry);
    expect((await sw.get('app.webmanifest'))?.status).toBe(200);
    expect((await sw.get(one.later[0]))?.status).toBe(200);
  });
  it('no room for a heavy file of the new release: the release is whole without it, and it is not fetched at every start', async () => {
    const { w, worker } = world();
    w.site = files(one);
    const old = worker(one);
    await old.hello();
    await old.get(one.later[0]);
    w.site = files(two);
    w.full = (u) => u.endsWith('.wasm');
    const sw = worker(two, {});
    await sw.install();
    w.asked = [];
    for (let i = 0; i < 4; i++) await sw.hello();
    expect(w.asked).not.toContain(two.later[0]);
    w.online = false;
    expect(await text(await sw.page())).toContain(two.entry);
  });
});

describe('start without internet: the list of the build', () => {
  const f = (name: string, size = 1000) => ({ name, size });
  it('leaves the heavy and optional files out of the first download, unless the start needs them', () => {
    const big = HEAVY_BYTES + 1;
    const r = sortFiles([f('index.html'), f('session-sw.js'), f('assets/index-a.js', big), f('assets/stage-a.js'), f('assets/font-a.woff2'), f('assets/font-a.woff'), f('assets/engine-a.wasm'), f('assets/transformers.web-a.js'), f('assets/ort-a.mjs'), f('assets/parts-a.bin'), f('assets/Editor-a.js', big), f('assets/page-a.js'), f('THIRD_PARTY_LICENSES.txt')], new Set(['assets/index-a.js']), new Set(['assets/page-a.js']));
    expect(r.shell.sort()).toEqual(['assets/font-a.woff2', 'assets/index-a.js', 'assets/stage-a.js']);
    expect(r.later).toHaveLength(7);
  });
  it('fails the build when the worker has no place for the list', () => {
    expect(SOURCE).toContain(WORKER_MARK);
    expect(() => writeWorker('nothing here', one)).toThrow();
  });
});
