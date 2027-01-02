import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDuck } from '@/together/voice/duck';
import { createLink, QUIET_MS, SHUT_MS } from '@/together/voice/link';
import { VoiceMsgSchema } from '@/together/voice/protocol';
import { talkKey } from '@/together/voice/talkKey';
import { BACK_MS, createTake, LATE_FOR_MS, type Line } from '@/together/voice/take';

describe('how much voice a device takes: songs first', () => {
  const fine: Line = { ahead: 40, toEnd: false, line: false, light: false };
  it('about to run dry because of this line: the voices wait, and come back in steps', () => {
    const t = createTake();
    expect(t.step(fine, 30, false, 0)).toBe('full');
    expect(t.step({ ...fine, ahead: 3, line: true }, 30, false, 1000)).toBe('none');
    expect(t.step(fine, 30, false, 2000)).toBe('none');
    expect(t.step(fine, 30, false, 2000 + BACK_MS)).toBe('low');
    expect(t.step(fine, 30, false, 2500 + BACK_MS)).toBe('low');
    expect(t.step(fine, 30, false, 2500 + 2 * BACK_MS)).toBe('full');
  });
  it('not when the song is all here, nor when somebody else is what is slow', () => {
    const t = createTake();
    expect(t.step({ ahead: 3, toEnd: true, line: true, light: false }, 30, false, 0)).toBe('full');
    expect(t.step({ ahead: 3, toEnd: false, line: false, light: false }, 30, false, 1)).toBe('full');
  });
  it('"Keep the voices on": low is the least', () => {
    const t = createTake(), dry = { ...fine, ahead: 1, line: true, light: true };
    expect(t.step(dry, 30, false, 0)).toBe('none');
    expect(t.step(dry, 30, true, 1)).toBe('low');
  });
  it('lighter songs, or a line that has queued for ten seconds: low', () => {
    expect(createTake().step({ ...fine, light: true }, 30, false, 0)).toBe('low');
    const t = createTake();
    t.step(null, 30, false, 0);
    expect(t.step(null, 400, false, 1000)).toBe('full');
    expect(t.step(null, 400, false, 1000 + LATE_FOR_MS)).toBe('low');
  });
});

describe('the music gets quieter', () => {
  const run = (loud: (t: number) => boolean, db = -6) => {
    const moves: [number, number][] = [], d = createDuck((db) => moves.push([t, db]));
    let t = 0;
    for (; t <= 5000; t += 100) d.step(loud(t), db, t);
    return moves;
  };
  it('once for a sentence with gaps, and back after it', () => expect(run((t) => t >= 1000 && t < 3000 && t % 500 < 300)).toEqual([[1100, -6], [3300, 0]]));
  it('not for a click, and not when it is off', () => {
    expect(run((t) => t === 1000)).toEqual([]);
    expect(run(() => true, 0)).toEqual([]);
  });
});

