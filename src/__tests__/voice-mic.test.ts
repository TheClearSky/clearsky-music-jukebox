import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { borrow, constraintsFor, MicShut, type Mic } from '@/mic/mic';

vi.mock('@/mic/meter', () => ({ createMeter: () => ({ level: () => -20, end: () => {} }) }));

/** The one owner of the microphone, with made-up devices: what was opened is closed again, whatever happens. */
class Track extends EventTarget {
  readyState = 'live';
  label = 'Made up';
  stop = () => void (this.readyState = 'ended');
}
let made: Track[], next: () => Promise<void>, session: { type: string };
const live = () => made.filter((t) => t.readyState === 'live').length;
beforeEach(() => {
  made = [];
  next = async () => {};
  session = { type: 'playback' };
  vi.stubGlobal('navigator', {
    userAgent: 'x',
    audioSession: session,
    mediaDevices: {
      getUserMedia: async () => {
        await next();
        const t = new Track();
        made.push(t);
        return { getTracks: () => [t], getAudioTracks: () => [t] };
      },
    },
  });
});
const open: Mic[] = [];
const take = async (...a: Parameters<typeof borrow>) => {
  const m = await borrow(...a);
  open.push(m);
  return m;
};
afterEach(() => {
  open.splice(0).forEach((m) => m.close());
  vi.unstubAllGlobals();
});

it('closing closes it, and the phone is told before and after', async () => {
  const m = await take('talk', { headphones: false });
  expect([live(), session.type]).toEqual([1, 'play-and-record']);
  m.close();
  m.close();
  expect([live(), session.type]).toEqual([0, 'playback']);
});
it('given too late: closed at once, and nobody gets it', async () => {
  const a = new AbortController();
  let give = () => {};
  next = () => new Promise((r) => (give = r));
  const p = borrow('talk', { headphones: false }, {}, a.signal);
  a.abort();
  expect(session.type).toBe('playback');
  give();
  await expect(p).rejects.toMatchObject({ why: 'late' });
  expect([made.length, live()]).toEqual([1, 0]);
});
it('a second user takes it from the first, which hears when it is free', async () => {
  const said: string[] = [];
  await take('talk', { headphones: false }, { taken: (by) => said.push(`taken by ${by}, open ${live()}`), back: () => said.push(`back, open ${live()}`) });
  const sing = await take('sing', { headphones: true });
  expect(live()).toBe(1);
  sing.close();
  expect(said).toEqual(['taken by sing, open 0', 'back, open 0']);
});
it('says in one word what went wrong, and leaves nothing behind', async () => {
  for (const [name, why] of [['NotAllowedError', 'refused'], ['NotFoundError', 'none'], ['NotReadableError', 'busy'], ['TypeError', 'failed']]) {
    next = () => Promise.reject(Object.assign(new Error('x'), { name }));
    await expect(borrow('talk', { headphones: false })).rejects.toMatchObject({ why });
    expect(session.type).toBe('playback');
  }
  vi.stubGlobal('navigator', {});
  await expect(borrow('talk', { headphones: false })).rejects.toBeInstanceOf(MicShut);
});
it('unplugged: it is over, and said once', async () => {
  const gone = vi.fn();
  await take('talk', { headphones: false }, { gone });
  made[0].stop();
  made[0].dispatchEvent(new Event('ended'));
  made[0].dispatchEvent(new Event('ended'));
  expect(gone).toHaveBeenCalledTimes(1);
  expect(session.type).toBe('playback');
});
it('talking is cleaned, singing is not; headphones on a phone: nothing is, or all sound turns into call sound', () => {
  expect(constraintsFor('talk', { headphones: false }, true)).toMatchObject({ echoCancellation: { ideal: 'all' }, noiseSuppression: true });
  expect(constraintsFor('talk', { headphones: true }, true)).toEqual({ echoCancellation: false, noiseSuppression: false, autoGainControl: false });
  expect(constraintsFor('talk', { headphones: true }, false)).toMatchObject({ echoCancellation: false, noiseSuppression: true });
  expect(constraintsFor('sing', { headphones: false }, false)).toMatchObject({ echoCancellation: false, noiseSuppression: false });
});
