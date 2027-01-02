import { expect, test, type Browser, type BrowserContextOptions, type Locator, type Page } from '@playwright/test';
import { join as joinPath } from 'node:path';
import { speaker } from './speaker';
import { device, join, rulesBroken, songs, SRC, start, tone, type Device } from './helpers';

test.use({ launchOptions: speaker() });

/** Voice chat of a session (together/voice): two and three browsers with the browser's made-up microphone. */
const OUT = joinPath(import.meta.dirname, '.out', 'voice');
const key = (p: Page) => p.locator('.tk-strip .vx-strip');
const card = (p: Page) => p.getByRole('dialog', { name: 'Voice' });
const open = async (p: Page) => {
  if (!(await card(p).isVisible())) await p.locator('.tk-strip .vx-more, .tk-strip > .vx-strip').first().click();
  await expect(card(p)).toBeVisible();
};
const press = (p: Page, name: string | RegExp) => card(p).getByRole('button', typeof name === 'string' ? { name, exact: true } : { name }).click();
const person = (p: Page, name: string) => card(p).locator('.vx-p', { hasText: name });

/** A device that writes down every microphone it ever opened and everything it asked for. */
async function mic(browser: Browser, opts: BrowserContextOptions = {}): Promise<Device & { asked: string[] }> {
  const d = await device(browser, opts);
  await d.page.context().addInitScript(spy);
  await d.page.evaluate(spy);
  const asked: string[] = [];
  d.page.on('request', (r) => /voice\.door|\/mic\/|VoiceCard/.test(r.url()) && asked.push(r.url()));
  return { ...d, asked };
}
function spy() {
  const w = window as unknown as { __mics: { track: MediaStreamTrack; want: unknown }[]; __lists: number; __fail?: string; __slow?: number; __tone?: boolean };
  if (w.__mics || !navigator.mediaDevices) return;
  w.__mics = [];
  w.__lists = 0;
  const m = navigator.mediaDevices, get = m.getUserMedia.bind(m), list = m.enumerateDevices.bind(m);
  m.getUserMedia = async (c) => {
    if (w.__fail) throw new DOMException('made up', w.__fail);
    if (w.__slow) await new Promise((r) => setTimeout(r, w.__slow));
    let s = await get(c);
    if (w.__tone) {
      // (the browser's own beep is shorter than a word: this one is as long as a sentence)
      const ctx = new AudioContext(), o = ctx.createOscillator(), g = ctx.createGain(), to = ctx.createMediaStreamDestination();
      g.gain.value = 0.4;
      o.connect(g).connect(to);
      o.start();
      s.getTracks().forEach((t) => t.stop());
      s = to.stream;
    }
    for (const track of s.getTracks()) w.__mics.push({ track, want: c?.audio });
    return s;
  };
  m.enumerateDevices = () => (w.__lists++, list());
}
const mics = (p: Page) => p.evaluate(() => (window as unknown as { __mics: { track: MediaStreamTrack }[] }).__mics.map((x) => x.track.readyState));
const fail = (p: Page, name: string | undefined) => p.evaluate((n) => void ((window as unknown as { __fail?: string }).__fail = n), name);
/** What goes over the connections: packets of sound out and in so far, and the loudest that comes in. */
const traffic = (p: Page) =>
  p.evaluate(async (src) => {
    const { live } = await import(/* @vite-ignore */ src + 'together/sessionCore.ts');
    const out = { out: 0, in: 0, loud: 0, lines: 0 };
    if (!live) return out;
    for (const pc of Object.values(live.room.mediaRoom?.getPeers() ?? {}) as RTCPeerConnection[])
      for (const s of (await pc.getStats()).values() as Iterable<{ type: string; kind?: string; packetsSent: number; packetsReceived: number; audioLevel?: number }>) {
        if (s.type === 'outbound-rtp' && s.kind === 'audio') (out.out += s.packetsSent), out.lines++;
        if (s.type === 'inbound-rtp' && s.kind === 'audio') (out.in += s.packetsReceived), (out.loud = Math.max(out.loud, s.audioLevel ?? 0));
      }
    return out;
  }, SRC);
