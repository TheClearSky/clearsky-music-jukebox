import { expect, test, type Page } from '@playwright/test';
import { join as joinPath } from 'node:path';
import { SRC, device, join, playing, rulesBroken, songs, start, tone, type Device } from './helpers';

/* 2027-01-01: Catchy mode is one switch for the whole session (a guest may set it too), and a guest's list never shows as
   empty while the host brings its queue in. */
const DIR = joinPath(import.meta.dirname, '.out', 'catchy');
let host: Device, guest: Device;
test.afterEach(async () => {
  expect(host?.errors ?? []).toEqual([]);
  expect(guest?.errors ?? []).toEqual([]);
  await host?.page.context().close();
  await guest?.page.context().close();
});
type Lib = { queue(): { ord: string[] } | null; list(): { rows: unknown[]; total: number }; line(): { row: { title: string }; position: number; out?: number; playing: boolean } | null; modes(): { catchy?: unknown } | null; shareTracks(t: unknown[]): Promise<{ took: string[] }>; play: { play(s: string[]): Promise<boolean> }; request(op: string, sec?: number): void };
const line = (p: Page) => p.evaluate(() => { const l = (window as unknown as { __jukeboxLibrary: Lib }).__jukeboxLibrary.line(); return l && { t: l.row.title, at: l.position, out: l.out, playing: l.playing }; });
const mode = (p: Page) => p.evaluate(() => (window as unknown as { __jukeboxLibrary: Lib }).__jukeboxLibrary.modes()?.catchy);
const element = (p: Page) => p.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'player/player.ts')).playerStore.get().position as number, SRC);
const openQueue = async (p: Page) => { if (!(await p.locator('.pb-qcard').count())) await p.locator('.pb-fan-btn').click(); await expect(p.locator('.pb-qcard')).toBeVisible(); };

test('Catchy mode in a session: a guest sets it for everyone, it stays on from song to song', async ({ browser }) => {
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  await songs(H, ['Amber Tone', 'Brass Tone', 'Copper Tone'].map((t, i) => tone(DIR, t, 300 + i * 80, 100)));
  await H.evaluate(async (src) => {
    const { libraryStore, libraryDb } = await import(/* @vite-ignore */ src + 'library/store.ts'), { ANALYSIS_VERSION, PARTS_BY } = await import(/* @vite-ignore */ src + 'analysis/model.ts');
    const d = await libraryDb();
    const beats = Array.from({ length: 200 }, (_, i) => i / 2);
    for (const t of libraryStore.get().tracks) await d.put('analysis', { version: ANALYSIS_VERSION, trackKey: t.trackKey, durationSec: 100, analysedAt: 1, ms: 1, bpm: 120, bpmConf: 0.95, beats, downbeats: beats.filter((_, i) => i % 4 === 0), downbeatConf: 0.9, curveHz: 1, energy: [], bass: [], sections: [{ start: 0, end: 40, label: 'verse', group: 'A', loud: 0 }, { start: 40, end: 60, label: 'verse', group: 'A', loud: 0 }, { start: 60, end: 68, label: 'chorus', group: 'B', loud: 0 }, { start: 68, end: 76, label: 'chorus', group: 'B', loud: 0 }, { start: 76, end: 100, label: 'verse', group: 'A', loud: 0 }], hook: null, drops: [], chorusEntry: 40, entry: { time: 40, kind: 'chorus', conf: 1 }, catchy: { all: [60], ends: { all: 68 } }, parts: { by: PARTS_BY, words: true } });
  }, SRC);
  await join(G, await start(H, 'Desk'), 'Pocket', H);
  await H.evaluate(async (src) => {
    const st = (await import(/* @vite-ignore */ src + 'library/store.ts')).libraryStore.get(), lib = (window as unknown as { __jukeboxLibrary: Lib }).__jukeboxLibrary;
    await lib.play.play((await lib.shareTracks(st.tracks)).took);
  }, SRC);
  await expect.poll(() => playing(G), { timeout: 20_000 }).toBe(true);
  const first = (await line(H))!.t;

  // The guest turns it on in its Queue card; both screens show it.
  for (const P of [H, G]) await openQueue(P);
  await G.locator('.pb-qcard').getByRole('switch', { name: /Catchy mode/ }).click();
  await expect.poll(() => mode(H)).toBe('end');
  await expect(H.locator('.pb-qcard').getByRole('switch', { name: /Catchy mode/ })).toBeChecked();
  await expect(G.locator('.pb-qcard .dm-say')).toContainText(/comes in \d/, { timeout: 15_000 });
  expect((await line(G))!.out).toBe(76); // (both halves of the chorus, 60 to 76)
  await H.screenshot({ path: joinPath(import.meta.dirname, '.out', 'session-catchy-host.png') });
  await G.screenshot({ path: joinPath(import.meta.dirname, '.out', 'session-catchy-guest.png') });

  // Near the end of the part: the next song comes by itself, at its own way in, on both devices, and the mode is still on.
  await H.evaluate(() => (window as unknown as { __jukeboxLibrary: Lib }).__jukeboxLibrary.request('seek', 71));
  await expect.poll(async () => (await line(G))?.t, { timeout: 20_000 }).not.toBe(first);
  await expect.poll(() => playing(G), { timeout: 15_000 }).toBe(true);
  for (const P of [H, G]) {
    const at = await element(P);
    expect(at).toBeGreaterThan(38);
    expect(at).toBeLessThan(55);
    expect(await mode(P)).toBe('end');
  }
  // Heard again after the fade: both levels are up.
  await expect.poll(() => Promise.all([H, G].map((P) => P.evaluate(async (src) => { const a = (await import(/* @vite-ignore */ src + 'player/player.ts')).getAnalyser() as AnalyserNode, b = new Float32Array(a.fftSize); a.getFloatTimeDomainData(b); return Math.max(...b.map(Math.abs)) > 0.02; }, SRC)))).toEqual([true, true]);

  // The host turns it off for everyone; a guest that may only listen sees the switch dim, and a press asks.
  await H.locator('.pb-qcard').getByRole('switch', { name: /Catchy mode/ }).click();
  await expect.poll(() => mode(G)).toBe('off');
  await H.evaluate(async (src) => void (await import(/* @vite-ignore */ src + 'together/hostRules.ts')).hostRules.setPreset('listen'), SRC);
  await expect(G.locator('.pb-qcard .dm')).toHaveClass(/is-dim/, { timeout: 10_000 });
  await G.locator('.pb-qcard').getByRole('switch', { name: /Catchy mode/ }).click();
  await expect(G.getByText(/hasn’t allowed/).first()).toBeVisible();
  expect(await mode(H)).toBe('off');
  expect([await rulesBroken(H), await rulesBroken(G)]).toEqual([[], []]);
});

