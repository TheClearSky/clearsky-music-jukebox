import { SECTION_LABELS, type SectionLabel } from '@/analysis/model';
import { LyricsSchema } from '../protocol';
import { z } from 'zod';
import { SoundSchema } from '@/player/sound';
import { UNPLAYABLE_WHY } from '@/player/sessionTrack';
import { TRACK_KEY_MAX } from '../protocol';

/**
 * M13 WP-C: the session library index on the wire (session-library flag only; nothing here is loaded while it is off).
 * Same style as M12 (src/together/protocol.ts): zod, every message refined to at most LIB_MAX_CHARS as JSON (the relays
 * carry at most 64 KiB), anything malformed or unknown is dropped by the room before a handler sees it.
 *
 * Three room channels, each a union on `t`:
 *
 *   jb.lib.up    member -> host   share / unshare        rows a member shares (index rows only, no bytes) / takes back
 *                                 page / find            the index page by page / search ("added" or "whole", Q10 B)
 *                                 wreq                   "turn Whole on (or off) for member M" (M is asked, may deny)
 *                                 wans                   M's answer for one asker (also unprompted: M changes its mind)
 *                                 wfound                 M's answer to a Whole search the host forwarded
 *                                 sndv                   "my sound settings are now version N" (owner -> host)
 *                                 sndset                 WP-D, P11: "change OWNER's sound to this" (the host decides)
 *                                 src                    WP-G: these shared songs are here / wait for the owner's tap /
 *                                                        are gone or changed on its device (F7, F8, a reload)
 *                                 unp                    WP-D, F2: "this song can't play on my device" (format, size,
 *                                                        manifest, hash, fetch); WP-K later picks the stream fallback
 *   jb.lib.down  host -> member   head                   per member: rev, total, its P10 power, caps, its waiting songs
 *                                 delta                  broadcast: what changed since rev `from` (gone / upd / add)
 *                                 ack                    the answer to share / unshare (took, refused + why, need P10)
 *                                 rows / found           a page / a search answer
 *                                 wask / wstate / wfind  Whole: ask M / tell the asker the state / forward a search
 *   jb.lib.snd   member <-> owner get / set              the owner's sound settings snapshot for a ref (Q1/Q3)
 *                host -> owner   set (the owner's own ref) WP-D: an allowed P11 edit; the owner answers `sa`, and the host
 *                                                        sends it again until then; the owner applies it only from
 *                                                        the host, and its version bump (sndv) reaches everyone
 *
 * Identity: a SOURCE is a `sid` (random, never a title or a path) on one owner, with a whole-file SHA-256 (`hash`);
 * an ENTRY (one row) is a song = its trackKey (M11 WP5), with every source that shared it (dedupe "same song" for the
 * list; "same bytes" = the same hash, for picking a source, EDGE-CASES F1 / F9).
 */
export const LIB_CHANNELS = { up: 'jb.lib.up', down: 'jb.lib.down', snd: 'jb.lib.snd' } as const;
/** Every library message stays under this many JSON characters (the M12 budget; relays carry 64 KiB). */
/** Featured artists told of one song. */
export const FEAT_MAX = 8;
export const featOf = (names: readonly string[] | undefined) => {
  const ft = (names ?? []).slice(0, FEAT_MAX).flatMap((a) => a.trim().slice(0, 120) || []);
  return ft.length ? { ft } : {};
};
export const LIB_MAX_CHARS = 24_000;
/** Rows per share message (a member sharing a queue of 300 sends 8 messages). */
export const SHARE_BATCH = 40;
/** Rows per page a member asks for (the host sends fewer when the budget is reached). */
export const LIB_PAGE = 40;
/** Search answers at most (as M12 jb.found). */
export const LIB_FIND_MAX = 30;
/** Sources per entry at most (one song shared by many members); one more is refused `full`. */
export const MAX_SOURCES = 16;
/** sids per unshare message. */
export const UNSHARE_MAX = 200;

const text = (max: number) => z.string().max(max);
/** A trackKey: normalised artist | title | bucket of at most 300-character words ('&' becomes ' and '), so it can be far
 *  longer than the words' 200 of the M12 rows; kept verbatim (likes and logs hang off it, Q6). */
