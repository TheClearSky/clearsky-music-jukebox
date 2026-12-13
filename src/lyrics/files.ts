import { folderPermission } from '@theclearsky/easy-folder-management-ui';
import type { Track } from '@/library/model';
import { libraryStore, sessionFiles } from '@/library/store';
import { sidecarKeys } from './sources';
import type { EmbeddedLyrics } from './embedded';
import type { EmbeddedReply, EmbeddedRequest } from './embedded.worker';

/**
 * File access for lyrics. Never shows a permission prompt (lyrics load in the background): with no granted folder
 * permission and no "this visit" files, local sources are skipped and the cache answers.
 */
async function folderDir(t: Track): Promise<FileSystemDirectoryHandle | null> {
  const folder = libraryStore.get().folders.find((f) => f.id === t.folderId);
  if (!folder?.handle) return null;
  try {
    if ((await folderPermission(folder.handle, false, 'read')) !== 'granted') return null;
  } catch {
    return null;
  }
  let dir: FileSystemDirectoryHandle = folder.handle;
  for (const p of t.fileKey.split('/').slice(0, -1)) dir = await dir.getDirectoryHandle(p);
  return dir;
}

/** True when this track's folder can be read right now without asking. */
export async function canReadFiles(t: Track): Promise<boolean> {
  if (sessionFiles.get(t.folderId)?.has(t.fileKey)) return true;
  return (await folderDir(t).catch(() => null)) !== null;
}

export async function readAudioFile(t: Track): Promise<File | null> {
  const session = sessionFiles.get(t.folderId)?.get(t.fileKey);
  if (session) return session;
  const dir = await folderDir(t).catch(() => null);
  if (!dir) return null;
  try {
    return await (await dir.getFileHandle(t.fileKey.split('/').pop()!)).getFile();
  } catch {
    return null;
  }
}

/** The sidecar "Song.lrc" text, '' when the folder is readable but there is none, null when it cannot be read. */
export async function readSidecar(t: Track): Promise<string | null> {
  const session = sessionFiles.get(t.folderId);
  if (session) {
    for (const k of sidecarKeys(t.fileKey)) {
      const f = session.get(k);
      if (f) return f.text();
    }
    return '';
  }
  const dir = await folderDir(t).catch(() => null);
  if (!dir) return null;
  for (const k of sidecarKeys(t.fileKey)) {
    try {
      return await (await (await dir.getFileHandle(k.split('/').pop()!)).getFile()).text();
    } catch {
      // not this spelling
    }
  }
  return '';
}

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (r: EmbeddedReply) => void>();
let idleTimer: ReturnType<typeof setTimeout> | undefined;

/** Lyrics tags inside the file, read in a worker (kept warm for 30 s between songs). */
export function readEmbedded(file: Blob): Promise<EmbeddedLyrics> {
  if (!worker) {
    worker = new Worker(new URL('./embedded.worker.ts', import.meta.url), { type: 'module', name: 'lyrics-tags' });
    worker.onmessage = (e: MessageEvent<EmbeddedReply>) => {
      pending.get(e.data.id)?.(e.data);
      pending.delete(e.data.id);
    };
    worker.onerror = () => {
      for (const [id, done] of pending) done({ id, ok: false, error: 'The lyrics reader stopped.' });
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  }
  clearTimeout(idleTimer);
  const id = nextId++;
  return new Promise<EmbeddedLyrics>((resolve, reject) => {
    pending.set(id, (r) => {
      idleTimer = setTimeout(() => {
        if (!pending.size) (worker?.terminate(), (worker = null));
      }, 30_000);
      if (r.ok) resolve(r.lyrics);
      else reject(new Error(r.error));
    });
    worker!.postMessage({ id, file } satisfies EmbeddedRequest);
  });
}
