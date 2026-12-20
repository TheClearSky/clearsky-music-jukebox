import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { VirtualList, windowRange } from '@/library/ui/VirtualList';
import { BAR_AWAY_QUERY, barScrollsAway } from '@/proto/filters/ArtistBar';

/**
 * M14 filter leftovers (2026-12-19): on short phones the artist bar scrolls away with the song list. It rides inside the
 * list's own scroller as VirtualList's `head`, so the rows' window must be measured from where the rows begin.
 * (No DOM renderer in this repo: the markup is checked with react-dom/server, the scrolling in the browser survey.)
 */
describe('VirtualList head: the rows window', () => {
  it('without a head it is the old window, row for row', () => {
    const old = (top: number, h: number, n: number) => ({ first: Math.max(0, Math.floor(top / 56) - 8), last: Math.min(n, Math.ceil((top + (h || 600)) / 56) + 8) });
    for (const top of [0, 1, 55, 56, 400, 2000, 55_000]) for (const h of [0, 249, 522]) expect(windowRange(top, h, 1000, 56, 8)).toEqual(old(top, h, 1000));
  });

  it('with a 56 px head the window starts and ends one head lower', () => {
    // at the top: the head takes 56 of the 249 px, rows 0..3 are in view (+8 overscan)
    expect(windowRange(0, 249, 1000, 56, 8, 56)).toEqual({ first: 0, last: Math.ceil((249 - 56) / 56) + 8 });
    // scrolled past the head: row 10 is the first in view
    expect(windowRange(56 + 560, 249, 1000, 56, 8, 56)).toEqual({ first: 2, last: Math.ceil((560 + 249) / 56) + 8 });
    // the head is half scrolled away: still row 0
    expect(windowRange(28, 249, 1000, 56, 8, 56).first).toBe(0);
    // never past the end, never below 0
    expect(windowRange(1e6, 249, 30, 56, 8, 56).last).toBe(30);
    expect(windowRange(0, 0, 3, 56, 0, 900)).toEqual({ first: 0, last: 0 });
  });
});

describe('VirtualList head: markup', () => {
  const rows = ['a', 'b', 'c'];
  const render = (t: string) => createElement('span', null, t);
  it('without a head: role="list" on the scroller as before, no head box', () => {
    const html = renderToStaticMarkup(createElement(VirtualList<string>, { items: rows, rowHeight: 56, render, className: 'x' }));
    expect(html.startsWith('<div class="overflow-y-auto x" role="list">')).toBe(true);
    expect(html).not.toContain('vl-head');
  });
  it('with a head: the head is inside the scroller, before the rows, and the rows box carries role="list"', () => {
    const head = createElement('div', { className: 'bar' }, 'All artists');
    const html = renderToStaticMarkup(createElement(VirtualList<string>, { items: rows, rowHeight: 56, render, className: 'x', head }));
    expect(html.startsWith('<div class="overflow-y-auto x"><div class="vl-head"><div class="bar">All artists</div></div><div role="list"')).toBe(true);
    expect(html.match(/role="listitem"/g)).toHaveLength(3);
  });
});

describe('the artist bar scrolls away: switch + screen', () => {
  const doc = (cls: string[], matches: (q: string) => boolean) =>
    ({ documentElement: { classList: { contains: (c: string) => cls.includes(c) } }, defaultView: { matchMedia: (q: string) => ({ matches: matches(q) }) } }) as unknown as Document;
  it('only with the switch on (abar-away on <html>) and a short phone screen', () => {
    expect(barScrollsAway(doc(['abar-away'], (q) => q === BAR_AWAY_QUERY))).toBe(true);
    expect(barScrollsAway(doc([], () => true))).toBe(false);
    expect(barScrollsAway(doc(['abar-away'], () => false))).toBe(false);
    expect(barScrollsAway(undefined)).toBe(false);
  });
  it('the screen test: under 700 px tall and phone width', () => {
    expect(BAR_AWAY_QUERY).toBe('(max-height: 699.98px) and (max-width: 767.98px)');
  });
});
