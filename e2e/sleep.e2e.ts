import { expect, test, type Browser, type Page } from '@playwright/test';
import { join as joinPath } from 'node:path';
import { device, join, rulesBroken, songs, SRC, start, tone } from './helpers';

/** The sleep timer (src/night): on one device with the sound recorded behind everything, and in a session. */
const OUT = joinPath(import.meta.dirname, '.out', 'sleep');
const DIR = joinPath(OUT, 'tones');
const card = (p: Page) => p.getByRole('dialog', { name: 'Queue' });
const moon = (p: Page) => card(p).locator('.sl-row > button');
const openCard = async (p: Page) => {
  if (!(await card(p).count())) {
    const key = p.locator('.pb-fan-btn').filter({ visible: true });
    if (await key.count()) await key.click();
    else {
      await p.getByRole('button', { name: /^More: this song/ }).filter({ visible: true }).click();
      await p.getByRole('menuitem', { name: /^Queue/ }).click();
    }
  }
  await expect(card(p)).toBeVisible();
};
const openPanel = async (p: Page) => {
  await openCard(p);
  if ((await moon(p).getAttribute('aria-expanded')) !== 'true') await moon(p).click();
  await expect(card(p).locator('.sl')).toBeVisible();
};
/** The panel's own doing, with lengths a test can wait for. */
const sleep = (p: Page, e: { min: number } | 'song' | 'queue') => p.evaluate(async ([src, e]) => void (await import(/* @vite-ignore */ `${src}night/run.ts`)).sleepAfter(e), [SRC, e] as const);
const now = (p: Page) =>
  p.evaluate(async (src) => {
    const s = (await import(/* @vite-ignore */ `${src}player/player.ts`)).playerStore.get();
    return { t: (s.track?.title ?? null) as string | null, at: s.position as number, playing: s.playing as boolean, volume: s.volume as number, remote: s.sessionMode as boolean };
  }, SRC);
const waits = (p: Page) =>
  p.evaluate(async (src) => {
    const { player } = await import(/* @vite-ignore */ `${src}player/player.ts`), { libraryStore } = await import(/* @vite-ignore */ `${src}library/store.ts`);
    const all = new Map(libraryStore.get().tracks.map((t: { folderId: string; fileKey: string; title: string }) => [`${t.folderId}\u0000${t.fileKey}`, t.title]));
    return player.upcoming(99).map((id: string) => all.get(id)) as string[];
  }, SRC);

/** A device that writes down how loud its speaker is: the strongest sample of every tenth of a second, behind the last gain. */
async function heardDevice(browser: Browser) {
  const d = await device(browser);
  await d.page.addInitScript(() => {
    const w = window as unknown as { __loud: { at: number; peak: number }[] };
    w.__loud = [];
    const real = AudioNode.prototype.connect as (this: AudioNode, ...a: unknown[]) => AudioNode, taps = new WeakMap<BaseAudioContext, Promise<AudioNode>>();
    AudioNode.prototype.connect = function (this: AudioNode, ...a: unknown[]) {
      const out = real.apply(this, a);
      if (a[0] instanceof AudioDestinationNode && this.context instanceof AudioContext) {
        const c = this.context;
        const code = "registerProcessor('e2e-loud', class extends AudioWorkletProcessor { n = 0; m = 0; process([i]) { for (const x of i[0] ?? []) this.m = Math.max(this.m, Math.abs(x)); if (++this.n * 128 >= sampleRate / 10) { this.port.postMessage(this.m); this.n = this.m = 0; } return true; } })";
        if (!taps.has(c)) taps.set(c, c.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))).then(() => {
          const t = new AudioWorkletNode(c, 'e2e-loud', { numberOfOutputs: 0 });
          t.port.onmessage = (e) => void w.__loud.push({ at: Date.now(), peak: e.data as number });
          return t;
        }));
        void taps.get(c)!.then((t) => real.call(this, t));
      }
      return out;
    } as typeof AudioNode.prototype.connect;
  });
  await d.page.reload({ waitUntil: 'domcontentloaded' });
  await d.page.waitForSelector('.tg-seal');
  return d;
}
const loud = (p: Page) => p.evaluate(() => (window as unknown as { __loud: { at: number; peak: number }[] }).__loud);
/** The loudest in a stretch of time (the tones swell every 4 s). */
const peak = (l: { at: number; peak: number }[], from: number, to: number) => Math.max(0, ...l.filter((x) => x.at >= from && x.at < to).map((x) => x.peak));

