import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { PartEnd, SessionPart } from '@/together/parts/part';

/**
 * The seams of a session (2027-01-02): parts found by folder, started and ended by the real session code (session.ts) on a
 * made-up room, with made-up parts. The room can be told that somebody runs an app without a channel, that the host stopped
 * the session, or that this person was removed.
 */
const h = vi.hoisted(() => {
  const log: string[] = [];
  type H = (d: unknown, f: unknown) => void;
  const net = { log, parts: [] as unknown[], handlers: new Map<string, Set<H>>(), sent: [] as { ch: string; d: unknown; to: unknown }[], logged: [] as { event: string; data?: Record<string, unknown> }[], subs: new Set<() => void>(), snap: {} as Record<string, unknown>, me: 'host', listed: false, playing: false, awake: null as null | { playing(): boolean }, asked: [] as { removed: boolean }[] };
  return net;
});
const g = globalThis as unknown as Record<string, unknown>;
g.location ??= { href: 'http://localhost/', origin: 'http://localhost', pathname: '/', hash: '' };

vi.mock('@/together/parts/list', () => ((h.listed = true), { get PARTS() { return h.parts; } }));
vi.mock('@/together/bytes/flag', async (orig) => ({ ...((await orig()) as object), readKnobs: () => ({ oneTab: false }) }));
vi.mock('@/together/keepAwake', () => ({ othersHere: () => true, createKeepAwake: (d: { playing(): boolean }) => ((h.awake = d), { check() {}, end() {} }) }));
vi.mock('@/together/debugLog', () => ({ journal: {}, redact: (t: string) => t, togetherLog: { attach() {}, logger: {}, add: (_: string, event: string, data?: Record<string, unknown>) => void h.logged.push({ event, data }), format: (head: object) => JSON.stringify(head) } }));
vi.mock('@/together/sessionHost', () => ({ attachHost: () => {}, sendNow() {}, sendCover: async () => {}, syncRules() {}, allowPowerRequest() {}, denyPowerRequest() {} }));
vi.mock('@/together/sessionGuest', () => ({ attachGuest: () => {}, refreshGuest() {}, guestMay: () => true, sendControl: () => true }));
vi.mock('@/together/leftover', () => ({
  settleMix: async () => {},
  watchMix() {},
  endMix: (o: { removed?: boolean }) => (h.log.push('question'), h.asked.push({ removed: !!o.removed }), false),
}));
vi.mock('@/together/library/attach', () => ({ attachSessionLibrary: async () => ({ alive: () => true, queue: () => null, people: () => [], end: async () => {}, line: () => null, nameOf: () => '', subscribe: () => () => {}, saveNow() {} }) }));
vi.mock('@/together/bytes/attach', () => ({ attachSessionBytes: async () => null }));
vi.mock('@/together/bytes/swBridge', () => ({ registerSessionSw: () => {} }));
vi.mock('@/together/ui/session/menu', () => ({ sessionUi: null }));
vi.mock('@/together/ui/session/onRemote', () => ({}));
vi.mock('@theclearsky/easy-peer-room', () => {
  const room = {
    routeTo: () => [], getSnapshot: () => h.snap, subscribe: (l: () => void) => (h.subs.add(l), () => h.subs.delete(l)), onPeer: () => () => {}, isDirect: () => true, relaysInUse: [], clock: () => ({ rtt: 1, now: () => 1, stop() {} }),
    create: async () => 'ROOM1', join: async () => {}, leave: async () => void h.log.push('room left'), session: { leave: async () => void h.log.push('room left silently') },
    channel: (name: string, schema: { safeParse(d: unknown): { success: boolean; data?: unknown } }) => {
      if (h.handlers.has(name)) throw new Error(`channel ${name} is open already`);
      const hs = new Set<(d: unknown, f: unknown) => void>();
      h.handlers.set(name, hs);
      return { name, send: (d: unknown, to: unknown) => (h.sent.push({ ch: name, d, to }), true), on: (f: never) => (hs.add(f), () => void hs.delete(f)), close: () => void (h.handlers.delete(name), h.log.push(`closed ${name}`)), schema };
    },
  };
  return { createPeerRoom: () => room, createLogBuffer: () => ({}), subscribeLinkStatus: () => () => {}, getLinkStatus: () => null, DEFAULT_NOSTR_RELAYS: [], isRoomCode: () => true, parseRoomInput: (x: string) => x };
});

const P = await import('@/together/parts/part');
const S = await import('@/together/session');
const core = await import('@/together/sessionCore');

/** Whether the page itself had brought the parts along. */
const withPage = h.listed;

