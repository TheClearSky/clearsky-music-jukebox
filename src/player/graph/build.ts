import { loadPitch } from '../pitch';
import { panGain, pitchRatio } from '../sound';
import { usedNodes, valueOf, type EffectId, type FxGraph, type FxNode } from './effects';

/**
 * The graph as Web Audio nodes: built-in ones only (and the pitch worklet), live or offline, the same on every device
 * (rooms are seeded, never random). `set` moves the knobs of a graph with the same wiring, gliding; another wiring is a new build.
 */
export type Built = { input: AudioNode; output: AudioNode; /** False: the wiring is another one, build again. */ set(g: FxGraph, now: boolean): boolean; /** The pitch worklet is in (or cannot be). */ ready: Promise<void>; dispose(): void };
type Unit = { in: AudioNode; out: AudioNode; set(v: (key: string) => number, glide: Glide): void; ready?: Promise<void> };
type Glide = (p: AudioParam, x: number) => void;

/** Seeded noise that dies away (60 dB in `seconds`), its highs first. */
export function roomNoise(seconds: number, dampHz: number, rate: number): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const len = Math.max(1, Math.round(seconds * rate));
  let s = 24680;
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296) * 2 - 1;
  const make = () => {
    const d = new Float32Array(len);
    let low = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const a = 1 - Math.exp((-2 * Math.PI * Math.min(rate / 2, dampHz * (1 - 0.7 * t))) / rate);
      low += a * (rnd() - low);
      d[i] = low * Math.exp(-6.9 * t) * Math.min(1, i / (0.004 * rate));
    }
    return d;
  };
  return [make(), make()];
}
/**
 * The metallic room: three all-passes in a row, then four combs side by side (the old Stanford recipe), worked out as one
 * response. (As loops of audio nodes it came out different each time: a browser may run a loop's nodes in any order, and
 * each order moves a path by one block.)
 */
export function metalRoom(room: number, rate: number): Float32Array<ArrayBuffer> {
  const back = 0.6 + 0.38 * room, len = Math.ceil(rate * Math.min(6, (0.0437 * -6.9) / Math.log(back) + 0.05));
  let x = new Float32Array(len);
  x[0] = 1;
  for (const t of [0.0072, 0.0052, 0.0041]) {
    const n = Math.round(t * rate), a = new Float32Array(len), y = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const old = i >= n ? a[i - n] : 0;
      a[i] = x[i] + 0.7 * old;
      y[i] = old - 0.7 * a[i];
    }
    x = y;
  }
  const out = new Float32Array(len), fade = Math.round(rate * 0.2);
  for (const t of [0.0299, 0.0371, 0.0411, 0.0437]) {
    const n = Math.round(t * rate), d = new Float32Array(len);
    for (let i = n; i < len; i++) out[i] += 0.3 * (d[i] = x[i - n] + back * d[i - n]);
  }
  for (let i = Math.max(0, len - fade); i < len; i++) out[i] *= (len - i) / fade;
  return out;
}
/** The samples of a 90 degree turn (Hilbert), for the frequency shifter. */
function quarterTurn(half: number): Float32Array<ArrayBuffer> {
  const d = new Float32Array(2 * half + 1);
  for (let i = -half; i <= half; i++) if (i % 2) d[i + half] = (2 / (Math.PI * i)) * (0.54 + 0.46 * Math.cos((Math.PI * i) / half));
  return d;
}
const HALF = 511;
/** A curve over -2..2 (a boosted song is louder than 1), given in steps of its own size. */
const curveOf = (f: (x: number) => number, n = 4097) => Float32Array.from({ length: n }, (_, i) => f((i / (n - 1)) * 4 - 2));

