import { z } from 'zod';
import { door } from '@/lib/door';
import { featurePrefs } from '@/prefs/feature';
import type { Note } from '@/together/recap/note';

/** After a session: show its recap, only keep it, or write nothing down at all. */
export const recapPrefs = featurePrefs('recap', { after: z.enum(['show', 'keep', 'off']).default('show') });
/** The cards, the awards and the picture wait behind it. */
export const recapDoor = door(() => import('./recap.door'));
export const openSession = (n: Note, near: HTMLElement | null = null) => recapDoor.open((m) => m.show(n, near));