/** Packets sent in the next second. */
const sends = async (p: Page, ms = 1000) => {
  const a = await traffic(p);
  await p.waitForTimeout(ms);
  return (await traffic(p)).out - a.out;
};
const plays = (p: Page) => p.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'together/voice/hub.ts')).voiceHub.get().s?.run?.head() ?? 'none', SRC);
const hears = (p: Page, name: string) => expect(person(p, name)).toContainText('talking', { timeout: 20_000 });
const code = (p: Page, f: string, ...a: unknown[]) =>
  p.evaluate(async ([src, f, a]) => ((await import(/* @vite-ignore */ src + 'together/session.ts')) as Record<string, (...x: unknown[]) => unknown>)[f as string](...(a as unknown[])), [SRC, f, a] as const);
const member = (p: Page) => p.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'together/sessionCore.ts')).live.room.getSnapshot().me.memberId as string, SRC);

async function two(browser: Browser, o: { h?: BrowserContextOptions; g?: BrowserContextOptions } = {}) {
  const h = await mic(browser, o.h), g = await mic(browser, o.g);
  const link = await start(h.page, 'Desk');
  await join(g.page, link, 'Maya', h.page);
  for (const d of [h, g]) await expect(key(d.page)).toBeVisible();
  return { h, g, link };
}
const over = async (...all: (Device & { asked: string[] })[]) => {
  for (const d of all) expect(d.errors).toEqual([]);
  for (const d of all) expect(await rulesBroken(d.page)).toEqual([]);
};

test('voice: nothing is asked before; two hear each other; mute sends nothing; leave closes the microphone', async ({ browser }) => {
  const { h, g } = await two(browser);
  await h.page.waitForTimeout(1500);
  for (const d of [h, g]) {
    expect(d.asked, 'the door is shut').toEqual([]);
    expect(await d.page.evaluate(() => [(window as unknown as { __mics: unknown[]; __lists: number }).__mics.length, (window as unknown as { __lists: number }).__lists])).toEqual([0, 0]);
  }
  await open(g.page);
  await expect(card(g.page)).toContainText('Nobody is in voice');
  expect(await mics(g.page), 'an open card asks for nothing').toEqual([]);
  await press(g.page, /^Join and talk/);
  await expect(card(g.page).getByRole('button', { name: 'Mute', exact: true })).toBeVisible();
  await expect(card(g.page).locator('.vx-meter b')).toHaveText('Good');
  expect(await sends(g.page), 'nobody listens: nothing goes out').toBe(0);
  await expect(h.page.locator('.tk-strip .vx-strip i')).toHaveText('1');
  await open(h.page);
  await press(h.page, /^Join and talk/);
  await hears(h.page, 'Maya');
  await hears(g.page, 'Desk');
  await expect(h.page.locator('.tg-seal .tg-av.is-talking').first()).toBeVisible();
  expect((await traffic(h.page)).loud).toBeGreaterThan(0);

  await press(g.page, 'Mute');
  await expect(person(h.page, 'Maya')).toContainText('muted');
  await g.page.waitForTimeout(700);
  expect(await sends(g.page, 1500)).toBe(0);
  expect(await mics(g.page), 'muted: it stays open').toEqual(['live']);
  await key(g.page).click(); // (the strip's key)
  await hears(h.page, 'Maya');

  await press(g.page, 'Leave');
  expect(await mics(g.page)).toEqual(['ended']);
  await expect(person(h.page, 'Maya')).toContainText('not in voice');
  expect(await sends(g.page)).toBe(0);
  await expect.poll(() => plays(h.page)).toContain('plays 0');
  // In and out again: every one of them is closed.
  for (let i = 0; i < 2; i++) {
    await press(g.page, /^Join and talk/);
    await hears(h.page, 'Maya');
    await press(g.page, 'Leave');
  }
  expect(await mics(g.page)).toEqual(['ended', 'ended', 'ended']);
  // The session ends while the host talks.
  expect(await mics(h.page)).toEqual(['live']);
  await code(h.page, 'endSession');
  expect(await mics(h.page)).toEqual(['ended']);
  await over(h, g);
});

