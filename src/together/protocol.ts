import { z } from 'zod';

/**
 * M10 Listen together: the messages between the two devices (pure; zod 4). Every channel is validated on both ends by
 * the peer-room library (`room.channel(name, schema)`), so a message that does not match is dropped, never applied.
 *
 *   host -> guests   jb.now    what is playing: song, position in host time, playing/paused, up next, sections, rules
 *   host -> guests   jb.cover  the playing song's cover as a small JPEG data URL (sent once per song, it is the big one)
 *   host -> guests   jb.lyrics the playing song's lyrics, ONCE per song (and again on hello, or when the host's own lyrics
 *                              view finds better ones): timed lines (seconds + text, no word timings) or plain text. The
 *                              guest picks the sung line itself from the position it HEARS (host position minus the
 *                              measured delay), so the line is in step with the sound without a message per line.
 *   host -> guests   jb.env    the loudness envelope the host is sending (the delay measurement's fallback, used only
 *                              when the connection's stats are not available)
 *   host -> guest    jb.ack    the answer to a control request (applied, or refused and why)
 *   guest -> host    jb.ctl    a control request: play / pause / next / previous / seek
 *   guest -> host    jb.hello  "send me everything" (on joining and after a reconnect)
 *
 * The host ending the session is the library's `leave({ end: true })` (a signed bye), not a message of ours.
 *
 * Over a direct path delivery is reliable and ordered; over the relay bus it is best effort, so `jb.now` carries a
 * sequence number and the guest keeps only the newest. Messages stay far below the relays' 64 KiB cap (the cover is
 * capped at 24 000 characters).
 */
export const CHANNELS = { now: 'jb.now', cover: 'jb.cover', lyrics: 'jb.lyrics', env: 'jb.env', ack: 'jb.ack', ctl: 'jb.ctl', hello: 'jb.hello' } as const;

const text = (max: number) => z.string().max(max);

export const SectionSchema = z.object({ label: text(16), name: text(24), start: z.number().min(0), end: z.number().min(0) });
export type SharedSection = z.infer<typeof SectionSchema>;

export const REPEATS = ['off', 'all', 'one'] as const;
/** Shuffle and repeat of the list everyone hears. */
export type Modes = { shuffle: boolean; repeat: (typeof REPEATS)[number] };
export const NowSchema = z.object({
  v: z.literal(1),
  /** Increases with every message from this host session; the guest ignores anything older than what it has. */
  seq: z.number().int().min(0),
  /** null: nothing is loaded on the host. */
  track: z
    .object({
      /** A stable id for the song on the host (its track key): the cover message names it. */
      id: text(200),
      title: text(300),
      artist: text(300),
      album: text(300).optional(),
      durationSec: z.number().min(0).max(24 * 3600),
      /** The cover's colours (the host's safe palette), so the card is tinted before the cover arrives. */
      tint: z.object({ accent: text(32), deep: text(32) }).optional(),
    })
    .nullable(),
  playing: z.boolean(),
  /** Seconds into the song at host time `at`. */
  position: z.number().min(0),
  /** The host's clock (Date.now() on the host) when `position` was read. */
  at: z.number(),
  /** Playback speed (the Sound card's speed effect): seconds of song per second of time. */
  rate: z.number().min(0.25).max(4),
  /** The next few songs in the host's queue (titles only). */
  upNext: z.array(z.object({ title: text(300), artist: text(300) })).max(8),
  /** The song's sections when the host has measured them (M9), else empty. */
  sections: z.array(SectionSchema).max(64),
  /** The host's "Let guests control" switch. */
  allowControl: z.boolean(),
  /** The host's display name (shown as "Listening with …"). */
  host: text(40),
  /** false: the host's audio is not being sent yet (its sound chain is made by its first Play). Absent = sending. */
  sending: z.boolean().optional(),
  /** The host's page reloaded and its browser waits for a tap before it can send sound again. */
  reloaded: z.boolean().optional(),
  /** Shuffle and repeat of the host's list (absent: a host from before this; its keys are then not shown). */
  modes: z.object({ shuffle: z.boolean(), repeat: z.enum(REPEATS) }).optional(),
  /** `track` only sits in the host's player from an earlier visit: nobody has heard it in this session. */
  quiet: z.boolean().optional(),
  /** How often a guest's Play could not start here because the host's browser or folder waits for a tap. */
  tap: z.number().int().min(0).optional(),
});
export type NowMessage = z.infer<typeof NowSchema>;

/** A lyrics message stays below this many characters as JSON (the relays carry at most 64 KiB; the cover's cap). */
export const LYRICS_MAX_CHARS = 24_000;
export const LYRIC_TEXT_MAX = 160;
export const LyricsSchema = z
  .object({
    /** The song it belongs to (the now-playing message's `track.id`). */
    id: text(200),
    kind: z.enum(['synced', 'plain', 'instrumental', 'none']),
    /** synced: the lines in time order (`t` seconds into the song); an empty text is a pause. */
    lines: z.array(z.object({ t: z.number().min(0).max(24 * 3600), text: text(LYRIC_TEXT_MAX) })).max(800),
    /** plain: the words, not timed. */
    plain: text(LYRICS_MAX_CHARS).optional(),
    /** Auto-transcribed on the host's device (may be wrong). */
    auto: z.boolean().optional(),
  })
  .refine((m) => JSON.stringify(m).length <= LYRICS_MAX_CHARS, 'lyrics message too large');
