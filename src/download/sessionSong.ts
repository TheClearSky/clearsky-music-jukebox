import { SoundSchema, type Sound } from '@/player/sound';
import type { SessionLibrary } from '@/together/library/attach';

/** "Download with effects" for a song of the session that this device does not have: its file, and the effects it plays with. */
type Lib = Pick<SessionLibrary, 'keepCopy' | 'soundOf' | 'nameOf' | 'me' | 'list'>;
/** The ref that asks a member for its sound as it is now (library/protocol.ts SND_NOW). */
const NOW = 'snd-now';

/** Null: this device's own sound counts (it added the song), or the other's is not known. */
export async function adderSound(lib: Lib | null, sid: string): Promise<{ sound: Sound; name: string } | null> {
  const src = lib?.list().rows.flatMap((r) => r.src).find((s) => s.sid === sid);
  const by = src?.by ?? src?.owner;
  if (!lib || !by || by === lib.me()) return null;
  const got = await lib.soundOf(by, NOW).catch(() => null);
  const p = got ? SoundSchema.safeParse(got.sound) : null;
  return p?.success ? { sound: p.data, name: lib.nameOf(by) || src?.was || 'Someone' } : null;
}

/** The whole original file, checked byte for byte. What has arrived stays, so trying again carries on. */
export async function sessionFile(lib: Lib | null, sid: string, signal: AbortSignal, onShare: (share: number) => void): Promise<File> {
  if (!lib) throw new Error('The session is over, and this device does not have the song.');
  let last = -1;
  const f = await lib.keepCopy(sid, (share) => {
    if (signal.aborted || share - last < 0.01) return;
    last = share;
    onShare(share);
  });
  return new File([f.blob], f.name, { type: f.blob.type });
}
