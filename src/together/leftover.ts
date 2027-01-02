import { queueHistory, type OldQueue } from '@/collections/queueHistory';
import { uniqueName } from '@/collections/filterPresets';
import { infoFromKey } from '@/library/missing';
import { localKey } from '@/library/localKey';
import { library, libraryStore } from '@/library/store';
import { trackId } from '@/library/search';
import { player } from '@/player/player';
import { emptyQueue, playFrom } from '@/player/queue';
import { toast } from '@/proto/kit';
import type { SessionBytes } from './bytes/attach';
import type { SessionLibrary } from './library/attach';
import type { LibRow, LibSource } from './library/protocol';
import { mixName } from './mixName';
import { askFirst, closeAsk } from './ui/AskDialog';

/**
 * What is left of a session when it ends (2026-12-27: "when a session ends, show a modal offering to copy it over to
 * local and continue as it is - with songs that didnt download removed, or save it as a playlist").
 *
 *   while it runs   the remote queue is read every few seconds and written into the queue history, so it is never lost,
 *                   not even with a crash.
 *   when it ends    the question. Until it is answered the received bytes stay; then they are kept (the songs the user
 *                   takes along, keptSongs.ts) or deleted. A member the host removed keeps no bytes at all.
 */
export type MixSong = { key: string; t: string; a: string; ms: number; src: readonly LibSource[] };
export type Mix = { songs: MixSong[]; i: number; position: number; playing: boolean; /** This device was on Remote (it heard it). */ heard: boolean; with: string[] };
type Lib = Pick<SessionLibrary, 'queue' | 'list' | 'line' | 'mode' | 'people' | 'nowNext'>;
/** This device has the whole list of songs (a guest gets it in pages, and from the start after a change). */
const whole = (lib: Lib) => lib.list().rev >= 0 && lib.list().rows.length >= lib.list().total;

/** The remote queue as this device knows it, each song once. */
export function readMix(lib: Lib): Mix {
  const rows = new Map<string, LibRow>();
  for (const r of lib.list().rows) for (const s of r.src) rows.set(s.sid, r);
  const q = lib.queue();
  const waits = new Map((q?.next ?? []).map((w) => [w.sid, w]));
  const line = lib.line();
  const now = line?.row.src[0]?.sid ?? lib.nowNext().now ?? (q && q.i >= 0 ? q.ord[q.i] : undefined);
  const sids = q?.ord.length ? q.ord : lib.list().rows.flatMap((r) => (r.src[0] ? [r.src[0].sid] : []));
  const songs: MixSong[] = [];
  const at = new Map<string, number>();
  let i = 0;
  for (const sid of sids) {
    const r = rows.get(sid) ?? (line && line.row.src.some((s) => s.sid === sid) ? line.row : undefined);
    const w = waits.get(sid);
    const key = r?.key ?? (w ? `sid:${sid}` : null);
    if (!key) continue;
    if (!at.has(key)) {
      at.set(key, songs.length);
      const known = r ? { t: r.title, a: r.artist, ms: r.ms } : w ? { t: w.ti, a: w.ar, ms: w.ms } : infoFromKey(key);
      songs.push({ key, ...known, src: r?.src ?? [] });
    }
    if (sid === now) i = at.get(key)!;
  }
  return { songs, i, position: line?.position ?? 0, playing: !!line?.playing, heard: lib.mode() === 'remote', with: lib.people().filter((p) => !p.me).map((p) => p.name) };
}
/** Another mix took this one's place (more than half of its songs are gone): the old one stays in the history. */
export const isOtherMix = (was: readonly string[], now: readonly string[]) => was.length > 1 && was.filter((k) => now.includes(k)).length * 2 < was.length;

export type Taken = { song: MixSong; /** Its queue id on this device. */ id: string };
/** Where the queue goes on: the song it was at, else the next one that is here, else the last before it. */
export function goOnAt(songs: readonly MixSong[], i: number, here: ReadonlySet<string>): { list: MixSong[]; at: number; same: boolean } {
  const list = songs.filter((s) => here.has(s.key));
  const next = songs.slice(i).find((s) => here.has(s.key)) ?? list.at(-1);
  return { list, at: next ? list.indexOf(next) : -1, same: !!next && next === songs[i] };
}

type Held = { code: string; bytes: SessionBytes | null; mix: Mix | null; people: string[]; n: number; asked: boolean; /** The name an earlier part of this session gave it. */ name: string | null; /** The question is open or being carried out. */ busy: Promise<void> | null; look: (last?: boolean) => void; stop: () => void };
let held: Held | null = null;
const EVERY_MS = 3000;

