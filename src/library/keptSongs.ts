import { library, libraryStore, keyOfCopy, KEPT_ID } from './store';
import { trackId } from './search';
import { keepStorage } from '@/lib/keepStorage';

/**
 * Songs kept inside the app (this browser's private storage): what the user takes along when a session ends, or
 * downloads into a playlist. They are a linked folder like any other ("From sessions"), so they play, filter, sort and
 * share the same way; removing that folder deletes them.
 */
export type KeepSong = { /** The song as the session and the playlists know it. */ key: string; blob: Blob; name: string; /** What the session calls it (for a file without tags). */ title?: string; artist?: string };
export type KeepResult = { /** key -> its key in the library now (its own tags may say it a little differently). */ kept: Map<string, string>; failed: number; full: boolean };
export const NO_KEEP = 'This browser can’t keep songs inside the app';

/** A name the storage takes, and not one another song has. */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(-180) || 'song';
  const dot = clean.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ''];
  for (let n = 1; ; n++) {
    const s = n === 1 ? clean : `${stem} (${n})${ext}`;
    if (!taken.has(s.toLowerCase())) return s;
  }
}

let last: Promise<unknown> = Promise.resolve();
/** Write them, one call after the other, and read them into the library. Throws when this browser has no such storage. */
export function keepInApp(songs: readonly KeepSong[]): Promise<KeepResult> {
  const run = last.then(() => write(songs));
  last = run.catch(() => {});
  return run;
}

async function write(songs: readonly KeepSong[]): Promise<KeepResult> {
  const out: KeepResult = { kept: new Map(), failed: 0, full: false };
  if (!songs.length) return out;
  const dir = await library.keptDir();
  if (!dir) throw new Error(NO_KEEP);
  keepStorage();
  const taken = new Set<string>();
  for await (const n of (dir as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> }).keys()) taken.add(n.toLowerCase());
  const names = new Map<string, string>();
  for (const s of songs) {
    const name = freeName(s.name, taken);
    try {
      const fh = await dir.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      try {
        await w.write(s.blob);
        await w.close();
      } catch (e) {
        await w.abort().catch(() => {});
        throw e;
      }
      taken.add(name.toLowerCase());
      names.set(s.key, name);
    } catch (e) {
      await dir.removeEntry(name).catch(() => {}); // (never half a song)
      out.failed++;
      if (e instanceof DOMException && e.name === 'QuotaExceededError') out.full = true;
    }
  }
  if (!names.size) return out;
  const said = new Map(songs.map((s) => [s.key, s]));
  await library.linkKept(dir, new Map([...names].map(([key, name]) => [name, { key, title: said.get(key)?.title, artist: said.get(key)?.artist }])));
  for (const [key, name] of names) {
    const got = keyOfCopy(trackId({ folderId: KEPT_ID, fileKey: name }));
    if (got) out.kept.set(key, got);
    else out.failed++;
  }
  return out;
}

/** Is this song here and playable? */
export const isHere = (key: string) => libraryStore.get().tracks.some((t) => t.trackKey === key && !t.unplayable);
