import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createTalk, KEEP, MUTE_MS, muteLine, TalkMsgSchema, TEXT_MAX, tidy, type TalkMsg, type TalkState } from '@/together/talk';

/** Devices that hear each other while both are in `here`; `lose` drops the next messages. */
function party(names: string[]) {
  let t = 1_000_000;
  const here = new Set(names), kept = new Map<string, Map<string, string>>(), seen: Record<string, TalkState> = {}, all: Record<string, ReturnType<typeof createTalk>> = {};
  const post: { m: TalkMsg; from: string; to: string }[] = [];
  const box = { lose: 0, /** How wrong each device's idea of the session's clock is, until it knows better. */ off: {} as Record<string, number>, /** These run an app from before the chat: they ignore it. */ old: new Set<string>() };
  const names_: Record<string, string> = {};
  const open = (id: string) => {
    const s = kept.get(id) ?? new Map<string, string>();
    kept.set(id, s);
    all[id] = createTalk({
      room: 'r1', me: id, clock: () => t + (box.off[id] ?? 0), sure: () => !box.off[id], now: () => t,
      members: () => (here.has(id) ? [...here].filter((x) => x !== id && all[x]).map((x) => ({ id: x, name: names_[x] ?? x.toUpperCase() })) : []),
      send: (m, to) => (TalkMsgSchema.parse(m), box.lose > 0 ? box.lose-- : post.push({ m, from: id, to }), true),
      changed: (x) => void (seen[id] = x),
      store: { getItem: (k) => s.get(k) ?? null, setItem: (k, v) => void s.set(k, v), removeItem: (k) => void s.delete(k) },
    });
    all[id].start();
  };
  const settle = () => {
    for (let n = 0; post.length && n < 5000; n++) {
      const p = post.shift()!;
      if (here.has(p.to) && here.has(p.from) && !box.old.has(p.to)) all[p.to].heard(p.m, p.from);
    }
    expect(post.length).toBe(0);
  };
  const run = (sec: number) => {
    for (let i = 0; i < sec; i++) (t += 1000), Object.entries(all).forEach(([id, x]) => box.old.has(id) || x.tick()), settle();
  };
  names.forEach(open);
  return { here, all, seen, box, names: names_, post, open, run, settle, texts: (id: string) => seen[id].lines.map((l) => `${l.me ? 'me' : l.name}: ${l.text}`) };
}

