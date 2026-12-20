import { describe, expect, it } from 'vitest';
import { FLAT, presetValues, SoundSchema } from '@/player/sound';
import { downloadBaseName, downloadFileName, speedNote } from '@/download/naming';
import { MAX_TAIL, renderFrames, renderPlan, tailFor, trimEnd } from '@/download/plan';
import { pcmBytes, wavHeader, encodeWav } from '@/download/wav';
import { muxWebmOpus, opusHead, preSkipOf, vint, WEBM_IDS } from '@/download/webm';

/**
 * M14 item 1, download a song with effects. Pure parts: the settings -> render mapping (speed through the decode rate,
 * keep-pitch through the pitch worklet), the file name, the WAV writer and the WebM muxer. The real render + encode is
 * measured in the browser (M14 log, "Item 1").
 */
const S = (patch: Partial<ReturnType<typeof SoundSchema.parse>>) => SoundSchema.parse({ ...FLAT, ...patch });

describe('render plan (settings -> offline render)', () => {
  it('flat at speed 1: decode at the output rate, no pitch, no tail', () => {
    const p = renderPlan(FLAT, { includeSpeedPitch: true, outRate: 48000 });
    expect(p).toMatchObject({ decodeRate: 48000, outRate: 48000, speed: 1, pitchSemitones: 0, tailSeconds: 0 });
  });
  it('speed 1.25 with keep pitch: decode at 38400 (1.25x shorter), pitch worklet takes the 1.25x back down', () => {
    const p = renderPlan(S({ speed: 1.25, keepPitch: true }), { includeSpeedPitch: true, outRate: 48000 });
    expect(p.decodeRate).toBe(38400);
    expect(p.speed).toBe(1.25);
    expect(p.pitchSemitones).toBeCloseTo(-12 * Math.log2(1.25), 9);
    expect(2 ** (p.pitchSemitones / 12) * p.speed).toBeCloseTo(1, 9); // net pitch change: none
  });
  it('Nightcore (1.25x, pitch follows speed): the resample alone, no worklet', () => {
    const p = renderPlan(presetValues('nightcore'), { includeSpeedPitch: true, outRate: 48000 });
    expect(p.decodeRate).toBe(38400);
    expect(p.pitchSemitones).toBe(0);
  });
  it('Slowed + reverb (0.85x, pitch follows) at 44.1 kHz: rate rounds, real speed within 0.003 %', () => {
    const p = renderPlan(presetValues('slowed'), { includeSpeedPitch: true, outRate: 44100 });
    expect(p.decodeRate).toBe(Math.round(44100 / 0.85));
    expect(Math.abs(p.speed / 0.85 - 1)).toBeLessThan(3e-5);
    expect(p.tailSeconds).toBeGreaterThan(3); // a 0.75 room rings ~3.4 s
  });
  it('pitch +3 with speed 0.8 keep pitch: the worklet shifts +3 and undoes the slow-down drop', () => {
    const p = renderPlan(S({ speed: 0.8, keepPitch: true, pitch: 3 }), { includeSpeedPitch: true, outRate: 48000 });
    expect(p.decodeRate).toBe(60000);
    expect(p.pitchSemitones).toBeCloseTo(3 - 12 * Math.log2(0.8), 9);
    expect(p.fx.pitch).toBe(p.pitchSemitones);
  });
  it('unticked: effects only, original speed and pitch', () => {
    const p = renderPlan(S({ speed: 1.4, keepPitch: false, pitch: -5, reverb: 0.3 }), { includeSpeedPitch: false, outRate: 48000 });
    expect(p).toMatchObject({ decodeRate: 48000, speed: 1, pitchSemitones: 0 });
    expect(p.fx.reverb).toBe(0.3);
  });
  it('effects switched off: flat, speed 1, whatever the stored values', () => {
    const p = renderPlan(S({ on: false, speed: 1.4, reverb: 0.9, pitch: 4 }), { includeSpeedPitch: true, outRate: 48000 });
    expect(p).toMatchObject({ decodeRate: 48000, speed: 1, pitchSemitones: 0, tailSeconds: 0 });
    expect(p.fx.on).toBe(false);
  });
  it('the speed is the rate owner speed (clamped to 0.5-1.5)', () => {
    const p = renderPlan({ ...FLAT, speed: 3 }, { includeSpeedPitch: true, outRate: 48000 });
    expect(p.speed).toBe(1.5);
  });
  it('tails: reverb by room size, echo by feedback, capped', () => {
    expect(tailFor(S({ reverb: 0.5, room: 0 }), false)).toBeCloseTo(0.65, 5);
    expect(tailFor(S({ echo: 1, echoTime: 1 }), false)).toBe(MAX_TAIL);
    expect(tailFor(FLAT, true)).toBeCloseTo(0.2, 5);
    expect(renderFrames(1000, { ...renderPlan(FLAT, { includeSpeedPitch: true, outRate: 48000 }), tailSeconds: 1 })).toBe(49000);
  });
  it('trimEnd keeps the whole song, cuts silent tail, keeps 50 ms after the last sound', () => {
    const a = new Float32Array(48000 * 3);
    a[1000] = 0.5;
    a[48000 + 4800] = 0.01; // tail ringing 0.1 s after a 1 s song
    expect(trimEnd([a, new Float32Array(a.length)], 48000, 48000)).toBe(48000 + 4801 + 2400);
    expect(trimEnd([new Float32Array(a.length)], 48000, 48000)).toBe(48000);
  });
});