export const KEY_MAX = TRACK_KEY_MAX;
const keyStr = text(KEY_MAX);
const fits = <T,>(m: T) => JSON.stringify(m).length <= LIB_MAX_CHARS;
/** Same shape as the byte protocol's sid (bytes/protocol.ts). */
export const sidStr = z.string().regex(/^[A-Za-z0-9_-]{4,64}$/);
const memberStr = z.string().min(1).max(64);
export const hashStr = z.string().regex(/^[0-9a-f]{64}$/);
const reqId = z.number().int().min(0).max(0x7fffffff);
const rev = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const ms = z.number().int().min(0).max(24 * 3600 * 1000);
const bytes = z.number().int().min(1).max(2 ** 40);

/** The owner's sound settings for its songs: a reference (one per owner per session) and its version; a new version
 *  means "fetch the snapshot again" (jb.lib.snd). */
export const SndRefSchema = z.object({ ref: z.string().regex(/^[A-Za-z0-9_-]{4,40}$/), ver: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }); // (rises with the clock: newest.ts)
export type SndRef = z.infer<typeof SndRefSchema>;
/** The ref that asks a member for its sound as it is now, whatever its own ref is called. */
export const SND_NOW = 'snd-now';

/** The other artists of a song. */
const feat = z.array(text(120)).max(FEAT_MAX).optional();
/** One song a member shares (index row only: no bytes, no path, no file name). */
export const ShareRowSchema = z.object({
  sid: sidStr,
  title: text(300),
  artist: text(300),
  ft: feat,
  album: text(300).optional(),
  ms,
  size: bytes,
  mime: text(80),
  codec: text(24).optional(),
  container: text(24).optional(),
  /** Whole-file SHA-256, computed by the owner when it shares. */
  hash: hashStr,
  /** WP-D: SHA-256 of the byte manifest's block-hash list (blocks.ts `manifestDigest`): a listener checks the manifest
   *  it gets against the row before it plays (every block is then checked against the manifest). */
  mh: hashStr.optional(),
  snd: SndRefSchema,
  /** Who ADDED it to the remote mix, when that is not its owner (it asked the owner to share it). The adder's sound
   *  plays (2026-12-20: "every song has 2 things, who owns it and who added it. The person who added it decides effects"). */
  by: memberStr.optional(),
});
export type ShareRow = z.infer<typeof ShareRowSchema>;

/** One source of an entry as members see it. */
export const SourceSchema = z.object({
  sid: sidStr,
  owner: memberStr,
  hash: hashStr,
  size: bytes,
  mime: text(80),
  codec: text(24).optional(),
  container: text(24).optional(),
  mh: hashStr.optional(),
  snd: SndRefSchema,
  /** Who added it, when not its owner. */
  by: memberStr.optional(),
  /** WP-G: listed but not available now: its owner dropped (it may come back), or waits for a tap to read its files. */
  away: z.enum(['drop', 'tap', 'left']).optional(),
  /** Its owner left: the name it had (it is not in the room any more). */
  was: text(40).optional(),
  /** Its owner is away, and the host holds the song from its start on: who serves it, under which id, and how much (0..1). */
  held: z.object({ sid: sidStr, owner: memberStr, share: z.number().min(0).max(1) }).optional(),
});
export type LibSource = z.infer<typeof SourceSchema>;
/** A song whose owner is away plays from what the host holds when that is all of it, or this much from its start. */
export const HELD_MIN_S = 30;
export const heldPlays = (s: Pick<LibSource, 'held'>, ms: number) => !!s.held && (s.held.share >= 1 || (s.held.share * ms) / 1000 >= HELD_MIN_S);
/** Nobody can play this copy now. */
export const outOfReach = (s: Pick<LibSource, 'away' | 'held'>, ms: number) => !!s.away && !heldPlays(s, ms);

/** One entry (one song) of the session library. */
export const LibRowSchema = z.object({
  /** The song's trackKey (artist | title | 4 s bucket), computed by the HOST from the row (not trusted from a member). */
  key: keyStr,
  title: text(300),
  artist: text(300),
  ft: feat,
  album: text(300).optional(),
  ms,
  /** Every copy shared into the session, in share order; owners = the distinct `owner`s. */
  src: z.array(SourceSchema).min(1).max(MAX_SOURCES),
});
export type LibRow = z.infer<typeof LibRowSchema>;

