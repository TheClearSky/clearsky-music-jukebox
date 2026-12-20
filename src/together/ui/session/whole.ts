import { viewTrack } from '@/player/sessionTrack';
import { toast, type Track } from '@/proto/kit';
import type { WholeRow } from '../../library/protocol';
import { sessionLib } from '../../sessionLib';

/** M13 WP-H: a song found in a member's whole library that is not in the session: a row like any other, but the only thing
 *  to do with it is to ask that member to share it. Its `fileKey` carries who. */
const MARK = 'whole:';
export const wholeTrack = (member: string, name: string, s: WholeRow): Track =>
  viewTrack({ sid: `${MARK}${member}:${s.key}`, trackKey: s.key, title: s.title, artist: s.artist, album: s.album ?? null, durationMs: s.ms, owner: member, ownerName: name, size: 0, mime: '', codec: null, hash: '', snd: { ref: '', ver: 0 } });
export function wholeOf(t: Track): { member: string; name: string } | null {
  if (!t.fileKey.startsWith(MARK)) return null;
  const member = t.fileKey.slice(MARK.length).split(':')[0];
  return { member, name: sessionLib.get()?.nameOf(member) || 'them' };
}
export function askToAdd(member: string, name: string, s: { key: string; title: string }) {
  const ok = sessionLib.get()?.askToAdd(member, s);
  toast(ok ? `Asked ${name} to share “${s.title}”` : 'That did not go through');
}