test('the host imports its queue: the guest never sees an empty mix again once songs are there', async ({ browser }) => {
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  await songs(H, Array.from({ length: 45 }, (_, i) => tone(DIR, `Import ${String(i + 1).padStart(2, '0')}`, 200 + i * 20, 20)));
  await H.evaluate(() => void (location.hash = '#/songs'));
  await H.getByRole('button', { name: /^Play$/ }).filter({ visible: true }).first().click();
  await join(G, await start(H, 'Desk'), 'Pocket', H);
  // The guest looks at the mix all the while.
  await G.evaluate(() => {
    const w = window as unknown as { __jukeboxLibrary: Lib; __seen: { rows: number; empty: boolean }[] };
    w.__seen = [];
    setInterval(() => w.__seen.push({ rows: w.__jukeboxLibrary.list().rows.length, empty: /Nothing is in the remote mix/.test(document.body.innerText) }), 30);
  });
  await H.locator('button', { hasText: /^Import local queue/ }).filter({ visible: true }).first().click();
  await H.getByRole('alertdialog', { name: 'Import local queue' }).getByRole('button', { name: /^(Import|Replace the remote queue)$/ }).click();
  await expect.poll(() => G.evaluate(() => (window as unknown as { __jukeboxLibrary: Lib }).__jukeboxLibrary.list().rows.length), { timeout: 60_000 }).toBe(45);
  await G.waitForTimeout(1000);
  const seen = await G.evaluate(() => (window as unknown as { __seen: { rows: number; empty: boolean }[] }).__seen);
  const after = seen.slice(seen.findIndex((x) => x.rows > 0));
  expect(after.filter((x) => x.rows === 0 || x.empty)).toEqual([]);
  expect(after.length).toBeGreaterThan(20);
});

test('Copy debug log has everyone\'s, on both sides', async ({ browser }) => {
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  for (const P of [H, G]) await P.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await join(G, await start(H, 'Desk'), 'Pocket', H);
  for (const [P, other] of [[H, 'guest'], [G, 'host']] as const) {
    const text = await P.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'together/session.ts')).everyonesLog(), SRC);
    expect(text.devices).toBe(2);
    const theirs = text.text.split('===== device ')[1];
    expect(theirs).toContain(`role: ${other}`);
    expect(theirs).toContain('[app] session made');
  }
  await H.bringToFront();
  if (!(await H.getByRole('button', { name: 'Session settings' }).isVisible().catch(() => false))) await H.getByRole('button', { name: /Listen together|Session|Listening/ }).first().click();
  await H.getByRole('button', { name: 'Session settings' }).click();
  await H.getByRole('button', { name: 'Copy debug log' }).click();
  await expect(H.getByText('Debug logs of 2 devices copied')).toBeVisible();
  expect(await H.evaluate(() => navigator.clipboard.readText())).toContain('===== device ');
});
