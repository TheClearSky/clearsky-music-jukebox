import { loadPitch } from './pitch';
import { buildGraph, type Built } from './graph/build';
import { graphActs } from './graph/effects';
import { EQ_FREQS, FLAT, HIGHCUT, LOWCUT, autoPanDepth, AUTO_PAN_SECONDS, headroomDb, panGain, pitchRatio, reverbSeconds, type Sound } from './sound';

/**
 * The sound chain between the song and the volume knob (Web Audio, all built-in nodes, no library):
 *
 *   in (headroom) -> pitch (worklet; bypassed at 0) -> low cut (high-pass) -> high cut (low-pass) -> 10-band EQ -> drive -> stereo width (mid/side)
 *      -> dry ------------------------------------------------\
 *      -> reverb send -> convolver (generated room) -----------+-> pan -> limiter -> out
 *      -> echo send -> delay <-> feedback (darkened) ----------/
 * Advanced Effects (M15): a song's own graph stands between that and pan (graph/build.ts); without one there is nothing there.
 *
 * Flat settings make it transparent (the limiter sits at -1 dBFS and only acts on overs). Parameter moves glide over
 * ~20 ms so sliders never click. Works on an OfflineAudioContext too (the measured probe below).
 */
export type Fx = {
  input: AudioNode;
  output: AudioNode;
  /** `instant`: set values now (offline renders, the curve); otherwise glide ~20 ms. */
  apply(s: Sound, instant?: boolean): void;
  /** Filter + EQ magnitude response in dB at the given frequencies (for the curve in the panel). */
  response(freqs: Float32Array<ArrayBuffer>): Float32Array;
  /** Resolves once the pitch worklet is loaded (true) or known to be unavailable (false). */
  ready: Promise<boolean>;
  /** After `apply`: the graph's own worklets are loaded too (an offline render waits for it). */
  graphReady(): Promise<void>;
};

const db = (x: number) => 10 ** (x / 20);

/** The reverb room's noise seed. FIXED on purpose (M13 Q1/Q3: a song plays with its owner's sound on every device, so
 *  the same settings must give the same room everywhere; a random IR would make each device's reverb different). */
export const ROOM_SEED = 12345;

/**
 * The reverb impulse response for a room size at a sample rate: seeded noise (an LCG, never a random source) with a 60 dB
 * exponential decay and a soft 8 ms onset, a smooth, stereo-decorrelated room. Pure and deterministic: the same
 * (room, sampleRate, seed) always gives the same samples (the left channel draws first, then the right).
 */
export function roomImpulse(room: number, sampleRate: number, seed = ROOM_SEED): [Float32Array, Float32Array] {
  const len = Math.round(reverbSeconds(room) * sampleRate);
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296) * 2 - 1;
  const out: [Float32Array, Float32Array] = [new Float32Array(len), new Float32Array(len)];
  for (let c = 0; c < 2; c++) {
    const d = out[c];
    for (let i = 0; i < len; i++) {
      const t = i / len;
      d[i] = rnd() * Math.exp(-6.9 * t) * Math.min(1, i / (0.008 * sampleRate));
    }
  }
  return out;
}

/**
 * The chain never touches the song element: its speed (playbackRate, defaultPlaybackRate, preservesPitch) has ONE
 * owner, rate.ts (M14: two writers of playbackRate could fight; a unit test keeps every other file from writing them).
 */
