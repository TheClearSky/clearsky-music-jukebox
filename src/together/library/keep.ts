import { downloadBaseName } from '@/download/naming';
import type { SessionBytes } from '../bytes/attach';
import type { LibRow, LibSource } from './protocol';
import { checkManifest, wholeHashOf } from './verify';

/**
 * M13 WP-H, "Keep a copy" (Q8 B): the whole ORIGINAL file of a session song, byte for byte, checked before it is saved.
 * The same three checks as playing it (verify.ts): the owner's manifest must be the row's, every block its hash, and the
 * whole file the row's SHA-256. A song this device shared, or already has, is read from its own file.
 */
export type KeptFile = { blob: Blob; name: string };
export class KeepError extends Error {
  constructor(readonly why: 'away' | 'stalled' | 'mismatch' | 'failed') {
    super(KEEP_TEXT[why]);
  }
}
export const KEEP_TEXT = {
  away: 'The device that has it is away',
  stalled: 'It stopped arriving',
  mismatch: 'The file that arrived was not the song that was shared',
  failed: 'It could not be fetched',
} as const;

const EXT_OF_CONTAINER: Record<string, string> = { mpeg: 'mp3', mp4: 'm4a', adts: 'aac', ogg: 'ogg', webm: 'webm', flac: 'flac', wav: 'wav' };
const EXT_OF_MIME: Record<string, string> = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/webm': 'webm', 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav' };

/** "Paper Lanterns - The Example Band.opus": the tags as the name (the owner's file name never travels), the real format. */
export function keptFileName(row: Pick<LibRow, 'title' | 'artist'>, src: Pick<LibSource, 'mime' | 'codec' | 'container'>): string {
  const ext = (src.codec === 'opus' && src.container !== 'webm' && 'opus') || EXT_OF_CONTAINER[src.container ?? ''] || EXT_OF_MIME[src.mime.split(';')[0].trim().toLowerCase()] || 'audio';
  return `${downloadBaseName(row)}.${ext}`;
}

/** Nothing new arrived for this long: give up (the bytes that are here stay, so trying again carries on). */
export const KEEP_STALL_MS = 45_000;

export async function originalFile(row: LibRow, src: LibSource, o: { own: Blob | null; bytes: Pick<SessionBytes, 'open' | 'whole' | 'hub'> | null; onProgress?: (share: number) => void; stallMs?: number }): Promise<KeptFile> {
  const name = keptFileName(row, src);
  const good = async (blob: Blob) => {
    if (blob.size !== src.size || (await wholeHashOf(blob)) !== src.hash) throw new KeepError('mismatch');
    return { blob: blob.slice(0, blob.size, src.mime), name };
  };
  if (o.own) return good(o.own);
  const { bytes } = o;
  if (!bytes) throw new KeepError('failed');
  const stallMs = o.stallMs ?? KEEP_STALL_MS;
  let seen = -1;
  let at = Date.now();
  let timer: ReturnType<typeof setInterval> | undefined;
  const stalled = new Promise<never>((_, no) => {
    timer = setInterval(() => {
      const st = bytes.hub.fetcher.stats(src.sid);
      const held = st?.bytes ?? 0;
      if (held !== seen) ((seen = held), (at = Date.now()));
      if (st?.size) o.onProgress?.(Math.min(1, (st.held ?? 0) / Math.max(1, st.blocks ?? 1)));
      if (Date.now() - at > stallMs) no(new KeepError('stalled'));
    }, 250);
  });
  try {
    const blob = await Promise.race([
      (async () => {
        const m = await bytes.open(src.sid, src.owner);
        if (!(await checkManifest(m, src)).ok) throw new KeepError('mismatch');
        return bytes.whole(src.sid);
      })(),
      stalled,
    ]);
    return await good(blob);
  } catch (e) {
    throw e instanceof KeepError ? e : new KeepError('failed');
  } finally {
    clearInterval(timer);
  }
}
