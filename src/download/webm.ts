/**
 * A minimal WebM (Matroska) writer for ONE Opus audio track, hand-written (no dependency). Everything is in memory
 * when it runs, so every size is known: the file is written once, front to back, with the seek index (Cues) BEFORE
 * the clusters, so players can seek at once.
 *
 *   EBML header (DocType webm)
 *   Segment
 *     SeekHead   -> Info, Tracks, Cues (fixed 8-byte positions)
 *     Info       TimestampScale 1 ms, Duration, app names
 *     Tracks     one TrackEntry: A_OPUS, CodecPrivate = OpusHead, CodecDelay (pre-skip), SeekPreRoll 80 ms, 48 kHz
 *     Cues       one CuePoint per cluster (fixed 8-byte positions)
 *     Cluster*   Timestamp + SimpleBlocks (~5 s each); the last packet is a BlockGroup with DiscardPadding, so the
 *                decoded length is exact (the encoder pads the last 20 ms frame with silence).
 *
 * Spec: Matroska (RFC 9559), the WebM guidelines, and the Opus-in-Matroska mapping (CodecDelay, SeekPreRoll,
 * DiscardPadding in nanoseconds).
 */
export type OpusPacket = { data: Uint8Array; /** µs from the start */ timestamp: number };

const ID = {
  EBML: 0x1a45dfa3, EBMLVersion: 0x4286, EBMLReadVersion: 0x42f7, EBMLMaxIDLength: 0x42f2, EBMLMaxSizeLength: 0x42f3,
  DocType: 0x4282, DocTypeVersion: 0x4287, DocTypeReadVersion: 0x4285,
  Segment: 0x18538067, SeekHead: 0x114d9b74, Seek: 0x4dbb, SeekID: 0x53ab, SeekPosition: 0x53ac,
  Info: 0x1549a966, TimestampScale: 0x2ad7b1, Duration: 0x4489, MuxingApp: 0x4d80, WritingApp: 0x5741,
  Tracks: 0x1654ae6b, TrackEntry: 0xae, TrackNumber: 0xd7, TrackUID: 0x73c5, TrackType: 0x83, FlagLacing: 0x9c,
  CodecID: 0x86, CodecPrivate: 0x63a2, CodecDelay: 0x56aa, SeekPreRoll: 0x56bb, Audio: 0xe1, SamplingFrequency: 0xb5, Channels: 0x9f,
  Cues: 0x1c53bb6b, CuePoint: 0xbb, CueTime: 0xb3, CueTrackPositions: 0xb7, CueTrack: 0xf7, CueClusterPosition: 0xf1,
  Cluster: 0x1f43b675, Timestamp: 0xe7, SimpleBlock: 0xa3, BlockGroup: 0xa0, Block: 0xa1, DiscardPadding: 0x75a2,
} as const;
export const WEBM_IDS = ID;