export function createFx(ctx: BaseAudioContext, opts: { pitch?: boolean } = {}): Fx {
  const input = ctx.createGain();
  // Pitch: dry path normally; the worklet path takes over (20 ms crossfade) when pitch is not 0.
  const pitchDry = ctx.createGain(), pitchWet = ctx.createGain();
  pitchWet.gain.value = 0;
  let pitchNode: AudioWorkletNode | null = null;
  let last: Sound = FLAT;
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.Q.value = 0.707;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = 0.707;
  const bands = EQ_FREQS.map((f, i) => {
    const b = ctx.createBiquadFilter();
    b.type = i === 0 ? 'lowshelf' : i === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking';
    b.frequency.value = f;
    b.Q.value = 1.1;
    return b;
  });
  const shaper = ctx.createWaveShaper();
  shaper.oversample = '2x';
  const driveDry = ctx.createGain(), driveWet = ctx.createGain();
  // Up-mix to stereo first: a mono file would leave the right channel of the splitter silent.
  const stereo = ctx.createGain();
  stereo.channelCount = 2;
  stereo.channelCountMode = 'explicit';
  stereo.channelInterpretation = 'speakers';
  const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
  const ll = ctx.createGain(), rl = ctx.createGain(), lr = ctx.createGain(), rr = ctx.createGain();
  const dry = ctx.createGain();
  const revSend = ctx.createGain(), convolver = ctx.createConvolver();
  const echoSend = ctx.createGain(), delay = ctx.createDelay(1.5), feedback = ctx.createGain(), echoTone = ctx.createBiquadFilter();
  echoTone.type = 'lowpass';
  echoTone.frequency.value = 3800;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -1;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.25;
  // The Web Audio compressor adds automatic make-up gain, (1 / curve(0 dBFS))^0.6 by the spec: +0.57 dB with these
  // settings (measured). Take it back out, so Flat is truly flat.
  const curveDb = limiter.threshold.value + (0 - limiter.threshold.value) / limiter.ratio.value;
  const unMakeup = ctx.createGain();
  unMakeup.gain.value = (10 ** (curveDb / 20)) ** 0.6;
  limiter.connect(unMakeup);

  // Pan, over everything (room and echo too), so all the way left is only left. One signal (where `pan` stands plus auto
  // pan's slow sine) drives the panner and the level it needs there; both follow it sample by sample. Flat: 0, untouched.
  const mix = ctx.createGain(), panner = ctx.createStereoPanner(), panLevel = ctx.createGain();
  const panAt = ctx.createConstantSource(), sway = ctx.createOscillator(), swayDepth = ctx.createGain(), panCurve = ctx.createWaveShaper();
  panAt.offset.value = 0;
  sway.frequency.value = 1 / AUTO_PAN_SECONDS;
  swayDepth.gain.value = 0;
  panCurve.curve = Float32Array.from({ length: 1025 }, (_, i) => panGain(i / 512 - 1)); // (odd: the middle is exactly 1)
  panLevel.gain.value = 0;
  sway.connect(swayDepth);
  for (const from of [panAt, swayDepth]) from.connect(panner.pan), from.connect(panCurve);
  panCurve.connect(panLevel.gain);
  mix.connect(panner).connect(panLevel).connect(limiter);
  /** The graph now standing between `mix` and the panner (`fade`: only live, where another wiring must not click). */
  let graph: (Built & { fade: GainNode }) | null = null;
  const direct = ctx.createGain();
  let viaDirect = false;
  const applyGraph = (g: Sound['graph'], now: boolean) => {
    const want = graphActs(g) ? g : null;
    if (want && graph?.set(want, now)) return;
    if (!want && !graph) return;
    const old = graph;
    graph = null;
    if (want) {
      const fade = ctx.createGain();
      graph = { ...buildGraph(ctx, want), fade };
      fade.gain.value = now ? 1 : 0;
      mix.connect(graph.input);
      graph.output.connect(fade).connect(panner);
      if (!now) fade.gain.setTargetAtTime(1, ctx.currentTime, 0.02);
    }
    if (!viaDirect) (mix.disconnect(panner), mix.connect(direct).connect(panner), (viaDirect = true)); // (from now on the plain way can fade)
    const to = want ? 0 : 1;
    if (now) direct.gain.value = to;
    else direct.gain.setTargetAtTime(to, ctx.currentTime, 0.02);
    if (!old) return;
    const drop = () => (old.dispose(), old.fade.disconnect());
    if (now) return drop();
    old.fade.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
    setTimeout(drop, 200);
  };
  panAt.start();
  sway.start();

  // wiring
  input.connect(pitchDry).connect(hp);
  pitchWet.connect(hp);
  let node: AudioNode = hp.connect(lp);
  for (const b of bands) node = node.connect(b);
  node.connect(driveDry).connect(stereo);
  node.connect(shaper).connect(driveWet).connect(stereo);
  stereo.connect(split);
  split.connect(ll, 0).connect(merge, 0, 0);
  split.connect(rl, 1).connect(merge, 0, 0);
  split.connect(lr, 0).connect(merge, 0, 1);
  split.connect(rr, 1).connect(merge, 0, 1);
  merge.connect(dry).connect(mix);
  merge.connect(revSend).connect(convolver).connect(mix);
  merge.connect(echoSend).connect(delay).connect(echoTone).connect(mix);
  echoTone.connect(feedback).connect(delay);

  let instant = false;
  const glide = (p: AudioParam, v: number, tau = 0.02) => {
    if (!instant) return void p.setTargetAtTime(v, ctx.currentTime, tau);
    p.cancelScheduledValues(0);
    p.value = v;
  };
  let roomBuilt = -1;
  let driveBuilt = -1;
  let roomTimer: ReturnType<typeof setTimeout> | null = null;
  const buildRoom = (room: number) => {
    roomBuilt = room;
    const chans = roomImpulse(room, ctx.sampleRate);
    const ir = ctx.createBuffer(2, chans[0].length, ctx.sampleRate);
    for (let c = 0; c < 2; c++) ir.getChannelData(c).set(chans[c]);
    convolver.buffer = ir;
  };
  const buildDrive = (drive: number) => {
    driveBuilt = drive;
    const k = drive * 30;
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
    }
    shaper.curve = curve;
  };
  buildRoom(FLAT.room);
  buildDrive(0);

  const applyPitch = (s: Sound) => {
    const on = s.pitch !== 0 && pitchNode !== null;
    glide(pitchDry.gain, on ? 0 : 1);
    glide(pitchWet.gain, on ? 1 : 0);
    if (!pitchNode) return;
    const ratio = pitchNode.parameters.get('ratio')!;
    ratio.cancelScheduledValues(0);
    // Turning pitch off: keep shifting until the crossfade to dry is done, then let the worklet idle.
    if (on || instant) ratio.setValueAtTime(pitchRatio(s.pitch), ctx.currentTime);
    else ratio.setValueAtTime(1, ctx.currentTime + 0.15);
  };
  const ready: Promise<boolean> =
    opts.pitch === false
      ? Promise.resolve(false)
      : loadPitch(ctx).then(
          () => {
            pitchNode = new AudioWorkletNode(ctx, 'clearsky-pitch', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
            input.connect(pitchNode).connect(pitchWet);
            applyPitch(last.on ? last : FLAT);
            return true;
          },
          () => false,
        );

  const apply = (raw: Sound, now = false) => {
    instant = now;
    last = raw;
    const s = raw.on ? raw : FLAT;
    applyPitch(s);
    glide(input.gain, db(headroomDb(s)));
    const nyq = ctx.sampleRate / 2 - 100;
    glide(hp.frequency, Math.max(LOWCUT.min, s.lowcut) * (s.lowcut <= LOWCUT.min ? 0.5 : 1)); // "off" sits below hearing
    glide(lp.frequency, Math.min(nyq, s.highcut >= HIGHCUT.max ? nyq : s.highcut));
    bands.forEach((b, i) => glide(b.gain, s.eq[i] ?? 0));
    if (Math.abs(s.drive - driveBuilt) > 0.01) buildDrive(s.drive);
    glide(driveDry.gain, s.drive > 0 ? 0 : 1);
    // Loudness match: the curve's gain at a typical -12 dBFS peak, divided back out (was +13 dB at full drive, measured).
    const k = s.drive * 30, a = 0.25;
    glide(driveWet.gain, s.drive > 0 ? (1 + k * a) / (1 + k) : 0);
    const w = s.width;
    glide(ll.gain, (1 + w) / 2);
    glide(rr.gain, (1 + w) / 2);
    glide(rl.gain, (1 - w) / 2);
    glide(lr.gain, (1 - w) / 2);
    glide(panAt.offset, s.pan);
    glide(swayDepth.gain, autoPanDepth(s), 0.25); // (slower: it starts wherever its sine is)
    glide(dry.gain, 1 - 0.2 * s.reverb - 0.25 * s.echo);
    glide(revSend.gain, s.reverb * 1.25);
    applyGraph(s.graph, now);
    glide(echoSend.gain, s.echo * 0.45);
    glide(delay.delayTime, s.echoTime);
    glide(feedback.gain, s.echo > 0 ? 0.25 + s.echo * 0.35 : 0);
    if (Math.abs(s.room - roomBuilt) > 0.02) {
      // Rebuilding the room costs a few ms: wait until the slider settles.
      if (roomTimer) clearTimeout(roomTimer);
      if (now) buildRoom(s.room);
      else roomTimer = setTimeout(() => buildRoom(s.room), 150);
    }
  };

  const response = (freqs: Float32Array<ArrayBuffer>) => {
    const out = new Float32Array(freqs.length).fill(0);
    const mag = new Float32Array(freqs.length), ph = new Float32Array(freqs.length);
    for (const f of [hp, lp, ...bands]) {
      f.getFrequencyResponse(freqs, mag, ph);
      for (let i = 0; i < freqs.length; i++) out[i] += 20 * Math.log10(Math.max(1e-6, mag[i]));
    }
    return out;
  };

  return { input, output: unMakeup, apply, response, ready, graphReady: () => graph?.ready ?? Promise.resolve() };
}

