/*
 * clearsky-music-jukebox M13 (session library) service worker: a THIN PIPE from `<audio src=".../session/<sid>">` to
 * the page's session byte cache. Registered ONLY while the session-library flag is on (src/together/bytes/flag.ts);
 * unregistered when it is turned off. It answers nothing else: every other request goes to the network as usual.
 *
 * Per request it opens a MessageChannel to the page that made it and sends { t: 'jb-open', sid, range }. The page
 * answers { t: 'head', status, headers } (the Range math lives in the page, src/together/bytes/range.ts), then serves
 * { t: 'pull' } with { t: 'bytes', bytes } until { t: 'end' }. A cancelled body (the element seeked away) sends
 * { t: 'cancel' }. No bytes are ever stored here.
 */
const VERSION = 1;
const PREFIX = new URL('session/', self.registration.scope).pathname;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(PREFIX)) return;
  const sid = decodeURIComponent(url.pathname.slice(PREFIX.length));
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(sid)) return;
  e.respondWith(serve(e, sid));
});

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
