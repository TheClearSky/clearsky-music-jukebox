import { isPhone } from './devices';
import { createMeter } from './meter';

/**
 * The one owner of the microphone (M16 3.4): the only place in the app that opens it (src/__tests__/mic-guard.test.ts).
 * Voice chat, singing and recording borrow it, one at a time; whoever comes takes it from the one before, which gets
 * `back` afterwards. Call `borrow` only inside a press. What is not given to anybody is closed, also a microphone that
 * the browser hands over after the person has changed their mind.
 */
export type MicUse = 'talk' | 'sing' | 'take' | 'check';
/** `late`: nobody waits for it any more (it is closed again already). */
export type MicWhy = 'refused' | 'none' | 'busy' | 'unsupported' | 'failed' | 'late';
export class MicShut extends Error {
  constructor(readonly why: MicWhy, cause?: unknown) {
    super(`microphone: ${why}`, { cause });
  }
}
export type Want = { /** The music is heard in headphones: nothing has to be taken out of the voice. */ headphones: boolean; /** '' = the system's. */ device?: string };
export type Hooks = {
  /** Somebody else has it now: this one is closed. */
  taken?(by: MicUse): void;
  /** It is free again: borrow it anew, if it is still wanted. */
  back?(): void;
  /** Unplugged, or the browser took it away for good. */
  gone?(): void;
  /** The phone holds it for a while (a call), or gave it back. */
  held?(yes: boolean): void;
};
export type Mic = { readonly track: MediaStreamTrack; /** Read on this device only: never logged, never sent. */ readonly label: string; /** dB below full, about the last 20 ms. */ level(): number; close(): void };

/** Singing and recording want the voice as it is; talking wants it clean. On a phone any cleaning may turn the whole sound
 *  into call sound, so with headphones it is all off there. */
export function constraintsFor(use: MicUse, want: Want, phone: boolean): MediaTrackConstraints {
  const plain = use === 'sing' || use === 'take', clean = !plain && !(want.headphones && phone);
  return {
    // (`all` takes our music out too; a browser that does not know the word reads it as true)
    echoCancellation: (plain || want.headphones ? false : { ideal: 'all' }) as ConstrainBoolean,
    noiseSuppression: clean,
    autoGainControl: clean,
    ...(want.device ? { deviceId: { ideal: want.device } } : {}),
  };
}
export const whyOf = (e: unknown): MicWhy => {
  const n = (e as { name?: string } | null)?.name;
  return n === 'NotAllowedError' || n === 'SecurityError' ? 'refused' : n === 'NotFoundError' || n === 'OverconstrainedError' ? 'none' : n === 'NotReadableError' || n === 'AbortError' ? 'busy' : 'failed';
};

type Loan = { hooks: Hooks; over: boolean; shut: (() => void) | null };
/** The last one has it. */
let loans: Loan[] = [];
/** iPhone: the page says that it records; the value from before comes back. */
let before: string | null = null;
type Session = { type: string };
function tellSystem() {
  const s = (navigator as Navigator & { audioSession?: Session }).audioSession;
  if (!s) return;
  try {
    if (loans.length && before === null) (before = s.type), (s.type = 'play-and-record');
    else if (!loans.length && before !== null) (s.type = before), (before = null);
  } catch {
    // (it does not take the word)
  }
}
const close = (l: Loan) => (l.shut?.(), (l.shut = null));

export async function borrow(use: MicUse, want: Want, hooks: Hooks = {}, signal?: AbortSignal): Promise<Mic> {
  if (!navigator.mediaDevices?.getUserMedia) throw new MicShut('unsupported');
  if (signal?.aborted) throw new MicShut('late');
  const loan: Loan = { hooks, over: false, shut: null }, was = loans.at(-1);
  loans.push(loan);
  // (closed before the next one opens: on an iPhone the second would silence the first)
  if (was) (close(was), was.hooks.taken?.(use));
  const give = () => {
    if (loan.over) return;
    loan.over = true;
    const top = loans.at(-1) === loan;
    loans = loans.filter((x) => x !== loan);
    close(loan);
    tellSystem();
    if (top) loans.at(-1)?.hooks.back?.();
  };
  signal?.addEventListener('abort', give);
  tellSystem();
  let stream: MediaStream | null = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: constraintsFor(use, want, isPhone()) });
    const s = stream, track = s.getAudioTracks()[0];
    if (loan.over || loans.at(-1) !== loan) throw new MicShut('late');
    const meter = createMeter(s);
    loan.shut = () => (s.getTracks().forEach((t) => t.stop()), meter.end());
    track.addEventListener('ended', () => loan.over || (give(), hooks.gone?.()));
    track.addEventListener('mute', () => loan.over || hooks.held?.(true));
    track.addEventListener('unmute', () => loan.over || hooks.held?.(false));
    return { track, label: track.label, level: meter.level, close: give };
  } catch (e) {
    stream?.getTracks().forEach((t) => t.stop());
    const late = e instanceof MicShut || loan.over;
    give();
    throw e instanceof MicShut ? e : new MicShut(late ? 'late' : whyOf(e), e);
  }
}
