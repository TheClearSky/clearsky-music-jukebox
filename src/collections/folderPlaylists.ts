import { useMemo } from 'react';
import { folderPlaylists, type FolderPlaylist } from '@/library/copies';
import { useLibrary } from '@/library/store';
import type { FolderPhrase } from '@/proto/filters/FilterModes';

/**
 * M11 WP5 folder playlists (2026-12-13: "every folder must display a system generated non temporary playlist on it" +
 * "sub folders dont get their own playlist"). One per LINKED folder, generated from the library every time it changes
 * (so a rescan updates it), never stored and never deletable: it lives exactly as long as the folder is linked. Opened
 * as the usual playlist page (`playlistsView.open({ kind: 'folder', id: folderId })`).
 */
export function useFolderPlaylists(): FolderPlaylist[] {
  const lib = useLibrary();
  return useMemo(() => folderPlaylists(lib.folders, lib.copies), [lib.folders, lib.copies]);
}

/**
 * Where folder playlists sit in the Playlists tab (picker round m11r1):
 *  after - their own "Folders" heading after Saved, before Recent temporary (the app's default)
 *  first - the "Folders" heading first, above the current temporary playlist and Saved
 *  strip - a slim strip of folder tabs across the top of the tab (index-card tabs), the decks below as before
 */
export type FolderPlace = 'after' | 'first' | 'strip';
/** `always`: the Folder phrase shows even with one folder and no sub-folders (picker boards, so every board shows it). */
export type FolderLook = { place: FolderPlace; phrase: FolderPhrase; always?: boolean };
/** The app's default until a pick: the existing pattern (a heading of cards like Saved) + the phrase after "from all my
 * music". One switch: change these two words (round m11r1 ids: a = after/end, b = first/lead, c = strip/line). */
export const APP_FOLDER_LOOK: FolderLook = { place: 'after', phrase: 'end' };
