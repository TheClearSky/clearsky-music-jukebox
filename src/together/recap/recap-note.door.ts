import type { PeerRoom } from '@theclearsky/easy-peer-room';
import { recapDoor, recapPrefs } from '@/recap/session/open';
import { roomNow } from '../heard';
import type { PartEnd } from '../parts/part';
import { reactFacts } from '../react/facts';
import type { Live } from '../sessionCore';
import { sessionLib } from '../sessionLib';
import { talk } from '../talk';
import { showAfter } from './after';
import { recapFeed } from './feed';
import { worth } from './note';
import { recapStore } from './store';
import { createWriter, newNote, sameMe, type Seen } from './writer';

/** The recap's notebook (M24): it only looks, and sends nothing. It is behind a door of its own, opened by every session: a
 *  session has internet, so nobody else needs to have it. What is made of it is behind recap/session/recap.door.tsx. */
const LOOK_MS = 1000;
const SAVE_MS = 15_000;
type Book = { w: ReturnType<typeof createWriter> | null; code: string | null; look(): void; stop(): void };

function see(): Seen | null {
  const lib = sessionLib.get();
  if (!lib?.alive()) return null;
  const people = lib.people(), l = lib.line(), src = l?.row.src[0];
  return {
    people: people.filter((p) => p.online),
    line: l && src ? { sid: src.sid, k: l.row.key, t: l.row.title, a: l.row.artist, ms: l.row.ms, by: src.by ?? src.owner, byName: lib.nameOf(src.by ?? src.owner) || (src.by ? '' : (src.was ?? '')), playing: l.playing, pos: l.position, out: l.out, at: l.at } : null,
  };
}

/** From the start of a session to its end. */
export function keepNotes(room: PeerRoom, live: Live) {
  const b: Book = { w: null, code: null, look, stop };
  let asked = false, dropped = false, savedAt = 0, warm = false;
  const lines = new Set<string>();
  function look() {
    // "No recap" was chosen: nothing of it stays. (Chosen otherwise later: a notebook from then on.)
    const snap = room.getSnapshot();
    if (recapPrefs.get().after === 'off') {
      const code = b.code ?? snap.code;
      if (!dropped && code) (dropped = true), void recapStore.forget(code);
      b.w = b.code = null;
      asked = false;
      return;
    }
    dropped = false;
    const s = see();
    if (!s || !snap.code || !snap.room?.members[snap.me.memberId]) return;
    if (!b.w) {
      if (asked) return;
      asked = true;
      const code = snap.code, me = snap.me.memberId;
      // (after a reload, or back within three hours: the same notebook)
      void recapStore.goOn(code).then((old) => {
        if (!asked) return;
        b.code = code;
        b.w = createWriter(old ? sameMe(old, me) : newNote(code, live.role, me, roomNow()));
        // (the chat of before is counted, or is not of this stay)
        const since = old?.until ?? b.w.note.from - 2000;
        for (const l of talk.get().lines) if (l.at <= since) lines.add(l.key);
      });
      return;
    }
    b.w.look(s, roomNow());
    for (const l of talk.get().lines) if (!lines.has(l.key)) lines.add(l.key), b.w.note.talk++;
    const n = b.w.note;
    if (Date.now() - savedAt > SAVE_MS && n.songs.length) keep();
    // There will be a recap: its cards come now, while the line is up. They may be wanted because it broke.
    if (!warm && worth(n) && recapPrefs.get().after === 'show') (warm = true), void recapDoor.get().catch(() => {});
  }
  const keep = () => b.w && ((savedAt = Date.now()), void recapStore.save(structuredClone(b.w.note)));
  const hide = () => document.hidden && keep();
  const timer = setInterval(look, LOOK_MS);
  document.addEventListener('visibilitychange', hide);
  window.addEventListener('pagehide', keep);
  const off = reactFacts.on(recapFeed.add);
  recapFeed.use((x) => (x.kind === 'react' ? b.w?.react(x) : x.kind === 'voice' ? b.w?.voice(x.secs) : b.w?.game({ game: x.game, name: x.name, at: x.at, table: x.table, line: x.line })));
  function stop() {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', hide);
    window.removeEventListener('pagehide', keep);
    off();
    recapFeed.use(null);
  }
  function end({ how, left }: PartEnd) {
    b.look();
    b.stop();
    const code = b.code ?? room.getSnapshot().code;
    if (how === 'removed' && code) return void recapStore.close(code, null);
    if (!b.w || !code) return;
    const n = structuredClone(b.w.note);
    // (another tab goes on with it: it reads the notebook there)
    if (how === 'silent') return void recapStore.save(n);
    const tell = worth(n);
    void recapStore.close(code, tell ? n : null);
    if (tell && recapPrefs.get().after === 'show') void showAfter(n, left);
  }
  return { end, songs: () => b.w?.note.songs.length ?? 0 };
}
