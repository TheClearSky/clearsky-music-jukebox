import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PeerRoom } from '@theclearsky/easy-peer-room';

// sound.set writes localStorage; the session library reads sessionStorage (both stubs; made-up data only).
const g = globalThis as unknown as Record<string, unknown>;
const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k) };
};
g.localStorage ??= mem();
g.sessionStorage ??= mem();
g.window ??= globalThis;

const { roomImpulse, ROOM_SEED } = await import('@/player/fx');
const { reverbSeconds, presetValues, sound, FLAT } = await import('@/player/sound');
const { manifestFor } = await import('@/together/bytes/blocks');
const { canPlayHere, checkManifest, manifestDigest, wholeHashOf } = await import('@/together/library/verify');
const { prepareShare } = await import('@/together/library/share');
const { LibUpSchema, LibDownSchema, KEY_MAX } = await import('@/together/library/protocol');
const { SessionIndex } = await import('@/together/library/sessionIndex');
const { attachSessionLibrary } = await import('@/together/library/attach');
const { sessionTrackOf } = await import('@/together/library/remotePlay');
const { hasP11, P11, P11_PRESETS, POWERS, PRESET_POWERS, soundEditDecision } = await import('@/together/powers');
const { RowSchema, QueueHeadSchema, REMOTE_MAX_CHARS, TRACK_KEY_MAX, PAGE_ROWS } = await import('@/together/protocol');
const { pageOf, remoteRows, findRows } = await import('@/together/remoteQueue');
const { trackKeyOf } = await import('@/library/identity');
const { emptyQueue, playFrom } = await import('@/player/queue');
const { createCollections } = await import('@/collections/collections');
const { openLibraryDb } = await import('@/library/db');
const { setSessionKeys } = await import('@/player/sessionTrack');
const { hostRules } = await import('@/together/hostRules');

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const bytesOf = (n: number, seed: number) => new Uint8Array(n).map((_, i) => (i * seed + (i >> 7)) & 255);

/* ───────────────────────── deterministic effects ───────────────────────── */
describe('M13 WP-D: every fx node renders the same on every device (seeded reverb room)', () => {
  /** The room exactly as fx.ts built it inline before WP-D (copied verbatim): local songs must sound identical. */
  function before(room: number, rate: number): Float32Array[] {
    const len = Math.round(reverbSeconds(room) * rate);
    const out = [new Float32Array(len), new Float32Array(len)];
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296) * 2 - 1;
    for (let c = 0; c < 2; c++) {
      const d = out[c];
      for (let i = 0; i < len; i++) {
        const t = i / len;
        d[i] = rnd() * Math.exp(-6.9 * t) * Math.min(1, i / (0.008 * rate));
      }
    }
    return out;
  }
  it('the same seed gives an identical buffer (twice, and as before WP-D for every room / rate tried)', () => {
    for (const [room, rate] of [[0.5, 48000], [0.75, 44100], [0, 48000], [1, 96000], [0.3, 22050]] as const) {
      const a = roomImpulse(room, rate);
      const b = roomImpulse(room, rate);
      expect(Buffer.from(a[0].buffer).equals(Buffer.from(b[0].buffer))).toBe(true);
      expect(Buffer.from(a[1].buffer).equals(Buffer.from(b[1].buffer))).toBe(true);
      const old = before(room, rate);
      expect(Buffer.from(a[0].buffer).equals(Buffer.from(old[0].buffer))).toBe(true);
      expect(Buffer.from(a[1].buffer).equals(Buffer.from(old[1].buffer))).toBe(true);
      expect(a[0].length).toBe(Math.round(reverbSeconds(room) * rate));
    }
    expect(ROOM_SEED).toBe(12345);
  });
  it('another seed gives another room (the seed is what makes it the same); the channels differ (stereo)', () => {
    const a = roomImpulse(0.5, 48000);
    const c = roomImpulse(0.5, 48000, 777);
    expect(Buffer.from(a[0].buffer).equals(Buffer.from(c[0].buffer))).toBe(false);
    expect(Buffer.from(a[0].buffer).equals(Buffer.from(a[1].buffer))).toBe(false);
  });
  it('no fx / pitch code draws Math.random', () => {
    for (const f of ['fx.ts', 'pitchCore.ts', 'pitch.worklet.ts']) expect(readFileSync(join('src/player', f), 'utf8')).not.toMatch(/Math\.random/);
  });
});

