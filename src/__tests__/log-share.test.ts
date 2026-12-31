import { describe, expect, it } from 'vitest';
import { createJournal, createLogShare, KEEP_LINES, LogMsgSchema, pack, unpack, type LogMsg } from '@/together/logShare';

/** 2027-01-01: "transfer logs from all devices always ... everyone has everyone's logs". */
function room(names: string[], lose: (m: LogMsg, n: number) => boolean = () => false) {
  let n = 0;
  const online = new Set(names);
  const pages = new Map<string, ReturnType<typeof device>>();
  const device = (name: string, page = `${name}page`) => {
    const journal = createJournal();
    const share = createLogShare({
      page,
      journal,
      head: () => `role: ${name}`,
      clean: (t) => t.replaceAll('Glass Tide', '[song]'),
      members: () => [...online].filter((x) => x !== name && online.has(name)),
      send: (m, to) => {
        expect(LogMsgSchema.safeParse(m).success).toBe(true);
        if (!online.has(to) || !online.has(name)) return false;
        if (!lose(m, ++n)) setTimeout(() => void pages.get(to)!.share.heard(m, name), 0);
        return true;
      },
    });
    const d = { journal, share, says: (i: number, k = 1) => void Array.from({ length: k }, (_, j) => journal.add(`${name} line ${i + j}.`)) };
    pages.set(name, d);
    return d;
  };
  names.forEach((x) => device(x));
  return { at: (x: string) => pages.get(x)!, reload: (x: string, page: string) => device(x, page), online };
}
const sleep = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

describe("everyone has everyone's debug log", () => {
  it('three devices: each copies the other two, with no song names', async () => {
    const r = room(['desk', 'phone', 'pad']);
    r.at('phone').says(1, 600);
    r.at('phone').journal.add('phone plays Glass Tide');
    r.at('pad').says(1);
    for (const x of ['desk', 'pad']) {
      await r.at(x).share.fresh(1500);
      const t = r.at(x).share.text();
      expect(count(t, /phone line \d+\./g)).toBe(600);
      expect(t).toContain('role: phone');
      expect(t).toContain('phone plays [song]');
      expect(t).not.toContain('Glass Tide');
    }
    expect(r.at('desk').share.text()).toContain('pad line 1.');
    expect(r.at('desk').share.count()).toBe(2);
  });
  it('a phone that is gone: what it sent before is still here, and nobody waits for it', async () => {
    const r = room(['desk', 'phone']);
    r.at('phone').says(1, 3);
    await r.at('phone').share.tick();
    await sleep();
    r.online.delete('phone');
    const t0 = Date.now();
    await r.at('desk').share.fresh(1500);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(count(r.at('desk').share.text(), /phone line/g)).toBe(3);
  });
  it('a lost message is asked for again; nothing is there twice', async () => {
    const r = room(['desk', 'phone'], (m, n) => m.t === 'log' && n === 1);
    r.at('phone').says(1, 5);
    await r.at('phone').share.tick();
    r.at('phone').says(6, 5);
    await r.at('phone').share.tick();
    await sleep();
    await r.at('desk').share.fresh(1500);
    const got = [...r.at('desk').share.text().matchAll(/phone line (\d+)\./g)].map((m) => +m[1]);
    expect(got).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
  it('a reload over there is a second page; the first one stays', async () => {
    const r = room(['desk', 'phone']);
    r.at('phone').says(1, 2);
    await r.at('desk').share.fresh(1500);
    r.reload('phone', 'phonetwo').says(50, 2);
    await r.at('desk').share.fresh(1500);
    const t = r.at('desk').share.text();
    expect(count(t, /=====\n/g)).toBe(2);
    expect(t).toMatch(/phone line 1\.[\s\S]*page 2 of 2[\s\S]*phone line 51\./);
  });
  it('a long session keeps the newest lines and says how many are gone', async () => {
    const r = room(['desk', 'phone']);
    r.at('phone').says(1, KEEP_LINES + 100);
    await r.at('desk').share.fresh(3000);
    await sleep(200);
    const t = r.at('desk').share.text();
    expect(t).toContain('(100 lines are gone)');
    expect(t).toContain(`phone line ${KEEP_LINES + 100}.`);
  });
  it('packs small, refuses rubbish and a bomb', async () => {
    const text = Array.from({ length: 250 }, (_, i) => `${i}.00s [app] bytes: serve get {"req":${i},"prio":3}`).join('\n');
    const z = await pack(text);
    expect(z.length).toBeLessThan(text.length / 4);
    expect(await unpack(z)).toBe(text);
    expect(await unpack('gAAAA')).toBeNull();
    expect(await unpack(await pack('x'.repeat(5_000_000)))).toBeNull();
  });
});
