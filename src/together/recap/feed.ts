import { z } from 'zod';

/**
 * What the other parts of a session know for the recap (M24, 3.3). They hand in facts and need not know the recap; with no
 * session, or no recap wanted, nobody listens. A wrong fact is dropped.
 */
const text = (n: number) => z.string().max(n);
const Extra = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('react'), sid: text(64), sec: z.number().min(0).max(86_400), from: text(64), what: text(16), n: z.number().int().min(1).max(20) }),
  z.object({ kind: z.literal('voice'), /** the room's total until now */ secs: z.number().min(0).max(1e6) }),
  z.object({ kind: z.literal('game'), game: text(40), name: text(40), at: z.number(), table: z.array(z.object({ who: text(64), name: text(40), points: text(24) })).max(50), line: text(120).optional() }),
]);
export type Extra = z.infer<typeof Extra>;
let hear: ((x: Extra) => void) | null = null;
export const recapFeed = {
  add(x: Extra): void {
    const r = hear && Extra.safeParse(x);
    if (r?.success) hear?.(r.data);
  },
  /** The running notebook. */
  use: (f: ((x: Extra) => void) | null) => void (hear = f),
};