/* ───────────────────────── verify a source against its row ───────────────────────── */
describe('M13 WP-D: a source is checked against its session-library row', () => {
  it('manifest: size, type, block count and the manifest digest (mh) must match the row', async () => {
    const file = new Blob([bytesOf(300_000, 7)], { type: 'audio/ogg' });
    const m = await manifestFor('sid0000001', file, 'audio/ogg', 64 * 1024);
    const mh = await manifestDigest(m.hashes);
    const row = { sid: 'sid0000001', size: file.size, mime: 'audio/ogg', mh };
    expect(await checkManifest(m, row)).toEqual({ ok: true });
    expect(await checkManifest(m, { ...row, mh: undefined })).toEqual({ ok: true }); // an older row: size + type only
    expect(await checkManifest(m, { ...row, size: file.size + 1 })).toEqual({ ok: false, why: 'size' });
    expect(await checkManifest(m, { ...row, mime: 'audio/mpeg' })).toEqual({ ok: false, why: 'manifest' });
    expect(await checkManifest({ ...m, hashes: [...m.hashes.slice(0, -1), 'f'.repeat(64)] }, row)).toEqual({ ok: false, why: 'manifest' });
    expect(await checkManifest({ ...m, hashes: m.hashes.slice(1) }, row)).toEqual({ ok: false, why: 'manifest' });
    expect(await checkManifest({ ...m, sid: 'other00001' }, row)).toEqual({ ok: false, why: 'manifest' });
  });
  it('the share pass puts mh in the row; the index carries it to every member', async () => {
    const p = await prepareShare({ blob: new Blob([bytesOf(200_000, 3)], { type: 'audio/ogg' }), title: 'Glass Lantern', artist: 'Kestrel Vane', ms: 200_000, name: 'x.opus' }, { ref: 'snd-owner1', ver: 1 }, 64 * 1024);
    expect(p.row.mh).toBe(await manifestDigest(p.manifest.hashes));
    const idx = new SessionIndex();
    idx.share('m1', [p.row]);
    expect(idx.rows()[0].src[0].mh).toBe(p.row.mh);
    expect(LibUpSchema.safeParse({ t: 'share', v: 1, id: 1, rows: [{ ...p.row, mh: 'xyz' }] }).success).toBe(false);
  });
  it('whole-file hash: one digest or streamed, both equal node SHA-256', async () => {
    const b = bytesOf(1_200_000, 11);
    const blob = new Blob([b]);
    expect(await wholeHashOf(blob)).toBe(sha(b));
    expect(await wholeHashOf(blob, 1000, 64 * 1024)).toBe(sha(b));
  });
  it('F2: canPlayType says no -> unplayable; unknown types are left to the element', () => {
    const chrome = (t: string) => (/opus|mpeg|flac|wav/.test(t) ? 'probably' : '');
    const oldSafari = (t: string) => (t === 'audio/mpeg' ? 'maybe' : '');
    expect(canPlayHere(chrome, 'audio/ogg', 'opus')).toBe(true);
    expect(canPlayHere(oldSafari, 'audio/ogg', 'opus')).toBe(false);
    expect(canPlayHere(oldSafari, 'audio/mpeg', 'mp3')).toBe(true);
    expect(canPlayHere(oldSafari, 'application/octet-stream')).toBe(true);
    expect(canPlayHere(null, 'audio/ogg', 'opus')).toBe(true);
  });
  it('sessionTrackOf: a library row + source -> the player\'s SessionTrack (no folder, no file key)', () => {
    const src = { sid: 'sid0000009', owner: 'h', hash: 'b'.repeat(64), mh: 'c'.repeat(64), size: 9, mime: 'audio/ogg', codec: 'opus', snd: { ref: 'snd-h1', ver: 4 } };
    const t = sessionTrackOf({ key: 'k|t|1', title: 'T', artist: 'A', ms: 1000, src: [src] }, src, 'Desk PC');
    expect(t).toMatchObject({ sid: 'sid0000009', trackKey: 'k|t|1', owner: 'h', ownerName: 'Desk PC', hash: src.hash, mh: src.mh, snd: { ref: 'snd-h1', ver: 4 } });
    expect('folderId' in t || 'fileKey' in t).toBe(false);
  });
});

