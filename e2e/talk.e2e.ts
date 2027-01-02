import { expect, test, type Page } from '@playwright/test';
import { join as joinPath } from 'node:path';
import { closePanel, device, join, openPanel, playing, songs, SRC, start, together, tone } from './helpers';

/** The chat of a session (together/talk.ts): two browsers. */
const key = (p: Page) => p.locator('.tk-strip > .tk-key:not(.vx-strip)');
const chat = (p: Page) => p.getByRole('dialog', { name: 'Chat' });
const say = async (p: Page, text: string) => {
  await p.getByRole('textbox', { name: 'Write to everyone' }).fill(text);
  await p.keyboard.press('Enter');
};
const lines = (p: Page) => chat(p).locator('.tk-x').allTextContents();

test('chat: a line passes by, is counted, is answered, survives a reload, and is gone at the end', async ({ browser }) => {
  const h = await device(browser), g = await device(browser);
  await expect(key(h.page)).toHaveCount(0); // (nobody to write to without a session)
  const link = await start(h.page, 'Desk');
  await join(g.page, link, 'Pocket', h.page);
  await closePanel(h.page);
  await closePanel(g.page);
  await key(h.page).click();
  await say(h.page, 'Turn it up');
  await expect.poll(() => lines(h.page)).toEqual(['Turn it up']);
  // The other side has it closed: the line passes by and is counted.
  await expect(g.page.locator('.tk-pass')).toContainText('Desk Turn it up');
  await expect(key(g.page)).toHaveAccessibleName('Chat, 1 new');
  await key(g.page).click();
  await expect(key(g.page)).toHaveAccessibleName('Chat');
  await say(g.page, 'No, you!');
  await expect.poll(() => lines(h.page)).toEqual(['Turn it up', 'No, you!']);
  await expect(chat(h.page)).not.toContainText('On its way');
  // A reload keeps what was said, and what is written after it arrives.
  await g.page.reload();
  await key(g.page).click({ timeout: 30_000 });
  await expect.poll(() => lines(g.page)).toEqual(['Turn it up', 'No, you!']);
  await say(g.page, 'Back');
  await expect.poll(() => lines(h.page), { timeout: 30_000 }).toEqual(['Turn it up', 'No, you!', 'Back']);
  // The words are in no debug log.
  for (const P of [h.page, g.page]) expect(await P.evaluate(() => (window as unknown as { __jukeboxTogether: { debugLog: () => string } }).__jukeboxTogether.debugLog())).not.toMatch(/Turn it up|No, you|Back\b/);
  await chat(h.page).getByRole('button', { name: 'Close chat' }).click();
  await h.page.getByRole('button', { name: /^Listen together/ }).click();
  await h.page.getByRole('button', { name: /^(Stop|End)/ }).first().click();
  await expect(key(h.page)).toHaveCount(0);
  expect(await h.page.evaluate(() => sessionStorage.getItem('jb.talk'))).toBeNull();
  expect([...h.errors, ...g.errors]).toEqual([]);
});

const OUT = joinPath(import.meta.dirname, '.out');
const long = 'https://example.invalid/' + 'averylongaddress'.repeat(9);
/** Puts a chat on the screen without a session: made-up people, nothing goes online. */
const put = (p: Page, note = false) =>
  p.evaluate(async ([src, long, note]) => {
    const { talk } = await import(/* @vite-ignore */ src + 'together/talk.ts'), { demoTogether } = await import(/* @vite-ignore */ src + 'together/session.ts');
    demoTogether('host', 'Ben');
    const w = window as unknown as { __said: string[]; __say(who: string, text: string): void }, t0 = Date.now() - 300_000, ben = { id: 'b', name: 'Ben' };
    const lines = [['Ben', 'Shall we start?'], ['Mia', '<b>not bold</b> <img src=x onerror=alert(1)>'], ['', long], ['Ben', long], ['Mia', 'First line\nsecond line']].map(([who, text], i) => ({ key: 'k' + i, who: who || 'me', name: who, me: !who, at: t0 + i * 20_000, text, waits: false }));
    let all = lines;
    w.__said = [];
    const show = () => talk.set({ on: true, lines: all, unread: 0, here: [ben], mute: note ? [ben] : [] });
    w.__say = (who, text) => ((all = [...all, { key: 'k' + all.length, who: who || 'me', name: who, me: !who, at: Date.now(), text, waits: !who }]), show());
    talk.use({ say: (x: string) => (x.trim() ? (w.__said.push(x), w.__say('', x), true) : false), look: () => {} } as never);
    show();
  }, [SRC, long, note] as const);
