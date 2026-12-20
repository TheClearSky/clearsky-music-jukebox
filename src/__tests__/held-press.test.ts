import { describe, expect, it } from 'vitest';
import { createHeldPress, HOLD_MS } from '@/together/heldPress';

describe('a press while the host is away', () => {
  const rig = () => {
    const o = { t: 0, away: true, sent: [] as string[], said: [] as boolean[] };
    const h = createHeldPress(() => o.t);
    h.wire({ away: () => o.away, say: (p) => o.said.push(p) });
    const press = (play: boolean, name: string) => h.hold(play, () => o.sent.push(name)) || o.sent.push(name);
    return { o, h, press };
  };
  it('is sent once when the host is back; the last one wins', () => {
    const { o, h, press } = rig();
    press(false, 'pause');
    press(true, 'play');
    expect(o.sent).toEqual([]);
    expect(o.said).toEqual([false, true]);
    o.away = false;
    h.back();
    h.back();
    expect(o.sent).toEqual(['play']);
  });
  it('goes straight out while the host is there', () => {
    const { o, press } = rig();
    o.away = false;
    press(true, 'play');
    expect(o.sent).toEqual(['play']);
    expect(o.said).toEqual([]);
  });
  it('is forgotten after a minute, and when the session ends', () => {
    const { o, h, press } = rig();
    press(true, 'play');
    o.t = HOLD_MS + 1;
    h.back();
    press(true, 'play');
    h.wire(null);
    h.back();
    expect(o.sent).toEqual([]);
  });
});