/** The session has its library: watch its queue. */
export function watchMix(code: string, lib: SessionLibrary, bytes: SessionBytes | null): void {
  held?.stop();
  const h: Held = { code, bytes, mix: null, people: [], n: 0, asked: false, name: null, busy: null, look: (last) => look(last), stop: () => clearInterval(timer) };
  held = h;
  let sig = '';
  // What an earlier page, or an earlier stay in this session, wrote down: another mix does not take its place.
  let before: OldQueue | null | undefined;
  const id = `mix:${code}`;
  void queueHistory()
    .load()
    .catch(() => {})
    .then(() => {
      const nOf = (q: OldQueue) => (q.id === id ? 0 : Number(q.id.slice(id.length + 1)) || 0);
      const mine = queueHistory().get().list.filter((q) => q.id === id || q.id.startsWith(`${id}:`));
      before = mine.length ? mine.reduce((a, b) => (nOf(b) > nOf(a) ? b : a)) : null;
      if (before) h.n = nOf(before);
      if (held === h && !h.asked) look();
    });
  const look = (last = false) => {
    if (!lib.alive()) return h.stop();
    if (!whole(lib)) {
      void lib.loadAll().catch(() => {});
      if (!last || h.mix) return;
    }
    if (before === undefined && !last) return;
    const m = readMix(lib);
    if (last && !whole(lib)) m.songs = m.songs.filter((s) => !s.key.startsWith('sid:'));
    if (!m.songs.length) return;
    if (before) {
      if (isOtherMix(before.songs.map((s) => s.k), m.songs.map((s) => s.key))) h.n++;
      else h.name = before.name;
      before = null;
    }
    for (const p of m.with) if (!h.people.includes(p)) h.people.push(p);
    if (h.mix && isOtherMix(h.mix.songs.map((s) => s.key), m.songs.map((s) => s.key))) h.n++;
    h.mix = m;
    const now = `${h.n}|${m.i}|${h.people.length}|${m.songs.map((s) => s.key).join()}`;
    if (now !== sig) (sig = now, remember(h));
  };
  const timer = setInterval(look, EVERY_MS);
  look();
}

/** With everybody who was there, also before a reload. */
const nameNow = (h: Held) => (h.name && h.people.every((p) => h.name!.includes(p)) ? h.name : mixName(h.people));

function remember(h: Held) {
  const m = h.mix;
  if (!m?.songs.length) return;
  const q: OldQueue = { id: `mix:${h.code}${h.n ? `:${h.n}` : ''}`, name: nameNow(h), kind: 'remote', at: Date.now(), i: m.i, songs: m.songs.map((s) => ({ k: s.key, t: s.t, a: s.a, ms: s.ms })) };
  void queueHistory().push(q);
}

/** Can its file be read: now, after a tap (the folder asks again), or not at all until the folder is opened again. */
function trackOf(key: string, ready = false) {
  const { tracks, folders } = libraryStore.get();
  const access = new Map(folders.map((f) => [f.id, f.access]));
  const copies = tracks.filter((t) => t.trackKey === localKey(key) && !t.unplayable);
  const now = copies.find((t) => access.get(t.folderId) === 'granted' || access.get(t.folderId) === 'session');
  return now ?? (ready ? undefined : copies.find((t) => access.get(t.folderId) === 'prompt'));
}
const complete = (h: Held, s: MixSong) => s.src.find((x) => h.bytes?.complete(x.sid));

/**
 * The session is over for this device. True: the question is open and the received bytes wait for its answer; false:
 * nothing to ask, they can go. `removed`: the host took this member out (its bytes are deleted already).
 */
export function endMix(o: { removed?: boolean; /** Leave the screen that says it ended. */ leave: () => Promise<void> }): boolean {
  const h = held;
  if (!h) return false;
  if (h.asked) return h.busy !== null;
  h.asked = true;
  h.look(true);
  h.stop();
  const m = h.mix;
  if (!m?.songs.length) return ((held = null), false);
  remember(h);
  if (o.removed) h.bytes = null;
  const keeps = library.canKeep();
  const took = m.songs.filter((s) => trackOf(s.key) || (keeps && complete(h, s)));
  const came = m.songs.filter((s) => !trackOf(s.key, true) && complete(h, s)).length;
  const out = m.songs.length - took.length;
  let done = () => {};
  h.busy = new Promise<void>((r) => (done = r));
  const finish = (work: () => Promise<void>) => () =>
    void (async () => {
      try {
        await o.leave();
        await work();
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e));
      } finally {
        await h.bytes?.wipe().catch(() => {});
        if (held === h) held = null;
        done();
      }
    })();
  const n = m.songs.length;
  askFirst({
    title: 'Keep listening here?',
    text: (
      `${o.removed ? 'You are no longer in the session.' : 'The session is over.'} ` +
      (!took.length
        ? `None of its ${n === 1 ? 'songs' : `${n} songs`} came to this device completely, so it can’t go on here.`
        : out
          ? `${took.length} of the ${n} songs in the queue can go on here. ${out === 1 ? 'One did' : `${out} did`} not download and ${out === 1 ? 'is' : 'are'} left out.`
          : n === 1
            ? 'The song in the queue can go on here.'
            : `All ${n} songs in the queue can go on here.`) +
      ' A playlist keeps every song; the ones that are not here show as unavailable. The queue stays in Playlists, under Queue history, either way.' +
      (!came ? '' : keeps ? ` ${came === 1 ? 'One song' : `${came} songs`} came from the others: without a choice here ${came === 1 ? 'it is' : 'they are'} deleted from this device.` : ' This browser can’t keep the songs that came from the others.')
    ),
    actions: [
      ...(took.length ? [{ label: 'Continue here', main: true, run: finish(() => goOn(h, m)) }] : []),
      { label: 'Save as a playlist', main: !took.length, run: finish(() => saveMix(h, m)) },
      { label: came && keeps ? 'No, delete what came' : 'No thanks', run: finish(async () => {}) },
    ],
    firm: true,
    closed: finish(async () => {}),
  });
  return true;
}