export function buildGraph(ctx: BaseAudioContext, g: FxGraph, onReady?: () => void): Built {
  const own: AudioNode[] = [];
  const osc: AudioScheduledSourceNode[] = [];
  const keep = <T extends AudioNode>(n: T): T => (own.push(n), n);
  const gain = (x = 1) => { const n = keep(ctx.createGain()); n.gain.value = x; return n; };
  const biquad = (type: BiquadFilterType, hz: number, q = 0.7) => { const n = keep(ctx.createBiquadFilter()); n.type = type; n.frequency.value = hz; n.Q.value = q; return n; };
  const stereo = () => { const n = gain(); n.channelCount = 2; n.channelCountMode = 'explicit'; return n; };
  const panner = () => { const n = keep(ctx.createStereoPanner()); n.channelCountMode = 'explicit'; return n; }; // (a mono song would lose 3 dB in the middle)
  const started = <T extends OscillatorNode | ConstantSourceNode>(n: T): T => (keep(n), osc.push(n), n.start(), n);
  const sine = () => started(ctx.createOscillator());
  const shaper = (f?: (x: number) => number) => { const n = keep(ctx.createWaveShaper()); if (f) n.curve = Float32Array.from({ length: 1025 }, (_, i) => f(i / 512 - 1)); return n; };
  const nyq = ctx.sampleRate / 2 - 100;
  /** in -> dry -> out, in -> effect -> wet -> out. `late`: seconds the effect is behind (the original waits as long). */
  const mixed = (from: AudioNode, to: AudioNode, late = 0) => {
    const i = gain(), o = gain(), dry = gain(), w = gain();
    if (late) { const d = keep(ctx.createDelay(1)); d.delayTime.value = late; i.connect(d).connect(dry); } else i.connect(dry);
    dry.connect(o);
    i.connect(from);
    to.connect(w).connect(o);
    return { in: i, out: o, wet: (x: number, glide: Glide) => (glide(dry.gain, 1 - x), glide(w.gain, x)) };
  };
  /** A bent curve; the original is mixed in inside it, so both stay exactly together. */
  const bent = (f: (v: (key: string) => number) => (x: number) => number, points: number): Unit => {
    const i = gain(), o = gain(), clean = gain(), half = gain(0.5), s = keep(ctx.createWaveShaper()), w = gain(0);
    i.connect(clean).connect(o);
    i.connect(half).connect(s).connect(w).connect(o);
    let was = '';
    return {
      in: i, out: o,
      set(v, glide) {
        const x = v('wet');
        const key = [x, v('amount'), v('order'), v('bits')].join();
        if (key !== was) { was = key; const g1 = f(v); s.curve = curveOf((y) => (1 - x) * y + x * g1(y), points); }
        glide(clean.gain, x === 0 ? 1 : 0);
        glide(w.gain, x === 0 ? 0 : 1);
      },
    };
  };
  const impulse = (chans: readonly Float32Array<ArrayBuffer>[]) => { const b = ctx.createBuffer(chans.length, chans[0].length, ctx.sampleRate); chans.forEach((c, n) => b.copyToChannel(c, n)); return b; };

  const make: Record<EffectId, () => Unit> = {
    gain: () => { const n = gain(); return { in: n, out: n, set: (v, glide) => glide(n.gain, v('db') <= -40 ? 0 : 10 ** (v('db') / 20)) }; },
    filter: () => {
      const n = biquad('lowpass', 1000);
      return { in: n, out: n, set(v, glide) { n.type = (['lowpass', 'highpass', 'bandpass', 'notch'] as const)[Math.round(v('type'))]; glide(n.frequency, Math.min(nyq, v('hz'))); glide(n.Q, n.type === 'lowpass' || n.type === 'highpass' ? 20 * Math.log10(v('q')) : v('q')); } }; // (these two take Q in dB)
    },
    eq3: () => {
      const l = biquad('lowshelf', 250), m = biquad('peaking', 1000, 0.6), h = biquad('highshelf', 4000);
      l.connect(m).connect(h);
      return { in: l, out: h, set: (v, glide) => (glide(l.gain, v('low')), glide(m.gain, v('mid')), glide(h.gain, v('high'))) };
    },
    compressor: () => { const n = keep(ctx.createDynamicsCompressor()); n.knee.value = 6; return { in: n, out: n, set: (v, glide) => (glide(n.threshold, v('threshold')), glide(n.ratio, v('ratio'))) }; },
    pan: () => { const n = panner(), lvl = gain(); n.connect(lvl); return { in: n, out: lvl, set: (v, glide) => (glide(n.pan, v('pan')), glide(lvl.gain, panGain(v('pan')))) }; },
    distortion: () => bent((v) => { const q = v('amount') * 40, level = (1 + q * 0.25) / (1 + q); return (x) => (((1 + q) * x) / (1 + q * Math.abs(x))) * level; }, 4097),
    chebyshev: () => bent((v) => {
      const n = Math.round(v('order'));
      if (n === 1) return (x) => x;
      const f = (x: number) => Math.cos(n * Math.acos(Math.min(1, Math.max(-1, x)))) * Math.min(1, Math.abs(x) * 4); // (quiet stays quiet)
      let top = 0;
      for (let x = 0.01; x <= 0.25; x += 0.01) top = Math.max(top, Math.abs(f(x)));
      return (x) => (f(x) * 0.25) / Math.max(0.25, top); // (about as loud as it came in)
    }, 8193),
    bitCrusher: () => bent((v) => { const steps = 2 ** (v('bits') - 1); return (x) => Math.round(x * steps) / steps; }, 65537),
    chorus: () => {
      const i = stereo(), split = keep(ctx.createChannelSplitter(2)), merge = keep(ctx.createChannelMerger(2)), lfo = sine();
      i.connect(split);
      const sides = [1, -1].map((sign, c) => { const d = keep(ctx.createDelay(0.1)), a = gain(0); split.connect(d, c).connect(merge, 0, c); lfo.connect(a).connect(d.delayTime); return { d, a, sign }; });
      const m = mixed(i, merge);
      return { ...m, set(v, glide) { glide(lfo.frequency, v('rate')); for (const s of sides) (glide(s.d.delayTime, v('delay') / 1000), glide(s.a.gain, (s.sign * v('depth') * v('delay') * 0.45) / 1000)); m.wet(v('wet'), glide); } };
    },
    phaser: () => {
      const stages = Array.from({ length: 6 }, () => biquad('allpass', 350, 0.6)), sum = gain(0.5), i = gain(), lfo = sine(), a = gain(0), base = started(ctx.createConstantSource());
      stages.reduce<AudioNode>((x, s) => x.connect(s), i).connect(sum);
      i.connect(sum);
      lfo.connect(a);
      for (const s of stages) (a.connect(s.detune), base.connect(s.detune));
      const m = mixed(i, sum);
      return { ...m, set(v, glide) { const c = v('octaves') * 600; glide(lfo.frequency, v('rate')); glide(a.gain, c); glide(base.offset, c); for (const s of stages) glide(s.frequency, v('hz')); m.wet(v('wet'), glide); } };
    },
    tremolo: () => {
      const n = gain(), lfo = sine(), a = gain(0), soft = biquad('lowpass', 120);
      lfo.connect(soft).connect(a).connect(n.gain); // (softened: a hard edge would click)
      return { in: n, out: n, set(v, glide) { const t = (['sine', 'square', 'sawtooth'] as const)[Math.round(v('shape'))]; if (lfo.type !== t) lfo.type = t; glide(lfo.frequency, v('rate')); glide(n.gain, 1 - v('depth') / 2); glide(a.gain, v('depth') / 2); } };
    },
    vibrato: () => { const d = keep(ctx.createDelay(0.1)), lfo = sine(), a = gain(0); d.delayTime.value = 0.006; lfo.connect(a).connect(d.delayTime); const m = mixed(d, d); return { ...m, set: (v, glide) => (glide(lfo.frequency, v('rate')), glide(a.gain, v('depth') * 0.003), m.wet(v('wet'), glide)) }; },
    autoFilter: () => {
      const f = biquad('lowpass', 200, 3), lfo = sine(), a = gain(0), base = started(ctx.createConstantSource());
      lfo.connect(a).connect(f.detune);
      base.connect(f.detune);
      const m = mixed(f, f);
      return { ...m, set(v, glide) { const c = v('octaves') * 600; glide(lfo.frequency, v('rate')); glide(f.frequency, v('hz')); glide(a.gain, c); glide(base.offset, c); m.wet(v('wet'), glide); } };
    },
    autoWah: () => {
      const f = biquad('lowpass', 150, 6), i = gain(), abs = shaper(Math.abs), slow = biquad('lowpass', 8), sense = gain(), top = shaper((x) => Math.max(0, x)), a = gain(0);
      abs.channelCount = 1; abs.channelCountMode = 'explicit';
      i.connect(f);
      i.connect(abs).connect(slow).connect(sense).connect(top).connect(a).connect(f.detune);
      const m = mixed(i, f);
      return { ...m, set: (v, glide) => (glide(f.frequency, v('hz')), glide(sense.gain, 10 ** (v('sense') / 20)), glide(a.gain, v('octaves') * 1200), m.wet(v('wet'), glide)) };
    },
    autoPanner: () => {
      const p = panner(), lvl = gain(0), lfo = sine(), a = gain(0), c = shaper(panGain);
      lfo.connect(a);
      a.connect(p.pan);
      a.connect(c).connect(lvl.gain);
      p.connect(lvl);
      return { in: p, out: lvl, set: (v, glide) => (glide(lfo.frequency, v('rate')), glide(a.gain, v('depth'))) };
    },
    delay: () => {
      const d = keep(ctx.createDelay(2.1)), fb = gain(0);
      d.connect(fb).connect(d);
      const m = mixed(d, d);
      return { ...m, set: (v, glide) => (glide(d.delayTime, v('time')), glide(fb.gain, v('feedback')), m.wet(v('wet'), glide)) };
    },
    pingPong: () => {
      const i = gain(), l = keep(ctx.createDelay(2.1)), r = keep(ctx.createDelay(2.1)), fb = gain(0), over = gain(0), merge = keep(ctx.createChannelMerger(2));
      i.channelCount = 1; i.channelCountMode = 'explicit';
      i.connect(l).connect(over).connect(r).connect(fb).connect(l);
      l.connect(merge, 0, 0);
      r.connect(merge, 0, 1);
      const m = mixed(i, merge);
      return { ...m, set(v, glide) { for (const d of [l, r]) glide(d.delayTime, v('time')); for (const f of [fb, over]) glide(f.gain, v('feedback')); m.wet(v('wet'), glide); } };
    },
    reverb: () => {
      const pre = keep(ctx.createDelay(0.3)), c = keep(ctx.createConvolver());
      pre.connect(c);
      const m = mixed(pre, c);
      let was = '', timer: ReturnType<typeof setTimeout> | undefined;
      const fill = (decay: number, damp: number) => void (c.buffer = impulse(roomNoise(decay, damp, ctx.sampleRate)));
      return {
        ...m,
        set(v, glide) {
          const key = `${v('decay')} ${v('damp')}`;
          if (key !== was) {
            clearTimeout(timer);
            const go = () => fill(v('decay'), v('damp'));
            if (was && live) timer = setTimeout(go, 150); // (building a room costs a few ms: when the knob rests)
            else go();
            was = key;
          }
          glide(pre.delayTime, v('pre'));
          m.wet(v('wet'), glide);
        },
      };
    },
    jcReverb: () => {
      const c = keep(ctx.createConvolver()), m = mixed(c, c);
      c.normalize = false;
      let was = NaN, timer: ReturnType<typeof setTimeout> | undefined;
      return {
        ...m,
        set(v, glide) {
          const room = v('room'), go = () => void (c.buffer = impulse([metalRoom(room, ctx.sampleRate)]));
          if (room !== was) {
            clearTimeout(timer);
            if (!Number.isNaN(was) && live) timer = setTimeout(go, 150); // (as above)
            else go();
            was = room;
          }
          m.wet(v('wet'), glide);
        },
      };
    },
    freqShift: () => {
      const i = gain(), turn = keep(ctx.createConvolver()), wait = keep(ctx.createDelay(0.1)), re = gain(0), im = gain(0), o = gain();
      const cos = started(ctx.createOscillator()), sin = sine(), minus = gain(-1);
      cos.setPeriodicWave(ctx.createPeriodicWave(new Float32Array([0, 1]), new Float32Array([0, 0]), { disableNormalization: true }));
      turn.normalize = false;
      turn.buffer = impulse([quarterTurn(HALF)]);
      wait.delayTime.value = HALF / ctx.sampleRate;
      cos.connect(re.gain);
      sin.connect(minus).connect(im.gain);
      i.connect(wait).connect(re).connect(o);
      i.connect(turn).connect(im).connect(o);
      const m = mixed(i, o, HALF / ctx.sampleRate);
      return { ...m, set: (v, glide) => (glide(cos.frequency, v('shift')), glide(sin.frequency, v('shift')), m.wet(v('shift') === 0 ? 0 : v('wet'), glide)) };
    },
    pitchShift: () => {
      const i = gain(), o = gain(), m = mixed(i, o);
      let node: AudioWorkletNode | null = null, last: [(key: string) => number, Glide] | null = null;
      const set = (v: (key: string) => number, glide: Glide) => {
        last = [v, glide];
        const st = Math.round(v('semitones'));
        m.wet(node && st ? v('wet') : 0, glide);
        const ratio = node?.parameters.get('ratio');
        if (!ratio) return;
        ratio.cancelScheduledValues(0);
        // Back to 0: keep shifting until the way past it is faded in (at 1 the worklet gives silence).
        if (st || glide === instant) ratio.setValueAtTime(pitchRatio(st), ctx.currentTime);
        else ratio.setValueAtTime(1, ctx.currentTime + 0.15);
      };
      const ready = loadPitch(ctx).then(() => {
        if (gone) return;
        node = keep(new AudioWorkletNode(ctx, 'clearsky-pitch', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] }));
        i.connect(node).connect(o);
        if (last) set(...last);
      }, () => {});
      return { in: m.in, out: m.out, set, ready };
    },
    widener: () => {
      const i = stereo(), split = keep(ctx.createChannelSplitter(2)), merge = keep(ctx.createChannelMerger(2)), same = [gain(), gain()], other = [gain(0), gain(0)];
      i.connect(split);
      for (const c of [0, 1]) (split.connect(same[c], c).connect(merge, 0, c), split.connect(other[c], c).connect(merge, 0, 1 - c));
      return { in: i, out: merge, set(v, glide) { for (const s of same) glide(s.gain, (1 + v('width')) / 2); for (const s of other) glide(s.gain, (1 - v('width')) / 2); } };
    },
  };

  const live = typeof OfflineAudioContext === 'undefined' || !(ctx instanceof OfflineAudioContext);
  let gone = false;
  const input = gain(), output = gain();
  const used = usedNodes(g);
  const units = new Map(used.map((n) => [n.id, make[n.t]()]));
  const from = (x: string) => (x === 'in' ? input : units.get(x)?.out), to = (x: string) => (x === 'out' ? output : units.get(x)?.in);
  for (const [a, b] of g.wires) { const s = from(a), t = to(b); if (s && t) s.connect(t); }
  if (!used.length && !g.wires.some(([a, b]) => a === 'in' && b === 'out')) input.connect(output);
  const wiring = wiringOf(g);
  const instant: Glide = (p, x) => { p.cancelScheduledValues(0); p.value = x; };
  const smooth: Glide = (p, x) => void p.setTargetAtTime(x, ctx.currentTime, 0.02);
  const apply = (nodes: readonly FxNode[], glide: Glide) => { for (const n of nodes) units.get(n.id)?.set((key) => valueOf(n, key), glide); };
  apply(used, instant);
  const waits = [...units.values()].flatMap((u) => u.ready ?? []);
  const ready = Promise.all(waits).then(() => onReady?.());
  return {
    input, output, ready,
    set(next, now) {
      if (wiringOf(next) !== wiring) return false;
      apply(next.nodes, now ? instant : smooth);
      return true;
    },
    dispose() {
      gone = true;
      for (const o of osc) o.stop();
      for (const n of own) {
        if (typeof AudioWorkletNode !== 'undefined' && n instanceof AudioWorkletNode) n.port.postMessage('stop');
        n.disconnect();
      }
    },
  };
}
/** What needs a new build when it changes (knobs and places on the page do not). */
const wiringOf = (g: FxGraph) => JSON.stringify([usedNodes(g).map((n) => [n.id, n.t]), g.wires]);
