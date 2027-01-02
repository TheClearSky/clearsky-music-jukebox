/**
 * 2027-01-03 "how does youtube keep working with the screen off": Android lets a page keep its internet and its sound with
 * the screen off only while it plays. In a session every song ended in about a second of nothing: 12 s after the first such
 * gap the phone had no internet, and at the next one it stopped the sound itself.
 *
 * So on an Android phone in a session an inaudible sound (-66 dB, no frequency at all) plays in the gaps: from the moment a
 * song stops to the next one, never next to a song (a first version did, and the phone's clock ran too fast). It ends
 * ALIVE_QUIET_MS after the music did, and with the session.
 */
export const ALIVE_QUIET_MS = 5 * 60_000;
const SECONDS = 20, RATE = 8000, LEVEL = 16; // (of 32768; longer than 5 s, or Chrome takes it for a mere notification sound)

export function quietWav(): Uint8Array<ArrayBuffer> {
  const n = SECONDS * RATE;
  const b = new Uint8Array(44 + n * 2), v = new DataView(b.buffer);
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'), v.setUint32(4, 36 + n * 2, true), text(8, 'WAVEfmt '), v.setUint32(16, 16, true), v.setUint16(20, 1, true), v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true), v.setUint32(28, RATE * 2, true), v.setUint16(32, 2, true), v.setUint16(34, 16, true), text(36, 'data'), v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, LEVEL, true);
  return b;
}

type Sound = { play: () => Promise<void>; pause: () => void; readonly paused: boolean };
const isAndroid = () => typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
function makeSound(): Sound & { end?: () => void } {
  const url = URL.createObjectURL(new Blob([quietWav()], { type: 'audio/wav' }));
  const el = new Audio(url);
  el.loop = true;
  return { play: () => el.play(), pause: () => el.pause(), get paused() { return el.paused; }, end: () => (el.pause(), el.removeAttribute('src'), URL.revokeObjectURL(url)) };
}

export function createPhoneAlive(d: { playing: () => boolean; log: (event: string, data?: Record<string, unknown>) => void; android?: () => boolean; now?: () => number; make?: () => Sound & { end?: () => void } }) {
  const now = d.now ?? Date.now;
  const here = (d.android ?? isAndroid)();
  let s: ReturnType<NonNullable<typeof d.make>> | null = null;
  let last = -Infinity, triedAt = -Infinity, on = false;
  return {
    /** Once a second, and when the music starts or stops. */
    check() {
      if (!here) return;
      if (d.playing()) last = now();
      const want = !d.playing() && now() - last < ALIVE_QUIET_MS;
      if (!want) {
        if (on) (s?.pause(), (on = false), d.log('phone: quiet sound off'));
        return;
      }
      if (s && !s.paused) return;
      if (on && now() - triedAt < 5000) return;
      triedAt = now();
      if (on) d.log('phone: quiet sound was stopped, started again');
      try {
        s ??= (d.make ?? makeSound)();
        s.play().then(() => (d.playing() ? s?.pause() : on || ((on = true), d.log('phone: quiet sound on'))), (e) => d.log('phone: quiet sound refused', { error: e instanceof Error ? e.name : String(e) }));
      } catch (e) {
        d.log('phone: quiet sound failed', { error: e instanceof Error ? e.name : String(e) });
      }
    },
    end() {
      s?.pause();
      s?.end?.();
      s = null;
      on = false;
      last = -Infinity;
    },
  };
}