const said = (p: Page) => p.evaluate(() => (window as unknown as { __said: string[] }).__said);
const field = (p: Page) => p.getByRole('textbox', { name: 'Write to everyone' });
const wide = (p: Page) => chat(p).evaluate((el) => [el, ...el.querySelectorAll('.tk-list, .tk-x, .tk-f')].filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.className));

test('chat: writing. No shortcut of the app fires, Enter sends, Shift+Enter and an input method do not, the focus comes and goes back', async ({ browser }) => {
  const { page: p, errors } = await device(browser, { viewport: { width: 1280, height: 800 } });
  await put(p);
  await key(p).focus();
  await p.keyboard.press('Enter');
  await expect(field(p)).toBeFocused();
  const keys = () => p.evaluate(async (src) => { const { prefs } = await import(/* @vite-ignore */ src + 'prefs/prefs.ts'), { playerStore } = await import(/* @vite-ignore */ src + 'player/player.ts'); return [prefs.get().seekSections, playerStore.get().playing, location.hash]; }, SRC);
  const was = await keys();
  await p.keyboard.type('s S / ? m');
  await p.keyboard.press('ArrowLeft');
  await p.keyboard.press('ArrowRight');
  await p.keyboard.press('Shift+Enter');
  await p.keyboard.type('two');
  expect(await said(p)).toEqual([]);
  await expect(field(p)).toHaveValue('s S / ? m\ntwo');
  expect((await field(p).boundingBox())!.height).toBeGreaterThan(50); // (it grew)
  // An input method takes its word with Enter, and drops it with Escape: nothing is sent and the chat stays open.
  for (const k of ['Enter', 'Escape']) await field(p).evaluate((el, k) => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, isComposing: true, bubbles: true, cancelable: true })), k);
  expect(await said(p)).toEqual([]);
  await expect(field(p)).toBeVisible();
  await p.keyboard.press('Enter');
  expect(await said(p)).toEqual(['s S / ? m\ntwo']);
  await expect(field(p)).toHaveValue('');
  await expect(field(p)).toBeFocused();
  expect(await keys()).toEqual(was);
  // Text is text, long words wrap, and new lines are said politely.
  await expect(chat(p)).toContainText('<b>not bold</b> <img src=x onerror=alert(1)>');
  await expect(chat(p).locator('.tk-x b, .tk-x img')).toHaveCount(0);
  expect(await wide(p)).toEqual([]);
  await expect(chat(p).getByRole('log')).toHaveAttribute('aria-live', 'polite');
  await p.screenshot({ path: joinPath(OUT, 'talk-pc.png') });
  await p.keyboard.press('Escape');
  await expect(chat(p)).toHaveCount(0);
  await expect(key(p)).toBeFocused();
  // Closed: the place where a line passes by is there before the line is (or a screen reader says nothing).
  await expect(p.locator('.tk-pass[role=status]')).toHaveCount(1);
  await p.evaluate(() => (window as unknown as { __say(w: string, t: string): void }).__say('Mia', 'passing by'));
  await expect(p.locator('.tk-pass')).toContainText('Mia passing by');
  await p.screenshot({ path: joinPath(OUT, 'talk-pass.png') });
  expect(errors).toEqual([]);
});