/** When the question has its answer and that is carried out; at once when there is none. It does not answer it. NEVER wait for
 *  this inside `closeSession`: the answer waits for that. */
export const answered = (): Promise<void> => held?.busy ?? Promise.resolve();

/** Before another session starts: an open question counts as "no", and one being carried out is waited for. */
export async function settleMix(): Promise<void> {
  const h = held;
  if (!h?.busy) return;
  closeAsk();
  await h.busy;
}

/** The received songs into this device's library; gives each song's key here. */
async function take(h: Held, m: Mix): Promise<Map<string, string>> {
  // (a copy that came whole is better than a folder that has to ask first)
  const here = new Map(m.songs.flatMap((s) => (trackOf(s.key, !!complete(h, s) && library.canKeep()) ? [[s.key, s.key] as const] : [])));
  const [{ keptFileName }, { wholeHashOf }, { keepAndName }] = await Promise.all([import('./library/keep'), import('./library/verify'), import('@/collections/keepSongs')]);
  const files: { key: string; title: string; artist: string; blob: Blob; name: string }[] = [];
  let lost = 0;
  for (const s of m.songs) {
    const src = here.has(s.key) ? undefined : complete(h, s);
    const blob = src && (await h.bytes!.kept(src.sid).catch(() => null));
    if (src && blob && blob.size === src.size && (await wholeHashOf(blob)) === src.hash) files.push({ key: s.key, title: s.t, artist: s.a, blob, name: keptFileName({ title: s.t, artist: s.a }, src) });
    else if (src && library.canKeep()) trackOf(s.key) ? here.set(s.key, s.key) : lost++;
  }
  if (lost) toast(`${lost === 1 ? 'One song' : `${lost} songs`} could not be read any more`);
  if (!files.length || !library.canKeep()) return here;
  toast(`Keeping ${files.length === 1 ? 'one song' : `${files.length} songs`} on this device…`);
  try {
    const r = await keepAndName(files);
    for (const [k, v] of r.kept) here.set(k, v);
    if (r.failed) toast(`${r.failed === 1 ? 'One song' : `${r.failed} songs`} could not be kept${r.full ? ': this device’s storage is full' : ''}`);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  }
  // (not kept, but a folder has it that only asks first)
  for (const f of files) if (!here.has(f.key) && trackOf(f.key)) here.set(f.key, f.key);
  return here;
}

async function goOn(h: Held, m: Mix) {
  const here = await take(h, m);
  const { list, at, same } = goOnAt(m.songs, m.i, new Set(here.keys()));
  const ids = list.flatMap((s) => {
    const t = trackOf(here.get(s.key)!);
    return t ? [trackId(t)] : [];
  });
  if (at < 0 || !ids.length) return void toast('None of its songs could be kept, so it can’t go on here');
  await player.leaveSession(false);
  const before = player.ownSnapshot();
  const name = nameNow(h);
  const { repeat, shuffle } = before.queue;
  const queue = { ...playFrom(emptyQueue(), ids, Math.min(at, ids.length - 1), undefined, { label: name, origin: 'other' }), repeat, shuffle };
  await player.restore({ queue, position: same ? m.position : 0, playing: m.heard && m.playing, source: 'queue' });
  toast(`The queue goes on here: ${ids.length === 1 ? '1 song' : `${ids.length} songs`}`, { label: 'Undo', run: () => void player.restore(before) });
}

async function saveMix(h: Held, m: Mix) {
  const [{ collections }, { playlistsView }] = await Promise.all([import('@/collections/collections'), import('@/collections/playlistsView')]);
  const here = await take(h, m);
  const c = collections();
  const name = uniqueName(nameNow(h), c.get().playlists.map((p) => p.name));
  const p = await c.createPlaylist(name, m.songs.map((s) => here.get(s.key) ?? s.key), Object.fromEntries(m.songs.map((s) => [s.key, { t: s.t, a: s.a, ms: s.ms }])));
  toast(`Saved “${p.name}”: ${m.songs.length === 1 ? '1 song' : `${m.songs.length} songs`}`, { label: 'Open', run: () => playlistsView.open({ kind: 'saved', id: p.id }) });
}
