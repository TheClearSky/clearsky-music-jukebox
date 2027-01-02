import type { ZodType } from 'zod';
import { PARTS } from './parts/list';
import { CHANNELS, M12_CHANNELS, AckSchema, AnswerSchema, AskSchema, ControlSchema, CoverSchema, HelloSchema, LyricsSchema, NowSchema, RulesSchema } from './protocol';
import { LIB_CHANNELS, LibDownSchema, LibSndSchema, LibUpSchema } from './library/protocol';
import { SYNC_CHANNEL, SyncMsgSchema } from './library/timeline';
import { ByteMessageSchema } from './bytes/protocol';
import { PING, PingSchema } from './bytes/attach';
import { LOG_CHANNEL, LogMsgSchema } from './logShare';
import { TALK_CHANNEL, TalkMsgSchema } from './talk';
import { VER_CHANNEL, VerSchema } from './wire';

/** The app's own channels. Keep it complete: a test checks that every channel src opens is listed here. */
export const CORE_WIRE: Record<string, ZodType> = {
  [CHANNELS.now]: NowSchema,
  [CHANNELS.cover]: CoverSchema,
  [CHANNELS.lyrics]: LyricsSchema,
  [CHANNELS.ack]: AckSchema,
  [CHANNELS.ctl]: ControlSchema,
  [CHANNELS.hello]: HelloSchema,
  [M12_CHANNELS.rules]: RulesSchema,
  [M12_CHANNELS.ask]: AskSchema,
  [M12_CHANNELS.answer]: AnswerSchema,
  [LIB_CHANNELS.up]: LibUpSchema,
  [LIB_CHANNELS.down]: LibDownSchema,
  [LIB_CHANNELS.snd]: LibSndSchema,
  [SYNC_CHANNEL]: SyncMsgSchema,
  [PING]: PingSchema,
  'bytes (data channel)': ByteMessageSchema,
  [VER_CHANNEL]: VerSchema,
  [LOG_CHANNEL]: LogMsgSchema,
  [TALK_CHANNEL]: TalkMsgSchema,
};
/** Every message a session sends, by channel, those of the parts (parts/) too: what wire.test.ts fingerprints. */
export const WIRE: Record<string, ZodType> = { ...Object.assign({}, ...PARTS.map((p) => p.channels)), ...CORE_WIRE };
