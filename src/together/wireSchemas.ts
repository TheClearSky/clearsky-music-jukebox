import type { ZodType } from 'zod';
import { CHANNELS, M12_CHANNELS, AckSchema, AnswerSchema, AskSchema, ControlSchema, CoverSchema, EditSchema, EnvSchema, FindSchema, FoundSchema, HelloSchema, LyricsSchema, NowSchema, PageReqSchema, QueueHeadSchema, RowsSchema, RulesSchema } from './protocol';
import { LIB_CHANNELS, LibDownSchema, LibSndSchema, LibUpSchema } from './library/protocol';
import { SYNC_CHANNEL, SyncMsgSchema } from './library/timeline';
import { ByteMessageSchema } from './bytes/protocol';
import { PING, PingSchema } from './bytes/attach';
import { VER_CHANNEL, VerSchema } from './wire';

/** Every message a session sends, by channel: what wire.test.ts fingerprints (keep it complete: a test checks that
 *  every `room.channel(` in src names a channel listed here). */
export const WIRE: Record<string, ZodType> = {
  [CHANNELS.now]: NowSchema,
  [CHANNELS.cover]: CoverSchema,
  [CHANNELS.lyrics]: LyricsSchema,
  [CHANNELS.env]: EnvSchema,
  [CHANNELS.ack]: AckSchema,
  [CHANNELS.ctl]: ControlSchema,
  [CHANNELS.hello]: HelloSchema,
  [M12_CHANNELS.rules]: RulesSchema,
  [M12_CHANNELS.q]: QueueHeadSchema,
  [M12_CHANNELS.page]: PageReqSchema,
  [M12_CHANNELS.rows]: RowsSchema,
  [M12_CHANNELS.find]: FindSchema,
  [M12_CHANNELS.found]: FoundSchema,
  [M12_CHANNELS.edit]: EditSchema,
  [M12_CHANNELS.ask]: AskSchema,
  [M12_CHANNELS.answer]: AnswerSchema,
  [LIB_CHANNELS.up]: LibUpSchema,
  [LIB_CHANNELS.down]: LibDownSchema,
  [LIB_CHANNELS.snd]: LibSndSchema,
  [SYNC_CHANNEL]: SyncMsgSchema,
  [PING]: PingSchema,
  'bytes (data channel)': ByteMessageSchema,
  [VER_CHANNEL]: VerSchema,
};
