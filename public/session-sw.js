/*
 * clearsky-music-jukebox service worker. One worker can hold the address, so it does two things:
 *
 * 1. SESSION SONGS (M13): a THIN PIPE from `<audio src=".../session/<sid>">` to the page's session byte cache. Per
 *    request it opens a MessageChannel to the page that made it and sends { t: 'jb-open', sid, range }. The page answers
 *    { t: 'head', status, headers } (the Range math lives in the page, src/together/bytes/range.ts), then serves
 *    { t: 'pull' } with { t: 'bytes', bytes } until { t: 'end' }. A cancelled body (the element seeked away) sends
 *    { t: 'cancel' }. No bytes of a song are ever stored here.
 * 2. START WITHOUT INTERNET (2027-01-01), in a production build only: the build writes its list of files into BUILD
 *    (scripts/pwaShell.ts); in the dev server BUILD stays null and only the pipe is there.
 *    - One cache per release. It is filled after the page has loaded and is whole once the page (index.html) is in it.
 *    - Storage that fails or is full never stops a file that the server has.
 *    - The page: network first with a short limit, then the newest whole release. Files with a hash: any kept release.
 *    - A release is deleted only when every open page has answered and none of them runs it.
 *    - A new worker takes over only when every open page has answered that no song runs through the pipe.
 *    The address is shared with other apps, and the app's models have a cache of their own: only names that start with
 *    RELEASES are ever listed or deleted.
 */
const VERSION = 1;
const BUILD = null;
const SCOPE = new URL(self.registration.scope).pathname;
const PREFIX = new URL('session/', self.registration.scope).pathname;
const RELEASES = 'clearsky-music-jukebox-app-';
const CACHE = BUILD && RELEASES + BUILD.id;
const PAGE_LIMIT_MS = 2500;
const ANSWER_LIMIT_MS = 3000;

self.addEventListener('install', (e) => {
  // The first worker starts at once (a session may be waiting for its pipe); the files follow when the page asks.
  if (!BUILD || !self.registration.active) return void self.skipWaiting();
  e.waitUntil(fill().catch(() => {}).then(takeOver).catch(() => {}));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// A page has loaded: get the files that are still missing, then tidy up (or take over, if this worker still waits).
self.addEventListener('message', (e) => {
  if (!BUILD || !e.data || e.data.t !== 'jb-hello') return;
  e.waitUntil(fill().catch(() => {}).then(e.data.waiting ? takeOver : tidy).catch(() => {}));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(PREFIX)) return BUILD && appFile(e, url);
  const sid = decodeURIComponent(url.pathname.slice(PREFIX.length));
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(sid)) return;
  e.respondWith(serve(e, sid));
});

/* ---------------- start without internet ---------------- */

function appFile(e, url) {
  if (e.request.method !== 'GET' || e.request.headers.has('range') || !url.pathname.startsWith(SCOPE)) return;
  const name = url.pathname.slice(SCOPE.length);
  if (name === '' || name === 'index.html') {
    if (e.request.mode === 'navigate') e.respondWith(page(e));
  } else if (name.startsWith('assets/')) e.respondWith(hashed(e, name));
  else if (BUILD.shell.includes(name) || BUILD.later.includes(name)) e.respondWith(plain(e, name));
}

/** The kept releases, newest first (the build's time is in the name). */
const releases = async () => (await caches.keys()).filter((n) => n.startsWith(RELEASES)).sort().reverse();

/** The file `name` ('' = the page) of this release, or else of the newest other one that has it. */
async function kept(name) {
  // (asked by its address alone: who asks, and how, does not change a file)
  const at = (cacheName) => caches.match(SCOPE + name, { cacheName, ignoreVary: true });
  const own = name && (await at(CACHE));
  if (own) return own;
  for (const n of await releases()) {
    const hit = await at(n);
    if (hit) return hit;
  }
  return null;
}

/** The newest page when the network answers in time, else the newest whole release. */
async function page(e) {
  // (no-cache: a page from the browser's own cache could name files that are gone from the server)
  const online = fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }).then((r) => (r.ok && !r.redirected ? r : null));
  online.catch(() => {});
  let timer;
  const late = new Promise((resolve) => (timer = setTimeout(resolve, PAGE_LIMIT_MS, null)));
  const fast = await Promise.race([online.catch(() => null), late]);
  clearTimeout(timer);
  if (fast) return fast;
  return (await kept('').catch(() => null)) || (await online.catch(() => null)) || fetch(e.request);
}

async function hashed(e, name) {
  return (await kept(name).catch(() => null)) || fromNetwork(e, name);
}

/** Files without a hash in their name (icons, the manifest, the licences): the server's, else ours. */
async function plain(e, name) {
  try {
    const r = await fromNetwork(e, name);
    if (r.ok) return r;
    return (await kept(name).catch(() => null)) || r;
  } catch (err) {
    const hit = await kept(name).catch(() => null);
    if (hit) return hit;
    throw err;
  }
}

/** From the server; a heavy file of this release is kept on its first use (so never more than the release's own list). */
async function fromNetwork(e, name) {
  const r = await fetch(e.request);
  if (r.ok && BUILD.later.includes(name)) {
    const copy = r.clone();
    e.waitUntil(caches.open(CACHE).then((c) => c.put(SCOPE + name, copy)).catch(() => {})); // (no room: it is fetched again)
  }
  return r;
}