for (const [width, height] of [[390, 844], [320, 568]])
  test(`chat on a phone ${width}x${height}: with the keyboard open the field and the newest line stay in sight`, async ({ browser }) => {
    const { page: p, errors } = await device(browser, { viewport: { width, height }, hasTouch: true, isMobile: true });
    await put(p, true);
    await key(p).tap();
    await expect(chat(p)).toBeFocused(); // (opened to read: no keyboard yet)
    await expect(chat(p).locator('.tk-note')).toContainText('Ben can’t see this chat');
    await p.waitForTimeout(500);
    expect(await wide(p)).toEqual([]);
    await p.screenshot({ path: joinPath(OUT, `talk-${width}.png`) });
    await field(p).tap();
    const inside = async (top: number, bottom: number) => {
      for (const l of [field(p), chat(p).getByRole('button', { name: 'Send' }), chat(p).getByRole('button', { name: 'Close chat' }), chat(p).locator('.tk-x').last()])
        await expect.poll(async () => { const b = (await l.boundingBox())!; return b.y >= top - 1 && b.y + b.height <= bottom + 1; }).toBe(true);
    };
    // A keyboard that lies over the page (most browsers): only the visible part gets smaller, and it may be moved down.
    await p.evaluate((h) => {
      const v = window.visualViewport!;
      Object.defineProperty(v, 'height', { configurable: true, get: () => h });
      Object.defineProperty(v, 'offsetTop', { configurable: true, get: () => 40 });
      v.dispatchEvent(new Event('resize'));
    }, height - 260);
    await inside(40, height - 220);
    await p.screenshot({ path: joinPath(OUT, `talk-${width}-keys.png`) });
    await p.evaluate(() => { const v = window.visualViewport!; delete (v as unknown as Record<string, unknown>).height; delete (v as unknown as Record<string, unknown>).offsetTop; v.dispatchEvent(new Event('resize')); });
    // A keyboard that makes the page lower.
    await p.setViewportSize({ width, height: height - 260 });
    await inside(0, height - 260);
    await p.setViewportSize({ width, height });
    await expect(chat(p)).not.toHaveClass(/is-low/);
    // Higher and lower again in one go (2027-01-02: the browser's own scrolling in between was taken for the reader's).
    for (let n = 0; n < 8; n++) {
      await p.evaluate(async (h) => {
        const v = window.visualViewport! as unknown as Record<string, unknown>, is = (height: number) => (Object.defineProperty(v, 'height', { configurable: true, get: () => height }), window.visualViewport!.dispatchEvent(new Event('resize')));
        is(h);
        await new Promise((r) => setTimeout(r, 150));
        delete v.height;
        window.visualViewport!.dispatchEvent(new Event('resize'));
        const el = document.querySelector('.tk-list')!, low = el.clientHeight;
        for (let i = 0; i < 200 && el.clientHeight === low; i++) await new Promise((r) => setTimeout(r, 0));
        is(h); // (at once: that the browser moved the higher list is told only with the next frame)
        await new Promise((r) => setTimeout(r, 150));
        delete v.height;
      }, height - 260);
      expect(await chat(p).getByRole('log').evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))).toBeLessThan(3);
    }
    // Somebody who has scrolled up to read stays there.
    await chat(p).getByRole('log').evaluate((el) => (el.scrollTop = 0));
    await p.waitForTimeout(100);
    await p.evaluate(() => (window as unknown as { __say(w: string, t: string): void }).__say('Mia', 'below'));
    await p.waitForTimeout(100);
    expect(await chat(p).getByRole('log').evaluate((el) => el.scrollTop)).toBeLessThan(3);
    expect(errors).toEqual([]);
  });

test('chat on a phone held sideways, keyboard open: a long message leaves Send and the lines in sight', async ({ browser }) => {
  const { page: p } = await device(browser, { viewport: { width: 740, height: 360 }, hasTouch: true, isMobile: true });
  await put(p, true);
  await key(p).tap();
  await expect(chat(p)).toBeVisible();
  await p.setViewportSize({ width: 740, height: 180 });
  await field(p).fill('This is an ordinary longer message that somebody writes. '.repeat(8));
  await expect.poll(async () => { const b = (await chat(p).getByRole('button', { name: 'Send' }).boundingBox())!; return b.y + b.height; }).toBeLessThanOrEqual(181);
  expect((await chat(p).getByRole('log').boundingBox())!.height).toBeGreaterThan(30);
  await p.screenshot({ path: joinPath(OUT, 'talk-sideways.png') });
});

