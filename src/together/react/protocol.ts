import { z } from 'zod';

/**
 * Reactions of a session (M16): small drawn stamps that everybody sees.
 *
 *   member -> member  { t: 'r', e, i, l, at }   what was pressed in one moment: each stamp and how often. `e` is the page,
 *                                               `i` its number there (a copy counts once), `at` the session's clock
 *   host -> member    { t: 'no', n, r }         who may not react now. Each device leaves those people out by itself, for
 *                                               reactions go from person to person. `n` rises (newest.ts)
 *
 * Names of stamps only, never text or a character: nothing odd can be drawn. Nobody passes on the reaction of another.
 */
export const REACT_CHANNEL = 'jb.react';
export const KINDS = ['heart', 'flame', 'clap', 'laugh', 'wow', 'tear', 'note', 'star'] as const;
export type Kind = (typeof KINDS)[number];
export const WORDS: Record<Kind, string> = { heart: 'Heart', flame: 'Flame', clap: 'Clap', laugh: 'Laugh', wow: 'Wow', tear: 'Tear', note: 'Note', star: 'Star' };

export type Press = { k: Kind; c: number };
export const ReactMsgSchema = z.union([
  z.object({ t: z.literal('r'), e: z.string().regex(/^[a-z0-9]{4,16}$/), i: z.number().int().min(0).max(1e9), l: z.array(z.object({ k: z.enum(KINDS), c: z.number().int().min(1).max(20) })).min(1).max(KINDS.length), at: z.number().min(0).max(1e14) }),
  z.object({ t: z.literal('no'), n: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), r: z.array(z.string().max(64)).max(100) }),
]);
export type ReactMsg = z.infer<typeof ReactMsgSchema>;
