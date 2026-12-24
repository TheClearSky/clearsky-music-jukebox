import 'fake-indexeddb/auto';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PeerRoom } from '@theclearsky/easy-peer-room';
import { manifestFor } from '@/together/bytes/blocks';
import { trackKeyOf } from '@/library/identity';
import { DEFAULT_RULE, DEFAULT_SHARE_RULE, hasP10, P10, POWERS, PRESET_POWERS, ruleOf, SHARE_CAPS_Q2, shareDecision } from '@/together/powers';
import { LIB_FIND_MAX, LIB_MAX_CHARS, LibDownSchema, LibSndSchema, LibUpSchema, MAX_SOURCES, SHARE_BATCH, type LibDown, type ShareRow } from '@/together/library/protocol';
import { applyDelta, applyRows, emptyLibCache, keyOfRow, ownersOf, SessionIndex, type LibCache } from '@/together/library/sessionIndex';
import { Sha256 } from '@/together/library/sha256';
import { blockFor, formatOf, hashForShare, prepareShare } from '@/together/library/share';
import { WholeConsent, WholeGrants } from '@/together/library/whole';
import { attachSessionLibrary, shareRuleFromKnobs, type SessionLibrary } from '@/together/library/attach';
import { hostRules } from '@/together/hostRules';

// Made-up songs only.
const H = (c: string) => c.repeat(64).slice(0, 64);
let n = 0;
const row = (p: Partial<ShareRow> = {}): ShareRow => ({
  sid: `sid${String(++n).padStart(6, '0')}`,
  title: 'Paper Comets',
  artist: 'Nova Reed',
  ms: 201_000,
  size: 4_000_000,
  mime: 'audio/ogg',
  codec: 'opus',
  container: 'ogg',
  hash: H('a'),
  snd: { ref: 'snd-owner1', ver: 1 },
  ...p,
});
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const json = (x: unknown) => JSON.stringify(x).length;

/* ───────────────────────── schemas ───────────────────────── */
describe('M13 WP-C protocol (zod, size caps, malformed dropped)', () => {
  it('a share message with rows passes; bad sid / hash / unknown t / wrong version are dropped', () => {
    expect(LibUpSchema.safeParse({ t: 'share', v: 1, id: 1, rows: [row()] }).success).toBe(true);
    expect(LibUpSchema.safeParse({ t: 'share', v: 1, id: 1, rows: [row({ sid: 'a/b' })] }).success).toBe(false);
    expect(LibUpSchema.safeParse({ t: 'share', v: 1, id: 1, rows: [row({ hash: 'xyz' })] }).success).toBe(false);
    expect(LibUpSchema.safeParse({ t: 'share', v: 1, id: 1, rows: [] }).success).toBe(false);
    expect(LibUpSchema.safeParse({ t: 'share', v: 2, id: 1, rows: [row()] }).success).toBe(false);
    expect(LibUpSchema.safeParse({ t: 'steal', v: 1, id: 1 }).success).toBe(false);
    expect(LibUpSchema.safeParse('not json').success).toBe(false);
    expect(LibUpSchema.safeParse({ t: 'find', v: 1, id: 1, q: 'x', mode: 'everything' }).success).toBe(false);
    expect(LibUpSchema.safeParse({ t: 'find', v: 1, id: 1, q: 'x', mode: 'whole', member: 'm2' }).success).toBe(true);
  });
  it('every message is capped at LIB_MAX_CHARS: a full batch of long rows is refused by the schema', () => {
    const long = Array.from({ length: SHARE_BATCH }, () => row({ title: 'x'.repeat(300), artist: 'y'.repeat(300), album: 'z'.repeat(300) }));
    expect(json({ t: 'share', v: 1, id: 1, rows: long })).toBeGreaterThan(LIB_MAX_CHARS);
    expect(LibUpSchema.safeParse({ t: 'share', v: 1, id: 1, rows: long }).success).toBe(false);
    expect(LibUpSchema.safeParse({ t: 'share', v: 1, id: 1, rows: Array.from({ length: SHARE_BATCH + 1 }, () => row()) }).success).toBe(false);
    expect(LIB_MAX_CHARS).toBeLessThan(64 * 1024);
  });
  it('down messages: delta / rows / found / ack / head validate; a source list over MAX_SOURCES does not', () => {
    const src = { sid: 'sid0001', owner: 'm1', hash: H('b'), size: 10, mime: 'audio/ogg', snd: { ref: 'snd-x1', ver: 0 } };
    const r = { key: 'nova reed|paper comets|50', title: 'Paper Comets', artist: 'Nova Reed', ms: 200_000, src: [src] };
    const ok: LibDown[] = [
      { t: 'delta', v: 1, from: 0, rev: 1, total: 1, gone: [], upd: [], add: [r] },
      { t: 'rows', v: 1, id: 2, rev: 1, from: 0, total: 1, rows: [r] },
      { t: 'found', v: 1, id: 3, q: 'paper', mode: 'added', rows: [r], songs: [], more: false },
      { t: 'ack', v: 1, id: 4, ok: false, took: [], refused: [{ sid: 'sid0001', why: 'not-allowed' }], need: 'P10' },
      { t: 'head', v: 1, rev: 1, total: 1, p10: true, songMax: null, waitingMax: null, shared: 0, waiting: 0 },
      { t: 'wask', v: 1, from: 'm2', name: 'Pocket' },
      { t: 'wstate', v: 1, member: 'm2', state: 'denied' },
      { t: 'wfind', v: 1, id: 9, q: 'x', from: 'm3' },
    ];
    for (const m of ok) expect(LibDownSchema.safeParse(m).success, m.t).toBe(true);
    expect(LibDownSchema.safeParse({ ...ok[1], rows: [{ ...r, src: Array.from({ length: MAX_SOURCES + 1 }, () => src) }] }).success).toBe(false);
    expect(LibDownSchema.safeParse({ ...ok[3], need: 'P9' }).success).toBe(false);
  });
  it('the sound snapshot message carries the owner settings (SoundSchema)', () => {
    expect(LibSndSchema.safeParse({ t: 'get', v: 1, ref: 'snd-abc1' }).success).toBe(true);
    expect(LibSndSchema.safeParse({ t: 'set', v: 1, ref: 'snd-abc1', ver: 3, sound: { speed: 0.85, reverb: 0.4 } }).success).toBe(true);
    expect(LibSndSchema.safeParse({ t: 'set', v: 1, ref: 'snd-abc1', ver: 3, sound: { speed: 9 } }).success).toBe(false);
    expect(LibSndSchema.safeParse({ t: 'get', v: 1, ref: '../x' }).success).toBe(false);
  });
});

