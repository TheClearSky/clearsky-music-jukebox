// A Nostr relay on this machine, for the browser tests only (never for real use): the two test browsers find each other
// through it, and the session's message bus runs over it, so the tests need no public relay and no internet.
//
// It speaks the part of NIP-01 that easy-peer-room and Trystero use: ["EVENT", e] (kept for a minute and handed to every
// matching subscription), ["REQ", id, ...filters] with `kinds`, `#x` and `since` (the kept events that match, then
// "EOSE"), and ["CLOSE", id]. It checks no signatures: the payloads are encrypted by the room code anyway.
//
//   node e2e/relay.mjs [port]           (default 7777; prints "relay ready ws://127.0.0.1:<port>")
import { WebSocketServer } from 'ws';

const KEEP_S = 60;
const port = Number(process.argv[2] ?? process.env.E2E_RELAY_PORT ?? 7777);

/** @type {{ e: Record<string, unknown> & { kind: number; tags: string[][]; created_at: number; id: string }, at: number }[]} */
let kept = [];
/** @type {Map<import('ws').WebSocket, Map<string, Record<string, unknown>[]>>} */
const subs = new Map();

function matches(e, f) {
  if (Array.isArray(f.kinds) && !f.kinds.includes(e.kind)) return false;
  if (typeof f.since === 'number' && e.created_at < f.since) return false;
  for (const [k, want] of Object.entries(f)) {
    if (!k.startsWith('#') || !Array.isArray(want)) continue;
    const tag = k.slice(1);
    if (!e.tags.some((t) => t[0] === tag && want.includes(t[1]))) return false;
  }
  return true;
}

const wss = new WebSocketServer({ host: '127.0.0.1', port, maxPayload: 256 * 1024 });
wss.on('connection', (ws) => {
  subs.set(ws, new Map());
  ws.on('close', () => subs.delete(ws));
  ws.on('message', (raw) => {
    let m;
    try {
      m = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!Array.isArray(m)) return;
    if (m[0] === 'EVENT' && m[1] && typeof m[1] === 'object') {
      const e = m[1];
      if (typeof e.kind !== 'number' || !Array.isArray(e.tags) || typeof e.id !== 'string') return;
      const now = Date.now();
      kept = kept.filter((x) => now - x.at < KEEP_S * 1000);
      kept.push({ e, at: now });
      ws.send(JSON.stringify(['OK', e.id, true, '']));
      for (const [peer, mine] of subs)
        for (const [id, filters] of mine) if (filters.some((f) => matches(e, f))) peer.send(JSON.stringify(['EVENT', id, e]));
    } else if (m[0] === 'REQ' && typeof m[1] === 'string') {
      const filters = m.slice(2).filter((f) => f && typeof f === 'object');
      subs.get(ws)?.set(m[1], filters);
      for (const { e } of kept) if (filters.some((f) => matches(e, f))) ws.send(JSON.stringify(['EVENT', m[1], e]));
      ws.send(JSON.stringify(['EOSE', m[1]]));
    } else if (m[0] === 'CLOSE' && typeof m[1] === 'string') subs.get(ws)?.delete(m[1]);
  });
});
wss.on('listening', () => console.log(`relay ready ws://127.0.0.1:${port}`));
