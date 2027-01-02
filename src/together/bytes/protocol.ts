import { z } from 'zod';
import { MAX_CUTS, type OggIndex } from './oggIndex';
import { blockCount, MAX_BLOCK, MAX_BLOCKS, MIN_BLOCK } from './blocks';

/**
 * M13 WP-A: the JSON messages on the BYTE channel (a negotiated RTCDataChannel per direct pair, separate from the room's
 * control channels, so a transfer never sits in front of control messages). Binary messages on the same channel are
 * frames (frame.ts). Content-agnostic: a song is a `sid` and a byte count.
 *
 *   receiver -> owner   bx.meta    { sid }                         "what is this file": answered by a manifest
 *   owner -> receiver   bx.manifest{ sid, size, mime, block, hashes, ix? }   ix: where each second is (oggIndex.ts)
 *   receiver -> owner   bx.get     { req, sid, start, end, prio }  bytes [start, end), whole blocks, prio 0 = needed now
 *   receiver -> owner   bx.prio    { req, prio, until }  the running request is wanted sooner, up to there
 *   receiver -> owner   bx.cancel  { req }
 *   owner -> receiver   bx.done    { req }                         every frame of the request was queued
 *   either way          bx.err     { req?, sid?, why }
 *   receiver -> owner   bx.lite    { sid, kbps }                   "have you a lighter copy of this song?" (it makes one; light/shelf.ts)
 *   owner -> receiver   bx.lited   { sid, kbps, is, why? }         wait / ready (fetched under the id `l<kbps>-<sid>`) / no
 *   owner -> receiver   bx.pace    { line }                        is it your line that holds the bytes back? (every 2 s while they go)
 *   receiver -> any     bx.have    { sid, runs: [[a, b), ...] }    verified blocks (for the planner / swarm-lite later)
 *
 * Same style as M12 (src/together/protocol.ts): zod, a size cap per message, anything malformed is dropped.
 */
export const BYTE_MAX_CHARS = 240_000; // under Chromium's 256 KiB message cap
const sid = z.string().regex(/^[A-Za-z0-9_-]{4,64}$/);
const req = z.number().int().min(1).max(0x7fffffff);
const offset = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const hex64 = z.string().regex(/^[0-9a-f]{64}$/);

export const MetaSchema = z.object({ t: z.literal('meta'), v: z.literal(1), sid });
/** An index on its way: OpusHead (base64), total samples, where the sound begins, the pieces. */
const IxSchema = z.object({ h: z.string().max(40), n: offset, a: offset, c: z.array(z.number().int().min(0).max(1e8)).max(4 * MAX_CUTS) });
export const packIndex = (x: OggIndex): z.infer<typeof IxSchema> => ({ h: btoa(String.fromCharCode(...x.head)), n: x.total, a: x.at, c: x.cuts });
export function unpackIndex(m: z.infer<typeof IxSchema>): OggIndex | null {
  try {
    return { head: Uint8Array.from(atob(m.h), (c) => c.charCodeAt(0)), total: m.n, at: m.a, cuts: m.c };
  } catch {
    return null;
  }
}
export const ManifestSchema = z
  .object({
    t: z.literal('manifest'),
    v: z.literal(1),
    sid,
    size: offset,
    mime: z.string().max(120),
    block: z.number().int().min(MIN_BLOCK).max(MAX_BLOCK).refine((b) => (b & (b - 1)) === 0, 'block must be a power of two'),
    hashes: z.array(hex64).max(MAX_BLOCKS),
    ix: IxSchema.optional(),
  })
  .refine((m) => m.hashes.length === blockCount(m.size, m.block), 'one hash per block');
export const GetSchema = z
  .object({ t: z.literal('get'), v: z.literal(1), req, sid, start: offset, end: offset, prio: z.number().int().min(0).max(3) })
  .refine((m) => m.end > m.start, 'empty range');
/** A run that goes on gets another priority, up to `until` (a byte offset; then its old one again). */
export const PrioSchema = z.object({ t: z.literal('prio'), v: z.literal(1), req, prio: z.number().int().min(0).max(3), until: offset });
export const CancelSchema = z.object({ t: z.literal('cancel'), v: z.literal(1), req });
export const DoneSchema = z.object({ t: z.literal('done'), v: z.literal(1), req });
export const ErrSchema = z.object({
  t: z.literal('err'),
  v: z.literal(1),
  req: req.optional(),
  sid: sid.optional(),
  why: z.enum(['unknown', 'bad-request', 'read-failed', 'withdrawn']),
});
export const HaveSchema = z.object({
  t: z.literal('have'),
  v: z.literal(1),
  sid,
  runs: z.array(z.tuple([z.number().int().min(0), z.number().int().min(0)])).max(1000),
});
const kbps = z.union([z.literal(64), z.literal(48)]);
export const LiteSchema = z.object({ t: z.literal('lite'), v: z.literal(1), sid, kbps });
export const LitedSchema = z.object({ t: z.literal('lited'), v: z.literal(1), sid, kbps, is: z.enum(['wait', 'ready', 'no']), why: z.string().max(60).optional() });
export const PaceSchema = z.object({ t: z.literal('pace'), v: z.literal(1), line: z.boolean() });
/** So many song bytes came on this channel so far (flow.ts). */
export const GotSchema = z.object({ t: z.literal('got'), v: z.literal(1), n: offset });
export type LightAsk = z.infer<typeof LiteSchema>;
export type LightReply = z.infer<typeof LitedSchema>;

export const ByteMessageSchema = z.union([MetaSchema, ManifestSchema, GetSchema, PrioSchema, CancelSchema, DoneSchema, ErrSchema, HaveSchema, LiteSchema, LitedSchema, PaceSchema, GotSchema]);
export type ByteMessage = z.infer<typeof ByteMessageSchema>;
export type GetMessage = z.infer<typeof GetSchema>;
export type ManifestMessage = z.infer<typeof ManifestSchema>;

/** Parse one text message from the channel; null (dropped) for anything too big, not JSON, or not ours. */
export function parseByteMessage(data: string): ByteMessage | null {
  if (typeof data !== 'string' || data.length > BYTE_MAX_CHARS) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return null;
  }
  const r = ByteMessageSchema.safeParse(raw);
  return r.success ? r.data : null;
}

export function encodeByteMessage(m: ByteMessage): string | null {
  const s = JSON.stringify(m);
  return s.length <= BYTE_MAX_CHARS ? s : null;
}

/** A new session-song id: random, URL-safe, no meaning (never a title or a file name). */
export function newSid(): string {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20);
}