export type LyricsMessage = z.infer<typeof LyricsSchema>;

export const CoverSchema = z.object({ id: text(200), url: z.string().max(24_000).regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/).nullable() });
export type CoverMessage = z.infer<typeof CoverSchema>;

/** The host's send-side loudness, resampled to a fixed step: `v[i]` is the level at host time `t0 + i * step`. */
export const EnvSchema = z.object({ t0: z.number(), step: z.number().min(5).max(100), v: z.array(z.number().min(0).max(255)).min(8).max(400) });
export type EnvMessage = z.infer<typeof EnvSchema>;

export const CONTROL_ACTIONS = ['play', 'pause', 'toggle', 'next', 'prev', 'seek', 'shuffle', 'repeat'] as const;
export type ControlAction = (typeof CONTROL_ACTIONS)[number];
/** A guest page's id on its requests: the host counts each (page, id) once (once.ts; an older app sends none). */
const pageStamp = z.string().regex(/^[a-z0-9]{4,16}$/).optional();
export const ControlSchema = z.object({ id: z.number().int().min(0), e: pageStamp, action: z.enum(CONTROL_ACTIONS), sec: z.number().min(0).max(24 * 3600).optional(), /** shuffle: on or off. */ on: z.boolean().optional(), /** repeat: which. */ mode: z.enum(REPEATS).optional() });
export type ControlMessage = z.infer<typeof ControlSchema>;

/** The host's answer to jb.ctl and (M12) jb.edit: see AckSchema at the end (one channel, one schema). */

export const HelloSchema = z.object({ want: z.literal('all') });


/* ---------------- M12 WP4 + WP5: the remote queue, search, guest powers ---------------- */
/*
 *   host -> guest    jb.rules  this guest's powers (session rule + its exception), the cap, its waiting songs, and its
 *                              open / refused power requests. Sent to each guest on its own on every change.
 *   host -> guests   jb.q      the host's queue changed: revision, total rows, the parts' sizes, the first rows.
 *   guest -> host    jb.page   "rows from..count of revision rev" (the remote playlist loads page by page as it scrolls)
 *   host -> guest    jb.rows   the answer: rows from `from` (fewer when the message budget is reached)
 *   guest -> host    jb.find   search the host's whole library (guests with an add power, D1b)
 *   host -> guest    jb.found  up to 30 songs (empty + `refused` without an add power)
 *   guest -> host    jb.edit   a queue change (add / next / now / many / remove / move / replace / clear); answered
 *                              with jb.ack (reason `cap`, `not-found`, `not-allowed` + `need`: the least power)
 *   guest -> host    jb.ask    "may I have power P?" (D3), with the edit that needed it (run when allowed)
 *   host -> guest    jb.answer allowed (an exception for this guest) or not now
 * Every message is checked by its schema on arrival (the library drops what does not match), and every one stays
 * under REMOTE_MAX_CHARS as JSON (the relays carry at most 64 KiB; the cover's 24 000-character cap leaves room for
 * encryption and the envelope). Powers travel as strings: an unknown one (a newer host) is dropped by the guest.
 */
export const M12_CHANNELS = { rules: 'jb.rules', q: 'jb.q', page: 'jb.page', rows: 'jb.rows', find: 'jb.find', found: 'jb.found', edit: 'jb.edit', ask: 'jb.ask', answer: 'jb.answer' } as const;
export const REMOTE_MAX_CHARS = 24_000;
/** Rows per page a guest asks for (the host may send fewer to stay under the budget). */
export const PAGE_ROWS = 40;
/** Search results at most (D1 example: "≤ 30 results"). */
export const FIND_MAX = 30;

const powerStr = z.string().regex(/^P\d{1,2}$/);
/** A trackKey (artist | title | duration bucket, M11 WP5) can be ~3 000 characters (a long title + artist: words of up
 *  to 300 characters, '&' -> ' and '). Rows and edits name songs by it VERBATIM, so it is capped as the session
 *  library's KEY_MAX (M13 fix: it was 200, and a cut key never matched its song again). Messages stay under
 *  REMOTE_MAX_CHARS (pageOf packs fewer rows when keys are long). */
export const TRACK_KEY_MAX = 3200;
const keyStr = text(TRACK_KEY_MAX);
const fits = <T,>(m: T) => JSON.stringify(m).length <= REMOTE_MAX_CHARS;

