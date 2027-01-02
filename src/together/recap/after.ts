import { toast } from '@/proto/kit';
import { openSession } from '@/recap/session/open';
import { answered } from '../leftover';
import { together } from '../sessionCore';
import type { Note } from './note';

const seen = () =>
  new Promise<void>((ok) => {
    if (!document.hidden) return ok();
    const on = () => document.hidden || (document.removeEventListener('visibilitychange', on), ok());
    document.addEventListener('visibilitychange', on);
  });
/** Something else has the person's attention: another session, or an open dialog. (Now Playing is a page, not a question.) */
const busy = () => together.get().role !== 'none' || together.get().busy || [...document.querySelectorAll('[aria-modal="true"]')].some((d) => !d.closest('.is-ghost') && !d.classList.contains('px-np'));

/** After the room is left and "Keep listening here?" is answered: the recap opens by itself, if nothing else is going on.
 *  It waits in Playlists either way. */
export async function showAfter(n: Note, left: Promise<void>): Promise<void> {
  await left;
  await answered();
  await seen();
  await new Promise((r) => setTimeout(r, 500)); // (the question goes first)
  if (busy()) return toast('The recap of your session is in Playlists');
  await openSession(n);
}