/** A song of a member's WHOLE library (a Whole search answer): not shared, so no sid and no bytes. */
export const WholeRowSchema = z.object({ key: keyStr, title: text(300), artist: text(300), ft: feat, album: text(300).optional(), ms, shared: z.boolean().optional() });
export type WholeRow = z.infer<typeof WholeRowSchema>;

export const FIND_MODES = ['added', 'whole'] as const;
export type FindMode = (typeof FIND_MODES)[number];
/** `out`: this song was taken out of the mix (it was replaced): it is not shared again by itself. */
export const REFUSALS = ['not-allowed', 'too-big', 'cap', 'full', 'dup', 'bad', 'out'] as const;
export type Refusal = (typeof REFUSALS)[number];
export const WHOLE_STATES = ['asking', 'on', 'denied', 'off'] as const;
export type WholeState = (typeof WHOLE_STATES)[number];

/* ---------------- member -> host ---------------- */
const Share = z.object({ t: z.literal('share'), v: z.literal(1), id: reqId, rows: z.array(ShareRowSchema).min(1).max(SHARE_BATCH) });
/** `all`: every song this member shared (sids then empty). */
const Unshare = z.object({ t: z.literal('unshare'), v: z.literal(1), id: reqId, sids: z.array(sidStr).max(UNSHARE_MAX), all: z.boolean().optional() });
const Page = z.object({ t: z.literal('page'), v: z.literal(1), id: reqId, rev, from: z.number().int().min(0).max(1_000_000), count: z.number().int().min(1).max(LIB_PAGE) });
const Find = z.object({ t: z.literal('find'), v: z.literal(1), id: reqId, q: z.string().min(1).max(100), mode: z.enum(FIND_MODES), member: memberStr.optional() });
const WReq = z.object({ t: z.literal('wreq'), v: z.literal(1), id: reqId, member: memberStr, on: z.boolean() });
const WAns = z.object({ t: z.literal('wans'), v: z.literal(1), from: memberStr, ok: z.boolean() });
/** WP-H: "ask to add": a song found in `member`'s library (Whole on): that member gets a card and shares it, or not. */
const WAdd = z.object({ t: z.literal('wadd'), v: z.literal(1), member: memberStr, key: keyStr, title: text(300) });
const WFound = z.object({ t: z.literal('wfound'), v: z.literal(1), id: reqId, songs: z.array(WholeRowSchema).max(LIB_FIND_MAX), more: z.boolean(), err: z.enum(['denied']).optional() });
const SndV = z.object({ t: z.literal('sndv'), v: z.literal(1), ref: SndRefSchema.shape.ref, ver: SndRefSchema.shape.ver });
/** WP-D: change the sound of `owner`'s songs (its ref) to `sound` (P11, decided on the host; answered with `ack`). */
/** `n` (rises at its sender, newest.ts): an older edit that arrives late changes nothing. */
const SndSet = z.object({ t: z.literal('sndset'), v: z.literal(1), id: reqId, n: rev, owner: memberStr, ref: SndRefSchema.shape.ref, sound: SoundSchema });
/** WP-D (F2): a source this member cannot play (its format, or the bytes did not match the row). */
export const UNP_WHY = UNPLAYABLE_WHY;
const Unp = z.object({ t: z.literal('unp'), v: z.literal(1), sid: sidStr, why: z.enum(UNP_WHY) });
/** WP-G: the state of songs this member shared. `here`: answered by an ack (took = the host still lists them, refused =
 *  it does not: share them again); `tap`: they wait for a permission on the owner's device; `gone` / `changed`: taken out. */