type El = Uint8Array;
const cat = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) out.set(p, (o += p.length) - p.length);
  return out;
};
function idBytes(id: number): Uint8Array {
  const b: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) b.unshift(v & 0xff);
  return new Uint8Array(b);
}
/** EBML variable-size integer: the shortest form (7 bits per byte of length), or `len` bytes when given. */
export function vint(n: number, len?: number): Uint8Array {
  let l = len ?? 1;
  if (!len) while (n >= 2 ** (7 * l) - 1) l++;
  const out = new Uint8Array(l);
  let v = n;
  for (let i = l - 1; i >= 0; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  out[0] |= 0x80 >> (l - 1);
  return out;
}
function uintBytes(n: number, len?: number): Uint8Array {
  let l = len ?? 1;
  if (!len) while (n >= 2 ** (8 * l)) l++;
  const out = new Uint8Array(l);
  let v = n;
  for (let i = l - 1; i >= 0; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  return out;
}
const el = (id: number, body: Uint8Array): El => cat([idBytes(id), vint(body.length), body]);
const master = (id: number, kids: readonly El[]): El => el(id, cat(kids));
const uint = (id: number, n: number, len?: number): El => el(id, uintBytes(n, len));
const str = (id: number, s: string): El => el(id, new TextEncoder().encode(s));
const f64 = (id: number, x: number): El => {
  const b = new DataView(new ArrayBuffer(8));
  b.setFloat64(0, x);
  return el(id, new Uint8Array(b.buffer));
};
/** Signed integer, big-endian two's complement in the fewest bytes. */
const sint = (id: number, n: number): El => {
  let l = 1;
  while (l < 8 && (n < -(2 ** (8 * l - 1)) || n >= 2 ** (8 * l - 1))) l++;
  const out = new Uint8Array(l);
  let v = BigInt.asUintN(8 * l, BigInt(n));
  for (let i = l - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return el(id, out);
};

/** The 19-byte OpusHead (RFC 7845 §5.1), used when the encoder does not hand one over. */
export function opusHead(channels: number, preSkip: number, inputRate: number): Uint8Array {
  const h = new DataView(new ArrayBuffer(19));
  [...'OpusHead'].forEach((c, i) => h.setUint8(i, c.charCodeAt(0)));
  h.setUint8(8, 1);
  h.setUint8(9, channels);
  h.setUint16(10, preSkip, true);
  h.setUint32(12, inputRate, true);
  h.setInt16(16, 0, true);
  h.setUint8(18, 0);
  return new Uint8Array(h.buffer);
}
/** Pre-skip (samples at 48 kHz) from an OpusHead. */
export const preSkipOf = (head: Uint8Array) => (head.length >= 12 ? head[10] | (head[11] << 8) : 0);

export type WebmOpts = {
  channels: number;
  /** OpusHead from the encoder (decoderConfig.description) or opusHead(). */
  head: Uint8Array;
  /** The exact number of 48 kHz frames the decoded file should have (after pre-skip): sets Duration + DiscardPadding. */
  frames: number;
  /** Duration of the last packet in µs (20 ms by default). */
  packetUs?: number;
  app?: string;
};

const CLUSTER_MS = 5000;

export function muxWebmOpus(packets: readonly OpusPacket[], o: WebmOpts): Blob {
  const app = o.app ?? 'clearsky-music-jukebox';
  const preSkip = preSkipOf(o.head);
  const ms = (us: number) => Math.round(us / 1000);
  const durationMs = (o.frames / 48000) * 1000;

  // Clusters: split where a block's offset from the cluster start would pass CLUSTER_MS (block offsets are int16 ms).
  const clusters: { time: number; bytes: Uint8Array }[] = [];
  let i = 0;
  while (i < packets.length) {
    const t0 = ms(packets[i].timestamp);
    const blocks: El[] = [uint(ID.Timestamp, t0)];
    while (i < packets.length && ms(packets[i].timestamp) - t0 < CLUSTER_MS) {
      const p = packets[i];
      const rel = new Uint8Array(2);
      new DataView(rel.buffer).setInt16(0, ms(p.timestamp) - t0);
      const last = i === packets.length - 1;
      if (last) {
        // What the packets decode to (minus pre-skip) beyond the wanted length is discarded at the end.
        const decoded = ((p.timestamp + (o.packetUs ?? 20000)) / 1e6) * 48000 - preSkip;
        const extra = Math.max(0, Math.round(decoded - o.frames));
        const block = el(ID.Block, cat([vint(1), rel, new Uint8Array([0x00]), p.data]));
        blocks.push(master(ID.BlockGroup, extra > 0 ? [block, sint(ID.DiscardPadding, Math.round((extra / 48000) * 1e9))] : [block]));
      } else {
        blocks.push(el(ID.SimpleBlock, cat([vint(1), rel, new Uint8Array([0x80]), p.data])));
      }
      i++;
    }
    clusters.push({ time: t0, bytes: master(ID.Cluster, blocks) });
  }

  const info = master(ID.Info, [uint(ID.TimestampScale, 1_000_000), f64(ID.Duration, durationMs), str(ID.MuxingApp, app), str(ID.WritingApp, app)]);
  const tracks = master(ID.Tracks, [
    master(ID.TrackEntry, [
      uint(ID.TrackNumber, 1),
      uint(ID.TrackUID, 1),
      uint(ID.TrackType, 2),
      uint(ID.FlagLacing, 0),
      str(ID.CodecID, 'A_OPUS'),
      el(ID.CodecPrivate, o.head),
      uint(ID.CodecDelay, Math.round((preSkip / 48000) * 1e9)),
      uint(ID.SeekPreRoll, 80_000_000),
      master(ID.Audio, [f64(ID.SamplingFrequency, 48000), uint(ID.Channels, o.channels)]),
    ]),
  ]);
  // Positions are relative to the start of the Segment's data. Fixed 8-byte position fields make the sizes of SeekHead
  // and Cues independent of the positions they hold, so one pass is enough.
  const cuesFor = (base: number) => {
    let at = base;
    return master(
      ID.Cues,
      clusters.map((c) => {
        const cp = master(ID.CuePoint, [uint(ID.CueTime, c.time), master(ID.CueTrackPositions, [uint(ID.CueTrack, 1), uint(ID.CueClusterPosition, at, 8)])]);
        at += c.bytes.length;
        return cp;
      }),
    );
  };
  const seekFor = (infoAt: number, tracksAt: number, cuesAt: number) =>
    master(ID.SeekHead, [
      master(ID.Seek, [el(ID.SeekID, idBytes(ID.Info)), uint(ID.SeekPosition, infoAt, 8)]),
      master(ID.Seek, [el(ID.SeekID, idBytes(ID.Tracks)), uint(ID.SeekPosition, tracksAt, 8)]),
      master(ID.Seek, [el(ID.SeekID, idBytes(ID.Cues)), uint(ID.SeekPosition, cuesAt, 8)]),
    ]);
  const seekLen = seekFor(0, 0, 0).length;
  const cuesLen = cuesFor(0).length;
  const infoAt = seekLen, tracksAt = infoAt + info.length, cuesAt = tracksAt + tracks.length, firstCluster = cuesAt + cuesLen;
  const seek = seekFor(infoAt, tracksAt, cuesAt);
  const cues = cuesFor(firstCluster);
  const bodyLen = seek.length + info.length + tracks.length + cues.length + clusters.reduce((n, c) => n + c.bytes.length, 0);

  const ebml = master(ID.EBML, [
    uint(ID.EBMLVersion, 1), uint(ID.EBMLReadVersion, 1), uint(ID.EBMLMaxIDLength, 4), uint(ID.EBMLMaxSizeLength, 8),
    str(ID.DocType, 'webm'), uint(ID.DocTypeVersion, 4), uint(ID.DocTypeReadVersion, 2),
  ]);
  const segHead = cat([idBytes(ID.Segment), vint(bodyLen, 8)]);
  const parts: BlobPart[] = [ebml, segHead, seek, info, tracks, cues, ...clusters.map((c) => c.bytes)].map((p) => p as Uint8Array<ArrayBuffer>);
  return new Blob(parts, { type: 'audio/webm' });
}