/* ───────────────────────── hashing ───────────────────────── */
describe('M13 WP-C content hash', () => {
  it('the incremental SHA-256 equals node crypto for many sizes and odd split points', () => {
    for (const size of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 4096, 100_003]) {
      const b = new Uint8Array(randomBytes(size));
      const h = new Sha256();
      let o = 0;
      let step = 1;
      while (o < size) (h.update(b.subarray(o, o + step)), (o += step), (step = (step * 7 + 3) % 997 || 1));
      expect(h.hex(), String(size)).toBe(sha(b));
    }
    expect(new Sha256().update(new TextEncoder().encode('abc')).hex()).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
  it('one pass gives the WP-A manifest (same block hashes) and the whole-file hash', async () => {
    const data = new Uint8Array(randomBytes(300_000));
    const blob = new Blob([data], { type: 'audio/ogg' });
    const { manifest, hash } = await hashForShare(blob, 'sidHash01', 'audio/ogg', 65536);
    expect(manifest).toEqual(await manifestFor('sidHash01', blob, 'audio/ogg', 65536));
    expect(hash).toBe(sha(data));
    // Over the in-memory size the streaming JS hash runs instead: the same answer.
    const streamed = await hashForShare(blob, 'sidHash01', 'audio/ogg', 65536, 0);
    expect(streamed.hash).toBe(sha(data));
    expect(streamed.manifest).toEqual(manifest);
  });
  it('blockFor keeps a valid knob and falls back like the byte server', () => {
    expect(blockFor(10_000_000, 262144)).toBe(262144);
    expect(blockFor(10_000_000, 1000)).toBe(1024 * 1024);
    expect(blockFor(10_000_000)).toBe(1024 * 1024);
  });
  it('prepareShare: an index row with no path or file name, the format, the sound ref', async () => {
    const blob = new Blob([new Uint8Array(randomBytes(2000))]);
    const p = await prepareShare({ blob, title: ' Velvet Static ', artist: 'Lumen Fox', album: '', ms: 33_333.4, name: 'C:/private/folder/005 Velvet Static.opus', codec: null }, { ref: 'snd-r1', ver: 2 });
    expect(p.row.title).toBe('Velvet Static');
    expect(p.row.album).toBeUndefined();
    expect(p.row.ms).toBe(33_333);
    expect(p.row).toMatchObject({ mime: 'audio/ogg', codec: 'opus', container: 'ogg', size: 2000, snd: { ref: 'snd-r1', ver: 2 } });
    expect(JSON.stringify(p.row)).not.toMatch(/private|folder|\.opus/);
    expect(p.row.sid).toMatch(/^[a-z0-9]{20}$/);
    expect(p.manifest.sid).toBe(p.row.sid);
    expect(LibUpSchema.safeParse({ t: 'share', v: 1, id: 1, rows: [p.row] }).success).toBe(true);
  });
  it('formatOf: MIME, codec, container from the type or the extension', () => {
    expect(formatOf('a.mp3', '')).toEqual({ mime: 'audio/mpeg', codec: 'mp3', container: 'mpeg' });
    expect(formatOf('a.m4a', 'audio/mp4', 'aac')).toEqual({ mime: 'audio/mp4', codec: 'aac', container: 'mp4' });
    expect(formatOf('a.flac', 'audio/flac')).toEqual({ mime: 'audio/flac', codec: 'flac', container: 'flac' });
    expect(formatOf(undefined, 'audio/wav')).toEqual({ mime: 'audio/wav', container: 'wav' });
    expect(formatOf('x', '').mime).toBe('application/octet-stream');
  });
});

/* ───────────────────────── the index ───────────────────────── */
describe('M13 WP-C session index: share / unshare / dedupe / owners', () => {
  it('the same song from two members: one row, two owners; same bytes are found by hash', () => {
    const ix = new SessionIndex();
    const a = row({ hash: H('1') });
    const b = row({ hash: H('1'), snd: { ref: 'snd-owner2', ver: 1 } });
    expect(ix.share('m1', [a]).took).toEqual([a.sid]);
    expect(ix.share('m2', [b]).took).toEqual([b.sid]);
    expect(ix.total).toBe(1);
    expect(ix.sources).toBe(2);
    const r = ix.rows()[0];
    expect(r.key).toBe(trackKeyOf('Nova Reed', 'Paper Comets', 201_000));
    expect(ownersOf(r)).toEqual(['m1', 'm2']);
    expect(ix.sourcesFor(H('1')).map((s) => s.owner)).toEqual(['m1', 'm2']);
  });
  it('the same song with different bytes: one row, two sources, two hashes (a byte request only goes to the same hash)', () => {
    const ix = new SessionIndex();
    ix.share('m1', [row({ hash: H('1') })]);
    ix.share('m2', [row({ hash: H('2'), mime: 'audio/mpeg', codec: 'mp3', size: 9_000_000 })]);
    expect(ix.total).toBe(1);
    expect(ix.sourcesFor(H('1'))).toHaveLength(1);
    expect(ix.sourcesFor(H('2'))[0].codec).toBe('mp3');
  });
  it('F9: the same file shared twice by one member keeps one source (dup, with the sid already there)', () => {
    const ix = new SessionIndex();
    const a = row();
    const again = row();
    ix.share('m1', [a]);
    expect(ix.share('m1', [again]).refused).toEqual([{ sid: again.sid, why: 'dup', as: a.sid }]);
    expect(ix.share('m1', [a]).refused).toEqual([{ sid: a.sid, why: 'dup', as: a.sid }]);
    expect(ix.sources).toBe(1);
  });
  it('C4: a sid another owner already uses is refused; a row without a title is refused', () => {
    const ix = new SessionIndex();
    const a = row();
    ix.share('m1', [a]);
    expect(ix.share('m2', [{ ...a, hash: H('9') }]).refused[0].why).toBe('bad');
    expect(ix.share('m2', [row({ title: '' })]).refused[0].why).toBe('bad');
  });
  it('the key is computed by the host from artist / title / duration (accents and "The" do not split a song)', () => {
    const ix = new SessionIndex();
    ix.share('m1', [row({ title: 'Café Lights', artist: 'The Quiet Moths', ms: 180_000 })]);
    ix.share('m2', [row({ title: 'Cafe Lights', artist: 'Quiet Moths', ms: 181_100, hash: H('c') })]);
    expect(ix.total).toBe(1);
    expect(keyOfRow({ title: 'Cafe Lights', artist: 'Quiet Moths', ms: 181_100 })).toBe(ix.rows()[0].key);
  });
  it('unshare: only my own sids; the row stays while another owner has it, its words from the first remaining source', () => {
    const ix = new SessionIndex();
    const a = row({ title: 'Paper Comets', album: 'First' });
    const b = row({ title: 'Paper  Comets!', album: 'Second', hash: H('2') });
    ix.share('m1', [a]);
    ix.share('m2', [b]);
    expect(ix.unshare('m2', [a.sid])).toEqual([]);
    expect(ix.unshare('m1', [a.sid])).toEqual([a.sid]);
    expect(ix.total).toBe(1);
    expect(ix.rows()[0]).toMatchObject({ title: 'Paper  Comets!', album: 'Second' });
    expect(ownersOf(ix.rows()[0])).toEqual(['m2']);
    expect(ix.unshare('m2', 'all')).toEqual([b.sid]);
    expect(ix.total).toBe(0);
    expect(ix.source(b.sid)).toBeUndefined();
  });
  it('a member leaving drops every source it shared', () => {
    const ix = new SessionIndex();
    ix.share('m1', [row({ title: 'One' }), row({ title: 'Two' })]);
    ix.share('m2', [row({ title: 'Two', hash: H('2') })]);
    expect(ix.dropOwner('m1')).toHaveLength(2);
    expect(ix.rows().map((r) => r.title)).toEqual(['Two']);
  });
  it('MAX_SOURCES per song: one more is refused full', () => {
    const ix = new SessionIndex({ maxSources: 2 });
    ix.share('m1', [row({ hash: H('1') })]);
    ix.share('m2', [row({ hash: H('2') })]);
    expect(ix.share('m3', [row({ hash: H('3') })]).refused[0].why).toBe('full');
  });
  it('sound settings: a new version for the owner ref updates its sources (and nobody else)', () => {
    const ix = new SessionIndex();
    ix.share('m1', [row({ title: 'One' }), row({ title: 'Two' })]);
    ix.share('m2', [row({ title: 'One', hash: H('2'), snd: { ref: 'snd-owner1', ver: 1 } })]);
    ix.takeDelta();
    expect(ix.setSound('m1', 'snd-owner1', 5)).toBe(2);
    expect(ix.rows()[0].src.map((s) => s.snd.ver)).toEqual([5, 1]);
    const [d] = ix.takeDelta();
    expect(d.upd.map((r) => r.title)).toEqual(['One', 'Two']);
    expect(d.add).toEqual([]);
    expect(ix.setSound('m1', 'snd-owner1', 5)).toBe(0);
  });
  it('waiting songs (the per-guest cap counts these): WP-D marks a source played', () => {
    const ix = new SessionIndex();
    const a = row({ title: 'One' });
    ix.share('m1', [a, row({ title: 'Two' })]);
    expect(ix.waiting('m1')).toBe(2);
    expect(ix.markPlayed(a.sid)).toBe(true);
    expect(ix.markPlayed(a.sid)).toBe(false);
    expect(ix.waiting('m1')).toBe(1);
    expect(ix.sharedBy('m1')).toBe(2);
  });
});

describe('M13 WP-C paging + "Added" search on the host', () => {
  const big = () => {
    const ix = new SessionIndex();
    const adj = ['Paper', 'Velvet', 'Quiet', 'Glass', 'Tin', 'Orchid', 'Moth', 'Salt', 'Ember', 'Copper'];
    const noun = ['Comets', 'Static', 'Ferry', 'Orchard', 'Lanterns', 'Wire', 'Choir', 'Engines', 'Atlas', 'Lagoon', 'Harbour', 'Kites'];
    const rows: ShareRow[] = [];
    for (const a of adj) for (const b of noun) rows.push(row({ title: `${a} ${b}`, artist: `${b} Ensemble`, album: 'Synthetic Night' }));
    ix.share('m1', rows);
    return ix;
  };
  it('pages of up to 40 rows in share order, cut by the JSON budget', () => {
    const ix = big();
    expect(ix.total).toBe(120);
    expect(ix.page(0).map((r) => r.title).slice(0, 3)).toEqual(['Paper Comets', 'Paper Static', 'Paper Ferry']);
    expect(ix.page(0)).toHaveLength(40);
    expect(ix.page(100)).toHaveLength(20);
    expect(ix.page(0, 40, 3000).length).toBeLessThan(40);
    expect(ix.page(0, 40, 10).length).toBe(1);
  });
  it('search: every word, title hits first, at most 30 + more', () => {
    const ix = big();
    expect(ix.find('paper com').rows.map((r) => r.title)).toEqual(['Paper Comets']);
    const lag = ix.find('lagoon');
    expect(lag.rows).toHaveLength(10);
    expect(lag.rows.every((r) => r.title.endsWith('Lagoon'))).toBe(true);
    const wide = ix.find('synthetic');
    expect(wide.rows).toHaveLength(LIB_FIND_MAX);
    expect(wide.more).toBe(true);
    expect(ix.find('   ').rows).toEqual([]);
    expect(ix.find('nothing here').rows).toEqual([]);
    const ens = ix.find('comets');
    expect(ens.rows[0].title).toBe('Paper Comets');
  });
});

describe('M13 WP-C deltas: a member that applies them holds the host list', () => {
  const mirror = (ix: SessionIndex, c: LibCache) => {
    for (const d of ix.takeDelta()) {
      const next = applyDelta(c, d);
      expect(next).not.toBeNull();
      c = next!;
    }
    return c;
  };
  it('random shares / unshares / leaves / sound changes: the mirror always equals the host rows', () => {
    const ix = new SessionIndex();
    let c: LibCache = applyRows(emptyLibCache(), { rev: ix.rev, from: 0, total: 0, rows: [] })!;
    const titles = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'];
    const owners = ['m1', 'm2', 'm3'];
    let seed = 7;
    const rnd = (k: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % k);
    for (let step = 0; step < 300; step++) {
      const o = owners[rnd(3)];
      const op = rnd(10);
      if (op < 5) ix.share(o, [row({ title: titles[rnd(7)], hash: H('0123456789abcdef'[rnd(16)]), snd: { ref: `snd-${o}`, ver: 1 } })]);
      else if (op < 7) {
        const mine = ix.rows().flatMap((r) => r.src).filter((s) => s.owner === o);
        if (mine.length) ix.unshare(o, [mine[rnd(mine.length)].sid]);
      } else if (op < 8) ix.dropOwner(o);
      else ix.setSound(o, `snd-${o}`, step);
      if (rnd(3) === 0) c = mirror(ix, c);
    }
    c = mirror(ix, c);
    expect(c.rows).toEqual(ix.rows());
    expect(c.total).toBe(ix.total);
    expect(c.rev).toBe(ix.rev);
  });
  it('a member that loaded only a prefix stays right (gone and changed rows), and does not invent rows', () => {
    const ix = new SessionIndex();
    ix.share('m1', Array.from({ length: 60 }, (_, i) => row({ title: `Song ${i}` })));
    ix.takeDelta();
    let c = applyRows(emptyLibCache(), { rev: ix.rev, from: 0, total: ix.total, rows: ix.page(0) })!;
    expect(c.rows).toHaveLength(40);
    const victim = ix.rows()[3].src[0].sid;
    ix.unshare('m1', [victim]);
    ix.share('m1', [row({ title: 'Song Late' })]);
    c = mirror(ix, c);
    expect(c.rows).toHaveLength(39);
    expect(c.total).toBe(60);
    c = applyRows(c, { rev: ix.rev, from: c.rows.length, total: ix.total, rows: ix.page(c.rows.length) })!;
    expect(c.rows).toEqual(ix.rows());
  });
  it('a delta that does not follow is refused (the member pages again); big changes split into steps under the cap', () => {
    const ix = new SessionIndex();
    ix.share('m1', Array.from({ length: 200 }, (_, i) => row({ title: `Long ${i} ${'x'.repeat(250)}`, artist: 'y'.repeat(250) })));
    const steps = ix.takeDelta();
    expect(steps.length).toBeGreaterThan(5);
    for (const d of steps) {
      expect(json(d)).toBeLessThanOrEqual(LIB_MAX_CHARS);
      expect(LibDownSchema.safeParse(d).success).toBe(true);
    }
    expect(steps.map((d) => d.from)).toEqual(steps.map((_, i) => i));
    expect(steps[steps.length - 1].total).toBe(200);
    expect(applyDelta({ rev: 5, total: 0, rows: [] }, steps[0])).toBeNull();
    let c: LibCache = { rev: 0, total: 0, rows: [] };
    for (const d of steps) c = applyDelta(c, d)!;
    expect(c.rows).toEqual(ix.rows());
  });
  it('nothing changed: no delta; a song added then taken back before the flush: no delta either', () => {
    const ix = new SessionIndex();
    expect(ix.takeDelta()).toEqual([]);
    const a = row();
    ix.share('m1', [a]);
    ix.unshare('m1', [a.sid]);
    expect(ix.takeDelta()).toEqual([]);
  });
  it('wipe empties the index and moves the revision on', () => {
    const ix = new SessionIndex();
    ix.share('m1', [row()]);
    const r = ix.rev;
    ix.wipe();
    expect(ix.total).toBe(0);
    expect(ix.sources).toBe(0);
    expect(ix.rev).toBeGreaterThan(r);
    expect(ix.takeDelta()).toEqual([]);
  });
  it('applyRows: a newer revision from 0 replaces; an older or out-of-order page is ignored', () => {
    const c = applyRows(emptyLibCache(), { rev: 3, from: 0, total: 2, rows: [] })!;
    expect(c.rev).toBe(3);
    expect(applyRows(c, { rev: 2, from: 0, total: 2, rows: [] })).toBeNull(); // (a late answer: X16)
    expect(applyRows(c, { rev: 4, from: 0, total: 2, rows: [] })!.rev).toBe(4);
    expect(applyRows({ rev: 3, total: 50, rows: [] }, { rev: 3, from: 40, total: 50, rows: [] })).toBeNull();
    expect(applyRows({ rev: 3, total: 50, rows: [] }, { rev: 4, from: 40, total: 50, rows: [] })).toBeNull();
  });
});

/* ───────────────────────── Whole (Q10 B) ───────────────────────── */
describe('M13 WP-C Whole: request, accept / deny, deny remembered', () => {
  it('the member being searched: asking -> answer; a deny is remembered (asked again = denied at once)', () => {
    const c = new WholeConsent();
    expect(c.ask('a1')).toBe('asking');
    expect(c.pending()).toEqual(['a1']);
    c.answer('a1', false);
    expect(c.ask('a1')).toBe('denied');
    expect(c.pending()).toEqual([]);
    expect(c.allows('a1')).toBe(false);
    c.answer('a1', true); // changed its mind
    expect(c.allows('a1')).toBe(true);
    expect(new WholeConsent(c.toJSON()).allows('a1')).toBe(true);
    c.ask('a2');
    expect(c.toJSON()).toEqual({ a1: 'on' }); // an open request is not kept over a reload
  });
  it('the host: forwards once, answers a remembered deny itself, off keeps the deny', () => {
    const g = new WholeGrants();
    expect(g.request('a', 'm', true)).toEqual({ state: 'asking', forward: true });
    expect(g.request('a', 'm', true)).toEqual({ state: 'asking', forward: false });
    expect(g.answer('a', 'm', false)).toBe('denied');
    expect(g.request('a', 'm', true)).toEqual({ state: 'denied', forward: false });
    expect(g.request('a', 'm', false)).toEqual({ state: 'denied', forward: false });
    expect(g.state('a', 'm')).toBe('denied');
    expect(g.request('b', 'm', true).forward).toBe(true); // another asker is asked separately
    g.answer('b', 'm', true);
    expect(g.request('b', 'm', false)).toEqual({ state: 'off', forward: false });
    expect(g.request('b', 'm', true)).toEqual({ state: 'asking', forward: true });
    g.dropMember('m');
    expect(g.state('a', 'm')).toBe('off');
  });
});

/* ───────────────────────── P10 ───────────────────────── */
describe('M13 WP-C P10 "add songs from your device" (Q2 A)', () => {
  it('stays out of POWERS (flag off: panel, presets and jb.rules unchanged)', () => {
    expect(POWERS).toHaveLength(9);
    expect((POWERS as readonly string[]).includes(P10)).toBe(false);
    expect(PRESET_POWERS.all).toHaveLength(9);
  });
  it('default: on in DJ together and Everything only; the session switch and a guest exception win (D4)', () => {
    expect(hasP10(DEFAULT_RULE)).toBe(true);
    expect(hasP10(ruleOf('all'))).toBe(true);
    expect(hasP10(ruleOf('listen'))).toBe(false);
    expect(hasP10(ruleOf('suggest'))).toBe(false);
    expect(hasP10({ preset: 'custom' })).toBe(false);
    expect(hasP10(ruleOf('listen'), { ...DEFAULT_SHARE_RULE, p10: true })).toBe(true);
    expect(hasP10(ruleOf('dj'), { ...DEFAULT_SHARE_RULE, p10: false })).toBe(false);
    expect(hasP10(ruleOf('dj'), DEFAULT_SHARE_RULE, false)).toBe(false);
    expect(hasP10(ruleOf('listen'), { ...DEFAULT_SHARE_RULE, p10: false }, true)).toBe(true);
  });
  const ctx = { from: 'g1', host: 'h', members: ['h', 'g1'], p10: true, songMaxBytes: null, waitingMax: null, waiting: 0 };
  it('enforced on the host: no P10 -> not-allowed + need P10; strangers refused; the host always may', () => {
    expect(shareDecision([1], { ...ctx, p10: false })).toEqual({ ok: false, reason: 'not-allowed', need: 'P10' });
    expect(shareDecision([1], { ...ctx, from: 'x' })).toEqual({ ok: false, reason: 'not-allowed' });
    expect(shareDecision([1e12], { ...ctx, from: 'h', p10: false, songMaxBytes: 1, waitingMax: 1, waiting: 9 })).toEqual({ ok: true, refuse: [null] });
  });
  it('caps are off by default; the Q2 caps (50 MB, 3 waiting) refuse per song', () => {
    expect(DEFAULT_SHARE_RULE).toEqual({ p10: null, songMaxBytes: null, waitingMax: null });
    expect(shareDecision([1e9, 1e9, 1e9, 1e9], ctx)).toEqual({ ok: true, refuse: [null, null, null, null] });
    const capped = { ...ctx, ...SHARE_CAPS_Q2, waiting: 1 };
    expect(shareDecision([60 * 1024 * 1024, 1000, 1000, 1000], capped)).toEqual({ ok: true, refuse: ['too-big', null, null, 'cap'] });
  });
  it('knobs: caps one switch away (shareCaps), numbers override, P10 session switch', () => {
    expect(shareRuleFromKnobs({})).toEqual(DEFAULT_SHARE_RULE);
    expect(shareRuleFromKnobs({ shareCaps: true })).toEqual({ p10: null, songMaxBytes: 50 * 1024 * 1024, waitingMax: 3 });
    expect(shareRuleFromKnobs({ shareCaps: true, shareWaitingMax: 5, p10: false })).toEqual({ p10: false, songMaxBytes: 50 * 1024 * 1024, waitingMax: 5 });
    expect(shareRuleFromKnobs({ shareSongMaxBytes: -1, shareWaitingMax: 'x' })).toEqual(DEFAULT_SHARE_RULE);
  });
});

/* ───────────────────────── the wiring, on a fake room ───────────────────────── */
type Handler = (d: unknown, from: { memberId: string; peerId: string; name: string; viaRelay: boolean }) => void;
type Schema = { safeParse(d: unknown): { success: boolean; data?: unknown } };
class FakeNet {
  rooms = new Map<string, FakeRoom>();
  owner = '';
  status: 'in-room' | 'kicked' | 'ended' = 'in-room';
  sent: { ch: string; t: string; to: string; len: number }[] = [];
  members() {
    return Object.fromEntries([...this.rooms.values()].map((r) => [r.id, { id: r.id, name: r.name }]));
  }
  touch() {
    for (const r of this.rooms.values()) for (const l of [...r.subs]) l();
  }
}
class FakeRoom {
  subs = new Set<() => void>();
  handlers = new Map<string, Set<Handler>>();
  status: 'in-room' | 'kicked' | 'ended' = 'in-room';
  constructor(
    public net: FakeNet,
    public id: string,
    public name: string,
  ) {
    net.rooms.set(id, this);
  }
  get me() {
    return this.id;
  }
  getSnapshot() {
    const members = this.net.members();
    return { me: { memberId: this.id }, status: { kind: this.status }, room: { owner: this.net.owner, members }, online: new Set(Object.keys(members)) };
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
        let any = false;
        for (const t of targets) {
          const r = this.net.rooms.get(t);
          if (!r) continue;
          any = true;
          const raw = JSON.parse(JSON.stringify(d));
          this.net.sent.push({ ch: name, t: (d as { t: string }).t, to: t, len: JSON.stringify(d).length });
          setTimeout(() => {
            const p = schema.safeParse(raw);
            if (!p.success) return;
            for (const h of r.handlers.get(name) ?? []) h(p.data, { memberId: this.id, peerId: this.id, name: this.name, viaRelay: false });
          }, 0);
        }
        return any;
      },
      on: (h: Handler) => (hs.add(h), () => void hs.delete(h)),
      close: () => hs.clear(),
    };
  }
  /** A raw message from this member, bypassing our own send-side checks (a modified client). */
  inject(name: string, to: string, d: unknown) {
    const r = this.net.rooms.get(to)!;
    for (const h of r.handlers.get(name) ?? []) h(d, { memberId: this.id, peerId: this.id, name: this.name, viaRelay: false });
  }
}
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const g = globalThis as unknown as { window?: unknown };
g.window ??= globalThis;
const blob = (seed: number, size = 3000) => new Blob([new Uint8Array(size).map((_, i) => (i * seed) & 255)], { type: 'audio/ogg' });
const item = (title: string, seed: number, size?: number) => ({ blob: blob(seed, size), title, artist: 'Kestrel Vane', ms: 200_000, name: `${title}.opus` });