export const SRC_STATES = ['here', 'tap', 'gone', 'changed'] as const;
export type SrcState = (typeof SRC_STATES)[number];
const Src = z.object({ t: z.literal('src'), v: z.literal(1), id: reqId, n: rev, state: z.enum(SRC_STATES), sids: z.array(sidStr).min(1).max(UNSHARE_MAX) });
/** Songs it can name: a full mix, and second copies of its songs (about 18 000 characters). */
export const ONLY_MAX = 800;
/** The remote mix becomes these songs: every other one goes, whoever shared it (the host decides: "Clear" power). */
/** `rev`: the list its sender saw: a song shared after that stays (absent: every song counts). Answered by an ack. */
const Only = z.object({ t: z.literal('only'), v: z.literal(1), id: reqId, rev: rev.optional(), keep: z.array(sidStr).min(1).max(ONLY_MAX) });
/** Every song nobody can play now goes out of the mix ("Clear" power). Answered by an ack (`gone` = how many). */
const Tidy = z.object({ t: z.literal('tidy'), v: z.literal(1), id: reqId });
export const LibUpSchema = z.discriminatedUnion('t', [Share, Unshare, Page, Find, WReq, WAns, WAdd, WFound, SndV, SndSet, Unp, Src, Only, Tidy]).refine(fits, 'library message too large');
export type LibUp = z.infer<typeof LibUpSchema>;

/* ---------------- host -> member ---------------- */
const Head = z.object({
  t: z.literal('head'),
  v: z.literal(1),
  /** The newest head wins; the same one is sent again every RULES_REPEAT_MS (newest.ts). */
  n: rev.optional(),
  rev,
  total: z.number().int().min(0).max(1_000_000),
  /** This member may add songs from its device (P10, enforced on the host). */
  p10: z.boolean(),
  /** The host's caps (null = off, the default): bytes per song, songs waiting per member. */
  songMax: bytes.nullable(),
  waitingMax: z.number().int().min(1).max(1000).nullable(),
  /** This member's shared songs, and how many of them have not played yet. */
  shared: z.number().int().min(0),
  waiting: z.number().int().min(0),
  /** WP-D: this member may change a song's sound on its owner's device (P11, enforced on the host). */
  p11: z.boolean().optional(),
});
const Delta = z.object({
  t: z.literal('delta'),
  v: z.literal(1),
  /** Apply only on top of revision `from` (else page again). */
  from: rev,
  rev,
  total: z.number().int().min(0).max(1_000_000),
  /** Removed entries (keys). Applied first. */
  gone: z.array(keyStr).max(2000),
  /** Changed entries (in place). */
  upd: z.array(LibRowSchema).max(LIB_PAGE),
  /** New entries, appended at the end in this order. */
  add: z.array(LibRowSchema).max(LIB_PAGE),
});
const Ack = z.object({
  t: z.literal('ack'),
  v: z.literal(1),
  id: reqId,
  ok: z.boolean(),
  took: z.array(sidStr).max(UNSHARE_MAX),
  refused: z.array(z.object({ sid: sidStr, why: z.enum(REFUSALS), as: sidStr.optional() })).max(UNSHARE_MAX),
  /** The least power that would allow it (P10 for a share, P11 for a sound change). */
  need: z.enum(['P10', 'P11']).optional(),
  /** unshare: how many sources went. */
  gone: z.number().int().min(0).optional(),
});
const Rows = z.object({ t: z.literal('rows'), v: z.literal(1), id: reqId, rev, from: z.number().int().min(0), total: z.number().int().min(0), rows: z.array(LibRowSchema).max(LIB_PAGE) });
const Found = z.object({
  t: z.literal('found'),
  v: z.literal(1),
  id: reqId,
  q: text(100),
  mode: z.enum(FIND_MODES),
  member: memberStr.optional(),
  /** added: entries of the session library. */
  rows: z.array(LibRowSchema).max(LIB_FIND_MAX),
  /** whole: songs of that member's library. */
  songs: z.array(WholeRowSchema).max(LIB_FIND_MAX),
  more: z.boolean(),
  /** whole: Whole is not on for this member (asking / denied / off), it did not answer in time, or it left. */
  err: z.enum(['asking', 'denied', 'off', 'timeout', 'gone']).optional(),
});
const WAsk = z.object({ t: z.literal('wask'), v: z.literal(1), from: memberStr, name: text(40) });
const WAddAsk = z.object({ t: z.literal('wadd'), v: z.literal(1), from: memberStr, name: text(40), key: keyStr, title: text(300) });
const WStateM = z.object({ t: z.literal('wstate'), v: z.literal(1), member: memberStr, state: z.enum(WHOLE_STATES) });
const WFind = z.object({ t: z.literal('wfind'), v: z.literal(1), id: reqId, q: z.string().min(1).max(100), from: memberStr });
/** A member's sound settings changed (every device: a song it added may be playing). */
const SndN = z.object({ t: z.literal('sndn'), v: z.literal(1), member: memberStr, ver: SndRefSchema.shape.ver });
/** Songs of this member that were taken out of the mix (it was replaced): they are not shared again by themselves. */
const Out = z.object({ t: z.literal('out'), v: z.literal(1), sids: z.array(sidStr).min(1).max(UNSHARE_MAX) });
export const LibDownSchema = z.discriminatedUnion('t', [Out, SndN, Head, Delta, Ack, Rows, Found, WAsk, WAddAsk, WStateM, WFind]).refine(fits, 'library message too large');
export type LibDown = z.infer<typeof LibDownSchema>;
export type HeadMsg = z.infer<typeof Head>;
export type DeltaMsg = z.infer<typeof Delta>;
export type AckMsg = z.infer<typeof Ack>;
export type FoundMsg = z.infer<typeof Found>;