describe('the chat of a session', () => {
  it('the app holds the one look that was picked: nothing of the others, no demo', () => {
    for (const f of ['Talk.tsx', 'TalkRoot.tsx', 'talk.css']) expect(readFileSync(`src/together/ui/session/${f}`, 'utf8')).not.toMatch(/talkdemo|talkLooks|talkBoards|tk-(pass-)?[bc]\b/);
  });
  it('everyone reads every line once, in the same order, with the writer’s name', () => {
    const p = party(['ann', 'ben', 'cy']);
    p.run(2);
    p.all.ann.say('Hello');
    p.settle();
    p.all.ben.say('Hi!');
    p.run(10);
    expect(p.texts('cy')).toEqual(['ANN: Hello', 'BEN: Hi!']);
    expect(p.texts('ann')).toEqual(['me: Hello', 'BEN: Hi!']);
  });
  it('a lost line comes again, and is not there twice when only the answer was lost', () => {
    const p = party(['ann', 'ben']);
    p.run(2);
    p.box.lose = 1;
    p.all.ann.say('One');
    p.settle();
    expect(p.texts('ben')).toEqual([]);
    expect(p.seen.ann.lines[0].waits).toBe(true);
    p.run(4);
    expect(p.texts('ben')).toEqual(['ANN: One']);
    expect(p.seen.ann.lines[0].waits).toBe(false);
    p.all.ann.say('Two');
    p.box.lose = 1; // (the answer)
    p.run(8);
    expect(p.texts('ben')).toEqual(['ANN: One', 'ANN: Two']);
  });
  it('a phone that was away gets what it missed, and a newcomer gets all of it', () => {
    const p = party(['ann', 'ben']);
    p.run(2);
    p.here.delete('ben');
    for (let i = 0; i < 100; i++) p.all.ann.say(`Line ${i}`);
    p.run(5);
    p.here.add('ben').add('cy');
    p.open('cy');
    p.run(10);
    for (const id of ['ben', 'cy']) expect(p.texts(id)).toEqual(Array.from({ length: 100 }, (_, i) => `ANN: Line ${i}`));
  });
  it('a reload keeps the chat, and lines written after it arrive too', () => {
    const p = party(['ann', 'ben']);
    p.run(2);
    p.all.ann.say('Before');
    p.run(1);
    p.all.ben.say('Answer');
    p.run(2);
    p.open('ann');
    expect(p.texts('ann')).toEqual(['me: Before', 'BEN: Answer']);
    p.all.ann.say('After');
    p.run(5);
    expect(p.texts('ben')).toEqual(['ANN: Before', 'me: Answer', 'ANN: After']);
  });
  it('unread: lines of others since the chat was last open', () => {
    const p = party(['ann', 'ben']);
    p.run(2);
    p.all.ann.say('One');
    p.run(1);
    expect([p.seen.ann.unread, p.seen.ben.unread]).toEqual([0, 1]);
    p.all.ben.look(true);
    expect(p.seen.ben.unread).toBe(0);
    p.all.ben.look(false);
    p.run(1);
    p.all.ann.say('Two');
    p.run(1);
    expect(p.seen.ben.unread).toBe(1);
  });
  it('the end forgets the lines, here and in what a reload would read', () => {
    const p = party(['ann', 'ben']);
    p.all.ann.say('Secret');
    p.all.ann.end();
    expect(p.seen.ann).toEqual({ on: false, lines: [], unread: 0, here: [], mute: [] });
    p.open('ann');
    expect(p.texts('ann')).toEqual([]);
  });
  it('very many lines: the newest stay', () => {
    const p = party(['ann', 'ben']);
    for (let i = 0; i < KEEP + 50; i++) p.all.ann.say(`L${i}`);
    p.run(20);
    expect(p.seen.ben.lines.length).toBe(KEEP);
    expect(p.texts('ben').at(-1)).toBe(`ANN: L${KEEP + 49}`);
  });
  it('someone whose app has no chat yet: said plainly, and not for ever "on its way"; after a reload there it arrives', () => {
    const p = party(['ann', 'ben', 'cy']);
    p.box.old.add('cy');
    p.run(2);
    p.all.ann.say('Hello');
    p.run(5);
    expect(p.seen.ann.mute).toEqual([]); // (too early to say)
    p.run(MUTE_MS / 1000);
    expect(p.seen.ann.mute).toEqual([{ id: 'cy', name: 'CY' }]);
    expect(p.seen.ann.here.map((m) => m.name)).toEqual(['BEN', 'CY']);
    p.box.old.delete('cy');
    p.open('cy');
    p.run(3);
    expect(p.texts('cy')).toEqual(['ANN: Hello']);
    expect(p.seen.ann.mute).toEqual([]);
    p.here.delete('cy');
    p.run(1);
    expect(p.seen.ann.here.map((m) => m.name)).toEqual(['BEN']);
  });
  it('a device that only reads is not taken for an old one, and one that left is not named', () => {
    const p = party(['ann', 'ben']);
    p.box.old.add('ben');
    p.all.ann.say('Hello');
    p.run(20);
    expect(p.seen.ann.mute).toHaveLength(1);
    p.here.delete('ben');
    p.run(1);
    expect(p.seen.ann.mute).toEqual([]);
    const q = party(['ann', 'ben']);
    q.all.ann.say('Hello');
    q.run(40);
    expect(q.seen.ann.mute).toEqual([]);
  });
  it('the words about them', () => {
    const [ben, mia, kai] = [{ id: 'b', name: 'Ben' }, { id: 'm', name: 'Mia' }, { id: 'k', name: 'Kai' }];
    expect(muteLine([], () => true)).toBeNull();
    expect(muteLine([ben], () => true)).toBe('Ben can’t see this chat: the app there is an older version. Ask them to reload it.');
    expect(muteLine([ben, mia, kai], (id) => id !== 'k')).toBe('Ben and Mia can’t see this chat: the app there is an older version. Ask them all to reload it. Kai can’t see this chat: no answer from there yet.');
  });
  it('a removed person gets no further lines, even when that device asks', () => {
    const p = party(['ann', 'ben', 'cy']);
    p.run(2);
    p.all.ann.say('For all');
    p.run(2);
    p.here.delete('ben');
    p.all.ann.say('Without Ben');
    p.all.ann.heard({ t: 'have', e: '', i: 0 }, 'ben');
    expect(p.post.filter((x) => x.to === 'ben')).toEqual([]);
    p.run(10);
    expect(p.texts('ben')).toEqual(['ANN: For all']);
    expect(p.texts('cy')).toEqual(['ANN: For all', 'ANN: Without Ben']);
  });
  it('the name of someone who left stays with the lines; a name that changes, changes', () => {
    const p = party(['ann', 'ben']);
    p.names.ben = '';
    p.run(2);
    p.all.ben.say('Bye');
    p.settle();
    p.names.ben = 'Ben';
    p.run(1);
    expect(p.texts('ann')).toEqual(['Ben: Bye']);
    p.here.delete('ben');
    p.run(5);
    p.all.ann.say('Gone');
    p.open('ann'); // (and after a reload)
    expect(p.texts('ann')).toEqual(['Ben: Bye', 'me: Gone']);
  });
  it('lines stay lines; no tricks with the writing direction, nothing that looks empty, never too long', () => {
    expect(tidy('  a\r\nb \n\n\n\n c\u202e ')).toBe('a\nb\n\nc');
    expect(tidy('a\tb\u0000c')).toBe('a b c');
    expect([tidy(' \n '), tidy('\u200b\u200b')]).toEqual(['', '']);
    expect(tidy('<b>hi</b>')).toBe('<b>hi</b>');
    expect(tidy('x'.repeat(900))).toHaveLength(TEXT_MAX);
  });
  it('lines that come before this device knows the session’s clock keep their order, also after a reload', () => {
    const p = party(['ann', 'ben', 'cy']);
    p.run(2);
    p.here.delete('cy');
    for (let i = 0; i < 12; i++) (p.all.ann.say(`q${i}`), p.run(1));
    p.all.ben.say('answer');
    p.run(2);
    const want = [...Array.from({ length: 12 }, (_, i) => `ANN: q${i}`), 'BEN: answer'];
    p.box.off.cy = -600_000;
    p.here.add('cy');
    p.run(5);
    expect(p.texts('cy')).toEqual(want);
    p.open('cy');
    expect(p.texts('cy')).toEqual(want);
    delete p.box.off.cy;
    p.run(2);
    p.all.ann.say('later');
    p.run(2);
    expect(p.texts('cy')).toEqual([...want, 'ANN: later']);
  });
  it('a writer whose clock is wrong: its lines are not put into tomorrow, and stay in the order they were written', () => {
    const p = party(['ann', 'ben']);
    p.run(2);
    for (let i = 0; i < 12; i++) p.all.ann.heard({ t: 'say', e: 'bookbook', i, l: [{ at: 9e12, x: `n${i}` }] }, 'ben');
    p.run(10);
    p.all.ann.say('mine');
    expect(p.texts('ann')).toEqual([...Array.from({ length: 12 }, (_, i) => `BEN: n${i}`), 'me: mine']);
    expect(Math.max(...p.seen.ann.lines.map((l) => l.at))).toBeLessThan(1e10);
  });
  it('ended, nothing brings it back: no line, no second passing, no look', () => {
    const p = party(['ann', 'ben']);
    p.run(2);
    p.all.ben.say('Hello');
    p.settle();
    p.all.ann.end();
    p.all.ann.tick();
    p.names.ben = 'Ben';
    p.all.ann.tick();
    p.all.ann.look(true);
    expect(p.seen.ann.on).toBe(false);
  });
});
