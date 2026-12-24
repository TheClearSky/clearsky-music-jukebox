import { collections } from '@/collections/collections';
import { openDownload } from '@/download/open';
import type { Track } from '@/library/model';
import { libraryStore } from '@/library/store';
import { openAddToPlaylist, toast } from '@/proto/kit';
import { SESSION_FOLDER } from '@/player/sessionTrack';
import type { SessionLibrary } from '../../library/attach';
import { remoteApi } from '../../remote';
import { sessionLib, type MenuLine, type SessionUi } from '../../sessionLib';
import { askFirst } from '../AskDialog';
import { runShare, shareLine } from '../../library/shareFlow';
import { askToAdd, wholeOf } from './whole';

/**
 * M13 WP-H: what the session library adds to the normal song menu ("..."), and the actions behind it (the session page
 * uses the same ones). Loaded with the session library, so with the flag off the menu has nothing new.
 *   a library song   "Play next for everyone", "Add to remote queue", "Add to remote mix" (P10) or "Take out of remote mix"
 *   a session song   Play next / Add to end (the session's queue), Like, Keep a copy (Q8 B) next to "Download with
 *                    effects…" (which needs the file here), and "Stop sharing" for this device's own
 */
const hostName = (lib: SessionLibrary) => lib.people().find((p) => p.host)?.name || 'The host';

/** D3: a power is missing: say so, and offer to ask the host. */
export function offerAsk(lib: SessionLibrary, what: string) {
  toast(`${hostName(lib)} hasn’t allowed adding songs`, { label: 'Ask', run: () => void remoteApi().ask('P10', what) });
}

/** Same song in this device's own library, if it has one. */
export const ownTrack = (trackKey: string): Track | null => libraryStore.get().tracks.find((t) => t.trackKey === trackKey && !t.unplayable) ?? null;

/** A guest that just joined does not know its powers until the host's first word: wait for it instead of saying "no". */
function whenKnown(lib: SessionLibrary, run: () => void) {
  const stop = () => (off(), clearTimeout(t));
  const t = setTimeout(() => (stop(), toast(`Waiting for ${hostName(lib)}’s device`)), 6000);
  const off = lib.subscribe(() => lib.head() && (stop(), run()));
}

export function openShare(songs: readonly Track[] | null = null, from: HTMLElement | null = null) {
  const lib = sessionLib.get();
  if (!lib) return;
  if (!lib.isHost && !lib.head()) return whenKnown(lib, () => openShare(songs, from)); // (just joined)
  if (!lib.may('P10')) return offerAsk(lib, songs?.length === 1 ? `add “${songs[0].title}” from their device` : 'add songs from their device');
  void import('./ShareDialog').then((m) => m.mountShare(songs, from));
}

/** Songs at most in one go (a whole library would be read and hashed for nothing). */
export const MIX_MAX = 200;
const adding = new Set<string>();
/** This device's songs into the remote mix, and then (if asked) into the remote queue. One tap once sharing was agreed to:
 *  the dialog only asks the first time, or shows progress for many songs. */
export function addToRemote(songs: readonly Track[], then: null | 'next' | 'end', from: HTMLElement | null) {
  const lib = sessionLib.get();
  if (!lib || !songs.length) return;
  if (!lib.isHost && !lib.head()) return whenKnown(lib, () => addToRemote(songs, then, from));
  const title = songs.length === 1 ? songs[0].title : `${songs.length} songs`;
  const finish = () => {
    if (!then) return;
    const there = lib.shared();
    const sids = songs.map((t) => there.get(t.trackKey)).filter((x): x is string => !!x);
    if (sids.length) enqueueSession(sids.slice(0, MIX_MAX), sids.length === 1 ? title : `${sids.length} songs`, then);
  };
  const have = lib.shared();
  const fresh = songs.filter((t) => !have.has(t.trackKey) && !t.unplayable);
  if (!fresh.length) {
    if (then) return finish();
    const sid = songs.length === 1 ? have.get(songs[0].trackKey) : null;
    return toast(sid ? `“${title}” is in the remote mix` : 'All of these are in the remote mix', sid ? { label: 'Take it out', run: () => void stopSharing(sid, title) } : { label: 'Open', run: openMix });
  }
  if (!lib.may('P10')) return offerAsk(lib, songs.length === 1 ? `add “${title}” from their device` : 'add songs from their device');
  const some = fresh.slice(0, MIX_MAX).filter((t) => !adding.has(t.trackKey));
  if (!some.length) return toast('Adding it already…');
  if (fresh.length > MIX_MAX) toast(`The first ${MIX_MAX} of ${fresh.length} songs go in`);
  void import('./ShareDialog').then(async (m) => {
    if (some.length > 12 || !m.canAddQuietly(some)) return m.mountShare(some, from, finish);
    for (const t of some) adding.add(t.trackKey);
    try {
      const r = await runShare(lib, some);
      if (r.end === 'no-power') return offerAsk(lib, `add “${title}” from their device`);
      if (!then || !r.took) toast(r.took ? `${some.length === 1 ? `“${title}” is` : `${r.took} songs are`} in the remote mix` : shareLine(r), r.took ? { label: 'Open', run: openMix } : undefined);
      finish();
    } finally {
      for (const t of some) adding.delete(t.trackKey);
    }
  });
}
const openMix = () => void import('./shell').then((m) => m.openSession());

