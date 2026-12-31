import { z } from 'zod';

/**
 * M10 Listen together: the messages between the two devices (pure; zod 4). Every channel is validated on both ends by
 * the peer-room library (`room.channel(name, schema)`), so a message that does not match is dropped, never applied.
 *
 *   host -> guests   jb.now    what is playing: song, position in host time, playing/paused, up next, sections, rules
 *   host -> guests   jb.cover  the playing song's cover as a small JPEG data URL (sent once per song, it is the big one)
 *   host -> guests   jb.lyrics the playing song's lyrics, ONCE per song (and again on hello, or when the host's own lyrics
 *                              view finds better ones): timed lines (seconds + text, no word timings) or plain text. The
 *                              guest picks the sung line itself from the position, so the line is in step with the
 *                              sound without a message per line.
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
export const CHANNELS = { now: 'jb.now', cover: 'jb.cover', lyrics: 'jb.lyrics', ack: 'jb.ack', ctl: 'jb.ctl', hello: 'jb.hello' } as const;

const text = (max: number) => z.string().max(max);

export const SectionSchema = z.object({ label: text(16), name: text(24), start: z.number().min(0), end: z.number().min(0) });
export type SharedSection = z.infer<typeof SectionSchema>;

export const REPEATS = ['off', 'all', 'one'] as const;
/** Shuffle and repeat of the list everyone hears. */
export type Modes = { shuffle: boolean; repeat: (typeof REPEATS)[number]; /** Catchy mode of the remote mix: when a song gives way (absent: a host that does not know it). */ catchy?: Catchy };
/** Off, at the end of the catchy part, or so many bars after it starts. */
export const CATCHY = ['off', 'end', 8, 16, 32] as const;
export type Catchy = (typeof CATCHY)[number];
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
  /** The newest `n` of this song's cover and lyrics (absent: the host has none to send). A guest without it asks again. */
  cn: z.number().int().min(0).optional(),
  ln: z.number().int().min(0).optional(),
});
export type NowMessage = z.infer<typeof NowSchema>;

/** A lyrics message stays below this many characters as JSON (the relays carry at most 64 KiB; the cover's cap). */
export const LYRICS_MAX_CHARS = 24_000;
export const LYRIC_TEXT_MAX = 160;
/** Rises with every new version of a state at its sender; the receiver keeps the highest (newest.ts). */
const version = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const LyricsSchema = z
  .object({
    n: version.optional(),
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

export const CoverSchema = z.object({ n: version.optional(), id: text(200), url: z.string().max(24_000).regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/).nullable() });
export type CoverMessage = z.infer<typeof CoverSchema>;


export const CONTROL_ACTIONS = ['play', 'pause', 'toggle', 'next', 'prev', 'seek', 'shuffle', 'repeat'] as const;
export type ControlAction = (typeof CONTROL_ACTIONS)[number];
/** A guest page's id on its requests: the host counts each (page, id) once (once.ts; an older app sends none). */
const pageStamp = z.string().regex(/^[a-z0-9]{4,16}$/).optional();
export const ControlSchema = z.object({ id: z.number().int().min(0), e: pageStamp, action: z.enum(CONTROL_ACTIONS), sec: z.number().min(0).max(24 * 3600).optional(), /** shuffle: on or off. */ on: z.boolean().optional(), /** repeat: which. */ mode: z.enum(REPEATS).optional() });
export type ControlMessage = z.infer<typeof ControlSchema>;

/** The host's answer to jb.ctl and (M12) jb.edit: see AckSchema at the end (one channel, one schema). */

export const HelloSchema = z.object({ want: z.literal('all') });


/* ---------------- M12 WP5: guest powers ---------------- */
/*
 *   host -> guest    jb.rules  this guest's powers (session rule + its exception), the cap, and its open / refused power
 *                              requests. Sent to each guest on its own on every change.
 *   guest -> host    jb.ask    "may I have power P?" (D3)
 *   host -> guest    jb.answer allowed (an exception for this guest) or not now
 * (2026-12-22, PROTO 4: jb.q / jb.page / jb.rows / jb.find / jb.found / jb.edit, the host's own queue as a guest's
 *  "remote playlist", are gone with the stream-only session: the remote mix is the session library's, library/protocol.ts.)
 * Every message is checked by its schema on arrival (the library drops what does not match), and every one stays
 * under REMOTE_MAX_CHARS as JSON (the relays carry at most 64 KiB; the cover's 24 000-character cap leaves room for
 * encryption and the envelope). Powers travel as strings: an unknown one (a newer host) is dropped by the guest.
 */
export const M12_CHANNELS = { rules: 'jb.rules', ask: 'jb.ask', answer: 'jb.answer' } as const;
export const REMOTE_MAX_CHARS = 24_000;

const powerStr = z.string().regex(/^P\d{1,2}$/);
/** A trackKey (artist | title | duration bucket, M11 WP5) can be ~3 000 characters (a long title + artist: words of up
 *  to 300 characters, '&' -> ' and '). The session library names songs by it VERBATIM (its KEY_MAX). */
export const TRACK_KEY_MAX = 3200;
const fits = <T,>(m: T) => JSON.stringify(m).length <= REMOTE_MAX_CHARS;

export const RulesSchema = z.object({
  v: z.literal(1),
  n: version.optional(),
  powers: z.array(powerStr).max(32),
  preset: z.enum(['listen', 'suggest', 'dj', 'all', 'custom']),
  /** This guest has its own exception (D4): its powers differ from the session rule. */
  exception: z.boolean(),
  cap: z.number().int().min(1).max(50).nullable(),
  /** This guest's songs waiting in the host's Added (always 0 since the host's own list is private, PROTO 4). */
  waiting: z.number().int().min(0),
  /** Powers this guest asked for that wait for the host / that the host said "Not now" to. */
  asked: z.array(powerStr).max(32),
  denied: z.array(powerStr).max(32),
});
export type RulesMessage = z.infer<typeof RulesSchema>;

export const AskSchema = z.object({
  id: z.number().int().min(0),
  power: powerStr,
  /** What the guest tried, in words, for the host's card ("play “X” now"). */
  what: text(200),
}).refine(fits, 'ask too large');
export type AskMessage = z.infer<typeof AskSchema>;
export const AnswerSchema = z.object({ id: z.number().int().min(0), power: powerStr, ok: z.boolean() });
export type AnswerMessage = z.infer<typeof AnswerSchema>;

/** jb.ack, the host's answer to a control (jb.ctl): refused with a reason, and `need`, the least power that allows it. */
export const AckSchema = z.object({
  id: z.number().int().min(0),
  ok: z.boolean(),
  reason: z.enum(['not-allowed', 'nothing-loaded', 'bad-request']).optional(),
  need: powerStr.optional(),
});
export type AckMessage = z.infer<typeof AckSchema>;
