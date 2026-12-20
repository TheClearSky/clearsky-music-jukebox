/** localStorage can be full or blocked (it is shared with every app on this address): the setting then holds for this page. */
export function saveLocal(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // not kept for the next visit
  }
}

let asked = false;
/** Ask the browser not to clear this app's storage when the disk runs low (likes, playlists and history live only
 * there). Once per visit, from the moment there is something to lose. */
export function keepStorage(): void {
  if (asked || typeof navigator === 'undefined' || !navigator.storage?.persist) return;
  asked = true;
  void navigator.storage.persisted().then((on) => on || navigator.storage.persist()).catch(() => {});
}