/** A pointer that rests on a song, a finger down on it, or the keyboard on it: it may be played next (library/ahead.ts). */
let rest: ReturnType<typeof setTimeout> | undefined;
let downAt = { x: 0, y: 0 };
export function soonProps(sid: string) {
  const say = () => sessionLib.get()?.soon([sid]);
  const stop = () => clearTimeout(rest);
  const after = (ms: number) => (stop(), (rest = setTimeout(say, ms)));
  return {
    onPointerEnter: (e: { pointerType: string }) => void (e.pointerType === 'mouse' && after(150)),
    onPointerLeave: stop,
    // (a finger that moves on scrolls the list: it did not choose the song under it)
    onPointerDown: (e: { pointerType: string; clientX: number; clientY: number }) => void ((downAt = { x: e.clientX, y: e.clientY }), e.pointerType === 'mouse' ? (stop(), say()) : after(90)),
    onPointerMove: (e: { pointerType: string; clientX: number; clientY: number }) => void (e.pointerType !== 'mouse' && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 10 && stop()),
    onPointerCancel: stop,
    onFocus: (e: { target: EventTarget }) => void ((e.target as Element).matches?.(':focus-visible') && after(150)),
    onBlur: stop,
  };
}

/** `title`: the song's, or "12 songs". */
export function enqueueSession(sids: readonly string[], title: string, where: 'next' | 'end') {
  const lib = sessionLib.get();
  if (!lib) return;
  if (!lib.enqueue(sids, where)) return toast('That did not go through');
  if (!lib.isHost) return; // (a guest hears from the host)
  const s = sids.length > 1 ? title : `“${title}”`;
  const verb = (one: string, many: string) => (sids.length > 1 ? many : one);
  if (where === 'next') toast(`${s} ${verb('plays', 'play')} next for everyone`);
  else toast(`${s} added to the end of the remote queue`);
}

/** Play session songs NOW. When that would take a playlist or a queue away, ask first, with the two ways that keep it. */
export function playSessionNow(sids: readonly string[], index: number, title: string, only: readonly string[], shuffled?: boolean) {
  const lib = sessionLib.get();
  if (!lib) return;
  const run = () => void lib.play.play(sids, index, shuffled);
  if (!lib.replaces(sids)) return run();
  const many = only.length > 1;
  lib.soon([sids[index]]); // (its start comes to every device while the question is open)
  askFirst({
    title: 'Replace the queue?',
    text: (
      <p>
        {many ? `Playing ${title} now` : `Playing “${title}” now`} stops the remote queue for everyone. Queue {many ? 'them' : 'it'} instead to keep the queue.
      </p>
    ),
    actions: [
      { label: 'Play next', main: true, run: () => enqueueSession(only, title, 'next') },
      { label: 'Add to end', main: true, run: () => enqueueSession(only, title, 'end') },
      { label: 'Replace the queue', run },
    ],
  });
}

const keeping = new Set<string>();
/** Q8 B: the original file, checked byte for byte, saved by the browser. */
export async function keepCopy(sid: string, title: string) {
  const lib = sessionLib.get();
  if (!lib) return;
  if (keeping.has(sid)) return toast(`Still getting “${title}”`);
  keeping.add(sid);
  toast(`Getting the original of “${title}”…`);
  try {
    const f = await lib.keepCopy(sid);
    const url = URL.createObjectURL(f.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = f.name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    toast(`Kept “${f.name}” in your downloads`);
  } catch (e) {
    toast(`No copy of “${title}”: ${e instanceof Error ? e.message.charAt(0).toLowerCase() + e.message.slice(1) : 'it could not be fetched'}`, { label: 'Try again', run: () => void keepCopy(sid, title) });
  } finally {
    keeping.delete(sid);
  }
}

export async function stopSharing(sid: string, title: string) {
  const n = await sessionLib.get()?.unshare([sid]);
  if (n) toast(`“${title}” is out of the remote mix`);
}

function sessionSong(lib: SessionLibrary, t: Track): MenuLine[] {
  const w = wholeOf(t);
  if (w) return [{ label: `Ask ${w.name} to share it`, run: () => askToAdd(w.member, w.name, { key: t.trackKey, title: t.title }) }];
  const sid = t.fileKey;
  const own = ownTrack(t.trackKey);
  const mine = [...lib.shared().values()].includes(sid);
  const liked = collections().get().likes.has(t.trackKey);
  return [
    { label: 'Play next', run: () => enqueueSession([sid], t.title, 'next') },
    { label: 'Add to end', run: () => enqueueSession([sid], t.title, 'end') },
    ...(own ? [{ label: 'Add to playlist…', run: (from: HTMLElement) => openAddToPlaylist(own, from) }] : []),
    { label: liked ? 'Unlike' : 'Like', run: () => void collections().toggleLike(t.trackKey) },
    ...(mine ? [] : [{ label: 'Keep a copy', run: () => void keepCopy(sid, t.title) }]),
    { label: 'Download with effects…', run: (from: HTMLElement) => openDownload(own ?? t, from) },
    ...(mine ? [{ label: 'Take out of remote mix', run: () => void stopSharing(sid, t.title) }] : []),
  ];
}

export const sessionUi: SessionUi = {
  add: addToRemote,
  menu(t) {
    const lib = sessionLib.get();
    if (!lib) return { only: false, lines: [] };
    if (t.folderId === SESSION_FOLDER) return { only: true, lines: sessionSong(lib, t) };
    const sid = lib.shared().get(t.trackKey);
    return { only: false, lines: [
      // (on Remote the menu's own Play next / Add to queue already mean the remote queue)
      ...(lib.mode() === 'remote'
        ? []
        : [
            { label: 'Play next for everyone', run: (from: HTMLElement) => addToRemote([t], 'next', from) },
            { label: 'Add to remote queue', run: (from: HTMLElement) => addToRemote([t], 'end', from) },
          ]),
      sid ? { label: 'Take out of remote mix', run: () => void stopSharing(sid, t.title) } : { label: 'Add to remote mix', run: (from) => addToRemote([t], null, from) },
    ] };
  },
};