const member = (id: string) => ({ id, name: `Name ${id}` });
const snap = (me: string, kind = 'in-room', departed = new Map<string, string>()) => ({ code: 'ROOM1', me: { memberId: me, name: me }, status: { kind }, room: { owner: 'host', members: { host: member('host'), ga: member('ga') } }, online: new Set(['host', 'ga']), requests: [], departed });
const Msg = z.object({ k: z.number() });
/** A made-up part that writes down what happens to it. */
const part = (name: string, order: SessionPart['order'], more: Partial<SessionPart> = {}): SessionPart => ({ name, order, channels: { [`t.${name}`]: Msg }, start: () => void h.log.push(`start ${name}`), end: (e) => void h.log.push(`end ${name} ${e.how}`), ...more });
const say = (ch: string, d: unknown, from: string) => h.handlers.get(ch)?.forEach((f) => f(d, { memberId: from, peerId: from, name: from, viaRelay: false }));
const failures = () => h.logged.filter((x) => x.event === 'a part of the session failed').map((x) => `${x.data!.part} ${x.data!.what}`);
/** Everything after `start …`, without the app's own channels. */
const ending = () => h.log.filter((x) => !/^start|^closed jb/.test(x));

beforeEach(() => {
  h.log.length = h.sent.length = h.logged.length = h.asked.length = 0;
  h.handlers.clear();
  h.parts = [];
  h.snap = snap('host');
});
afterEach(async () => void (await S.endSession()));
/** The session's own lazy code is there (`leftover` asks the question). */
const ready = () => vi.waitFor(() => expect(core.live?.left).toBeTruthy(), { timeout: 20_000 });
const host = async (...parts: SessionPart[]) => ((h.parts = P.inEndOrder(parts)), await S.startSession(), await ready());
const guest = async (...parts: SessionPart[]) => ((h.parts = P.inEndOrder(parts)), (h.snap = snap('ga')), await S.joinSession('ROOM1'), await ready());

describe('parts of a session', () => {
  it('do not come with the page (the start files of everybody), only when a session is near', async () => {
    expect(withPage).toBe(false);
    await S.prepareTogether();
    expect(h.listed).toBe(true);
  });

  it('start with the room, the session and their own open channels; the last to end starts first', async () => {
    const got: unknown[] = [];
    await host(part('a', 'microphone', { start: (room, live, ch) => void (h.log.push('start a'), got.push(typeof room.routeTo, live.role, Object.keys(ch)), ch['t.a'].on((d, from) => got.push(d, from.memberId)), ch['t.a'].send({ k: 7 }, 'ga')) }), part('z', 'recap'));
    expect(h.log.filter((x) => x.startsWith('start'))).toEqual(['start z', 'start a']);
    say('t.a', { k: 1 }, 'ga');
    expect(got).toEqual(['function', 'host', ['t.a'], { k: 1 }, 'ga']);
    expect(h.sent.filter((x) => x.ch === 't.a')).toEqual([{ ch: 't.a', d: { k: 7 }, to: 'ga' }]);
  }, 60_000);

  it('end in the fixed order, whatever their names: microphone, game, other, recap; then the question, then the room is left', async () => {
    await host(part('a-recap', 'recap'), part('b-other', 'other'), part('c-game', 'game'), part('d-mic', 'microphone'));
    await S.endSession();
    expect(ending()).toEqual(['end d-mic left', 'closed t.d-mic', 'end c-game left', 'closed t.c-game', 'end b-other left', 'closed t.b-other', 'end a-recap left', 'closed t.a-recap', 'question', 'room left']);
    await S.endSession();
    expect(ending().filter((x) => x.startsWith('end'))).toHaveLength(4); // (once)
  });

  it('`left` comes after the room is left, and nobody waits for an `end` that waits for it', async () => {
    await host(part('r', 'recap', { end: async (e: PartEnd) => (await e.left, void h.log.push(`recap opens, role ${core.state.role}`)) }));
    await S.endSession();
    await Promise.resolve();
    expect(ending()).toEqual(['closed t.r', 'question', 'room left', 'recap opens, role none']);
  });

  it('one that throws, anywhere, stops neither the others nor the session', async () => {
    const boom = () => { throw new Error('boom'); };
    await host(
      part('bad', 'microphone', { start: (_r, _l, ch) => (ch['t.bad'].on(boom), boom()), end: boom, awake: boom, logHead: boom }),
      part('late', 'game', { start: async () => boom(), end: async () => boom() }),
      part('taken', 'other', { channels: { 't.own': Msg, 'jb.talk': Msg } }), // (a channel the app has already)
      part('good', 'other', { start: (_r, _l, ch) => void ch['t.good'].on(() => h.log.push('good heard')), awake: () => true }),
    );
    expect(core.live).toBeTruthy();
    expect(h.handlers.has('t.own')).toBe(false); // (what it opened is closed again)
    expect(h.handlers.has('jb.talk')).toBe(true);
    say('t.bad', { k: 1 }, 'ga');
    say('t.good', { k: 1 }, 'ga');
    expect([h.awake!.playing(), h.awake!.playing()]).toEqual([true, true]);
    expect(S.debugLogText()).toContain('clearsky-music-jukebox');
    await S.endSession();
    expect(ending()).toEqual(['closed t.own', 'good heard', 'closed t.bad', 'closed t.late', 'end good left', 'closed t.good', 'question', 'room left']);
    expect(failures().sort()).toEqual(['bad awake', 'bad end', 'bad log', 'bad message', 'bad start', 'late end', 'late start', 'taken channels']);
    expect(core.state.role).toBe('none');
  });

  it('a session the host stopped, or that took this person out, ends them at once, before the question and before anything is pressed', async () => {
    for (const [how, next] of [['ended', snap('ga', 'in-room', new Map([['host', 'ended']]))], ['removed', snap('ga', 'kicked')]] as const) {
      h.log.length = h.asked.length = 0;
      await guest(part('m', 'microphone'), part('r', 'recap'));
      h.snap = next;
      [...h.subs].forEach((l) => l());
      expect(ending().slice(0, 5)).toEqual([`end m ${how}`, 'closed t.m', `end r ${how}`, 'closed t.r', 'question']);
      expect(h.asked[0]).toEqual({ removed: how === 'removed' });
      await S.endSession();
      expect(ending().filter((x) => x.startsWith('end'))).toHaveLength(2); // (not again when the page leaves)
    }
  });

  it('a page is kept awake and the copied log has a line while a part says so; after the end neither', async () => {
    let on = false;
    await host(part('v', 'microphone', { awake: () => on, logHead: () => ({ voice: 'listen' }) }));
    const { playing } = h.awake!;
    expect(playing()).toBe(false);
    on = true;
    expect(playing()).toBe(true);
    expect(S.debugLogText()).toContain('"voice":"listen"');
    await S.endSession();
    expect(playing()).toBe(false);
    expect(S.debugLogText()).not.toContain('voice');
  });

  it('without parts a session is what it was: no channel, no line in the log', async () => {
    await host();
    expect([...h.handlers.keys()].sort()).toEqual(['jb.ack', 'jb.answer', 'jb.ask', 'jb.cover', 'jb.ctl', 'jb.hello', 'jb.log', 'jb.lyrics', 'jb.now', 'jb.rules', 'jb.talk', 'jb.ver']);
    await S.endSession();
    expect(ending()).toEqual(['question', 'room left']);
    expect(failures()).toEqual([]);
  });

  it('an older app: known by its version or by its silence; not known before that', async () => {
    await host(part('n', 'other'));
    const l = core.live!;
    expect(P.speaks(l, 'nobody', 16)).toBe(null);
    say('jb.ver', { proto: 15, build: 'old' }, 'ga');
    expect(P.speaks(l, 'ga', 16)).toBe(false);
    say('jb.ver', { proto: 16, build: 'new' }, 'ga');
    expect(P.speaks(l, 'ga', 16)).toBe(true);
    const silent = { verHeard: new Map([['ga', { ver: null, since: 0 }]]) };
    expect([P.speaks(silent, 'ga', 2, 7999), P.speaks(silent, 'ga', 2, 8000)]).toEqual([null, false]);
  });
});