test('one minute: the recorded sound fades to nothing and stops; the volume is as it was and the next Play is at full level', async ({ browser }) => {
  test.setTimeout(240_000);
  const { page: p, errors } = await heardDevice(browser);
  await songs(p, [tone(DIR, 'Quiet Harbour', 300, 150), tone(DIR, 'Quiet Signal', 420, 150)]);
  await p.locator('.px-row', { hasText: 'Quiet Harbour' }).first().click();
  await expect.poll(async () => (await now(p)).playing).toBe(true);
  const before = (await now(p)).volume;
  await openPanel(p);
  await card(p).getByRole('button', { name: '30 s', exact: true }).click();
  await p.waitForTimeout(4500);
  const own = card(p).getByRole('spinbutton', { name: /own minutes/ });
  await own.fill('1');
  const t0 = Date.now();
  await own.press('Enter');
  await expect(moon(p)).toContainText(/in less than a minute|in 1 min/);
  await expect(moon(p)).toContainText('getting quieter', { timeout: 40_000 });
  await p.waitForTimeout(6500);
  // Somebody who is awake is asked; nobody answers.
  // (the card has its own key: the note is for when it is closed)
  await card(p).getByRole('button', { name: 'Close queue' }).click();
  await p.keyboard.press('Shift');
  await expect(p.locator('.px-toast', { hasText: 'Sleep timer' }).getByRole('button', { name: 'Keep playing' })).toBeVisible();
  await expect.poll(async () => (await now(p)).playing, { timeout: 40_000 }).toBe(false);
  const over = Date.now();
  await p.waitForTimeout(3000);
  const l = await loud(p), s = (n: number) => t0 + n * 1000;
  const got = [peak(l, t0 - 4000, t0), peak(l, s(24), s(29)), peak(l, s(40), s(45)), peak(l, s(50), s(55)), peak(l, s(57), s(59.5)), peak(l, over + 200, over + 3000)];
  console.log(`stopped after ${((over - t0) / 1000).toFixed(1)} s; peaks before, at 24, 40, 50, 57 s and after the end: ${got.map((x) => x.toFixed(4)).join(', ')}`);
  expect(Math.abs(over - t0 - 60_000)).toBeLessThan(2500);
  expect(got[0]).toBeGreaterThan(0.05);
  expect(got[1]).toBeGreaterThan(got[0] * 0.9);
  expect(got[2] / got[0]).toBeGreaterThan(0.4);
  expect(got[2] / got[0]).toBeLessThan(0.75);
  expect(got[3] / got[0]).toBeLessThan(0.4);
  expect(got[4] / got[0]).toBeLessThan(0.14);
  expect(got[5]).toBeLessThan(0.001);
  const s1 = await now(p);
  expect([s1.volume, s1.t]).toEqual([before, 'Quiet Harbour']);
  expect(await p.evaluate(() => localStorage.getItem('clearsky-music-jukebox-volume'))).toBe(null); // (never written)
  await openCard(p);
  await expect(moon(p)).toContainText('Sleep timer');
  // Play: at once as loud as before.
  const play = Date.now();
  await p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}player/player.ts`)).player.play(), SRC);
  await p.waitForTimeout(5000);
  expect(peak(await loud(p), play, play + 5000)).toBeGreaterThan(got[0] * 0.9);
  expect(errors).toEqual([]);
  await p.context().close();
});

test('a pause in the middle of a song’s fade: the rest is heard; a tab opened from this one has no timer', async ({ browser }) => {
  const { page: p, errors } = await heardDevice(browser);
  await songs(p, [tone(DIR, 'Still Harbour', 300, 90), tone(DIR, 'Still Signal', 420, 90)]);
  await p.locator('.px-row', { hasText: 'Still Harbour' }).first().click();
  await expect.poll(async () => (await now(p)).playing).toBe(true);
  await p.waitForTimeout(4500);
  const full = peak(await loud(p), Date.now() - 4200, Date.now());
  const player = (what: string, x?: number) => p.evaluate(async ([src, what, x]) => void (await (await import(/* @vite-ignore */ `${src}player/player.ts`)).player[what as string](x)), [SRC, what, x] as const);
  await openPanel(p);
  await player('seek', 62);
  await card(p).getByRole('button', { name: 'This song' }).click();
  const [q] = await Promise.all([p.context().waitForEvent('page'), p.evaluate(() => void window.open(location.href, '_blank'))]);
  await q.waitForSelector('.tg-seal');
  await q.waitForTimeout(2000);
  await openCard(q);
  await expect(moon(q)).toContainText('Sleep timer');
  expect(await q.evaluate(() => sessionStorage.getItem('clearsky-music-jukebox-sleeping'))).toBe(null);
  await q.close();
  await player('seek', 74); // (6 s into its fade of 20)
  await p.waitForTimeout(1500);
  await player('pause');
  await p.waitForTimeout(20_000);
  await expect(moon(p)).toContainText('getting quieter');
  const t = Date.now();
  await player('play');
  await p.waitForTimeout(5000);
  const heard = peak(await loud(p), t + 700, t + 5000) / full;
  console.log(`after the pause: ${heard.toFixed(2)} of the full level`);
  expect(heard).toBeGreaterThan(0.35);
  expect(heard).toBeLessThan(0.95);
  await expect.poll(async () => (await now(p)).t, { timeout: 25_000 }).toBe('Still Signal');
  expect((await now(p)).playing).toBe(false);
  expect(errors).toEqual([]);
  await p.context().close();
});

test('the queue’s timer ends with the playing song when Repeat one is switched on later, here and by the host of a session', async ({ browser }) => {
  const [a, b] = [await device(browser), await device(browser)], [H, G] = [a.page, b.page];
  await songs(H, [tone(DIR, 'Ring Shore', 300, 60), tone(DIR, 'Ring Road', 420, 60)]);
  await H.locator('.px-row', { hasText: 'Ring Shore' }).first().click();
  const player = (what: string, x: unknown) => H.evaluate(async ([src, what, x]) => void (await (await import(/* @vite-ignore */ `${src}player/player.ts`)).player[what as string](x)), [SRC, what, x] as const);
  await openPanel(H);
  await card(H).getByRole('button', { name: 'The queue', exact: true }).click();
  await player('repeat', 'one');
  await expect(card(H).locator('.sl')).toContainText('Repeat one is on: the music stops after this song.');
  await player('seek', 55);
  await expect.poll(async () => (await now(H)).playing, { timeout: 20_000 }).toBe(false);
  await H.waitForTimeout(1500);
  expect([(await now(H)).playing, (await now(H)).t]).toEqual([false, 'Ring Shore']);
  await expect(moon(H)).toContainText('Sleep timer');

  await card(H).getByRole('button', { name: 'Close queue' }).click();
  await expect(card(H)).toHaveCount(0);
  await join(G, await start(H, 'Desk'), 'Pocket', H);
  type W = { __jukeboxLibrary: { mode(): string; shareTracks(t: unknown[]): Promise<{ took: string[] }>; play: { play(s: string[]): Promise<boolean> }; setModes(m: { repeat: string }): void; line(): { playing: boolean } | null; request(op: string, sec?: number): void } };
  const lib = (p: Page) => p.evaluate(() => (window as unknown as W).__jukeboxLibrary.mode());
  await H.evaluate(async (src) => {
    const st = (await import(/* @vite-ignore */ `${src}library/store.ts`)).libraryStore.get(), lib = (window as unknown as W).__jukeboxLibrary;
    await lib.play.play((await lib.shareTracks(st.tracks)).took);
  }, SRC);
  await expect.poll(async () => (await now(G)).playing, { timeout: 30_000 }).toBe(true);
  await sleep(G, 'queue');
  await H.evaluate(() => (window as unknown as W).__jukeboxLibrary.setModes({ repeat: 'one' }));
  await G.waitForTimeout(1500);
  await H.evaluate(() => (window as unknown as W).__jukeboxLibrary.request('seek', 52));
  await expect.poll(() => lib(G), { timeout: 20_000 }).toBe('local');
  expect((await now(G)).playing).toBe(false);
  await H.waitForTimeout(3000);
  expect(await H.evaluate(() => (window as unknown as W).__jukeboxLibrary.line()?.playing)).toBe(true);
  for (const d of [a, b]) (expect(await rulesBroken(d.page)).toEqual([]), expect(d.errors).toEqual([]), await d.page.context().close());
});

test('the end of this song holds with Catchy mode and Repeat all; the next song waits; a fade is taken back by Keep playing', async ({ browser }) => {
  const { page: p, errors } = await device(browser);
  await songs(p, [tone(DIR, 'Round Meadow', 300, 90), tone(DIR, 'Round Tower', 420, 90)]);
  await p.evaluate(async (src) => void (await import(/* @vite-ignore */ `${src}prefs/prefs.ts`)).prefs.set({ dropMode: true }), SRC);
  await p.locator('.px-row', { hasText: 'Round Meadow' }).first().click();
  await p.evaluate(async (src) => void (await import(/* @vite-ignore */ `${src}player/player.ts`)).player.repeat('all'), SRC);
  await openPanel(p);
  await card(p).getByRole('button', { name: 'This song' }).click();
  await expect(moon(p)).toContainText('after this song');
  const seek = (sec: number) => p.evaluate(async ([src, sec]) => void (await import(/* @vite-ignore */ `${src}player/player.ts`)).player.seek(sec), [SRC, sec] as const);
  await seek(80);
  await expect(moon(p)).toContainText('getting quieter');
  await card(p).getByRole('button', { name: 'Keep playing' }).click();
  await expect(moon(p)).toContainText('Sleep timer');
  await card(p).getByRole('button', { name: 'This song' }).click();
  await seek(84);
  await expect.poll(async () => (await now(p)).t, { timeout: 20_000 }).toBe('Round Tower');
  await p.waitForTimeout(2000);
  expect((await now(p)).playing).toBe(false);
  await expect(moon(p)).toContainText('Sleep timer');
  // The queue: with Repeat all it ends after its last song; Repeat one has no end, and it says so.
  await p.evaluate(async (src) => { const { player } = await import(/* @vite-ignore */ `${src}player/player.ts`); await player.play(); }, SRC);
  await card(p).getByRole('button', { name: 'The queue', exact: true }).click();
  await expect(moon(p)).toContainText('after the queue');
  await seek(86);
  await expect.poll(async () => (await now(p)).playing, { timeout: 20_000 }).toBe(false);
  await p.waitForTimeout(1500);
  expect((await now(p)).playing).toBe(false);
  await p.evaluate(async (src) => void (await import(/* @vite-ignore */ `${src}player/player.ts`)).player.repeat('one'), SRC);
  await expect(card(p).getByRole('button', { name: 'The queue', exact: true })).toBeDisabled();
  await expect(card(p)).toContainText('The queue has no end now: Repeat one is on.');
  expect(errors).toEqual([]);
  await p.context().close();
});

test('calmer: the waiting songs from livelier to gentler, songs put in front stay, Cancel gives the order back', async ({ browser }) => {
  const { page: p, errors } = await device(browser);
  const names = ['Ash', 'Bay', 'Cove', 'Dell', 'Elm', 'Fen', 'Gale', 'Heath'];
  await songs(p, names.map((n, i) => tone(DIR, `${n} Lantern`, 260 + i * 30, 20)));
  await p.evaluate(async (src) => void (await import(/* @vite-ignore */ `${src}prefs/prefs.ts`)).prefs.set({ signalMaths: true }), SRC);
  await p.locator('.px-row', { hasText: 'Ash Lantern' }).first().click();
  await openPanel(p);
  const sw = card(p).getByRole('switch', { name: /Get calmer/ });
  // What the app would have measured: no order in it.
  await p.evaluate(async (src) => {
    const { understandIndex } = await import(/* @vite-ignore */ `${src}understand/soundIndex.ts`), { libraryStore } = await import(/* @vite-ignore */ `${src}library/store.ts`);
    await understandIndex().load();
    const want: Record<string, number> = { Ash: 9, Bay: 2, Cove: 8, Dell: 1, Elm: 6, Fen: 4, Gale: 7, Heath: 3 };
    for (const t of libraryStore.get().tracks) {
      const e = want[t.title.split(' ')[0]];
      understandIndex().putProfile({ v: 1, trackKey: t.trackKey, at: 1, ms: 1, durationSec: 20, bpm: 70 + e, bpmConf: 1, lufs: -20 + e, lra: 5, bright: -20 + e, onsetRate: e, dense: e / 10, bass: e, timbre: Array(24).fill(0), chroma: Array(12).fill(1 / 12), key: null });
    }
  }, SRC);
  await p.waitForTimeout(700);
  await p.evaluate(async (src) => {
    const { player } = await import(/* @vite-ignore */ `${src}player/player.ts`), { libraryStore } = await import(/* @vite-ignore */ `${src}library/store.ts`);
    const t = libraryStore.get().tracks.find((x: { title: string }) => x.title.startsWith('Dell'));
    player.addUpNext([`${t.folderId}\u0000${t.fileKey}`], true);
  }, SRC);
  const was = await waits(p);
  expect(was[0]).toBe('Dell Lantern');
  await expect(sw).toBeEnabled();
  await sw.click();
  expect(await waits(p)).toEqual(was); // (nothing runs yet)
  await card(p).getByRole('button', { name: '30 minutes' }).click();
  await expect.poll(() => waits(p)).toEqual(['Dell', 'Cove', 'Gale', 'Elm', 'Fen', 'Heath', 'Bay'].map((x) => `${x} Lantern`));
  await expect(p.locator('.px-toast', { hasText: 'calmer' })).toBeVisible();
  await p.screenshot({ path: joinPath(OUT, 'calmer.png') });
  await card(p).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect.poll(() => waits(p)).toEqual(was);
  // Undo in the note; a queue that was changed by hand since stays as it is.
  await card(p).getByRole('button', { name: '30 minutes' }).click();
  await expect.poll(() => waits(p)).not.toEqual(was);
  await p.locator('.px-toast').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => waits(p)).toEqual(was);
  await expect(sw).not.toBeChecked();
  await sw.click();
  await expect.poll(async () => (await waits(p))[1]).toBe('Cove Lantern');
  await p.evaluate(async (src) => { const { player } = await import(/* @vite-ignore */ `${src}player/player.ts`); player.removeSongs([player.upcoming(9)[2]]); }, SRC);
  const mine = await waits(p);
  await card(p).getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(await waits(p)).toEqual(mine);
  expect(errors).toEqual([]);
  await p.context().close();
});

test('a reload in the middle: the timer goes on; the dark screen; keyboard only', async ({ browser }) => {
  const { page: p, errors } = await device(browser);
  await songs(p, [tone(DIR, 'Night Ferry', 300, 120)]);
  await p.locator('.px-row', { hasText: 'Night Ferry' }).first().click();
  await openCard(p);
  await moon(p).focus();
  await p.keyboard.press('Enter');
  await expect(card(p).locator('.sl')).toBeVisible();
  await p.keyboard.press('Tab');
  await expect(card(p).getByRole('button', { name: '15 minutes' })).toBeFocused();
  await p.keyboard.press('Enter');
  await expect(moon(p)).toContainText('in 15 min');
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.tg-seal');
  await openPanel(p);
  await expect(moon(p)).toContainText('in 15 min');
  await card(p).getByRole('button', { name: '+15 min' }).click();
  await expect(moon(p)).toContainText('in 30 min');
  await card(p).getByRole('switch', { name: /Dark screen/ }).click();
  const night = p.getByRole('dialog', { name: 'Dark screen' });
  await expect(night).toContainText('The music stops in 30 min');
  await p.waitForTimeout(300);
  await p.screenshot({ path: joinPath(OUT, 'dark.png') });
  await p.keyboard.press('Escape');
  await expect(night).toHaveCount(0);
  // A time that is over after the reload: nothing of it is left.
  await card(p).getByRole('button', { name: 'Cancel', exact: true }).click();
  await sleep(p, { min: 0.08 });
  await p.goto('about:blank');
  await p.waitForTimeout(6000);
  await p.goto('/clearsky-music-jukebox/#/', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.tg-seal');
  await p.waitForTimeout(1500);
  await openPanel(p);
  await expect(moon(p)).toContainText('Sleep timer');
  expect(errors).toEqual([]);
  await p.context().close();
});

test('in a session only this device goes quiet: a guest, then the host; the others play on without a pause or a jump', async ({ browser }) => {
  test.setTimeout(300_000);
  const all = await Promise.all([device(browser), device(browser), device(browser)]);
  const [H, G, R] = all.map((d) => d.page);
  await songs(H, [tone(DIR, 'Long Shore', 300, 280), tone(DIR, 'Long Road', 420, 280)]);
  const link = await start(H, 'Desk');
  await join(G, link, 'Pocket', H);
  await join(R, link, 'Kiosk', H);
  type W = { __jukeboxLibrary: { mode(): string; shareTracks(t: unknown[]): Promise<{ took: string[] }>; play: { play(s: string[]): Promise<boolean> }; line(): { playing: boolean; position: number; row: { title: string } } | null; request(op: string, sec?: number): void } };
  await H.evaluate(async (src) => {
    const st = (await import(/* @vite-ignore */ `${src}library/store.ts`)).libraryStore.get(), lib = (window as unknown as W).__jukeboxLibrary;
    await lib.play.play((await lib.shareTracks(st.tracks)).took);
  }, SRC);
  for (const p of [H, G, R]) await expect.poll(async () => (await now(p)).playing, { timeout: 30_000 }).toBe(true);
  /** Whether the music of a device ever stood or jumped. */
  const watch = (p: Page) => p.evaluate(async (src) => {
    const { playerStore, player } = await import(/* @vite-ignore */ `${src}player/player.ts`);
    const w = window as unknown as { __bad: string[] };
    w.__bad = [];
    let was = { t: performance.now(), at: player.heardTime() as number };
    setInterval(() => {
      const t = performance.now(), at = player.heardTime() as number, off = at - was.at - (t - was.t) / 1000;
      if (!playerStore.get().playing) w.__bad.push('stood');
      if (Math.abs(off) > 0.4) w.__bad.push(`jumped ${off.toFixed(2)} s`);
      was = { t, at };
    }, 250);
  }, SRC);
  const bad = (p: Page) => p.evaluate(() => (window as unknown as { __bad: string[] }).__bad);
  const mode = (p: Page) => p.evaluate(() => (window as unknown as W).__jukeboxLibrary.mode());
  await H.waitForTimeout(4000);
  await Promise.all([watch(H), watch(R)]);

  await openPanel(G);
  await expect(card(G).locator('.sl')).toContainText('Only this device goes quiet. The others keep listening.');
  await expect(card(G).locator('.sl')).not.toContainText('You started this session');
  await expect(card(G).getByRole('switch', { name: /Get calmer/ })).toBeDisabled();
  await G.screenshot({ path: joinPath(OUT, 'session-guest.png') });
  await sleep(G, { min: 0.2 });
  await expect.poll(() => mode(G), { timeout: 25_000 }).toBe('local');
  await G.waitForTimeout(3000);
  expect((await now(G)).playing).toBe(false);
  await expect(G.getByText('The others kept listening').filter({ visible: true }).first()).toBeVisible();
  expect([await bad(H), await bad(R)]).toEqual([[], []]);

  await openPanel(H);
  await expect(card(H).locator('.sl')).toContainText('it ends for the others after about 10 minutes');
  await H.screenshot({ path: joinPath(OUT, 'session-host.png') });
  await watch(R);
  await sleep(H, { min: 0.2 });
  await expect.poll(() => mode(H), { timeout: 25_000 }).toBe('local');
  await H.waitForTimeout(4000);
  expect((await now(H)).playing).toBe(false);
  expect(await bad(R)).toEqual([]);
  expect((await now(R)).playing).toBe(true);

  // The guest that is left sleeps with the end of the song: it is on Local before the next one, which the mix still plays.
  await sleep(R, 'song');
  await R.evaluate(() => (window as unknown as W).__jukeboxLibrary.request('seek', 272));
  await expect.poll(() => mode(R), { timeout: 25_000 }).toBe('local');
  await expect.poll(() => H.evaluate(() => { const l = (window as unknown as W).__jukeboxLibrary.line(); return l && { t: l.row.title, playing: l.playing }; }), { timeout: 15_000 }).toMatchObject({ playing: true });
  // Back again: as loud as before.
  await R.evaluate(async (src) => void (await import(/* @vite-ignore */ `${src}together/sessionLib.ts`)).sessionLib.get().setMode('remote'), SRC);
  await expect.poll(async () => (await now(R)).playing, { timeout: 20_000 }).toBe(true);
  expect([await rulesBroken(H), await rulesBroken(G), await rulesBroken(R)]).toEqual([[], [], []]);
  for (const d of all) {
    expect(d.errors).toEqual([]);
    await d.page.context().close();
  }
});

test('how it looks: 320, 390 and 1440 px, closed, open and running; nothing is wider than the card', async ({ browser }) => {
  for (const [w, h] of [[320, 640], [390, 844], [1440, 900]] as const) {
    const { page: p, errors } = await device(browser, { viewport: { width: w, height: h }, hasTouch: w < 700, isMobile: w < 700 });
    await songs(p, [tone(DIR, 'Paper Moon Quay', 300, 120), tone(DIR, 'Paper Signal', 420, 120)]);
    await p.locator('.px-row', { hasText: 'Paper Moon Quay' }).first().click();
    await openCard(p);
    await p.waitForTimeout(500);
    await p.screenshot({ path: joinPath(OUT, `${w}-1-closed.png`) });
    await openPanel(p);
    await p.waitForTimeout(500);
    await p.screenshot({ path: joinPath(OUT, `${w}-2-open.png`) });
    await card(p).getByRole('button', { name: '30 minutes' }).click();
    await p.waitForTimeout(500);
    await p.screenshot({ path: joinPath(OUT, `${w}-3-running.png`) });
    const wide = await card(p).locator('.sl, .sl *').evaluateAll((els) => { const c = els[0].closest('.pb-qcard')!.getBoundingClientRect(); return els.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > c.right + 0.5 || r.left < c.left - 0.5); }).map((e) => e.outerHTML.slice(0, 80)); });
    expect(wide).toEqual([]);
    if (w < 700) expect(await card(p).locator('.sl-row button').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => e.textContent))).toEqual([]);
    expect(errors).toEqual([]);
    await p.context().close();
  }
});