/* ───────────────────────── P11 ───────────────────────── */
describe('M13 WP-D: P11 "change the sound" (enforced on the host, out of the presets)', () => {
  it('tiers: the exception wins, then the session switch; default = the host only; in no preset', () => {
    expect(hasP11()).toBe(false);
    expect(hasP11(true)).toBe(true);
    expect(hasP11(true, false)).toBe(false);
    expect(hasP11(null, true)).toBe(true);
    expect(P11_PRESETS).toEqual([]);
    expect((POWERS as readonly string[]).includes(P11)).toBe(false);
    for (const ps of Object.values(PRESET_POWERS)) expect((ps as readonly string[]).includes(P11)).toBe(false);
    const ctx = { from: 'g1', host: 'h', members: ['h', 'g1'], p11: false, ownerKnown: true };
    expect(soundEditDecision(ctx)).toEqual({ ok: false, reason: 'not-allowed', need: 'P11' });
    expect(soundEditDecision({ ...ctx, p11: true })).toEqual({ ok: true });
    expect(soundEditDecision({ ...ctx, from: 'h' })).toEqual({ ok: true });
    expect(soundEditDecision({ ...ctx, from: 'x', p11: true })).toEqual({ ok: false, reason: 'not-allowed' });
    expect(soundEditDecision({ ...ctx, p11: true, ownerKnown: false })).toEqual({ ok: false, reason: 'not-found' });
  });
  it('protocol: sndset / unp up, need P11 on an ack, p11 on a head; bad values dropped', () => {
    expect(LibUpSchema.safeParse({ t: 'sndset', v: 1, id: 1, owner: 'm1', ref: 'snd-abc1', sound: presetValues('slowed') }).success).toBe(true);
    expect(LibUpSchema.safeParse({ t: 'sndset', v: 1, id: 1, owner: 'm1', ref: 'snd-abc1', sound: { speed: 9 } }).success).toBe(false);
    expect(LibUpSchema.safeParse({ t: 'unp', v: 1, sid: 'sid0000001', why: 'format' }).success).toBe(true);
    expect(LibUpSchema.safeParse({ t: 'unp', v: 1, sid: 'sid0000001', why: 'bored' }).success).toBe(false);
    expect(LibDownSchema.safeParse({ t: 'ack', v: 1, id: 4, ok: false, took: [], refused: [], need: 'P11' }).success).toBe(true);
    expect(LibDownSchema.safeParse({ t: 'head', v: 1, rev: 1, total: 1, p10: true, songMax: null, waitingMax: null, shared: 0, waiting: 0, p11: false }).success).toBe(true);
  });

  /* A minimal fake room (as m13-library.test.ts): every member's library in one process, messages through zod. */
  type Handler = (d: unknown, from: { memberId: string; peerId: string; name: string; viaRelay: boolean }) => void;
  type Schema = { safeParse(d: unknown): { success: boolean; data?: unknown } };
  class Net {
    rooms = new Map<string, Room>();
    owner = 'host';
    sent: { ch: string; t: string; from: string; to: string }[] = [];
    members() {
      return Object.fromEntries([...this.rooms.values()].map((r) => [r.id, { id: r.id, name: r.name }]));
    }
    touch() {
      for (const r of this.rooms.values()) for (const l of [...r.subs]) l();
    }
  }
  class Room {
    subs = new Set<() => void>();
    handlers = new Map<string, Set<Handler>>();
    constructor(public net: Net, public id: string, public name: string) {
      net.rooms.set(id, this);
    }
    get me() {
      return this.id;
    }
    getSnapshot() {
      const members = this.net.members();
      return { me: { memberId: this.id }, status: { kind: 'in-room' }, room: { owner: this.net.owner, members }, online: new Set(Object.keys(members)) };
    }
    subscribe(l: () => void) {
      this.subs.add(l);
      return () => void this.subs.delete(l);
    }
    channel(name: string, schema: Schema) {
      const hs = this.handlers.get(name) ?? new Set<Handler>();
      this.handlers.set(name, hs);
      return {
        name,
        send: (d: unknown, to?: string | readonly string[]) => {
          if (!schema.safeParse(d).success) throw new Error('schema');
          const targets = to === undefined ? [...this.net.rooms.keys()].filter((k) => k !== this.id) : typeof to === 'string' ? [to] : [...to];
          for (const t of targets) {
            const r = this.net.rooms.get(t);
            if (!r) continue;
            const raw = JSON.parse(JSON.stringify(d));
            this.net.sent.push({ ch: name, t: (d as { t: string }).t, from: this.id, to: t });
            setTimeout(() => {
              const p = schema.safeParse(raw);
              if (p.success) for (const h of r.handlers.get(name) ?? []) h(p.data, { memberId: this.id, peerId: this.id, name: this.name, viaRelay: false });
            }, 0);
          }
          return targets.length > 0;
        },
        on: (h: Handler) => (hs.add(h), () => void hs.delete(h)),
        close: () => hs.clear(),
      };
    }
    inject(name: string, to: string, d: unknown) {
      for (const h of this.net.rooms.get(to)!.handlers.get(name) ?? []) h(d, { memberId: this.id, peerId: this.id, name: this.name, viaRelay: false });
    }
  }
  const tick = (ms = 120) => new Promise((r) => setTimeout(r, ms));
  const item = (title: string, seed: number) => ({ blob: new Blob([bytesOf(3000, seed)], { type: 'audio/ogg' }), title, artist: 'Kestrel Vane', ms: 200_000, name: `${title}.opus` });

  it('wired: a guest edit is refused (need P11), allowed by an exception, and changes the OWNER\'s settings on the owner', async () => {
    hostRules.setPreset('dj');
    sound.set(FLAT);
    const net = new Net();
    const rh = new Room(net, 'host', 'Desk PC');
    const ra = new Room(net, 'ga', 'Pocket');
    const rb = new Room(net, 'gb', 'Tablet');
    const H = await attachSessionLibrary(rh as unknown as PeerRoom, 'host', null, () => {});
    const A = await attachSessionLibrary(ra as unknown as PeerRoom, 'guest', null, () => {});
    const B = await attachSessionLibrary(rb as unknown as PeerRoom, 'guest', null, () => {});
    net.touch();
    await tick();
    await H.share([item('Copper Harbour', 3)]);
    await A.share([item('Salt Choir', 5)]);
    await tick();
    await A.loadAll();
    await B.loadAll();
    const hostSrc = B.list().rows.find((r) => r.title === 'Copper Harbour')!.src[0];
    const aSrc = B.list().rows.find((r) => r.title === 'Salt Choir')!.src[0];
    expect(B.head()?.p11).toBe(false);

    // 1. refused: the host only by default (P11 in no preset)
    const no = await B.editSound('host', hostSrc.snd.ref, { ...FLAT, reverb: 0.6, preset: 'custom' });
    expect(no).toMatchObject({ ok: false, need: 'P11' });
    expect(sound.get().reverb).toBe(0);
    // 2. allowed by a per-guest exception: the host's own settings change (it owns that song)
    H.setGuestP11('gb', true);
    await tick();
    expect(B.head()?.p11).toBe(true);
    expect(A.head()?.p11).toBe(false);
    const yes = await B.editSound('host', hostSrc.snd.ref, { ...FLAT, reverb: 0.6, preset: 'custom' });
    expect(yes).toEqual({ ok: true });
    expect(sound.get()).toMatchObject({ reverb: 0.6, preset: 'custom' });
    // 3. a guest-owned song: the host forwards the edit to the OWNER (jb.lib.snd set, from the host), the owner applies it
    sound.set(FLAT);
    const before = net.sent.length;
    expect(await B.editSound('ga', aSrc.snd.ref, presetValues('slowed'))).toEqual({ ok: true });
    await tick(30);
    expect(net.sent.slice(before).filter((m) => m.ch === 'jb.lib.snd' && m.t === 'set').map((m) => [m.from, m.to])).toEqual([['host', 'ga']]);
    expect(sound.get()).toMatchObject({ preset: 'slowed', speed: 0.85 });
    // 4. a modified client posing as the host: a 'set' of A's ref from B straight to A is dropped
    sound.set(FLAT);
    rb.inject('jb.lib.snd', 'ga', { t: 'set', v: 1, ref: aSrc.snd.ref, ver: 9, sound: presetValues('nightcore') });
    await tick(30);
    expect(sound.get().preset).toBe('flat');
    // 5. an unknown owner / ref: not found; the session switch gives P11 to every guest
    expect(await B.editSound('ga', 'snd-nobody1', FLAT)).toMatchObject({ ok: false });
    expect(await A.editSound('host', hostSrc.snd.ref, FLAT)).toMatchObject({ ok: false, need: 'P11' });
    H.setSoundRule({ p11: true });
    expect(await A.editSound('host', hostSrc.snd.ref, FLAT)).toEqual({ ok: true });
    // F2 report: the host records who cannot play what
    B.reportUnplayable(aSrc.sid, 'format');
    await tick(30);
    expect(H.unplayable()).toEqual({ [aSrc.sid]: { gb: 'format' } });
    for (const x of [H, A, B]) await x.end();
    sound.set(FLAT);
  });
});