describe('an app without the channel and one with it, in one room (the real channels of the library)', () => {
  it('the older one drops the message and goes on; the newer one sends without an error', async () => {
    const { createChannel } = (await vi.importActual('@theclearsky/easy-peer-room')) as { createChannel: (host: unknown, name: string, schema: unknown) => { send(d: unknown, to?: string): boolean; on(f: (d: unknown) => void): void; close(): void } };
    const { startParts } = await import('@/together/parts/run');
    // (a made-up transport like the library's: what nobody listens for on the other side is dropped there)
    const ends = new Map<string, Map<string, (d: unknown, peer: string) => void>>([['new', new Map()], ['old', new Map()]]);
    const wire: string[] = [];
    const end = (id: string, to: string) => {
      const transport = { on: (n: string, f: (d: unknown, peer: string) => void) => void ends.get(id)!.set(n, f), send: (n: string, d: unknown) => (wire.push(n), ends.get(to)!.get(n)?.(structuredClone(d), id)) };
      const hostOf = { listen: (e: { transport(t: unknown): void }) => (e.transport(transport), () => {}), transportRoom: transport, routeTo: (m: string) => [m], memberOfPeer: (p: string) => p, nameOf: (m: string) => m };
      return { channel: (n: string, s: unknown) => createChannel(hostOf, n, s) };
    };
    const neu = end('new', 'old'), old = end('old', 'new');
    const heard: unknown[] = [];
    const talk = z.object({ t: z.string() });
    old.channel('jb.talk', talk).on((d) => heard.push(d));
    let send = (_: number): boolean => false;
    const run = startParts(neu as never, {} as never, [part('x', 'other', { start: (_r, _l, ch) => void (send = (k) => ch['t.x'].send({ k })) })]);
    expect(() => send(1)).not.toThrow();
    expect(wire).toEqual(['ch:t.x']); // (it really went out)
    expect(heard).toEqual([]);
    neu.channel('jb.talk', talk).send({ t: 'hello' });
    expect(heard).toEqual([{ t: 'hello' }]);
    run.end('left');
    expect(failures()).toEqual([]);
  });
});