test('voice: three people. Just listen opens no microphone; volume for each; the host stops one; a removed guest is silent', async ({ browser }) => {
  const { h, g, link } = await two(browser), b = await mic(browser);
  await join(b.page, link, 'Ben', h.page);
  await expect(key(b.page)).toBeVisible();
  for (const d of [h, g, b]) await open(d.page);
  await press(b.page, /^Just listen/);
  await press(h.page, /^Join and talk/);
  await press(g.page, /^Join and talk/);
  for (const n of ['Desk', 'Maya']) await hears(b.page, n);
  await hears(g.page, 'Desk');
  expect(await mics(b.page)).toEqual([]);
  await expect(person(g.page, 'Ben')).toContainText('listening');
  expect(await plays(b.page)).toContain('plays 2');

  // How loud each is, here only; a reload keeps it.
  const vol = (p: Page) => p.evaluate(() => JSON.parse(sessionStorage.getItem('clearsky-music-jukebox-voice-volumes') ?? '{}') as Record<string, { v: number; off: boolean }>);
  await person(b.page, 'Maya').getByRole('slider').fill('30');
  await person(b.page, 'Desk').getByRole('button', { name: 'Mute for me' }).click();
  await expect(person(b.page, 'Desk')).toContainText('muted for you');
  expect(await vol(b.page)).toEqual({ [await member(g.page)]: { v: 0.3, off: false }, [await member(h.page)]: { v: 1, off: true } });
  expect(await sends(h.page), 'the others still hear the host').toBeGreaterThan(20);

  // The host stops one: the own app closes the microphone, and the other listener does not play it either.
  await person(h.page, 'Maya').getByRole('button', { name: 'Stop their voice' }).click();
  await expect(card(g.page)).toContainText('Desk hasn’t allowed talking');
  expect(await mics(g.page)).toEqual(['ended']);
  await expect(person(b.page, 'Maya')).toContainText('listening, may not talk');
  await expect(person(h.page, 'Maya').getByRole('button', { name: 'Let them talk' })).toBeVisible();
  await card(g.page).getByRole('button', { name: 'Ask', exact: true }).click();
  await h.page.getByRole('button', { name: 'Allow for Maya' }).click();
  await expect(card(g.page).getByRole('button', { name: /^Talk too/ })).toBeEnabled();
  expect(await mics(g.page), 'allowed again is not on the air again').toEqual(['ended']);
  await press(g.page, /^Talk too/);
  await hears(b.page, 'Maya');

  // Removed: closed there, gone here.
  await code(h.page, 'removeGuest', await member(g.page));
  await expect.poll(() => mics(g.page)).toEqual(['ended', 'ended']);
  await open(b.page);
  await expect(person(b.page, 'Maya')).toHaveCount(0);
  await expect.poll(() => plays(b.page)).toContain('plays 1');
  await expect(key(g.page)).toHaveCount(0);
  // Just listen from talking, and a guest whose session is ended by the host.
  await press(b.page, /^Talk too/);
  await expect.poll(() => mics(b.page)).toEqual(['live']);
  await code(h.page, 'endSession');
  await expect.poll(() => mics(b.page)).toEqual(['ended']);
  expect(await mics(h.page)).toEqual(['ended']);
  await over(h, b);
});

