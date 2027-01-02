/**
 * One song's way into the sound chain, live (player.ts) and into a file: three ways side by side (whole, without the
 * bass, only the top) and its level. A crossing moves them (cross.ts); else only the first is open.
 *
 *   song -> plain ----------------------> join -> dry / mid / thin -> trim -> vol -> out
 *        \-> [insert, when one is set] -/     \-> power meter
 */
/** `dry`, `mid`, `thin`: the song as it is, without its bass, only its top (they add up; else only `dry` is open). `power`: how
 *  loud the song is now, before all of these. */
export type Deck = { vol: GainNode; trim: GainNode; dry: GainNode; mid: GainNode; thin: GainNode; power(): number };
/** Makes a filter that stands between one song and everything else (`el`: whose song, null in a file). null: none for this one. */
export type Insert = (ctx: BaseAudioContext, el: HTMLAudioElement | null) => { input: AudioNode; output: AudioNode; dispose?(): void } | null;
/** `insert`: fades over about 30 ms from what was there (`now`: at once, for a song that is not heard yet). */
export type OpenDeck = Deck & { insert(make: Insert | null, now?: boolean): void };

/** `failed`: told when a filter could not be made or joined, and the song stays plain (live: a feature's mistake must not
 *  silence the player). Without it the error is the caller's (a file must not come out wrong in silence). */
export function createDeck(c: BaseAudioContext, src: AudioNode, out: AudioNode, el: HTMLAudioElement | null = null, failed?: (e: unknown) => void): OpenDeck {
  const meter = c.createAnalyser(), buf = new Float32Array(2048);
  const gain = (v: number) => {
    const g = c.createGain();
    g.gain.value = v;
    return g;
  };
  const cut = (hz: number) => {
    const f = c.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = hz;
    f.Q.value = -3.01; // (dB: no bump at the edge)
    return f;
  };
  meter.fftSize = 2048;
  const plain = gain(1), join = gain(1), vol = gain(1), trim = gain(1), dry = gain(1), mid = gain(0), thin = gain(0);
  src.connect(plain).connect(join);
  join.connect(dry).connect(trim);
  join.connect(cut(300)).connect(mid).connect(trim);
  join.connect(cut(900)).connect(cut(900)).connect(thin).connect(trim);
  trim.connect(vol).connect(out);
  join.connect(meter);

  type Inside = { node: NonNullable<ReturnType<Insert>>; fade: GainNode };
  let inside: Inside | null = null;
  function joined(make: Insert | null): Inside | null {
    let node: ReturnType<Insert> = null;
    const fade = gain(0);
    try {
      node = make?.(c, el) ?? null;
      if (!node) return null;
      node.output.connect(fade).connect(join);
      src.connect(node.input); // (last: when anything before it throws, the song does not run into a dead end)
      return { node, fade };
    } catch (e) {
      if (!failed) throw e;
      fade.disconnect();
      failed(e);
      return null;
    }
  }
  return {
    vol, trim, dry, mid, thin,
    power() {
      meter.getFloatTimeDomainData(buf);
      return buf.reduce((s, x) => s + x * x, 0) / buf.length;
    },
    insert(make, now = false) {
      const old = inside;
      inside = joined(make);
      if (!old && !inside) return;
      const to = (p: AudioParam, v: number) => {
        p.cancelScheduledValues(0);
        if (now) p.value = v;
        else p.setTargetAtTime(v, c.currentTime, 0.01);
      };
      if (inside) to(inside.fade.gain, 1);
      to(plain.gain, inside ? 0 : 1);
      if (!old) return;
      to(old.fade.gain, 0);
      const drop = () => {
        src.disconnect(old.node.input);
        old.node.output.disconnect(old.fade);
        old.fade.disconnect();
        old.node.dispose?.();
      };
      if (now) drop();
      else setTimeout(drop, 200);
    },
  };
}
