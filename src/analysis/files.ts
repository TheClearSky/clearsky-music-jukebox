import { folderPermission } from '@theclearsky/easy-folder-management-ui';
import type { Track } from '@/library/model';
import { libraryStore, sessionFiles } from '@/library/store';

/**
 * Read a track's file for analysis or for the label page. `prompt: false` (the background queue) never asks for the
 * folder permission: it returns null when the permission is not already granted. `prompt: true` must run inside a
 * click (browsers need a user gesture to show the prompt).
 */
export async function readTrackFile(t: Track, opts: { prompt: boolean }): Promise<File | null> {
  const session = sessionFiles.get(t.folderId)?.get(t.fileKey);
  if (session) return session;
  const folder = libraryStore.get().folders.find((f) => f.id === t.folderId);
  if (!folder?.handle) return null;
  let state = await folderPermission(folder.handle, false, 'read');
  if (state !== 'granted' && opts.prompt) state = await folderPermission(folder.handle, true, 'read');
  if (state !== 'granted') return null;
  const parts = t.fileKey.split('/');
  let dir: FileSystemDirectoryHandle = folder.handle;
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
  return (await dir.getFileHandle(parts[parts.length - 1])).getFile();
}