/* ───────────────────────── M12: long trackKeys ───────────────────────── */
describe('M12 fix: a trackKey can be ~3 000 characters (RowSchema capped it at 200)', () => {
  const longKey = trackKeyOf('Ensemble & '.repeat(30).slice(0, 300), ('Very long made-up title & ' as string).repeat(12).slice(0, 300), 200_000);
  it('a real long key is far over 200 characters and passes the row schema; over the cap does not', () => {
    const huge = 'w'.repeat(2900);
    expect(longKey.length).toBeGreaterThan(200);
    const row = { key: huge, title: 'T', artist: 'A', dur: 100, part: 'list' as const };
    expect(RowSchema.safeParse(row).success).toBe(true);
    expect(RowSchema.safeParse({ ...row, key: 'w'.repeat(TRACK_KEY_MAX + 1) }).success).toBe(false);
    expect(TRACK_KEY_MAX).toBe(KEY_MAX);
  });
  it('rows keep the key verbatim (no cut), and pages / heads / search answers stay under the cap', () => {
    const ids = Array.from({ length: 60 }, (_, i) => `f\u0000${i}.opus`);
    const keyOf = (i: number) => `${'k'.repeat(2990)}|${i}`;
    const info = (id: string) => ({ key: keyOf(Number(id.split('\u0000')[1].split('.')[0])), title: 'x'.repeat(300), artist: 'y'.repeat(300), dur: 100 });
    const q = playFrom(emptyQueue(), ids, 0);
    const rows = remoteRows(q, info);
    expect(rows[0].key).toBe(keyOf(0));
    const head = pageOf(rows, 0, PAGE_ROWS, REMOTE_MAX_CHARS - 400, 400);
    expect(head.length).toBeGreaterThan(0);
    expect(QueueHeadSchema.safeParse({ rev: 1, total: rows.length, label: 'L', counts: { now: 1, again: 0, added: 0, list: 59 }, head }).success).toBe(true);
    const found = findRows(ids, info, new Set());
    expect(found.songs.length).toBeLessThan(30);
    expect(found.more).toBe(true);
    expect(JSON.stringify(found).length).toBeLessThan(REMOTE_MAX_CHARS);
  });
});