async function three() {
  const net = new FakeNet();
  net.owner = 'host';
  const rh = new FakeRoom(net, 'host', 'Desk');
  const ra = new FakeRoom(net, 'ga', 'Pocket');
  const rb = new FakeRoom(net, 'gb', 'Tablet');
  const log = () => {};
  const h = await attachSessionLibrary(rh as unknown as PeerRoom, 'host', null, log);
  const a = await attachSessionLibrary(ra as unknown as PeerRoom, 'guest', null, log);
  const b = await attachSessionLibrary(rb as unknown as PeerRoom, 'guest', null, log);
  net.touch();
  await tick(20);
  return { net, rh, ra, rb, h, a, b };
}
const settle = async (ms = 120) => tick(ms);
const end = async (...xs: SessionLibrary[]) => {
  for (const x of xs) await x.end();
};

describe('M13 WP-C wiring (fake room): host-authoritative share, deltas, paging, Whole, P10, wipe', () => {
  it('two members share overlapping songs: the host holds one row with two owners; members mirror the list', async () => {
    hostRules.setPreset('dj');
    const { h, a, b } = await three();
    const ra = await a.share([item('Glass Ferry', 3), item('Tin Atlas', 5)]);
    const rb = await b.share([item('Glass Ferry', 3), item('Salt Wire', 7)]);
    expect(ra.took).toHaveLength(2);
    expect(rb.took).toHaveLength(2);
    await settle();
    const rows = h.list().rows;
    expect(rows.map((r) => r.title)).toEqual(['Glass Ferry', 'Tin Atlas', 'Salt Wire']);
    expect(ownersOf(rows[0])).toEqual(['ga', 'gb']);
    expect(rows[0].src[0].hash).toBe(rows[0].src[1].hash); // the same bytes
    expect(h.sourcesFor(rows[0].src[0].hash)).toHaveLength(2);
    await a.loadAll();
    await b.loadAll();
    expect(a.list().rows).toEqual(rows);
    expect(b.list().rows).toEqual(rows);
    expect(a.head()).toMatchObject({ p10: true, shared: 2, waiting: 2, songMax: null, waitingMax: null });
    // unshare: the shared row keeps one owner, the other row goes; members follow by delta.
    expect(await a.unshare('all')).toBe(2);
    await settle();
    expect(h.list().rows.map((r) => [r.title, ownersOf(r)])).toEqual([['Glass Ferry', ['gb']], ['Salt Wire', ['gb']]]);
    expect(b.list().rows).toEqual(h.list().rows);
    await end(h, a, b);
  });

  it('paging: a member loads 40 rows a page; search "Added" on the host', async () => {
    const { net, h, a, b } = await three();
    await h.share(Array.from({ length: 95 }, (_, i) => item(`Moth Choir ${i}`, i + 2, 200)));
    await settle();
    expect(h.list().total).toBe(95);
    // Members that were there follow every delta (they held the whole, empty list).
    expect(a.list().rows).toEqual(h.list().rows);
    // A member joining later pages: the first page on its head, then 40 a page.
    const late = await attachSessionLibrary(new FakeRoom(net, 'gc', 'Laptop') as unknown as PeerRoom, 'guest', null, () => {});
    net.touch();
    await settle();
    expect(late.list().rows.length).toBe(40);
    expect(late.list().total).toBe(95);
    await late.loadMore();
    expect(late.list().rows.length).toBe(80);
    await late.loadAll();
    expect(late.list().rows).toEqual(h.list().rows);
    expect(await late.loadMore()).toBe(false);
    await late.end();
    const f = await b.find('choir 7', 'added');
    // Words match anywhere (substring, like the trackKey normalisation): 7, 17, 27 … 70-79, 87.
    expect(f?.rows).toHaveLength(18);
    expect(f?.rows[0].title).toBe('Moth Choir 7');
    expect(f?.rows.every((r) => r.title.includes('7'))).toBe(true);
    const wide = await b.find('moth', 'added');
    expect(wide?.rows).toHaveLength(30);
    expect(wide?.more).toBe(true);
    await end(h, a, b);
  });

  it('Whole: off -> refused; turn on -> the member is asked; deny remembered; accept later; the member answers searches', async () => {
    const { net, h, a, b } = await three();
    expect((await a.find('x', 'whole', 'gb'))?.err).toBe('off');
    expect(await a.wantWhole('gb', true)).toBe('asking');
    await settle(30);
    expect(b.wholeRequests()).toEqual([{ from: 'ga', name: 'Pocket' }]);
    b.answerWhole('ga', false);
    await settle(30);
    expect(a.wholeState('gb')).toBe('denied');
    expect((await a.find('x', 'whole', 'gb'))?.err).toBe('denied');
    // Asking again: the host answers from memory; the member is NOT asked again.
    const before = net.sent.filter((m) => m.t === 'wask').length;
    expect(await a.wantWhole('gb', true)).toBe('denied');
    await settle(30);
    expect(net.sent.filter((m) => m.t === 'wask').length).toBe(before);
    expect(b.wholeRequests()).toEqual([]);
    // The member changes its mind: searches are forwarded and answered by its device (empty library here).
    b.answerWhole('ga', true);
    await settle(30);
    expect(a.wholeState('gb')).toBe('on');
    const f = await a.find('glass', 'whole', 'gb');
    expect(f).toMatchObject({ mode: 'whole', member: 'gb', songs: [], more: false });
    expect(f?.err).toBeUndefined();
    expect(net.sent.some((m) => m.t === 'wfind' && m.to === 'gb')).toBe(true);
    // Another asker is a separate request; the host searching a guest goes the same way.
    expect(await h.wantWhole('gb', true)).toBe('asking');
    await settle(30);
    expect(b.wholeRequests().map((r) => r.from)).toEqual(['host']);
    await end(h, a, b);
  });

  it('Whole of the HOST for a guest with an add power is on at once (M12 D1b); without one the host is asked', async () => {
    hostRules.setPreset('dj');
    const { h, a, b } = await three();
    expect(await a.wantWhole('host', true)).toBe('on');
    hostRules.setPreset('listen');
    expect(await b.wantWhole('host', true)).toBe('asking');
    await settle(30);
    expect(h.wholeRequests().map((r) => r.from)).toEqual(['gb']);
    h.answerWhole('gb', false);
    await settle(30);
    expect(b.wholeState('host')).toBe('denied');
    hostRules.setPreset('dj');
    await end(h, a, b);
  });

  it('P10 enforced on the host: Listen only refuses with need P10; an exception allows; caps refuse per song', async () => {
    hostRules.setPreset('listen');
    const { h, a, b } = await three();
    await settle(30);
    expect(a.head()?.p10).toBe(false);
    const no = await a.share([item('Ember Kites', 11)]);
    expect(no.took).toEqual([]);
    expect(no.need).toBe('P10');
    expect(no.refused[0].why).toBe('not-allowed');
    h.setGuestP10('ga', true);
    await settle(30);
    expect(a.head()?.p10).toBe(true);
    expect((await a.share([item('Ember Kites', 11)])).took).toHaveLength(1);
    expect((await b.share([item('Copper Wire', 13)])).need).toBe('P10');
    // The host's own shares are never refused.
    expect((await h.share([item('Amber Lagoon', 17)])).took).toHaveLength(1);
    // Q2 caps, one switch: 3 waiting per guest, 50 MB per song (sizes here are small: use a 2 KB song cap).
    h.setShareRule({ waitingMax: 3, songMaxBytes: 2000 });
    const capped = await a.share([item('Hollow Ferry', 19, 1000), item('Hollow Atlas', 23, 5000), item('Hollow Static', 29, 1000), item('Hollow Orchard', 31, 1000)]);
    expect(capped.took).toHaveLength(2);
    expect(capped.refused.map((r) => r.why)).toEqual(['too-big', 'cap']);
    expect(a.head()?.waiting).toBe(3);
    hostRules.setPreset('dj');
    await end(h, a, b);
  });

  it('a modified client: malformed / foreign messages are dropped; a guest cannot pose as the host', async () => {
    const { h, a, b, ra, rb } = await three();
    await b.share([item('Velvet Comets', 37)]);
    await settle();
    const rows = h.list().rows;
    // A guest sends a "delta" to another guest: dropped (not from the host).
    rb.inject('jb.lib.down', 'ga', { t: 'delta', v: 1, from: a.list().rev, rev: a.list().rev + 1, total: 0, gone: [rows[0].key], upd: [], add: [] });
    await settle(30);
    expect(a.list().rows).toEqual(rows);
    // A guest unsharing somebody else's sid: nothing goes.
    ra.inject('jb.lib.up', 'host', { t: 'unshare', v: 1, id: 1, sids: [rows[0].src[0].sid] });
    await settle(30);
    expect(h.list().rows).toEqual(rows);
    // Through the schema: a malformed message never reaches a handler.
    expect(LibUpSchema.safeParse({ t: 'share', v: 1, id: 1, rows: [{ sid: 'x' }] }).success).toBe(false);
    await end(h, a, b);
  });

  it('owner sound settings: a ref + version travel with the row; the snapshot comes from the owner', async () => {
    const { h, a, b } = await three();
    await a.share([item('Quiet Engines', 41)]);
    await settle();
    await b.loadAll();
    const src = b.list().rows[0].src[0];
    expect(src.snd).toEqual(a.mySound());
    const s = await b.soundOf(src.owner, src.snd.ref);
    expect(s).toMatchObject({ ver: a.mySound().ver });
    expect((s?.sound as { speed: number }).speed).toBe(1);
    await end(h, a, b);
  });

  it('leave / kick / end wipe: an owner leaving drops its songs; a kicked member wipes its list and API', async () => {
    const { net, h, a, b, rb } = await three();
    await a.share([item('Salt Lanterns', 43)]);
    await b.share([item('Salt Lanterns', 43), item('Glass Choir', 47)]);
    await settle();
    expect(h.list().total).toBe(2);
    // b is gone: its songs stay in the host's list, marked (the host removing it takes them out); b's own side wipes.
    rb.status = 'kicked';
    for (const l of [...rb.subs]) l();
    net.rooms.delete('gb');
    net.touch();
    await settle();
    expect(h.list().rows.flatMap((r) => r.src.map((s) => [r.title, s.owner, s.away])).filter((x) => x[1] === 'gb')).toEqual([['Salt Lanterns', 'gb', 'left'], ['Glass Choir', 'gb', 'left']]);
    h.forget('gb');
    await settle();
    expect(h.list().rows.map((r) => [r.title, ownersOf(r)])).toEqual([['Salt Lanterns', ['ga']]]);
    expect(b.list().rows).toEqual([]);
    expect(b.head()).toBeNull();
    await a.loadAll();
    expect(a.list().rows).toEqual(h.list().rows);
    // The session ends: the host's index is wiped.
    await h.end();
    expect(h.list().total).toBe(0);
    expect((globalThis as unknown as { __jukeboxLibrary?: unknown }).__jukeboxLibrary).toBeUndefined();
    await end(a);
  });
});

describe('M13 WP-C: the library is a lazy chunk', () => {
  it('session.ts loads it only with import(), when a session starts or is joined', () => {
    const src = readFileSync('src/together/session.ts', 'utf8');
    expect(src).not.toMatch(/^import [^t].*from '\.\/library\//m); // only `import type`
    expect(src.indexOf("import('./library/attach')")).toBeGreaterThan(0);
    expect(src.match(/jb\.lib/g)).toBeNull();
  });
});
