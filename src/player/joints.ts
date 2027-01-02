/**
 * What other features may ask of the player without editing it (karaoke, voice chat, Auto DJ, lyrics, sleep). Everything
 * here is neutral until somebody asks. Pure: player.ts puts it into the sound chain and the queue.
 */

/** A number several owners add to (an extra delay, an extra pitch); 0 takes an owner's part back. */
export function createSum() {
  const parts = new Map<string, number>();
  let sum = 0; // (read in every frame: added up when it changes)
  return {
    set(owner: string, v: number) {
      if (v && Number.isFinite(v)) parts.set(owner, v);
      else parts.delete(owner);
      sum = [...parts.values()].reduce((s, x) => s + x, 0);
    },
    total: () => sum,
  };
}

/**
 * A level that moves on the audio clock, in one go (it goes on while the page's timers sleep), and can be sent elsewhere
 * at any moment from where it is. Asked for before there is sound: the move starts with the sound.
 * (where it is = reckoned here: not every browser tells the value of a moving AudioParam.)
 */
export function createFader() {
  let way: { c: BaseAudioContext; p: AudioParam } | null = null;
  let from = 1, to = 1, t0 = 0, t1 = 0, sec = 0;
  const at = (t: number) => (t >= t1 ? to : from + (to - from) * Math.max(0, (t - t0) / (t1 - t0)));
  const go = (start: number) => {
    if (!way) return;
    const now = way.c.currentTime;
    [from, t0, t1] = [start, now, now + Math.max(0.01, sec)]; // (never a jump: that clicks)
    way.p.cancelScheduledValues(0);
    way.p.setValueAtTime(from, now);
    way.p.linearRampToValueAtTime(to, t1);
  };
  return {
    level: () => (way ? at(way.c.currentTime) : 1),
    set(level: number, seconds: number) {
      if (!Number.isFinite(level)) return;
      const start = way ? at(way.c.currentTime) : 1;
      to = Math.max(0, Math.min(1, level));
      sec = Number.isFinite(seconds) ? seconds : 0;
      go(start);
    },
    wire(c: BaseAudioContext, p: AudioParam) {
      way = { c, p };
      if (to !== 1) go(1);
    },
  };
}

/** Whether songs cross: an open karaoke page (holds) comes before an Auto DJ set (forces), that before the listener's switch. */
export const crosses = (held: boolean, forced: boolean, wanted: boolean) => !held && (forced || wanted);

/** Sleep: the music stops by itself after this song, or when nothing waits any more (also with Repeat all). */
export type StopAfter = 'song' | 'queue';
