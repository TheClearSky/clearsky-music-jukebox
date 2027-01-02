import type { Note } from '@/together/recap/note';
import { closeDeck, openDeck } from '../Deck';
import { SessionShow } from './SessionShow';

/** The recap of a session (M24). */
export const show = (n: Note, near: HTMLElement | null) => openDeck(<SessionShow note={n} onClose={closeDeck} />, near);