/**
 * Measured check: run a sine through the real chain offline and return its level change in dB vs the input.
 * Used by the Playwright probe (window.__jukeboxFxProbe) to prove the filters and EQ do what the sliders say.
 */
export async function probeFx(s: Sound, hz: number, seconds = 1): Promise<number> {
  const rate = 48000;
  const off = new OfflineAudioContext(2, Math.round(rate * seconds), rate);
  const osc = off.createOscillator();
  osc.frequency.value = hz;
  const amp = off.createGain();
  amp.gain.value = 0.25;
  osc.connect(amp);
  const fx = createFx(off);
  await fx.ready;
  fx.apply(s, true);
  amp.connect(fx.input);
  fx.output.connect(off.destination);
  osc.start();
  const buf = await off.startRendering();
  const d = buf.getChannelData(0);
  let sum = 0;
  const from = d.length >> 1; // skip the settle / glide
  for (let i = from; i < d.length; i++) sum += d[i] * d[i];
  const rms = Math.sqrt(sum / (d.length - from));
  return 20 * Math.log10(Math.max(1e-9, rms) / (0.25 / Math.SQRT2));
}

/**
 * Measured pitch check: render a sine through the chain and return the output frequency (zero crossings over the
 * second half). Used by the Playwright probe (window.__jukeboxPitchProbe).
 */
export async function probePitch(semitones: number, hz = 440, seconds = 1): Promise<{ hz: number; available: boolean }> {
  const rate = 48000;
  const off = new OfflineAudioContext(2, Math.round(rate * seconds), rate);
  const osc = off.createOscillator();
  osc.frequency.value = hz;
  const amp = off.createGain();
  amp.gain.value = 0.25;
  osc.connect(amp);
  const fx = createFx(off);
  const available = await fx.ready;
  fx.apply({ ...FLAT, pitch: semitones }, true);
  amp.connect(fx.input);
  fx.output.connect(off.destination);
  osc.start();
  const d = (await off.startRendering()).getChannelData(0);
  const from = d.length >> 1;
  let crossings = 0;
  for (let i = from + 1; i < d.length; i++) if (d[i - 1] < 0 && d[i] >= 0) crossings++;
  return { hz: crossings / ((d.length - from) / rate), available };
}
