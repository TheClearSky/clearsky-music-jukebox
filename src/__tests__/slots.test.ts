import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The places for later features in Now Playing, Settings and the Queue card (src/proto/slots/), with made-up ones. */
const S = vi.hoisted(() => ({ slots: [] as unknown[] }));
vi.mock('@/proto/slots/list', () => ({ get SLOTS() { return S.slots; } }));
vi.mock('react', async (orig) => ({ ...((await orig()) as object), useSyncExternalStore: (_: unknown, get: () => unknown) => get() })); // (rendered to text: a store is read as it is now)

const { inOrder } = await import('@/proto/slots/slot');
const { NpLayers, QueueRows, SettingsParts, SingKeys } = await import('@/proto/slots/views');
const { npMode } = await import('@/proto/slots/mode');
const { coverStage, stageCovered } = await import('@/proto/slots/cover');
const { lyricsUi } = await import('@/lyrics/ui');
const real = await vi.importActual<typeof import('@/proto/slots/list')>('@/proto/slots/list');

const html = (x: ReactNode) => renderToStaticMarkup(x);
const all = () => [SingKeys, QueueRows, NpLayers].map((C) => html(createElement(C))).join('|');
const says = (s: string) => () => createElement('b', null, s);
beforeEach(() => ((S.slots = []), npMode.set('none')));

describe('places for features', () => {
  it('are empty while no feature has come, whatever the mode', () => {
    for (const m of ['none', 'lyrics', 'singing'] as const) {
      npMode.set(m);
      expect(all()).toBe('||');
    }
    expect(html(createElement(SettingsParts, { at: 'own' }))).toBe('');
  });

  it('the real list is made of slot files with different names', () => {
    expect(new Set(real.SLOTS.map((s) => s.name)).size).toBe(real.SLOTS.length);
    expect(real.SLOTS).toEqual(inOrder(real.SLOTS));
  });

  it('show each piece where it belongs, in order; singing only in its mode', () => {
    S.slots = inOrder([
      { name: 'zed', QueueRow: says('zed row'), settings: [{ at: 'own', View: says('zed own') }] },
      { name: 'abe', order: 5, QueueRow: says('abe row') },
      { name: 'hum', SingKey: says('Hum'), Singing: says('words'), Reactions: says('claps'), settings: [{ at: 'sound', View: says('hum model') }] },
    ]);
    expect(html(createElement(QueueRows))).toBe('<b>zed row</b><b>abe row</b>');
    expect(html(createElement(SingKeys))).toBe('<b>Hum</b>');
    expect(html(createElement(SettingsParts, { at: 'sound' }))).toBe('<b>hum model</b>');
    expect(html(createElement(SettingsParts, { at: 'own' }))).toBe('<b>zed own</b>');
    expect(html(createElement(SettingsParts, { at: 'lyrics' }))).toBe('');
    expect(html(createElement(NpLayers))).toBe('<div class="px-np-layer is-reactions"><b>claps</b></div>');
    npMode.set('singing');
    expect(html(createElement(NpLayers))).toBe('<div class="px-np-layer is-singing"><b>words</b></div><div class="px-np-layer is-reactions"><b>claps</b></div>');
  });
});

describe('Now Playing has one mode', () => {
  it('opening one closes the other, from either side', () => {
    const seen: string[] = [];
    const off = npMode.subscribe(() => seen.push(npMode.get()));
    lyricsUi.set(true); // (the bar's key)
    expect(npMode.get()).toBe('lyrics');
    npMode.toggle('singing');
    expect([npMode.get(), lyricsUi.get()]).toEqual(['singing', false]);
    lyricsUi.set(true);
    expect(npMode.get()).toBe('lyrics');
    npMode.toggle('lyrics');
    expect([npMode.get(), lyricsUi.get()]).toEqual(['none', false]);
    expect(seen.at(-1)).toBe('none');
    off();
    const n = seen.length;
    npMode.set('singing');
    expect(seen).toHaveLength(n);
  });
});

describe('the 3D stage rests while something covers it', () => {
  it('until the last cover is gone; lifting one twice does not count twice', () => {
    const a = coverStage(), b = coverStage();
    a(), a();
    expect(stageCovered()).toBe(true);
    b();
    expect(stageCovered()).toBe(false);
  });
});