/* ───────────────────────── likes (Q6 A) ───────────────────────── */
describe('M13 WP-D: a like of a session song lands in this listener\'s own likes, marked "in a session"', () => {
  it('marked while the player holds that session song; an ordinary like is not', async () => {
    const name = `test-m13d-${Math.random()}`;
    const c = createCollections(() => openLibraryDb(name));
    await c.load();
    setSessionKeys(['kestrel vane|harbour s1|45']);
    await c.toggleLike('kestrel vane|harbour s1|45');
    setSessionKeys([]);
    await c.toggleLike('nova reed|paper comets|50');
    const db = await openLibraryDb(name);
    expect(await db.get('likes', 'kestrel vane|harbour s1|45')).toMatchObject({ inSession: true });
    expect((await db.get('likes', 'nova reed|paper comets|50'))?.inSession).toBeUndefined();
    expect((await db.getAll('events')).map((e) => [e.type, e.b ?? null])).toEqual([['like', 'session'], ['like', null]]);
  });
});

/* ───────────────────────── flag off ───────────────────────── */
describe('M13 WP-D flag off: nothing changes', () => {
  it('the session play code is only reachable from the lazy library chunk; the player never imports Listen together', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else if (/\.tsx?$/.test(e.name) && !d.includes('__tests__')) files.push(join(d, e.name));
      }
    };
    walk('src');
    const importers = files.filter((f) => /from '\.\/remotePlay'|library\/remotePlay'/.test(readFileSync(f, 'utf8')));
    // WP-E: the sync engine (library/sync.ts) uses it too; it is itself imported only by the lazy library attach.
    expect(importers.map((f) => f.replace(/\\/g, '/')).sort()).toEqual(['src/together/library/attach.ts', 'src/together/library/sync.ts', 'src/together/ui/session/RemoteQueue.tsx', 'src/together/ui/session/SessionPage.tsx']);
    // WP-H: the session page is a lazy chunk of its own (only `import()` reaches it).
    expect(files.filter((f) => /^import [^;]*SessionPage'/m.test(readFileSync(f, 'utf8')))).toEqual([]);
    const syncImporters = files.filter((f) => /from '\.\/sync'|library\/sync'/.test(readFileSync(f, 'utf8')));
    expect(syncImporters.map((f) => f.replace(/\\/g, '/'))).toEqual(['src/together/library/attach.ts']);
    const player = readFileSync('src/player/player.ts', 'utf8');
    expect(player).not.toMatch(/from '@\/together\//);
    expect(readFileSync('src/player/sessionTrack.ts', 'utf8')).not.toMatch(/^import (?!type)/m);
    // session.ts still loads the library only in the flag branch (WP-C's guard), never the play code itself.
    expect(readFileSync('src/together/session.ts', 'utf8')).not.toMatch(/remotePlay\b/);
  });
});