describe('the sends', () => {
  type Sender = { track: unknown; p: { encodings: { active: boolean; maxBitrate?: number }[] }; getParameters(): Sender['p']; setParameters(p: Sender['p']): Promise<void> };
  let t = 0, senders: Map<string, Sender[]>, stopped: string[];
  const track = () => ({ enabled: true, readyState: 'live', stop() {} }) as unknown as MediaStreamTrack;
  const make = () =>
    createLink({
      now: () => t,
      to: (m) => [{ getSenders: () => senders.get(m) ?? [], getReceivers: () => [] } as unknown as RTCPeerConnection],
      send: (s, m) => {
        const x: Sender = { track: (s as unknown as { t: unknown }).t, p: { encodings: [{ active: true }] }, getParameters: () => structuredClone(x.p), setParameters: async (p) => void (x.p = p) };
        senders.set(m, [...(senders.get(m) ?? []), x]);
        return { stop: () => (stopped.push(m), senders.set(m, (senders.get(m) ?? []).filter((y) => y !== x))) } as never;
      },
    });
  beforeEach(() => {
    (t = 0), (senders = new Map()), (stopped = []);
    vi.stubGlobal('MediaStream', class { t: unknown; constructor(a: unknown[]) { this.t = a[0]; } });
  });
  afterEach(() => vi.unstubAllGlobals());
  const e = (m: string) => senders.get(m)![0].p.encodings[0];
  const tick = () => new Promise((r) => setTimeout(r, 0));
  it('muted: silent at once, nothing goes out after a moment; open again at once', async () => {
    const l = make(), a = track(), to = new Map([['ann', 'full'], ['ben', 'low']] as const);
    l.send(a, to, true, 0);
    await tick();
    expect([e('ann').active, e('ann').maxBitrate, e('ben').maxBitrate]).toEqual([true, 24_000, 12_000]);
    l.send(a, to, false, 0);
    expect(a.enabled).toBe(false);
    t = SHUT_MS + 1;
    l.send(a, to, false, 0);
    await tick();
    expect([e('ann').active, e('ben').active]).toEqual([false, false]);
    l.send(a, to, true, 0);
    await tick();
    expect(e('ann').active).toBe(true);
  });
  it('push to talk keeps the way open where the line is good, so the first word is whole', async () => {
    const l = make(), a = track(), to = new Map([['ann', 'full'], ['ben', 'low']] as const);
    l.send(a, to, false, 0, true);
    await tick();
    t = SHUT_MS + 1;
    l.send(a, to, false, 0, true);
    await tick();
    expect([a.enabled, e('ann').active, e('ben').active]).toEqual([false, true, false]);
  });
  it('who takes none gets none; on a tight line silence is not sent', async () => {
    const l = make(), a = track();
    l.send(a, new Map([['ann', 'none'], ['ben', 'low'], ['cat', 'full']] as const), true, QUIET_MS + 1);
    await tick();
    expect([e('ann').active, e('ben').active, e('cat').active]).toEqual([false, false, true]);
  });
  it('another microphone is another send: the old one is stopped first', () => {
    const l = make(), a = track(), b = track(), to = new Map([['ann', 'full']] as const);
    l.send(a, to, true, 0);
    l.send(b, to, true, 0);
    expect(stopped).toEqual(['ann']);
    expect(senders.get('ann')!.map((x) => x.track)).toEqual([b]);
    l.send(null, new Map(), false, 0);
    expect([senders.get('ann'), l.count()]).toEqual([[], 0]);
  });
});

describe('the key T', () => {
  it('holds while it is down; not in a text field, not with Ctrl; lets go when the page loses the focus', () => {
    const win = new EventTarget(), doc = new EventTarget(), said: boolean[] = [];
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    const off = talkKey({ on: () => true, hold: (y) => said.push(y) });
    const key = (type: string, x: object = {}) => win.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { code: 'KeyT', ...x }));
    key('keydown', { ctrlKey: true });
    expect(said).toEqual([]);
    key('keydown');
    key('keydown');
    key('keyup');
    key('keydown');
    win.dispatchEvent(new Event('blur'));
    key('keyup');
    expect(said).toEqual([true, false, true, false]);
    key('keydown');
    off();
    expect(said.at(-1)).toBe(false);
    vi.unstubAllGlobals();
  });
});

it('a message that is not one of ours is not read', () => {
  const st = { t: 'st', n: 1, on: 'talk', mu: false, p: 'talk', q: 'full' };
  expect(VoiceMsgSchema.safeParse(st).success).toBe(true);
  for (const bad of [{ ...st, on: 'loud' }, { ...st, n: -1 }, { ...st, q: 'all' }, { t: 'no', n: 1, v: Array(101).fill('x') }, { t: 'no', n: 1, v: ['x'.repeat(65)] }]) expect(VoiceMsgSchema.safeParse(bad).success).toBe(false);
});