test('voice: another microphone, then leave: nothing is sent; push to talk; a reload is off the air', async ({ browser }) => {
  const { h, g } = await two(browser), p = g.page;
  for (const d of [h, g]) (await open(d.page), await press(d.page, /^Join and talk/));
  await hears(h.page, 'Maya');
  await card(p).getByRole('button', { name: 'Microphone and speaker' }).click();
  const list = card(p).getByLabel('Microphone', { exact: true });
  await expect.poll(() => list.locator('option').count()).toBeGreaterThan(2);
  const names = await list.locator('option').allTextContents();
  await list.selectOption(names.at(-1)!);
  await expect.poll(() => mics(p)).toEqual(['ended', 'live']);
  await expect(card(p).getByRole('button', { name: 'Mute', exact: true })).toBeVisible();
  await expect.poll(() => sends(p), { timeout: 20_000 }).toBeGreaterThan(20);
  await hears(h.page, 'Maya');
  expect(await plays(h.page)).toContain('plays 1');
  await press(p, 'Leave');
  expect(await mics(p)).toEqual(['ended', 'ended']);
  expect(await sends(p)).toBe(0);

  // Push to talk: with the key T, with the key in the card by keyboard and by mouse. Never stuck.
  await press(p, /^Join and talk/);
  await card(p).getByText('Push to talk').click();
  await expect(card(p).getByRole('button', { name: 'Hold to talk' })).toBeVisible();
  await expect(person(h.page, 'Maya')).toContainText('in voice');
  await p.waitForTimeout(600);
  await expect(person(h.page, 'Maya')).toContainText('in voice');
  await p.keyboard.down('t');
  await expect(card(p).getByRole('button', { name: 'You are heard' })).toBeVisible();
  await hears(h.page, 'Maya');
  await p.keyboard.up('t');
  await p.waitForTimeout(700);
  await expect(card(p).getByRole('button', { name: 'Hold to talk' })).toBeVisible();
  await expect(person(h.page, 'Maya')).toContainText('in voice');
  await card(p).getByRole('button', { name: 'Hold to talk' }).focus();
  await p.keyboard.down('Space');
  await hears(h.page, 'Maya');
  await p.evaluate(() => window.dispatchEvent(new Event('blur')));
  await p.keyboard.up('Space');
  await expect(card(p).getByRole('button', { name: 'Hold to talk' })).toBeVisible();
  // (with the focus still in the card: its key must not end what this one began)
  const strip = (await key(p).boundingBox())!;
  await p.mouse.move(strip.x + 12, strip.y + 12);
  await p.mouse.down();
  await hears(h.page, 'Maya');
  await p.mouse.move(5, 5);
  await p.mouse.up();
  await expect(card(p).getByRole('button', { name: 'Hold to talk' })).toBeVisible();

  // A reload: off the air until they press again.
  await p.reload();
  await expect(p.locator('.px-toast')).toContainText('You were in voice', { timeout: 40_000 });
  expect(await mics(p)).toEqual([]);
  await p.locator('.px-toast').getByRole('button', { name: 'Join again' }).click();
  await expect.poll(() => mics(p), { timeout: 20_000 }).toEqual(['live']);
  await p.keyboard.down('t');
  await hears(h.page, 'Maya');
  await p.keyboard.up('t');
  // Once more, and nobody presses: out for the others too. The card still knows it.
  await p.reload();
  await expect(person(h.page, 'Maya')).toContainText('not in voice', { timeout: 40_000 });
  await open(p);
  await expect(card(p)).toContainText('You were in voice before this page was reloaded');
  expect(await mics(p)).toEqual([]);
  await press(p, /^Join again and talk/);
  await expect.poll(() => mics(p)).toEqual(['live']);
  await over(h, g);
});

/** Each microphone this page ever had: is it open to be heard? */
const air = (p: Page) => p.evaluate(() => (window as unknown as { __mics: { track: MediaStreamTrack }[] }).__mics.map((x) => (x.track.readyState === 'ended' ? 'ended' : x.track.enabled ? 'open' : 'shut')));
const phone = (p: Page, what: 'mute' | 'unmute') => p.evaluate((w) => void (window as unknown as { __mics: { track: MediaStreamTrack }[] }).__mics.at(-1)!.track.dispatchEvent(new Event(w)), what);
const store = (p: Page) => p.evaluate(() => Object.keys(sessionStorage).filter((k) => k.includes('-voice-')));

