import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PROTO, VER_GIVE_UP_MS, VER_RESEND_MS, VER_WAIT_MS, verAnswer, verDue, versionLine, versionNotes, type Ver, type VerHeard } from '@/together/wire';
import { PARTS } from '@/together/parts/list';
import { CORE_WIRE, WIRE } from '@/together/wireSchemas';

/** The fingerprint of every session message's shape. A new entry here = a new PROTO (2026-12-21, wire.ts). */
const KNOWN: Record<number, string> = {
  2: '5d654e303caea81d', // 2026-12-21: the first build that says its version (builds before it say nothing = older)
  3: 'b23d3b1119e73bb5', // 2026-12-21: guest requests carry their page id (once.ts)
  4: '02e7807852bdd108', // 2026-12-22: the stream-only session's messages are gone (option A); every state carries a rising number (newest.ts)
  5: '7bcfcbef055c30ed', // 2026-12-23: `soon`, the songs somebody is about to play (ahead.ts)
  6: 'e805fa1308474681', // 2026-12-24: the remote queue's Play next part (`h`), moving its songs (`qmove`), who still loads (`wt`), songs on the screens (`see`), songs of members that left (`held`, `was`, `tidy`)
  7: '2bce37b925477487', // 2026-12-26: the whole remote queue in one message (`ord`, `i`), several songs moved or taken out at once (`after`), `qgo`, a list as the whole queue (`fresh`, `keep`)
  8: 'fa25728a94bdc80e', // 2026-12-27: a song's sound carries pan and auto pan; featured artists, the next round, a song wanted sooner
  9: '124d24eeafca9781', // 2026-12-27: a song's sound carries its own effects, wired as nodes (M15)
  10: 'fa08b60694c4ffb6', // 2026-12-28: a guest may change the sound of whoever added the song (`set` says who: `by`)
  11: 'd823f98f605b29c2', // a song's manifest says where each second is
  12: 'cec0f758acfc9bc4', // a section's newer name goes along (`as`)
  13: '480017f7d61a6d96', // 2027-01-01: Catchy mode of the remote mix (`ca`, `out`, `ns`, `catchy`), a song's catchy part and bars, everyone's debug log
  15: 'bc9b81498e5ed93c', // 2027-01-01: the chat (`jb.talk`), lighter copies of songs (`lite`, `lited`, `pace`), the first time of a catchy part (`cat.f`)
  16: 'cb344f9850ae7ab4', // 2027-01-02: reactions (`jb.react`); nothing of 15 changed
  17: '80a9e265b8e58d54', // 2027-01-02: voice chat (`jb.voice`); nothing of 16 changed
  14: '480017f7d61a6d96', // (the same messages; what both sides work out themselves changed)
};
const fingerprint = () => {
  const shapes = Object.fromEntries(Object.entries(WIRE).sort(([a], [b]) => a.localeCompare(b)).map(([k, s]) => [k, z.toJSONSchema(s, { unrepresentable: 'any', io: 'input' })]));
  return createHash('sha256').update(JSON.stringify(shapes)).digest('hex').slice(0, 16);
};
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? (f === '__tests__' ? [] : files(p)) : /\.tsx?$/.test(f) ? [p] : []; });

