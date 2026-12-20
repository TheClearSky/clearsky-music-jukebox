/** sessionStorage: a code from an invite link, kept for the Join form (never joins by itself). A tiny module so the
 *  /listen route can store it without pulling Listen together into the entry chunk. */
export const PENDING_KEY = 'clearsky-music-jukebox-together-pending';

/** sessionStorage: this tab's session, for a reload. */
export const SAVE_KEY = 'clearsky-music-jukebox-together-v1';
/** A reload brings this tab's session back (it tries: the page of the remote mix may open right away). */
export function willResume(): boolean {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(SAVE_KEY) !== null;
  } catch {
    return false;
  }
}
