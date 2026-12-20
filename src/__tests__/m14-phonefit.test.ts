import { describe, expect, it, vi } from 'vitest';

// The CSS import is a browser asset; the switches are what is tested here.
vi.mock('@/app/phoneFit.css', () => ({}));

import { applyPhoneFit, phoneFit } from '@/app/phoneFit';

/** A root element's class list, enough for applyPhoneFit. */
const fakeRoot = () => {
  const set = new Set<string>();
  const classList = { toggle: (c: string, on: boolean) => (on ? set.add(c) : set.delete(c), on) };
  return { root: { classList } as unknown as HTMLElement, set };
};

describe('M14 leftovers: phone fit switches', () => {
  it('on by default: touch targets, the seek band, short-screen room, the filter area (M14 filter leftovers), the small fixes (item 10) and the polish (item 13)', () => {
    expect(phoneFit).toEqual({ tapTargets: true, seekBand: true, shortRoom: true, filterTargets: true, filterRows: true, sentenceRoom: true, pillsOneLine: true, artistBarScrolls: true, presetsOneRow: true, cardScrolls: true, chipIconFull: true, seekRoom: true, toastClear: true });
    const { root, set } = fakeRoot();
    applyPhoneFit(root);
    expect([...set].sort()).toEqual(['abar-away', 'card-scroll', 'fs-icon-full', 'fs-one-row', 'fx-pill-line', 'fx-rows', 'fx-sent-room', 'fx-tap', 'room-tight', 'seek-band', 'seek-room', 'tap-grow', 'toast-clear']);
  });

  it('each switch alone takes its class away (the old sizes come back)', () => {
    const { root, set } = fakeRoot();
    applyPhoneFit(root);
    Object.assign(phoneFit, { filterTargets: false, filterRows: false, sentenceRoom: false, pillsOneLine: false, artistBarScrolls: false, presetsOneRow: false, cardScrolls: false, chipIconFull: false, seekRoom: false, toastClear: false });
    phoneFit.seekBand = false;
    applyPhoneFit(root);
    expect([...set].sort()).toEqual(['room-tight', 'tap-grow']);
    phoneFit.tapTargets = false;
    phoneFit.shortRoom = false;
    applyPhoneFit(root);
    expect(set.size).toBe(0);
    for (const k of ['filterTargets', 'filterRows', 'sentenceRoom', 'pillsOneLine', 'artistBarScrolls', 'presetsOneRow', 'cardScrolls', 'chipIconFull', 'seekRoom', 'toastClear'] as const) {
      phoneFit[k] = true;
      applyPhoneFit(root);
      expect(set.size).toBe(1);
      phoneFit[k] = false;
      applyPhoneFit(root);
    }
    Object.assign(phoneFit, { tapTargets: true, seekBand: true, shortRoom: true, filterTargets: true, filterRows: true, sentenceRoom: true, pillsOneLine: true, artistBarScrolls: true, presetsOneRow: true, cardScrolls: true, chipIconFull: true, seekRoom: true, toastClear: true });
  });
});