describe('the version of the session messages (wire.ts)', () => {
  it('PROTO goes up whenever a message changes shape', () => {
    const now = fingerprint();
    expect(KNOWN[PROTO], `the session messages changed (fingerprint ${now}): raise PROTO in wire.ts to ${PROTO + 1} and add "${PROTO + 1}: '${now}'" to KNOWN`).toBe(now);
  });
  it('every channel the app opens is in the list (so the fingerprint sees it)', () => {
    const inParts = /[\\/]together[\\/]parts[\\/]/;
    const opens = (f: string) => [...readFileSync(f, 'utf8').matchAll(/^(?!\s*(?:\*|\/\/)).*\broom\.channel(?:<[^>]*>)?\(/gm)].map(() => f);
    const src = files(join(__dirname, '..'));
    expect(src.filter((f) => !inParts.test(f)).flatMap(opens).length).toBe(Object.keys(CORE_WIRE).length - 1); // (the byte messages go over the data channel, not room.channel)
    // A part names its channels and run.ts opens them: one place, and the list has them all.
    expect(src.filter((f) => inParts.test(f)).flatMap(opens).map((f) => f.split(/[\\/]/).pop())).toEqual(['run.ts']);
    const own = PARTS.flatMap((p) => Object.keys(p.channels));
    expect(new Set([...Object.keys(CORE_WIRE), ...own]).size, 'two owners of one channel').toBe(Object.keys(CORE_WIRE).length + own.length);
    expect(Object.keys(WIRE)).toHaveLength(Object.keys(CORE_WIRE).length + own.length);
  });
  it('who reloads: older (or silent for long enough) = them; newer = me; same = nobody', () => {
    const m = [{ id: 'a', name: 'Pocket' }, { id: 'b', name: 'Desk' }];
    const h = (ver: VerHeard['ver'], since = 0) => ({ ver, since });
    expect(versionNotes(m, new Map([['a', h({ proto: PROTO, build: 'x' })], ['b', h({ proto: PROTO, build: 'y' })]]), 10)).toEqual([]);
    expect(versionNotes(m, new Map([['a', h({ proto: PROTO - 1, build: 'x' })]]), 10)).toEqual([{ id: 'a', name: 'Pocket', reload: 'them' }]);
    expect(versionNotes(m, new Map([['a', h({ proto: PROTO + 1, build: 'x' })]]), 10)).toEqual([{ id: 'a', name: 'Pocket', reload: 'me' }]);
    expect(versionNotes(m, new Map([['a', h(null, 0)]]), VER_WAIT_MS - 1)).toEqual([]);
    expect(versionNotes(m, new Map([['a', h(null, 0)]]), VER_WAIT_MS)).toEqual([{ id: 'a', name: 'Pocket', reload: 'them' }]);
    expect(versionLine([{ id: 'a', name: 'Pocket', reload: 'them' }])).toBe('Pocket runs an older version of the app: reload it');
    expect(versionLine([{ id: 'a', name: 'Pocket', reload: 'them' }, { id: 'b', name: 'Desk', reload: 'them' }])).toBe('2 devices run an older version of the app: reload them');
    expect(versionLine([{ id: 'b', name: 'Desk', reload: 'me' }])).toMatch(/^This page runs an older version/);
  });
});

/**
 * 2026-12-22: the browser test "a guest gets in quickly, both run the same version" failed once with the guest saying
 * "Desk runs an older version": one copy of the host's version was lost to a guest still on its way in, and nobody sent
 * it again. A small model of session.ts's handshake (refresh every second, the room may drop any message, a member that
 * is not reachable is forgotten) checks the two rules in wire.ts end it with both sides told.
 */
describe('the version handshake survives a lost message (verDue / verAnswer)', () => {
  type Side = { heard: Map<string, VerHeard>; sent: Map<string, number>; reach: boolean };
  const me: Ver = { proto: PROTO, build: 'dev' };
  const side = (): Side => ({ heard: new Map(), sent: new Map(), reach: false });
  /** Runs `ms` of a session: `reachAt` = when each side starts counting the other reachable; `drop(n)` drops message n. */
  function run(opts: { reachA: number; reachB: number; drop: (n: number) => boolean; ms?: number; oldB?: boolean }) {
    const A = side(), B = side();
    const ids = new Map<Side, string>([[A, 'a'], [B, 'b']]);
    const other = (s: Side) => (s === A ? B : A);
    const inbox: { to: Side; at: number }[] = [];
    let n = 0;
    const send = (from: Side, now: number) => {
      from.sent.set(ids.get(other(from))!, now);
      if (!drop(n++)) inbox.push({ to: other(from), at: now + 40 });
    };
    const { drop } = opts;
    const receive = (s: Side, now: number) => {
      const id = ids.get(other(s))!;
      if (s === B && opts.oldB) return void (s.sent.has(id) || send(s, now)); // a build from before the resend rule
      const before = s.heard.get(id)?.ver;
      const answer = verAnswer(s.sent.get(id), before);
      s.heard.set(id, { ver: me, since: s.heard.get(id)?.since ?? now });
      if (answer) send(s, now);
    };
    const refresh = (s: Side, now: number) => {
      const id = ids.get(other(s))!;
      if (!s.reach) return void (s.heard.delete(id), s.sent.delete(id)); // (session.ts: one not reachable is forgotten)
      if (!s.heard.has(id)) s.heard.set(id, { ver: null, since: now });
      if (verDue(s.sent.get(id), s.heard.get(id)!, now)) send(s, now);
    };
    for (let t = 0; t <= (opts.ms ?? 12_000); t += 20) {
      A.reach = t >= opts.reachA;
      B.reach = t >= opts.reachB;
      for (const m of inbox.splice(0).filter((x) => x.at <= t || (inbox.push(x), false))) receive(m.to, t);
      if (t % 1000 === 0) (refresh(A, t), refresh(B, t));
    }
    const notes = (s: Side, t: number) => versionNotes([{ id: ids.get(other(s))!, name: 'x' }], s.heard, t);
    return { A, B, n, notesA: notes(A, opts.ms ?? 12_000), notesB: notes(B, opts.ms ?? 12_000) };
  }

  it('the measured case: the host tells a guest still on its way in; the guest forgets it and tells the host again', () => {
    // host reachable from t=0, guest counts the host only once it is in (t=3 s); nothing is dropped
    const r = run({ reachA: 0, reachB: 3000, drop: () => false });
    expect(r.notesB).toEqual([]); // (before: [{ name: 'x', reload: 'them' }], the false "older version")
    expect(r.notesA).toEqual([]);
  });
  it('any single lost copy, in any order of arrival, ends with both told', () => {
    for (const [reachA, reachB] of [[0, 0], [0, 3000], [3000, 0], [1000, 1000]])
      for (let k = 0; k < 6; k++) {
        const r = run({ reachA, reachB, drop: (n) => n === k });
        expect({ reachA, reachB, k, a: r.notesA, b: r.notesB }).toEqual({ reachA, reachB, k, a: [], b: [] });
      }
  });
  it('it stops talking once both are told (no ping-pong), and gives up on a build that never answers', () => {
    expect(run({ reachA: 0, reachB: 3000, drop: () => false, ms: 60_000 }).n).toBeLessThanOrEqual(5);
    const silent = run({ reachA: 0, reachB: 0, drop: (n) => n > 0, ms: 60_000 }); // only A's first copy arrives
    expect(silent.n).toBeLessThanOrEqual(2 + Math.ceil(VER_GIVE_UP_MS / VER_RESEND_MS) * 2);
    expect(silent.notesA).toEqual([{ id: 'b', name: 'x', reload: 'them' }]);
  });
  it('an older build (release 5: answers once, never again) still ends told when nothing is lost', () => {
    const r = run({ reachA: 0, reachB: 0, drop: () => false, oldB: true });
    expect(r.notesA).toEqual([]);
  });
});
