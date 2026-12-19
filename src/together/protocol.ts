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

export const CONTROL_ACTIONS = ['play', 'pause', 'toggle', 'next', 'prev', 'seek'] as const;
export type ControlAction = (typeof CONTROL_ACTIONS)[number];
export const ControlSchema = z.object({ id: z.number().int().min(0), action: z.enum(CONTROL_ACTIONS), sec: z.number().min(0).max(24 * 3600).optional() });
export type ControlMessage = z.infer<typeof ControlSchema>;

export const AckSchema = z.object({ id: z.number().int().min(0), ok: z.boolean(), reason: z.enum(['not-allowed', 'nothing-loaded', 'bad-request']).optional() });
export type AckMessage = z.infer<typeof AckSchema>;

export const HelloSchema = z.object({ want: z.literal('all') });

