import { describe, expect, it } from 'vitest';
import { TOUCH_SLOP, touchIntent } from '@/proto/sound/shared';

/* M14 item 4: the reproduced cause (a scroll swipe on the Sound card's speed comet set 1.40x). */
describe('M14 Sound card on a phone: a scroll is not a speed change', () => {
  it('touchIntent: up/down first = scroll, sideways first = drag, a small wobble waits', () => {
    expect(touchIntent(3, -4)).toBe('wait');
    expect(touchIntent(4.8, -160)).toBe('scroll'); // the reproduction's swipe (1.40x before the fix)
    expect(touchIntent(-2, 30)).toBe('scroll');
    expect(touchIntent(TOUCH_SLOP + 1, 2)).toBe('drag');
    expect(touchIntent(-20, 12)).toBe('drag');
  });
});
