import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { SRC, device, row, songs, tone, type Device } from './helpers';

/* M15: the Advanced Effects page: opened from the Sound card, ready-made effects, wiring, names, and the list on a phone. */
const DIR = join(import.meta.dirname, '.out', 'songs');
let one: Device | null = null;
test.afterEach(async () => {
  expect(one?.errors ?? []).toEqual([]);
  await one?.page.context().close();
});
const shot = (p: Page, n: string) => p.screenshot({ path: join(import.meta.dirname, '.out', `effects-${n}.png`) });
type G = { name?: string; nodes: { id: string; t: string; v: Record<string, number> }[]; wires: [string, string][] } | undefined;
const graph = (p: Page) => p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}player/sound.ts`)).sound.get().graph as G, SRC);
const open = async (p: Page) => {
  await p.getByRole('button', { name: /^Sound/ }).filter({ visible: true }).first().click();
  await p.getByRole('button', { name: /Open the editor|Edit effects/ }).click();
  const page = p.getByRole('dialog', { name: /No effects yet|effects|Echo|Mine/i }).filter({ has: p.locator('.ae-head') });
  await expect(page).toBeVisible();
  return page;
};

test('wide: ready-made effects, a wire taken away, a name, and Undo', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  await songs(p, [tone(DIR, 'Amber Quay', 280, 60)]);
  await row(p, 'Amber Quay').click();
  const page = await open(p);
  await expect(p.locator('.react-flow__node')).toHaveCount(2, { timeout: 30_000 });
  await expect(p.locator('.pb-scard')).toHaveCount(0);
  await p.waitForTimeout(500);
  await shot(p, 'empty');
  await page.getByRole('button', { name: 'Echo', exact: true }).click();
  await expect.poll(async () => (await graph(p))?.name).toBe('Echo');
  const n = (await graph(p))!.nodes.length;
  await expect(p.locator('.react-flow__node')).toHaveCount(n + 2);
  await p.waitForTimeout(500);
  await shot(p, 'echo');
  // One more effect: last before Out, shown and heard.
  await page.getByLabel('Add an effect').selectOption({ label: 'Reverb' });
  await expect(p.locator('.react-flow__node')).toHaveCount(n + 3);
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('Echo (changed)');
  await p.keyboard.press('Control+z'); // (one step: the effect, its wires and the moved Out)
  await expect.poll(async () => (await graph(p))!.nodes.length).toBe(n);
  await expect.poll(async () => (await graph(p))!.wires.map((w) => w.join('>')).sort()).toEqual(['in>n1', 'in>out', 'n1>n2', 'n2>n3', 'n3>out']);
  await page.getByLabel('Add an effect').selectOption({ label: 'Reverb' });
  await expect(p.locator('.react-flow__node')).toHaveCount(n + 3);
  // An effect deleted in the editor is gone from the sound too.
  await p.locator('.react-flow__node').filter({ hasText: 'Reverb' }).locator('text=Reverb').first().click();
  await p.keyboard.press('Delete');
  await expect.poll(async () => (await graph(p))!.nodes.length).toBe(n);
  // What led into it goes on to Out: never cut off.
  await expect.poll(async () => (await graph(p))!.wires.map((w) => w.join('>')).sort()).toEqual(['in>n1', 'in>out', 'n1>n2', 'n2>n3', 'n3>out']);
  await p.keyboard.press('Control+z'); // back with one press, wired as it was
  await expect.poll(async () => (await graph(p))!.wires.map((w) => w.join('>')).sort()).toEqual(['in>n1', 'in>n4', 'n1>n2', 'n2>n3', 'n3>n4', 'n4>out']);
  await p.keyboard.press('Control+Shift+z');
  await expect.poll(async () => (await graph(p))!.nodes.length).toBe(n);
  // Delete on In changes nothing.
  const node = (name: string) => p.locator('.react-flow__node').filter({ hasText: name });
  await node('Song').locator('text=/^In$/').first().click();
  await p.keyboard.press('Delete');
  await p.waitForTimeout(200);
  expect((await graph(p))!.wires).toHaveLength(5);
  // A knob dragged across a good part of its field moves a good part of its range.
  const freq = node('Filter').getByText('Freq Hz');
  const at = (await freq.boundingBox())!;
  await p.mouse.move(at.x + 10, at.y + at.height / 2);
  await p.mouse.down();
  await p.mouse.move(at.x + 110, at.y + at.height / 2, { steps: 8 });
  await p.mouse.up();
  await expect.poll(async () => (await graph(p))!.nodes.find((x) => x.t === 'filter')!.v.hz).toBeGreaterThan(6000);
  // The chosen word of a list, chosen again, stays.
  await page.getByRole('button', { name: 'Lo-Fi Radio', exact: true }).click();
  await p.locator('.px-toast-act', { hasText: 'Undo' }).click(); // (the changed Echo was not kept anywhere)
  await expect.poll(async () => (await graph(p))?.name).toBe('Echo');
  await node('Filter').getByRole('combobox').click();
  await p.getByRole('option', { name: 'High-pass' }).click();
  await expect.poll(async () => (await graph(p))!.nodes.find((x) => x.t === 'filter')!.v.type).toBe(1);
  await node('Filter').getByRole('combobox').click();
  await p.getByRole('option', { name: 'High-pass' }).click();
  await p.waitForTimeout(200);
  expect((await graph(p))!.nodes.find((x) => x.t === 'filter')!.v.type).toBe(1);
  await expect(node('Filter').getByRole('combobox')).toContainText('High-pass');
  await p.locator('.react-flow__pane').click({ button: 'right', position: { x: 700, y: 40 } });
  await p.waitForTimeout(300);
  await expect.poll(() => p.locator('.ae-canvas ul li').filter({ visible: true }).allInnerTexts()).toEqual(['Add Node']);
  await p.getByText('Add Node', { exact: true }).hover();
  await expect(p.getByText(/^Graph (In|Out)put$/).filter({ visible: true })).toHaveCount(0);
  await p.getByText('Movement', { exact: true }).hover();
  await p.waitForTimeout(400);
  await shot(p, 'menu');
  await p.locator('span', { hasText: /^Tremolo$/ }).filter({ visible: true }).click();
  await expect.poll(async () => (await graph(p))!.nodes.map((x) => x.t)).toContain('tremolo');
  await p.keyboard.press('Control+z');
  await expect.poll(async () => (await graph(p))!.nodes.length).toBe(n);
  await p.locator('.react-flow__pane').click({ button: 'right', position: { x: 700, y: 40 } });
  await p.keyboard.press('Escape');
  await expect(page).toBeVisible();
  await page.getByRole('button', { name: 'Save…' }).click();
  await page.getByLabel('Name for these effects').fill('Mine');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Your saved effects' }).getByRole('button', { name: 'Mine', exact: true })).toBeVisible();
  await shot(p, 'saved');
  await page.getByRole('button', { name: 'Remove all' }).click();
  await expect.poll(async () => (await graph(p)) ?? null).toBeNull();
  await expect(p.locator('.react-flow__node')).toHaveCount(2);
  await p.locator('.px-toast-act', { hasText: 'Undo' }).click();
  await expect.poll(async () => (await graph(p))?.name).toBe('Mine');
  // A number typed, and the page closed at once: kept.
  await node('Volume').getByText('Level dB').click();
  await expect(node('Volume').locator('input')).toBeFocused();
  await p.keyboard.press('Control+a');
  await p.keyboard.type('-3');
  await p.evaluate(async () => {
    const done = [...document.querySelectorAll<HTMLElement>('.ae-key')].find((b) => b.textContent === 'Done')!;
    (document.activeElement as HTMLElement | null)?.blur();
    for (let i = 0; i < 5; i++) await Promise.resolve(); // (drawn again, but no timer has run)
    done.click();
  });
  await expect(page).toHaveCount(0);
  expect((await graph(p))!.nodes.find((x) => x.t === 'gain')!.v.db).toBe(-3);
  await p.getByRole('button', { name: /^Sound/ }).filter({ visible: true }).first().click();
  await expect(p.locator('.er-now')).toContainText('Mine');
  // Its own chip takes it off and on; one that is not saved can be brought back after a preset.
  await p.locator('.er').getByRole('button', { name: 'None' }).click();
  await expect.poll(async () => (await graph(p)) ?? null).toBeNull();
  await p.locator('.er').getByRole('button', { name: 'Mine', exact: true }).click();
  await expect(p.locator('.er-now')).toContainText('Mine');
  await p.evaluate(async (src) => {
    const { sound } = await import(/* @vite-ignore */ `${src}player/sound.ts`);
    const g = sound.get().graph;
    sound.set({ graph: { ...g, name: 'Not saved', nodes: g.nodes.map((n: { t: string; v: object }) => (n.t === 'gain' ? { ...n, v: { db: -12 } } : n)) } });
    sound.preset('bass');
  }, SRC);
  await p.locator('.er').getByRole('button', { name: 'Bring back Not saved' }).click();
  await expect.poll(async () => (await graph(p))?.name).toBe('Not saved');
  await p.locator('.er').getByRole('button', { name: 'Mine', exact: true }).click();
  await p.locator('.er').scrollIntoViewIfNeeded();
  await p.waitForTimeout(400);
  await shot(p, 'card');
  await p.reload();
  await expect.poll(async () => (await graph(p))?.name).toBe('Mine');
});

test('wide: one Undo for one thing done; a box over In keeps its wires; a new effect is in sight', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  await songs(p, [tone(DIR, 'Amber Quay', 280, 60)]);
  await row(p, 'Amber Quay').click();
  const page = await open(p);
  await page.getByRole('button', { name: 'Echo', exact: true }).click();
  const node = (name: string) => p.locator('.react-flow__node').filter({ hasText: name });
  await expect(p.locator('.react-flow__node')).toHaveCount(5);
  await p.waitForTimeout(500);
  const hz = async () => (await graph(p))!.nodes.find((x) => x.t === 'filter')!.v.hz;
  const wires = async () => (await graph(p))!.wires.map((w) => w.join('>')).sort();
  const echo = ['in>n1', 'in>out', 'n1>n2', 'n2>n3', 'n3>out'];
  const dragFreq = async () => {
    const at = (await node('Filter').getByText('Freq Hz').boundingBox())!;
    await p.mouse.move(at.x + 10, at.y + at.height / 2);
    await p.mouse.down();
    for (let i = 1; i <= 8; i++) (await p.mouse.move(at.x + 10 + i * 14, at.y + at.height / 2), await p.waitForTimeout(60));
    await p.mouse.up();
    await expect.poll(hz).toBeGreaterThan(6000);
  };
  // One knob drag, one Undo; also after a Delete that had nothing to delete.
  await dragFreq();
  await p.keyboard.press('Control+z');
  await expect.poll(hz).toBe(3500);
  await page.getByLabel('Add an effect').selectOption({ label: 'Reverb' });
  await expect(p.locator('.react-flow__node')).toHaveCount(6);
  await node('Song').locator('text=/^In$/').first().click();
  await p.keyboard.press('Delete');
  await dragFreq();
  await p.keyboard.press('Control+z');
  await expect.poll(hz).toBe(3500);
  await expect(p.locator('.react-flow__node')).toHaveCount(6);
  await p.keyboard.press('Control+z');
  await expect.poll(wires).toEqual(echo);
  // A moved effect: one step too.
  const x = async () => (await graph(p) as unknown as { nodes: { x: number }[] }).nodes[2].x;
  const from = await x(), head = (await node('Volume').boundingBox())!;
  await p.mouse.move(head.x + head.width - 40, head.y + 12);
  await p.mouse.down();
  await p.mouse.move(head.x + head.width + 20, head.y + 52, { steps: 6 });
  await p.mouse.up();
  await expect.poll(x).not.toBe(from);
  await p.keyboard.press('Control+z');
  await expect.poll(x).toBe(from);
  // A box over In alone, then over In and the first effect.
  const boxOver = async (a: string, b: string) => {
    const [i, j] = [(await node(a).boundingBox())!, (await node(b).boundingBox())!];
    await p.keyboard.down('Shift');
    await p.mouse.move(i.x - 15, i.y - 15);
    await p.mouse.down();
    await p.mouse.move(Math.max(i.x + i.width, j.x + 60) - 5, Math.max(i.y + i.height, j.y + 40) - 5, { steps: 6 });
    await p.mouse.up();
    await p.keyboard.up('Shift');
  };
  await boxOver('Song', 'Song');
  await expect(p.locator('.react-flow__node.selected')).toHaveCount(1);
  await p.keyboard.press('Delete');
  await p.waitForTimeout(250);
  expect(await wires()).toEqual(echo);
  await p.locator('.react-flow__pane').click({ position: { x: 700, y: 30 } });
  await expect(p.locator('.react-flow__node.selected')).toHaveCount(0);
  await boxOver('Song', 'Ping Pong');
  await shot(p, 'box');
  expect(await p.evaluate(() => getSelection()!.toString())).toBe('');
  await expect(p.locator('.react-flow__node.selected')).toHaveCount(2);
  await p.keyboard.press('Delete');
  await expect.poll(wires).toEqual(['in>n2', 'in>out', 'n2>n3', 'n3>out']);
  await p.keyboard.press('Control+z');
  await expect.poll(wires).toEqual(echo);
  // Two more: the newest one and Out are on the screen.
  for (const label of ['Reverb', 'Chorus']) await page.getByLabel('Add an effect').selectOption({ label });
  await expect(p.locator('.react-flow__node')).toHaveCount(7);
  for (const name of ['Chorus', 'Sound']) await expect.poll(async () => { const b = (await node(name).boundingBox())!; return b.x >= 16 && b.x + b.width <= 1424; }).toBe(true);
});

test('a tablet without a keyboard: Remove, Undo and Redo in the editor; an arrow key moves an effect as one step', async ({ browser }) => {
  one = await device(browser, { viewport: { width: 1180, height: 820 }, hasTouch: true });
  const p = one.page;
  await songs(p, [tone(DIR, 'Amber Quay', 280, 60)]);
  await row(p, 'Amber Quay').tap();
  await p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}effects/open.ts`)).openEffects(), SRC);
  const page = p.locator('.ae'), tools = page.getByRole('group', { name: 'Edit' });
  await page.getByRole('button', { name: 'Echo', exact: true }).tap();
  const node = (name: string) => p.locator('.react-flow__node').filter({ hasText: name });
  const key = (name: string) => tools.getByRole('button', { name, exact: true });
  await expect(p.locator('.react-flow__node')).toHaveCount(5);
  await p.waitForTimeout(500);
  await expect(key('Remove')).toBeDisabled();
  await expect(key('Undo')).toBeDisabled();
  const g = async () => (await graph(p))! as unknown as { nodes: { id: string; x: number }[]; wires: [string, string][] };
  const wires = async () => (await g()).wires.map((w) => w.join('>')).sort();
  const echo = ['in>n1', 'in>out', 'n1>n2', 'n2>n3', 'n3>out'];
  const head = async (name: string) => { const b = (await node(name).boundingBox())!; return [b.x + b.width - 30, b.y + 10] as const; };
  await p.touchscreen.tap(...(await head('Filter')));
  await key('Remove').tap();
  await expect.poll(wires).toEqual(['in>n1', 'in>out', 'n1>n3', 'n3>out']);
  await p.waitForTimeout(200);
  await shot(p, 'tablet');
  await key('Undo').tap();
  await expect.poll(wires).toEqual(echo);
  await key('Redo').tap();
  await expect.poll(async () => (await g()).nodes.length).toBe(2);
  await key('Undo').tap();
  await expect.poll(wires).toEqual(echo);
  // One wire by itself.
  await p.locator('.react-flow__edge').first().evaluate((el) => el.querySelector('path')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  await expect(key('Remove')).toBeEnabled();
  await key('Remove').tap();
  await expect.poll(async () => (await wires()).length).toBe(4);
  await key('Undo').tap();
  await expect.poll(wires).toEqual(echo);
  // Delete with only In chosen, then an arrow key: Undo takes back the move, nothing else.
  await page.getByLabel('Add an effect').selectOption({ label: 'Reverb' });
  await expect(p.locator('.react-flow__node')).toHaveCount(6);
  await p.waitForTimeout(300);
  await p.mouse.click(...(await head('Song')));
  await p.keyboard.press('Delete');
  await p.mouse.click(...(await head('Filter')));
  const x = async () => (await g()).nodes.find((n) => n.id === 'n2')!.x;
  const from = await x();
  await p.keyboard.press('ArrowRight');
  await expect.poll(x).not.toBe(from);
  await p.keyboard.press('Control+z');
  await expect.poll(x).toBe(from);
  await expect(p.locator('.react-flow__node')).toHaveCount(6);
});