test('chat: somebody who is removed has no chat any more, and its lines are gone from that device', async ({ browser }) => {
  const h = await device(browser), g = await device(browser), [H, G] = [h.page, g.page];
  await join(G, await start(H, 'Desk'), 'Pocket', H);
  await key(H).click();
  await say(H, 'before');
  await key(G).click();
  await expect.poll(() => lines(G)).toEqual(['before']);
  await chat(H).getByRole('button', { name: 'Close chat' }).click();
  await openPanel(H);
  await H.getByRole('button', { name: 'Remove Pocket…' }).click();
  await H.getByRole('button', { name: 'Remove Pocket', exact: true }).click();
  await expect(chat(G)).toHaveCount(0, { timeout: 20_000 });
  await expect(key(G)).toHaveCount(0);
  expect(await G.evaluate(() => sessionStorage.getItem('jb.talk'))).toBeNull();
});

test('Catchy mode, which part: First time moves a song analysed before; in a session the host’s choice counts for everybody', async ({ browser }) => {
  const h = await device(browser), g = await device(browser), [H, G] = [h.page, g.page];
  await songs(H, ['Amber Tone', 'Brass Tone', 'Copper Tone'].map((t, i) => tone(joinPath(OUT, 'which'), t, 300 + i * 80, 100)));
  await H.evaluate(async (src) => {
    const { libraryStore, libraryDb } = await import(/* @vite-ignore */ src + 'library/store.ts'), { ANALYSIS_VERSION, PARTS_BY } = await import(/* @vite-ignore */ src + 'analysis/model.ts');
    const d = await libraryDb(), beats = Array.from({ length: 200 }, (_, i) => i / 2), sec = (start: number, end: number, label: string) => ({ start, end, label, group: 'A', loud: 0 });
    for (const t of libraryStore.get().tracks) await d.put('analysis', { version: ANALYSIS_VERSION, trackKey: t.trackKey, durationSec: 100, analysedAt: 1, ms: 1, bpm: 120, bpmConf: 0.95, beats, downbeats: beats.filter((_, i) => i % 4 === 0), downbeatConf: 0.9, curveHz: 1, energy: [], bass: [], sections: [sec(0, 24, 'verse'), sec(24, 40, 'chorus'), sec(40, 66, 'verse'), sec(66, 80, 'chorus'), sec(80, 100, 'verse')], hook: null, drops: [], chorusEntry: 24, entry: { time: 24, kind: 'chorus', conf: 1 }, catchy: { all: [66], ends: { all: 80 } }, parts: { by: PARTS_BY, words: true } });
  }, SRC);
  const openQueue = async (p: Page) => { if (!(await p.locator('.pb-qcard').count())) await p.locator('.pb-fan-btn').click(); await expect(p.locator('.pb-qcard')).toBeVisible(); };
  type Lib = { line(): { out?: number } | null; shareTracks(t: unknown[]): Promise<{ took: string[] }>; play: { play(s: string[]): Promise<boolean> } };
  const out = (p: Page) => p.evaluate(() => (window as unknown as { __jukeboxLibrary: Lib }).__jukeboxLibrary.line()?.out);
  await join(G, await start(H, 'Desk'), 'Pocket', H);
  await H.evaluate(async (src) => {
    const st = (await import(/* @vite-ignore */ src + 'library/store.ts')).libraryStore.get(), lib = (window as unknown as { __jukeboxLibrary: Lib }).__jukeboxLibrary;
    await lib.play.play((await lib.shareTracks(st.tracks)).took);
  }, SRC);
  await expect.poll(() => playing(G), { timeout: 20_000 }).toBe(true);
  for (const P of [H, G]) await openQueue(P);
  await H.locator('.pb-qcard').getByRole('switch', { name: /Catchy mode/ }).click();
  await expect.poll(() => out(G)).toBe(80);
  // Only the host has the choice; the guest's own setting changes nothing here.
  const which = (p: Page) => p.getByRole('group', { name: 'Which part plays, for everyone' });
  await expect(which(G)).toHaveCount(0);
  await G.evaluate(async (src) => void (await import(/* @vite-ignore */ src + 'prefs/prefs.ts')).prefs.set({ catchyWhich: 'first' }), SRC);
  await G.waitForTimeout(1500);
  expect([await out(H), await out(G)]).toEqual([80, 80]);
  await which(H).getByRole('button', { name: 'First time' }).click();
  await expect.poll(() => Promise.all([out(H), out(G)])).toEqual([40, 40]);
  await H.screenshot({ path: joinPath(OUT, 'which-host.png') });
  expect(await together(H)).toMatchObject({ role: 'host' });
  expect([...h.errors, ...g.errors]).toEqual([]);
});