describe('file name', () => {
  it('title - artist, the speed note only when not 1', () => {
    expect(downloadFileName({ title: 'Paper Lanterns', artist: 'The Midnight Owls' }, 1, 'opus')).toBe('Paper Lanterns - The Midnight Owls.webm');
    expect(downloadFileName({ title: 'Paper Lanterns', artist: 'The Midnight Owls' }, 1.25, 'wav16')).toBe('Paper Lanterns - The Midnight Owls (1.25x).wav');
    expect(downloadFileName({ title: 'Glass Harbour', artist: '' }, 0.85, 'wav24')).toBe('Glass Harbour (0.85x).wav');
  });
  it('speed notes: two decimals at most, no trailing zeros', () => {
    expect(speedNote(1.1)).toBe('1.1x');
    expect(speedNote(0.8500001)).toBe('0.85x');
    expect(speedNote(1.2499)).toBe('1.25x');
  });
  it('unsafe characters, reserved names, trailing dots, length', () => {
    expect(downloadBaseName({ title: 'A/B: "C" <d>?*|', artist: 'E\\F' })).toBe('A B C d - E F');
    expect(downloadBaseName({ title: 'con', artist: '' })).toBe('con song');
    expect(downloadBaseName({ title: 'Ends with dots...', artist: '' })).toBe('Ends with dots');
    expect(downloadBaseName({ title: '   ', artist: 'Unknown artist' })).toBe('Song');
    const long = downloadBaseName({ title: 'x'.repeat(400), artist: 'y' }, 1.25);
    expect(long.length).toBeLessThanOrEqual(150);
    expect(long.endsWith(' (1.25x)')).toBe(true);
  });
});

describe('WAV writer', () => {
  const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
  it('writes a 44-byte PCM header with the right sizes', () => {
    const h = wavHeader(1000, 2, 44100, 16);
    const v = new DataView(h.buffer);
    expect(ascii(h, 0, 4)).toBe('RIFF');
    expect(ascii(h, 8, 4)).toBe('WAVE');
    expect(ascii(h, 12, 4)).toBe('fmt ');
    expect(v.getUint16(20, true)).toBe(1);
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(24, true)).toBe(44100);
    expect(v.getUint32(28, true)).toBe(44100 * 4);
    expect(v.getUint16(32, true)).toBe(4);
    expect(v.getUint16(34, true)).toBe(16);
    expect(ascii(h, 36, 4)).toBe('data');
    expect(v.getUint32(40, true)).toBe(4000);
    expect(v.getUint32(4, true)).toBe(4036);
    expect(new DataView(wavHeader(10, 2, 48000, 24).buffer).getUint32(40, true)).toBe(60);
  });
  it('16-bit samples: interleaved, little-endian, clamped', () => {
    const l = new Float32Array([0, 0.5, 1, 2, -1]);
    const r = new Float32Array([-0.5, -2, 0, 0, 0]);
    const v = new DataView(pcmBytes([l, r], 0, 5, 16).buffer);
    const got = Array.from({ length: 10 }, (_, i) => v.getInt16(i * 2, true));
    expect(got).toEqual([0, -16383, 16384, -32768, 32767, 0, 32767, 0, -32768, 0]);
  });
  it('24-bit samples', () => {
    const b = pcmBytes([new Float32Array([0.5, -0.25, 1])], 0, 3, 24);
    const s24 = (i: number) => ((b[i * 3] | (b[i * 3 + 1] << 8) | (b[i * 3 + 2] << 16)) << 8) >> 8;
    expect([s24(0), s24(1), s24(2)]).toEqual([4194304, -2097152, 8388607]);
  });
  it('the whole file: header + every frame, in order', async () => {
    const n = 48000 * 25 + 7; // crosses the 10 s slices
    const l = new Float32Array(n).map((_, i) => ((i % 100) - 50) / 64);
    const blob = await encodeWav([l, l], n, 48000, 16);
    expect(blob.size).toBe(44 + n * 4);
    const b = new Uint8Array(await blob.arrayBuffer());
    const v = new DataView(b.buffer);
    for (const i of [0, 1, 480000, 480001, n - 1]) expect(v.getInt16(44 + i * 4, true)).toBe(Math.round(l[i] * 32767));
  });
});