test('phone: the same effects as a list with sliders', async ({ browser }) => {
  one = await device(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const p = one.page;
  await songs(p, [tone(DIR, 'Amber Quay', 280, 60)]);
  await row(p, 'Amber Quay').click();
  await p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}effects/open.ts`)).openEffects(), SRC);
  const page = p.locator('.ae');
  await page.getByRole('button', { name: 'Echo', exact: true }).click();
  const n = (await graph(p))!.nodes.length;
  await expect(page.locator('.ae-card')).toHaveCount(n);
  await expect(p.locator('.react-flow')).toHaveCount(0);
  const before = JSON.stringify((await graph(p))!.nodes);
  await page.locator('.ae-knob input').first().fill('0.9');
  await expect.poll(async () => JSON.stringify((await graph(p))!.nodes)).not.toBe(before);
  await p.waitForTimeout(500);
  await shot(p, 'phone');
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.locator('.ae-card').first().getByRole('button', { name: /^Remove / }).click();
  await expect.poll(async () => (await graph(p))!.nodes.length).toBe(n - 1);
});

test('a change of the wiring makes no click, and a download carries the effects', async ({ browser }) => {
  one = await device(browser);
  const seen = await one.page.evaluate(async (src) => {
    const at = (f: string) => import(/* @vite-ignore */ src + f);
    const [{ createFx }, { FLAT }, { READY }, { renderAudio }, { encodeWav }] = await Promise.all([at('player/fx.ts'), at('player/sound.ts'), at('player/graph/ready.ts'), at('download/render.ts'), at('download/wav.ts')]);
    const RATE = 48000, base = { ...FLAT, on: true };
    const pick = (name: string) => READY.find((r: { graph: { name: string } }) => r.graph.name === name).graph;
    // The largest step from one sample to the next: a click is far above what a 220 Hz tone has.
    const off = new OfflineAudioContext(2, RATE * 3, RATE), fx = createFx(off), osc = off.createOscillator(), amp = off.createGain();
    osc.frequency.value = 220;
    amp.gain.value = 0.25;
    osc.connect(amp).connect(fx.input);
    fx.output.connect(off.destination);
    osc.start();
    await fx.ready;
    fx.apply(base, true);
    const plan: [number, object][] = [[1, { ...base, graph: pick('Crunch') }], [1.7, { ...base, graph: pick('Big Space') }], [2.4, base]];
    for (const [t, s] of plan) void off.suspend(t).then(() => (fx.apply(s), off.resume()));
    const d = (await off.startRendering()).getChannelData(0);
    const step = (from: number, to: number) => { let m = 0; for (let i = (from * RATE) | 0; i < to * RATE; i++) m = Math.max(m, Math.abs(d[i] - d[i - 1])); return m; };
    const steps = { plain: step(0.5, 0.95), crunch: step(1.3, 1.65), at: [step(0.99, 1.2), step(1.69, 1.9), step(2.39, 2.6)] };

    // Pitch Shift moved back to 0 while it plays: no step and no hole.
    const shifted = (semitones: number) => ({ ...base, graph: { nodes: [{ id: 'n1', t: 'pitchShift', x: 0, y: 0, v: { semitones, wet: 1 } }], wires: [['in', 'n1'], ['n1', 'out']] } });
    const off2 = new OfflineAudioContext(2, RATE * 2, RATE), fx2 = createFx(off2), osc2 = off2.createOscillator(), amp2 = off2.createGain();
    osc2.frequency.value = 880;
    amp2.gain.value = 0.25;
    osc2.connect(amp2).connect(fx2.input);
    fx2.output.connect(off2.destination);
    osc2.start();
    await fx2.ready;
    fx2.apply(shifted(1), true);
    await fx2.graphReady();
    void off2.suspend(1).then(() => (fx2.apply(shifted(0)), off2.resume()));
    const e = (await off2.startRendering()).getChannelData(0);
    let firstStep = 0;
    for (let i = RATE; i < RATE + 256; i++) firstStep = Math.max(firstStep, Math.abs(e[i] - e[i - 1]));
    let usual = 0;
    for (let i = (RATE * 0.7) | 0; i < RATE * 0.95; i++) usual = Math.max(usual, Math.abs(e[i] - e[i - 1]));
    const level = (a: number) => { let q = 0; for (let i = a; i < a + 240; i++) q += e[i] ** 2; return Math.sqrt(q / 240); };
    const pitch = { firstStep, usual, before: level((RATE * 0.9) | 0), at5ms: level(RATE + 240) };

    const n = RATE, song = new Float32Array(n).map((_, i) => 0.25 * Math.sin((2 * Math.PI * 440 * i) / RATE));
    const file: Blob = await encodeWav([song, song], n, RATE, 16);
    const [dry, wet] = [await renderAudio(file, base), await renderAudio(file, { ...base, graph: pick('Echo') })];
    const rms = (x: Float32Array, a: number, b: number) => { let s = 0; for (let i = (a * RATE) | 0; i < b * RATE; i++) s += (x[i] ?? 0) ** 2; return Math.sqrt(s / ((b - a) * RATE)); };
    return { pitch, steps, dry: dry.frames / RATE, wet: wet.frames / RATE, echo: rms(wet.channels[0], 1.05, 1.6) };
  }, SRC);
  const most = Math.max(seen.steps.plain, seen.steps.crunch);
  for (const x of seen.steps.at) expect(x, JSON.stringify(seen.steps)).toBeLessThan(most * 1.6);
  expect(seen.pitch.firstStep, JSON.stringify(seen.pitch)).toBeLessThan(seen.pitch.usual * 1.3);
  expect(seen.pitch.at5ms, JSON.stringify(seen.pitch)).toBeGreaterThan(seen.pitch.before * 0.5);
  expect(seen.dry).toBeLessThan(1.3);
  expect(seen.wet).toBeGreaterThan(1.8); // (the repeats after the end are in the file)
  expect(seen.echo).toBeGreaterThan(0.005);
});

test('wide: the wiring view cannot be loaded (offline, or an old page after a release): the list is there instead', async ({ browser }) => {
  const { page: p } = await device(browser);
  await p.route(/GraphCanvas/, (r) => r.abort());
  await songs(p, [tone(DIR, 'Amber Quay', 280, 60)]);
  await row(p, 'Amber Quay').click();
  const page = await open(p);
  await expect(page.getByText('The wiring view could not load. The list works without it.')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Echo', exact: true }).click();
  await expect(page.locator('.ae-list')).toContainText('Echo');
  await shot(p, 'no-wiring');
  await p.context().close();
});
