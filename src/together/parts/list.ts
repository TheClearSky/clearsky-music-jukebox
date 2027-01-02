import { setPeoplePowers } from '../powers';
import { inEndOrder, type SessionPart } from './part';

/** Loaded when a Together surface opens or a session starts (session.ts loadTogetherLib), never with the page: import it only
 *  lazily, or every visitor gets every part.
 *
 *  Every part in this folder, first to end first. A folder without parts (or a copy of the app without some) is fine. */
export const PARTS: readonly SessionPart[] = inEndOrder(Object.values(import.meta.glob<SessionPart>('./*.part.ts', { eager: true, import: 'default' })));
setPeoplePowers(PARTS.flatMap((p) => p.powers ?? []));