export const RowSchema = z.object({
  /** The song's identity on the host (its trackKey, M11 WP5): every edit names songs by it. */
  key: keyStr,
  title: text(300),
  artist: text(300),
  dur: z.number().min(0).max(24 * 3600),
  /** now: the playing song · again: replays after Previous · added: Added (by the host or a guest) · list: the List ·
   *  lib: a search result */
  part: z.enum(['now', 'again', 'added', 'list', 'lib']),
  /** A guest added it (D5 name tag). */
  by: text(40).optional(),
  /** Search results: it is in the queue already (adding it moves it, D6 C). */
  queued: z.boolean().optional(),
});
export type RemoteRow = z.infer<typeof RowSchema>;

export const RulesSchema = z.object({
  v: z.literal(1),
  powers: z.array(powerStr).max(32),
  preset: z.enum(['listen', 'suggest', 'dj', 'all', 'custom']),
  /** This guest has its own exception (D4): its powers differ from the session rule. */
  exception: z.boolean(),
  cap: z.number().int().min(1).max(50).nullable(),
  /** This guest's songs waiting in Added now. */
  waiting: z.number().int().min(0),
  /** Powers this guest asked for that wait for the host / that the host said "Not now" to. */
  asked: z.array(powerStr).max(32),
  denied: z.array(powerStr).max(32),
});
export type RulesMessage = z.infer<typeof RulesSchema>;

export const QueueHeadSchema = z
  .object({
    /** Changes with every queue change; pages of an older revision are thrown away. */
    rev: z.number().int().min(0),
    total: z.number().int().min(0).max(1_000_000),
    /** The List's name (the host's "Playing from"). */
    label: text(120),
    counts: z.object({ now: z.number().int().min(0).max(1), again: z.number().int().min(0), added: z.number().int().min(0), list: z.number().int().min(0) }),
    /** The first rows (as many as fit), so a guest sees the top without asking. */
    head: z.array(RowSchema).max(PAGE_ROWS),
  })
  .refine(fits, 'queue head too large');
export type QueueHeadMessage = z.infer<typeof QueueHeadSchema>;

export const PageReqSchema = z.object({ id: z.number().int().min(0), rev: z.number().int().min(0), from: z.number().int().min(0).max(1_000_000), count: z.number().int().min(1).max(PAGE_ROWS) });
export type PageReqMessage = z.infer<typeof PageReqSchema>;
export const RowsSchema = z
  .object({ id: z.number().int().min(0), rev: z.number().int().min(0), from: z.number().int().min(0), total: z.number().int().min(0), rows: z.array(RowSchema).max(PAGE_ROWS) })
  .refine(fits, 'rows page too large');
export type RowsMessage = z.infer<typeof RowsSchema>;

export const FindSchema = z.object({
  id: z.number().int().min(0),
  q: z.string().min(1).max(100),
  /** Q10 (ANSWERS-2026-12-19, for M13): 'whole' = the host's whole library. 'added' (songs shared into a session)
   *  comes with the session library; a mode this host does not know is dropped. */
  mode: z.enum(['whole']).optional(),
});
export type FindMessage = z.infer<typeof FindSchema>;
export const FoundSchema = z
  .object({ id: z.number().int().min(0), q: text(100), songs: z.array(RowSchema).max(FIND_MAX), more: z.boolean(), refused: z.boolean().optional() })
  .refine(fits, 'search answer too large');
export type FoundMessage = z.infer<typeof FoundSchema>;

export const EditSchema = z.object({
  id: z.number().int().min(0),
  e: pageStamp,
  op: z.enum(['add', 'next', 'now', 'many', 'remove', 'move', 'replace', 'clear']),
  keys: z.array(keyStr).max(200),
  /** move: rows up (negative) or down (positive), inside the song's own part. */
  by: z.number().int().min(-1000).max(1000).optional(),
}).refine(fits, 'edit too large');
export type EditMessage = z.infer<typeof EditSchema>;

export const AskSchema = z.object({
  id: z.number().int().min(0),
  power: powerStr,
  /** What the guest tried, in words, for the host's card ("play “X” now"). */
  what: text(200),
  /** The edit that needed it: the host runs it when it allows the power. */
  edit: EditSchema.optional(),
}).refine(fits, 'ask too large');
export type AskMessage = z.infer<typeof AskSchema>;
export const AnswerSchema = z.object({ id: z.number().int().min(0), power: powerStr, ok: z.boolean(), /** the edit ran */ applied: z.boolean().optional() });
export type AnswerMessage = z.infer<typeof AnswerSchema>;

/** jb.ack, the host's answer to a control (jb.ctl) or a queue edit (jb.edit; ids come from one counter on the guest).
 *  M12 adds the reasons `cap` / `not-found`, `need` and the outcome counts (an older guest drops an ack it cannot read). */
export const AckSchema = z.object({
  id: z.number().int().min(0),
  ok: z.boolean(),
  reason: z.enum(['not-allowed', 'nothing-loaded', 'bad-request', 'cap', 'not-found']).optional(),
  need: powerStr.optional(),
  /** What happened, for the guest's toast: songs added, moved (already waiting), already playing. */
  added: z.number().int().min(0).optional(),
  moved: z.number().int().min(0).optional(),
  playing: z.number().int().min(0).optional(),
});
export type AckMessage = z.infer<typeof AckSchema>;