let filling = null;
const fill = () => (filling ||= fillOnce().finally(() => (filling = null)));

async function fillOnce() {
  const cache = await caches.open(CACHE);
  if (await cache.match(SCOPE)) return; // whole
  const have = new Set((await cache.keys()).map((r) => new URL(r.url).pathname.slice(SCOPE.length)));
  // A heavy part this device used in the release before is used here too: it comes along.
  const stem = (n) => n.replace(/-[\w-]{8}(\.\w+)$/, '$1');
  const used = new Set();
  for (const n of await releases()) for (const r of await (await caches.open(n)).keys()) used.add(stem(new URL(r.url).pathname.slice(SCOPE.length)));
  const todo = BUILD.shell.filter((n) => !have.has(n));
  const get = async (n) => {
    let r = n.startsWith('assets/') ? await kept(n) : null; // (same hash = same bytes: not fetched again)
    r ||= await fetch(SCOPE + n, { priority: 'low', ...(n.startsWith('assets/') ? {} : { cache: 'no-cache' }) });
    if (!r.ok) throw new Error(n + ': ' + r.status);
    await cache.put(SCOPE + n, r);
  };
  const one = async () => {
    for (let n = todo.shift(); n !== undefined; n = todo.shift()) await get(n);
  };
  await Promise.all([one(), one(), one()]);
  // The page last, and only the page of THIS release (a server in the middle of a release can hand out the other one).
  const r = await fetch(SCOPE, { cache: 'no-cache' });
  if (!r.ok || !(await r.clone().text()).includes(BUILD.entry)) throw new Error('the page is of another release');
  await cache.put(SCOPE, r);
  // The rest after that, and once only: with no room for it the release is whole all the same (it is kept on its first use too).
  // A feature that was opened comes as a whole, also with parts it did not have before; any other file by its own name.
  const doors = BUILD.doors || [];
  const late = new Set(doors.filter((d) => used.has(stem(d[0]))).flat());
  const behind = new Set(doors.flat());
  for (const n of BUILD.later) if ((late.has(n) || (!behind.has(n) && used.has(stem(n)))) && !have.has(n)) await get(n).catch(() => {});
}

/** Every open page of this app: which start file it runs, and whether session songs run through the pipe. Null when one
 *  does not answer (asleep, or from before this worker): then nothing may be deleted or replaced. */
async function pages() {
  // (the address is shared: windows of other apps are not ours to ask)
  const all = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((c) => new URL(c.url).pathname.startsWith(SCOPE));
  const said = await Promise.all(
    all.map((c) => {
      const ch = new MessageChannel();
      const answer = opened(ch.port1, ANSWER_LIMIT_MS);
      c.postMessage({ t: 'jb-page' }, [ch.port2]);
      return answer.finally(() => ch.port1.close());
    }),
  );
  return said.every(Boolean) ? said : null;
}

async function takeOver() {
  const open = await pages();
  if (open && open.every((p) => !p.busy)) await self.skipWaiting();
}

async function tidy() {
  const names = await releases();
  if (names.every((n) => n === CACHE)) return;
  const open = await pages();
  if (!open) return;
  let whole = false; // the newest whole release stays: it is what opens without internet
  for (const n of names) {
    const c = await caches.open(n);
    const first = !whole && !!(await c.match(SCOPE));
    whole ||= first;
    if (n === CACHE || first) continue;
    const inUse = await Promise.all(open.map((p) => c.match(SCOPE + p.entry)));
    if (!inUse.some(Boolean)) await caches.delete(n);
  }
}

/* ---------------- session songs ---------------- */

async function pageFor(e) {
  if (e.clientId) {
    const c = await self.clients.get(e.clientId);
    if (c) return c;
  }
  const all = await self.clients.matchAll({ type: 'window' });
  return all.find((c) => c.focused) || all[0] || null;
}

function opened(port, ms) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    port.onmessage = (m) => {
      clearTimeout(t);
      resolve(m.data);
    };
  });
}

async function serve(e, sid) {
  const client = await pageFor(e);
  if (!client) return new Response('no page', { status: 503 });
  const ch = new MessageChannel();
  const port = ch.port1;
  const head = opened(port, 15000);
  client.postMessage({ t: 'jb-open', v: VERSION, sid, range: e.request.headers.get('range') }, [ch.port2]);
  const h = await head;
  if (!h || h.t !== 'head') {
    port.close();
    return new Response('the page did not answer', { status: 504 });
  }
  if (h.status !== 200 && h.status !== 206) {
    port.close();
    return new Response(null, { status: h.status, headers: h.headers });
  }
  let waiting = null;
  port.onmessage = (m) => {
    const w = waiting;
    waiting = null;
    if (w) w(m.data);
  };
  const body = new ReadableStream({
    async pull(ctrl) {
      const next = new Promise((resolve) => (waiting = resolve));
      port.postMessage({ t: 'pull' });
      const m = await next;
      if (!m || m.t === 'end') {
        port.close();
        ctrl.close();
      } else if (m.t === 'bytes') ctrl.enqueue(new Uint8Array(m.bytes));
      else {
        port.close();
        ctrl.error(new Error(m.why || 'read failed'));
      }
    },
    cancel() {
      try {
        port.postMessage({ t: 'cancel' });
      } catch (_) {
        // closed
      }
      port.close();
    },
  });
  return new Response(body, { status: h.status, headers: h.headers });
}
