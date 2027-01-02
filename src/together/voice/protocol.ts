import { z } from 'zod';

/**
 * Voice chat of a session (M16). The sound itself goes from person to person on the connection that is there.
 *
 *   member -> member  { t: 'st', n, on, mu, p, q }   in voice or not, muted, talking or singing (then the music is not
 *                                                    lowered), and `q`: how much voice this device can take now (songs
 *                                                    come first). At each change and every 5 s while in voice
 *   host -> member    { t: 'no', n, v }              who may not talk (noList.ts)
 *
 * `n` rises (newest.ts). Nobody passes on the state of another; who talks is not said, each device hears it.
 */
export const VOICE_CHANNEL = 'jb.voice';
export const VoiceMsgSchema = z.union([
  z.object({ t: z.literal('st'), n: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), on: z.enum(['off', 'listen', 'talk']), mu: z.boolean(), p: z.enum(['talk', 'sing']), q: z.enum(['full', 'low', 'none']) }),
  z.object({ t: z.literal('no'), n: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), v: z.array(z.string().max(64)).max(100) }),
]);
export type VoiceMsg = z.infer<typeof VoiceMsgSchema>;
export type St = Omit<Extract<VoiceMsg, { t: 'st' }>, 't' | 'n'>;
export type Q = St['q'];