test('voice: push to talk never stays on by itself: the card closes, or the phone takes the microphone, while the key is held', async ({ browser }) => {
  const { h, g } = await two(browser), p = g.page;
  for (const d of [h, g]) (await open(d.page), await press(d.page, /^Join and talk/));
  await card(p).getByRole('button', { name: 'Microphone and speaker' }).click();
  await card(p).getByText('Push to talk').click();
  await expect.poll(() => air(p)).toEqual(['shut']);
  const big = card(p).locator('.vx-row .vx-big').first();
  const down = async (l: Locator) => {
    await l.scrollIntoViewIfNeeded();
    await p.waitForTimeout(400);
    const r = (await l.boundingBox())!;
    await p.mouse.move(r.x + 12, r.y + 12);
    await p.mouse.down();
    await expect.poll(() => air(p)).toEqual(['open']);
  };
  for (const [name, close] of Object.entries({ Escape: () => p.keyboard.press('Escape'), Back: () => p.goBack() }))
    for (const by of ['mouse', 'Space'] as const) {
      await open(p);
      if (by === 'mouse') await down(big);
      else {
        await big.focus();
        await p.keyboard.down('Space');
        await expect.poll(() => air(p)).toEqual(['open']);
      }
      await close();
      await expect(card(p)).toHaveCount(0);
      // (before it is let go of: closing the card is enough)
      await expect.poll(() => air(p), { message: `${name}, ${by}` }).toEqual(['shut']);
      await (by === 'mouse' ? p.mouse.up() : p.keyboard.up('Space'));
      await p.waitForTimeout(600);
      expect(await air(p), `${name}, ${by}: later`).toEqual(['shut']);
    }
  // A call comes while the key in the strip is held, and is over after it was let go of.
  if (await card(p).isVisible()) await p.keyboard.press('Escape');
  await down(key(p));
  await phone(p, 'mute');
  await expect.poll(() => air(p)).toEqual(['shut']);
  await p.mouse.up();
  await phone(p, 'unmute');
  await p.waitForTimeout(700);
  expect(await air(p)).toEqual(['shut']);
  await expect(key(p)).toHaveAttribute('aria-pressed', 'false');
  await down(key(p)); // (and it still works)
  await p.mouse.up();
  await expect.poll(() => air(p)).toEqual(['shut']);
  await over(h, g);
});

test('voice: a page that crashes, or a device that the sleep timer puts to sleep, is out of voice', async ({ browser }) => {
  const { h, g } = await two(browser), p = g.page;
  for (const d of [h, g]) (await open(d.page), await press(d.page, /^Join and talk/));
  await hears(h.page, 'Maya');
  const sleep = (what: 'stopNow' | 'sleepAfter') => p.evaluate(async ([src, what]) => { const r = await import(/* @vite-ignore */ src + 'night/run.ts'); r.sleepAfter({ min: what === 'stopNow' ? 9 : 0.03 }); if (what === 'stopNow') await r.stopNow(); }, [SRC, what] as const);
  await sleep('stopNow'); // (pressed by somebody who is awake: only the music)
  await p.waitForTimeout(500);
  expect(await air(p)).toEqual(['open']);
  await sleep('sleepAfter');
  await expect.poll(() => air(p)).toEqual(['ended']);
  await expect(person(h.page, 'Maya')).toContainText('not in voice');
  await open(p);
  await press(p, /^Join and talk/);
  await hears(h.page, 'Maya');
  // Something outside of the card fails while it is drawn: the whole page is gone, and every key with it.
  await p.evaluate(async (src) => {
    const { voiceHub } = await import(/* @vite-ignore */ src + 'together/voice/hub.ts'), set = voiceHub.set;
    const Key = () => { throw new Error('made up'); };
    voiceHub.set = (x: object) => set({ ...x, Key }); // (the engine puts its own key back at any moment)
    voiceHub.set({});
  }, SRC);
  await expect(p.locator('.vx-strip, .tg-seal')).toHaveCount(0);
  await expect.poll(() => air(p)).toEqual(['ended', 'ended']);
  await expect(person(h.page, 'Maya')).toContainText('not in voice');
  await over(h);
});