/* ---------------- member <-> owner: the owner's sound (Q1/Q3: every device plays the owner's sound) ---------------- */
const coverOf = text(KEY_MAX + 1).min(1);
const sec = z.number().min(0).max(24 * 3600);
const conf = z.number().min(0).max(1);
/** The names every version knows; a newer one goes along in `as`. */
const OLD_LABELS = ['intro', 'verse', 'chorus', 'bridge', 'build', 'drop', 'outro'] as const satisfies readonly SectionLabel[];
export type OldLabel = (typeof OLD_LABELS)[number];
/** What a song's sections, pins and skips need (analysis/model.ts, without its curves). */
const SlimAnalysis = z.object({
  dur: sec,
  bpm: z.number().min(0).max(1000),
  sections: z.array(z.object({ start: sec, end: sec, label: z.enum(OLD_LABELS), as: z.enum(SECTION_LABELS).optional().catch(undefined), group: text(4), loud: z.number().min(-200).max(200) })).max(64),
  hook: z.object({ start: sec, end: sec, conf }).nullable(),
  drops: z.array(z.object({ time: sec, conf, buildStart: sec.nullable() })).max(16),
  chorus: sec.nullable(),
  entry: z.object({ time: sec, kind: z.enum(['drop', 'chorus', 'start']), conf }),
  /** The catchy part (null: too short to have one; absent: not looked for), and the bar lines. */
  cat: z.object({ at: sec, end: sec.nullable(), /** The first time of it. */ f: z.tuple([sec, sec]).optional() }).nullable().optional(),
  bars: z.array(sec).max(250).optional(),
});
export const LibSndSchema = z
  .discriminatedUnion('t', [
    z.object({ t: z.literal('get'), v: z.literal(1), ref: SndRefSchema.shape.ref }),
    z.object({ t: z.literal('set'), v: z.literal(1), ref: SndRefSchema.shape.ref, ver: SndRefSchema.shape.ver, sound: SoundSchema, /** An allowed edit from the host: its number; the owner answers `sa`. */ n: rev.optional(), /** ...and who made it. */ by: memberStr.optional() }),
    z.object({ t: z.literal('sa'), v: z.literal(1), n: rev }),
    // Pictures (covers.ts): "send me these" / one small picture (null: the song has none). `of`: a sid of the remote mix,
    // or "|" + the trackKey of a song the asked device has. A device from before this ignores them.
    z.object({ t: z.literal('cg'), v: z.literal(1), of: z.array(coverOf).min(1).max(20) }),
    z.object({ t: z.literal('cv'), v: z.literal(1), of: coverOf, url: z.string().max(16_000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/).nullable() }),
    // Sections and lyrics (songInfo.ts): "what do you know about this shared song" / the answer (`a` null: not found yet).
    z.object({ t: z.literal('ig'), v: z.literal(1), of: sidStr, /** Its catchy part is needed: look for it. */ c: z.literal(true).optional() }),
    z.object({ t: z.literal('iv'), v: z.literal(1), of: sidStr, a: SlimAnalysis.nullable(), ly: LyricsSchema.optional() }),
  ])
  .refine(fits, 'sound message too large');
export type LibSnd = z.infer<typeof LibSndSchema>;

/** The JSON size of a message (what the e2e measures against the cap). */
export const sizeOf = (m: unknown) => JSON.stringify(m).length;
