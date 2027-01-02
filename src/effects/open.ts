import { door } from '@/lib/door';

/** "Advanced Effects": the small, always-loaded opener; the page and its node editor load when it is asked for. */
const editor = door(() => import('./AdvancedEffects'));
/** False: it did not come (that is said). `theirs`: the effects of whoever added the playing session song, where the host allows it. */
export const openEffects = (near?: HTMLElement | null, theirs = false): Promise<boolean> => editor.open((m) => m.mountEffects(near ?? null, theirs));