test('voice: who was muted comes back muted after a reload; the next session knows nothing of it', async ({ browser }) => {
  const { h, g } = await two(browser), p = g.page;
  for (const d of [h, g]) (await open(d.page), await press(d.page, /^Join and talk/));
  await hears(h.page, 'Maya');
  await press(p, 'Mute');
  await expect.poll(() => air(p)).toEqual(['shut']);
  await p.reload();
  await p.locator('.px-toast', { hasText: 'You were in voice' }).getByRole('button', { name: 'Join again', exact: true }).click({ timeout: 40_000 });
  await expect.poll(() => air(p), { timeout: 20_000 }).toEqual(['shut']);
  await expect(key(p)).toHaveAccessibleName('You are muted. Talk again');
  await key(p).click();
  await expect.poll(() => air(p)).toEqual(['open']);
  // The host comes back, joins nothing and ends it. In the next session nothing is offered.
  await h.page.reload();
  await expect(h.page.locator('.px-toast', { hasText: 'You were in voice' }).getByRole('button', { name: 'Join again and talk' })).toBeVisible({ timeout: 40_000 });
  expect((await store(h.page)).length).toBeGreaterThan(0);
  await code(h.page, 'endSession');
  await expect.poll(() => air(p)).toEqual(['ended']);
  expect(await store(h.page)).toEqual([]);
  await expect(h.page.locator('.px-toast', { hasText: 'You were in voice' })).toHaveCount(0, { timeout: 20_000 });
  await start(h.page, 'Desk');
  await expect(key(h.page)).toHaveAccessibleName('Voice');
  await expect(h.page.locator('.px-toast', { hasText: 'You were in voice' })).toHaveCount(0);
  await over(h, g);
});

test('voice: refused, none there, taken by another app, unplugged, and one that comes too late', async ({ browser }) => {
  const { h, g } = await two(browser), p = g.page;
  await open(h.page);
  await press(h.page, /^Join and talk/);
  await open(p);
  // (the error is the one a browser gives when the person says no: a headless one cannot be asked)
  await fail(p, 'NotAllowedError');
  await press(p, /^Join and talk/);
  await expect(card(p)).toContainText('did not give the microphone');
  await expect(card(p).getByRole('button', { name: /^Talk too/ })).toBeVisible();
  await hears(p, 'Desk');
  expect(await mics(p)).toEqual([]);
  for (const [name, words] of [['NotFoundError', 'No microphone was found'], ['NotReadableError', 'another app may be using it']] as const) {
    await fail(p, name);
    await press(p, /^Talk too/);
    await expect(card(p)).toContainText(words);
  }
  await fail(p, undefined);
  // The permission comes late, after the person has left: closed at once.
  await p.evaluate(() => void ((window as unknown as { __slow: number }).__slow = 1500));
  await press(p, /^Talk too/);
  await expect(card(p)).toContainText('Your browser asks for the microphone');
  await press(p, 'Leave');
  await expect.poll(() => mics(p), { timeout: 8000 }).toEqual(['ended']);
  await expect(card(p).getByRole('button', { name: /^Just listen/ })).toBeVisible();
  await p.evaluate(() => void ((window as unknown as { __slow: number }).__slow = 0));
  // Unplugged while it is open.
  await press(p, /^Join and talk/);
  await hears(h.page, 'Maya');
  await p.evaluate(() => {
    const t = (window as unknown as { __mics: { track: MediaStreamTrack }[] }).__mics.at(-1)!.track;
    t.stop();
    t.dispatchEvent(new Event('ended'));
  });
  await expect(p.locator('.px-toast')).toContainText('Your microphone is gone');
  await expect(person(h.page, 'Maya')).toContainText('muted');
  await press(p, 'Microphone on again');
  await hears(h.page, 'Maya');
  // An error of our own: nobody stays on the air.
  await p.evaluate(async (src) => {
    const { live } = await import(/* @vite-ignore */ src + 'together/sessionCore.ts');
    live.room.routeTo = () => {
      throw new Error('made up');
    };
  }, SRC);
  await expect.poll(async () => (await mics(p)).includes('live')).toBe(false);
  await expect(card(p)).toContainText('something went wrong');
  await over(h);
});