/** A tiny EBML reader: [id, size, dataStart] for the children of a range. */
function children(b: Uint8Array, from: number, to: number) {
  const readV = (at: number, keepMarker: boolean) => {
    const first = b[at];
    let len = 1;
    while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
    let v = keepMarker ? first : first & (0xff >> len);
    for (let i = 1; i < len; i++) v = v * 256 + b[at + i];
    return { v, len };
  };
  const out: { id: number; size: number; at: number }[] = [];
  let p = from;
  while (p < to) {
    const id = readV(p, true);
    const sz = readV(p + id.len, false);
    const at = p + id.len + sz.len;
    out.push({ id: id.v, size: sz.v, at });
    p = at + sz.v;
  }
  expect(p).toBe(to);
  return out;
}
const uintAt = (b: Uint8Array, at: number, size: number) => b.subarray(at, at + size).reduce((v, x) => v * 256 + x, 0);

describe('WebM (Opus) muxer', () => {
  it('vint: shortest form, never the all-ones "unknown" value', () => {
    expect([...vint(0)]).toEqual([0x80]);
    expect([...vint(126)]).toEqual([0xfe]);
    expect([...vint(127)]).toEqual([0x40, 0x7f]);
    expect([...vint(5, 8)]).toEqual([1, 0, 0, 0, 0, 0, 0, 5]);
  });
  it('OpusHead round trip', () => {
    const h = opusHead(2, 312, 48000);
    expect(String.fromCharCode(...h.subarray(0, 8))).toBe('OpusHead');
    expect(preSkipOf(h)).toBe(312);
  });
  it('a valid file: header, seek index, info, track, cues pointing at clusters, blocks, discard padding', async () => {
    // 12 s of 20 ms packets (600), 3 bytes each = 576000 samples; minus the 312-sample pre-skip, the song is 5 ms
    // (240 samples) shorter than that: the last packet must discard exactly 5 ms.
    const packets = Array.from({ length: 600 }, (_, i) => ({ data: new Uint8Array([i & 255, 1, 2]), timestamp: i * 20000 }));
    const frames = 48000 * 12 - 312 - 240;
    const blob = muxWebmOpus(packets, { channels: 2, head: opusHead(2, 312, 48000), frames });
    const b = new Uint8Array(await blob.arrayBuffer());
    const top = children(b, 0, b.length);
    expect(top.map((e) => e.id)).toEqual([WEBM_IDS.EBML, WEBM_IDS.Segment]);
    const docType = children(b, top[0].at, top[0].at + top[0].size).find((e) => e.id === WEBM_IDS.DocType)!;
    expect(new TextDecoder().decode(b.subarray(docType.at, docType.at + docType.size))).toBe('webm');
    const seg = top[1];
    const kids = children(b, seg.at, seg.at + seg.size);
    expect(kids.slice(0, 4).map((e) => e.id)).toEqual([WEBM_IDS.SeekHead, WEBM_IDS.Info, WEBM_IDS.Tracks, WEBM_IDS.Cues]);
    const clusters = kids.filter((e) => e.id === WEBM_IDS.Cluster);
    expect(clusters.length).toBe(3); // 5 s each
    // Duration
    const info = children(b, kids[1].at, kids[1].at + kids[1].size);
    const dur = info.find((e) => e.id === WEBM_IDS.Duration)!;
    expect(new DataView(b.buffer, dur.at, 8).getFloat64(0)).toBeCloseTo((frames / 48000) * 1000, 6);
    // Track: Opus, CodecDelay = 312 samples
    const entry = children(b, kids[2].at, kids[2].at + kids[2].size)[0];
    const te = children(b, entry.at, entry.at + entry.size);
    const codec = te.find((e) => e.id === WEBM_IDS.CodecID)!;
    expect(new TextDecoder().decode(b.subarray(codec.at, codec.at + codec.size))).toBe('A_OPUS');
    const delay = te.find((e) => e.id === WEBM_IDS.CodecDelay)!;
    expect(uintAt(b, delay.at, delay.size)).toBe(6_500_000);
    // Cues point at the clusters (positions relative to the segment data)
    const cues = children(b, kids[3].at, kids[3].at + kids[3].size);
    cues.forEach((cp, i) => {
      const pos = children(b, cp.at, cp.at + cp.size).find((e) => e.id === WEBM_IDS.CueTrackPositions)!;
      const ccp = children(b, pos.at, pos.at + pos.size).find((e) => e.id === WEBM_IDS.CueClusterPosition)!;
      const at = seg.at + uintAt(b, ccp.at, ccp.size);
      expect(uintAt(b, at, 4)).toBe(WEBM_IDS.Cluster);
      expect(clusters[i].at - at).toBeGreaterThan(4); // the i-th cue is the i-th cluster's header
      expect(clusters[i].at - at).toBeLessThanOrEqual(12);
    });
    // Every packet is there, the last in a BlockGroup with DiscardPadding = 5 ms
    let blocks = 0;
    let discard = -1;
    for (const c of clusters) {
      for (const e of children(b, c.at, c.at + c.size)) {
        if (e.id === WEBM_IDS.SimpleBlock) blocks++;
        if (e.id === WEBM_IDS.BlockGroup) {
          blocks++;
          const g = children(b, e.at, e.at + e.size);
          const d = g.find((x) => x.id === WEBM_IDS.DiscardPadding)!;
          discard = uintAt(b, d.at, d.size);
        }
      }
    }
    expect(blocks).toBe(600);
    expect(discard).toBe(5_000_000);
  });
});
