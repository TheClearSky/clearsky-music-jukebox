import { describe, expect, it, vi } from 'vitest';
import type { LightAsk } from '@/together/bytes/protocol';
import type { Level, Quality } from '@/together/light/level';
import { COPY_WAIT_MS, LightListener } from '@/together/light/listener';

const song = (sid: string, o = {}) => ({ sid, owner: 'desk', size: 3_200_000, ms: 200_000, ...o });
function ear(o: { level?: Level; quality?: Quality; canPlay?: boolean } = {}) {
  let at = 1000;
  const here: Record<string, { bytes?: number; complete?: boolean; failed?: boolean; gone?: boolean }> = {}, asked: LightAsk[] = [], gone: string[] = [], forgot: string[] = [], log: string[] = [], routed = new Set<string>();
  const set = { quality: o.quality ?? ('auto' as Quality), ms: 200_000 as number | null, size: 1_700_000, link: true, silent: false };
  const l = new LightListener({
    tell: (_to, m) => set.link && (asked.push(m), true),
    canPlay: () => o.canPlay ?? true,
    quality: () => set.quality,
    here: (id) => ({ bytes: 0, complete: false, failed: false, ...here[id] }),
    routed: (sid) => routed.has(sid),
    open: () => (set.silent ? new Promise(() => {}) : Promise.resolve({ size: set.size, mime: 'audio/ogg', ms: set.ms })),
    giveUp: (id) => void gone.push(id),
    forget: (id) => (delete here[id], void forgot.push(id)),
    log: (e, x) => void log.push(`${e} ${JSON.stringify(x ?? {})}`),
    now: () => at,
    saved: o.level ?? 64,
  });
  const ready = (sid: string, kbps: 64 | 48 = 64) => l.onReply({ t: 'lited', v: 1, sid, kbps, is: 'ready' }, 'desk');
  const to = (level: Level) => void ((l as unknown as { line: { level: Level } }).line.level = level);
  return { l, here, asked, gone, forgot, to, log, routed, set, ready, wait: (ms: number) => void (at += ms) };
}

