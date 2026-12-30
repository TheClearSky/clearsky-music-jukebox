import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { device, songs, SRC, tone } from './helpers';

const OUT = join(import.meta.dirname, '.out');

/* 2026-12-30: what the chat says about itself without its model, and the list under a "/". */
for (const [what, opts] of [['desktop', { viewport: { width: 1280, height: 800 } }], ['phone', { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true }]] as const)
  test(`chat on a ${what}: every effect on request, the "/" list by keys and by tap`, async ({ browser }) => {
    const { page: p, errors } = await device(browser, opts);
    await songs(p, [tone(join(OUT, 'chat'), 'Amber Tone', 330), tone(join(OUT, 'chat'), 'Brass Tone', 440)]);
    await p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}prefs/prefs.ts`)).prefs.set({ chat: true, headerFolded: false }), SRC);
    const box = p.getByRole('combobox', { name: 'Ask the jukebox' }), list = p.getByRole('listbox', { name: 'Commands' });
    const sound = () => p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}player/sound.ts`)).sound.get().preset as string, SRC);

    // The answer is read from its start: the question is at the top, the first presets are in view.
    await box.click();
    await box.fill('tell me all effect options');
    await box.press('Enter');
    const log = p.getByRole('log', { name: 'Conversation with the jukebox' });
    await expect(log.getByRole('heading', { name: 'Presets' })).toBeInViewport();
    await expect(log.getByRole('button', { name: /^Phaser/ })).toHaveCount(1);
    await p.waitForTimeout(400);
    await p.screenshot({ path: join(OUT, `chat-effects-${what}.png`) });
    // A row does what it says.
    await log.getByRole('button', { name: /^Nightcore/ }).click();
    await expect.poll(sound).toBe('nightcore');

    // "/": all commands; typing narrows; Esc closes the list only.
    await box.click();
    await box.pressSequentially('/');
    await expect(list.getByRole('option')).not.toHaveCount(0);
    await p.waitForTimeout(300);
    await p.screenshot({ path: join(OUT, `chat-slash-${what}.png`) });
    const inside = await list.evaluate((el) => {
      const r = el.getBoundingClientRect(), at = document.elementFromPoint(r.left + 20, r.top + 10);
      return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && el.contains(at);
    });
    expect(inside).toBe(true);
    await box.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(box).toHaveValue('/');
    await box.pressSequentially('eff');
    await expect(list.getByRole('option')).toHaveCount(1);
    await box.press('Tab');
    await expect(box).toHaveValue('/effect ');
    await box.pressSequentially('under');
    await expect(list.getByRole('option', { selected: true })).toContainText('underwater');
    if (what === 'phone') await list.getByRole('option').first().tap();
    else await box.press('Enter');
    await expect.poll(sound).toBe('water');
    await expect(box).toHaveValue('');

    // Words of one's own are sent as typed; arrows choose from the list.
    await box.pressSequentially('/show ');
    await box.press('ArrowDown');
    await expect(list.getByRole('option', { selected: true })).toHaveCount(1);
    await box.press('ArrowDown');
    await expect(list.getByRole('option', { selected: true })).toContainText('queue');
    await box.fill('/clear');
    await box.press('Enter');
    await expect(log.getByText('Ask for music in your words')).toBeVisible();
    expect(errors).toEqual([]);
  });