test('voice: the music gets quieter and comes back; a hidden page goes on; the recap gets its seconds', async ({ browser }) => {
  const { h, g } = await two(browser), p = g.page;
  await songs(h.page, [tone(OUT, 'Tin Harbour', 330, 120)]);
  await h.page.evaluate(async (src) => {
    const { sessionLib } = await import(/* @vite-ignore */ src + 'together/sessionLib.ts'), { libraryStore } = await import(/* @vite-ignore */ src + 'library/store.ts');
    sessionLib.ui().add(libraryStore.get().tracks, 'next', null);
  }, SRC);
  await expect.poll(() => p.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'together/sessionLib.ts')).sessionLib.get()?.line()?.playing ?? false, SRC), { timeout: 60_000 }).toBe(true);
  await p.evaluate(async (src) => {
    const w = window as unknown as { __duck: number[]; __voice: number[] }, { player } = await import(/* @vite-ignore */ src + 'player/player.ts'), { recapFeed } = await import(/* @vite-ignore */ src + 'together/recap/feed.ts');
    w.__duck = [];
    w.__voice = [];
    const duck = player.duck, add = recapFeed.add;
    player.duck = (db: number, ms: number) => (w.__duck.push(db), duck(db, ms));
    recapFeed.add = (x: { kind: string; secs: number }) => (x.kind === 'voice' && w.__voice.push(x.secs), add(x));
  }, SRC);
  const ducks = () => p.evaluate(() => (window as unknown as { __duck: number[] }).__duck);
  await open(p);
  await press(p, /^Just listen/);
  await p.waitForTimeout(800);
  expect(await ducks()).toEqual([]);
  await h.page.evaluate(() => void ((window as unknown as { __tone: boolean }).__tone = true));
  await open(h.page);
  await press(h.page, /^Join and talk/);
  await expect.poll(async () => (await ducks()).slice(0, 1)).toEqual([-6]);
  await press(h.page, 'Mute');
  await expect.poll(async () => (await ducks()).at(-1)).toBe(0);
  await card(p).getByRole('button', { name: 'Microphone and speaker' }).click();
  await card(p).getByRole('button', { name: 'A lot' }).click();
  await press(h.page, /^Muted/);
  await expect.poll(async () => (await ducks()).at(-1)).toBe(-14);
  // Hidden: it goes on being heard.
  await p.evaluate(() => {
    Object.defineProperty(document, 'hidden', { get: () => true, configurable: true });
    Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const was = (await traffic(p)).in;
  await p.waitForTimeout(2000);
  expect((await traffic(p)).in).toBeGreaterThan(was + 30);
  expect(await plays(p)).toContain('plays 1');
  await expect.poll(() => p.evaluate(() => (window as unknown as { __voice: number[] }).__voice.at(-1) ?? 0), { timeout: 40_000 }).toBeGreaterThanOrEqual(5);
  await press(p, 'Leave');
  await expect.poll(async () => (await ducks()).at(-1)).toBe(0);
  await over(h, g);
});

test('voice: 320 px and keys only', async ({ browser }) => {
  const { h, g } = await two(browser, { h: { viewport: { width: 320, height: 640 }, reducedMotion: 'reduce' }, g: { viewport: { width: 390, height: 800 } } }), p = h.page;
  await key(p).focus();
  await p.keyboard.press('Enter');
  await expect(card(p)).toBeFocused();
  for (const join of [false, true]) {
    if (join) {
      await press(p, /^Join and talk/);
      await open(g.page);
      await press(g.page, /^Join and talk/);
      await hears(p, 'Maya');
      await card(p).getByRole('button', { name: 'Microphone and speaker' }).click();
      await p.waitForTimeout(500);
    }
    const box = await card(p).evaluate((el) => {
      const r = el.getBoundingClientRect(), b = el.querySelector('.vx-b')!;
      return { in: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, wide: b.scrollWidth - b.clientWidth, small: [...el.querySelectorAll<HTMLElement>('button, label, input[type=range]')].filter((b) => b.offsetHeight < 36).map((b) => b.textContent) };
    });
    expect(box).toEqual({ in: true, wide: 0, small: [] });
    expect(await p.locator('.tk-strip').evaluate((el) => [el.scrollWidth - el.clientWidth, document.documentElement.scrollWidth])).toEqual([0, 320]);
  }
  await expect(key(p)).toHaveAccessibleName('Mute');
  await p.keyboard.press('Escape');
  await expect(card(p)).toHaveCount(0);
  await expect(key(p).or(p.locator('.vx-more')).first()).toBeVisible();
  await key(p).focus();
  await p.keyboard.press('Enter');
  await expect(key(p)).toHaveAccessibleName('You are muted. Talk again');
  await over(h, g);
});