describe('which copy of a song this device takes (LightListener)', () => {
  it('a good line: the song as it is, and nobody is asked for anything', () => {
    const x = ear({ level: 0 });
    expect([x.l.choose(song('a')), x.asked]).toEqual(['a', []]);
  });
  it('a slow one: asks, waits a moment for the copy, then takes it, before and when it plays', async () => {
    const x = ear();
    expect(x.l.choose(song('a'))).toBeNull();
    expect(x.asked).toEqual([{ t: 'lite', v: 1, sid: 'a', kbps: 64 }]);
    x.ready('a');
    expect(x.l.choose(song('a'))).toBe('l64-a');
    expect([x.l.idOf('a'), x.l.songOf('l64-a'), x.l.songOf('a')]).toEqual(['l64-a', 'a', 'a']);
    expect(await x.l.start(song('a'))).toBe('l64-a');
    x.l.lock('a');
    expect(x.l.playing()).toBe(64);
  });
  it('never waits when the song starts, and not for ever before that', async () => {
    const x = ear();
    expect(await x.l.start(song('a'))).toBeNull();
    const y = ear();
    y.l.choose(song('a'));
    y.wait(COPY_WAIT_MS + 1);
    expect(y.l.choose(song('a'))).toBe('a');
    y.ready('a'); // (ready after all, and the song has not started)
    expect(y.l.choose(song('a'))).toBe('l64-a');
  });
  it('the song that plays is never switched, whatever the line does and the user chooses; the next one is', async () => {
    const x = ear({ level: 0 });
    expect(await x.l.start(song('a'))).toBeNull();
    x.l.lock('a');
    for (let t = 0; t < 30; t++) {
      x.wait(500);
      x.l.tick({ sid: 'a', playing: true, pos: t / 2, ahead: 0, toEnd: false, reach: true, size: 3_200_000, ms: 200_000, speed: 1 });
    }
    expect(x.l.level()).toBe(64);
    x.ready('a');
    expect([x.l.choose(song('a')), x.l.playing()]).toEqual(['a', 0]);
    x.l.choose(song('b'));
    x.ready('b');
    expect(x.l.choose(song('b'))).toBe('l64-b');
    await x.l.start(song('b'));
    x.l.lock('b');
    x.set.quality = 'original';
    expect([x.l.choose(song('b')), x.l.choose(song('c'))]).toEqual(['l64-b', 'c']);
  });
  it('what is here already is used: the whole song, or when less than a copy is missing; the first seconds alone are not', () => {
    const x = ear();
    for (const s of ['a', 'b', 'c']) (x.l.choose(song(s)), x.ready(s));
    x.here.a = { complete: true, bytes: 3_200_000 };
    x.here.b = { bytes: 1_600_000 };
    x.here.c = { bytes: 200_000 };
    expect(['a', 'b', 'c'].map((s) => x.l.choose(song(s)))).toEqual(['a', 'b', 'l64-c']);
  });
  it('a copy fetched before the line got better is still used, once', async () => {
    const x = ear();
    x.l.choose(song('a'));
    x.ready('a');
    x.l.choose(song('a'));
    x.here['l64-a'] = { complete: true };
    (x.l as unknown as { line: { level: Level } }).line.level = 0;
    expect(await x.l.start(song('a'))).toBe('l64-a');
    x.l.lock('a');
    x.l.lock('b');
    expect(x.l.choose(song('a'))).toBe('a');
  });
  it('the owner says no, or nothing at all (an older version), or is away: the song as it is', async () => {
    const x = ear();
    x.l.choose(song('a'));
    x.l.onReply({ t: 'lited', v: 1, sid: 'a', kbps: 64, is: 'no', why: 'too long' }, 'desk');
    expect(x.l.choose(song('a'))).toBe('a');
    x.wait(1e6);
    x.l.choose(song('a'));
    expect(x.asked.length).toBe(1);
    const old = ear();
    for (let i = 0; i < 30; i++) (old.wait(500), old.l.choose(song('a')));
    expect(old.l.choose(song('a'))).toBe('a');
    const away = ear();
    away.set.link = false;
    expect(away.l.choose(song('a'))).toBe('a');
    const other = ear();
    other.routed.add('a');
    expect([other.l.choose(song('a')), other.asked.length]).toEqual(['a', 0]);
  });
  it('an answer that got lost with the connection: asks again, and takes the copy after all', () => {
    const x = ear();
    x.l.choose(song('a'));
    x.l.onReply({ t: 'lited', v: 1, sid: 'a', kbps: 64, is: 'wait' }, 'desk'); // ("ready" never arrives)
    x.wait(5000);
    x.l.choose(song('a'));
    expect(x.asked.length).toBe(1);
    x.wait(4000);
    x.l.choose(song('a'));
    expect(x.asked.length).toBe(2);
    x.ready('a');
    expect(x.l.choose(song('a'))).toBe('l64-a');
  });
  it('a small song, a browser that plays no such file, "Always original": not asked', () => {
    expect(ear().l.choose(song('a', { size: 1_700_000 }))).toBeNull(); // (48 is still smaller)
    const x = ear();
    expect(x.l.choose(song('a', { size: 1_300_000 }))).toBe('a');
    expect(ear({ canPlay: false }).l.choose(song('a'))).toBe('a');
    expect(ear({ quality: 'original' }).l.choose(song('a'))).toBe('a');
    expect(ear({ level: 0, quality: 'light' }).l.choose(song('a'))).toBeNull();
  });
  it('a copy of another length is not played: every device would be at another place', async () => {
    for (const ms of [197_000, null]) {
      const x = ear();
      x.l.choose(song('a'));
      x.ready('a');
      x.set.ms = ms;
      expect(await x.l.start(song('a'))).toBeNull();
      expect([x.l.choose(song('a')), x.gone]).toEqual(['a', ['l64-a']]);
    }
  });
  it('a copy that stops coming: the song goes on as it is, and the copy is not tried again', async () => {
    const x = ear();
    x.l.choose(song('a'));
    x.ready('a');
    await x.l.start(song('a'));
    x.l.lock('a');
    x.l.rerouted('a');
    expect(x.gone).toEqual(['l64-a']);
    expect(x.l.refuse('a')).toBe(true);
    expect([x.l.idOf('a'), await x.l.start(song('a')), x.l.refuse('a')]).toEqual(['a', null, false]);
  });
  it('a song runs dry: only after it has played for a while, once for each dry spell, and not while its owner is away', () => {
    const dry = (o: Partial<{ reach: boolean; toEnd: boolean; ahead: number; playing: boolean }> = {}, secs = 20, jump = 0) => {
      const x = ear({ level: 0 });
      x.l.lock('a');
      for (let t = 0; t < secs; t += 0.5) {
        x.wait(500);
        x.l.tick({ sid: 'a', playing: true, pos: t + (jump ? Math.floor(t / 6) * jump : 0), ahead: 0, toEnd: false, reach: true, size: 3_200_000, ms: 200_000, speed: 1, ...o });
      }
      return x.l.level();
    };
    expect(dry()).toBe(64);
    expect([dry({}, 7), dry({ reach: false }), dry({ toEnd: true }), dry({ ahead: 2 }), dry({ playing: false }), dry({}, 60, 30)]).toEqual([0, 0, 0, 0, 0, 0]);
  });
  it('the log says level and reason, never a song', async () => {
    const x = ear({ level: 0 });
    x.l.onPace(true);
    for (let i = 0; i < 20; i++) (x.wait(1600), x.l.onPace(true), x.l.tick({ sid: 'songid', playing: true, pos: i * 1.6, ahead: 9, toEnd: false, reach: true, size: 3_200_000, ms: 200_000, speed: 1 }), x.l.meter.frame(16_000, 1000 + (i + 1) * 1600));
    expect(x.log).toEqual(['light: level {"from":"original","to":48,"why":"slow","kBps":10,"needs":16}']);
    x.l.lock('songid');
    expect(x.log.join()).not.toContain('songid');
  });
  const begun = (bytes: number) => {
    const x = ear();
    x.l.choose(song('a'));
    x.ready('a');
    x.l.choose(song('a'));
    x.here['l64-a'] = { bytes };
    return x;
  };
  it('the line changes while the next song waits: a copy that is mostly here is not thrown away', async () => {
    for (const level of [48, 0] as const) {
      const x = begun(1_580_000);
      x.to(level);
      x.l.choose(song('a'));
      x.ready('a', 48);
      expect(x.l.choose(song('a'))).toBe('l64-a');
      expect(await x.l.start(song('a'))).toBe('l64-a');
    }
  });
  it('...one that has hardly begun is: the smaller one on a slower line, the song as it is on a good one', () => {
    const down = begun(100_000), up = begun(100_000);
    down.to(48);
    expect(down.l.choose(song('a'))).toBeNull();
    down.ready('a', 48);
    expect(down.l.choose(song('a'))).toBe('l48-a');
    up.to(0);
    expect(up.l.choose(song('a'))).toBe('a');
    const user = begun(1_580_000);
    user.set.quality = 'original';
    expect(user.l.choose(song('a'))).toBe('a');
  });
  it('the song starts and the copy for this line is not made yet: another copy that is ready, not the heavy original', async () => {
    const x = begun(0);
    x.to(48);
    expect(await x.l.start(song('a'))).toBe('l64-a');
    const y = ear({ level: 48 });
    y.l.choose(song('b'));
    y.ready('b', 48);
    y.to(64);
    expect(await y.l.start(song('b'))).toBe('l48-b');
    expect(await ear().l.start(song('c'))).toBeNull();
  });
  it('the owner has the copy no more (it reloaded, or needed the room): asked for again, a few times', () => {
    const x = begun(0);
    for (let n = 2; n < 9; n++) {
      x.here['l64-a'] = { failed: true, gone: true };
      const now = x.l.choose(song('a'));
      if (n > 4) {
        expect([now, x.asked.length]).toEqual(['a', 4]);
        continue;
      }
      expect([now, x.asked.length, x.forgot.length]).toEqual([null, n, n - 1]);
      x.ready('a');
      expect(x.l.choose(song('a'))).toBe('l64-a');
    }
  });
  it('...also when that shows while it plays; a copy that does not play here is not asked for again', () => {
    const x = begun(0);
    x.l.lock('a');
    x.here['l64-a'] = { failed: true, gone: true };
    expect(x.l.refuse('a')).toBe(true);
    x.l.lock('b');
    expect(x.l.choose(song('a'))).toBeNull();
    expect(x.asked).toHaveLength(2);
    const y = begun(0);
    y.here['l64-a'] = { failed: true };
    expect([y.l.choose(song('a')), y.asked.length]).toEqual(['a', 1]);
  });
  it('an owner that is silent when the song starts holds it up for three seconds, not more', async () => {
    vi.useFakeTimers();
    try {
      const x = begun(0);
      x.set.silent = true;
      let got: string | null | undefined;
      void x.l.start(song('a')).then((id) => (got = id));
      await vi.advanceTimersByTimeAsync(2900);
      expect(got).toBeUndefined();
      await vi.advanceTimersByTimeAsync(200);
      expect([got, x.l.idOf('a'), x.forgot]).toEqual([null, 'a', ['l64-a']]);
      x.set.silent = false;
      x.l.choose(song('a'));
      x.ready('a');
      expect(x.l.choose(song('a'))).toBe('l64-a');
    } finally {
      vi.useRealTimers();
    }
  });
  it('only the owner that was asked can answer', () => {
    const x = ear();
    x.l.choose(song('a'));
    x.l.onReply({ t: 'lited', v: 1, sid: 'a', kbps: 64, is: 'no', why: 'too long' }, 'other');
    expect(x.l.choose(song('a'))).toBeNull();
    x.ready('a');
    expect(x.l.choose(song('a'))).toBe('l64-a');
  });
});
