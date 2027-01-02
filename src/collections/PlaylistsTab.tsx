import { fade, fold } from '@/ui/motion';
import { useBack } from '@/lib/back';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Track } from '@/library/model';
import { useLibrary } from '@/library/store';
import { playerStore } from '@/player/player';
import type { SourceKind } from '@/player/playLog';
import { AddAllRemote, Cover, formatDuration, I, play, playInOrder, shufflePlay, SongRow, toast } from '@/proto/kit';
import { collections, useCollections } from './collections';
import { useFolderPlaylists, type FolderPlace } from './folderPlaylists';
import { uniqKeys } from '@/library/copies';
import { playlistsView, usePlaylistsView, type ListRef } from './playlistsView';
import { usePlayingPlaylist, type PlayingPlaylist } from './tempPlayerLink';
import { HISTORY_MAX, queueHistory, useQueueHistory, type OldQueue } from './queueHistory';
import { useAutoLists } from './autoLists';
import { saveSongs } from './saveSongs';
import { tempWhenHere } from './tempWhenHere';
import { MissingKeys } from './missingRows';
import { isMissing, withMissing, type InfoMap } from '@/library/missing';
import { usePrefs } from '@/prefs/prefs';
import { RECENT_MAX, tempPlaylists, useTempPlaylists, type TempKind, type TempPlaylist } from './tempPlaylists';
import { applyPreset, filterPresets, smartPlaylists, useFilterPresets } from './filterPresets';
import { usePresetRunner, removeFromPreset, usePresetTools } from './FilterSave';
import { MissingFilter } from '@/proto/filters/MissingFilter';
import { RemoteSection } from '@/together/ui/RemoteCard';
import { YearCard } from '@/recap/YearCard';
import '@/understand/ui/sound.css';
import './playlists.css';

const LastSession = lazy(() => import('@/recap/session/kept').then((m) => ({ default: m.LastSession })));

/**
 * M5 Playlists tab (2026-12-12: "make a playlists tab ... open the temporary playlist ... allow saving a
 * temporary playlist. Have a history of temporary playlists that keeps last 20").
 *   PlaylistsTab      the tab's list: the current temporary playlist on top (Temporary, Save), the saved playlists,
 *                     then Recent temporary (<= 20, Save + Remove). Three looks for picker round m5r4:
 *                       deck  - the library's title-card deck of cards (.va-card), the current one as a wide card
 *                       index - ruled index rows like a book's contents page, the current one as a paper slip
 *                       shelf - record sleeves standing on shelves that scroll sideways, the current one on a stand
 *   PlaylistPageHost  the opened playlist, in the "More like this" deck page style (paper title card with double ink
 *                     rules, kicker, big serif title, Play / Shuffle, outlined count, black ground, 56 px striped rows).
 *                     Mounted once per shell next to SoundResultsHost (it covers the shell above the player bar).
 *   PlayingFromButton the Queue card's "Playing from ‹name›" that opens the playlist.
 * Text >= 7:1 (playlists.css); no green; cyan only for focus rings; nothing follows the beat; motion is transform /
 * opacity only and off under reduced motion.
 */
export type PlaylistsLook = 'deck' | 'index' | 'shelf';

const KIND_WORD: Record<TempKind, string> = { similar: 'More like this', radio: 'Radio', describe: 'Sounds like your words', search: 'Search', chat: 'From the chat', other: 'Generated' };
const SOURCE_OF: Record<TempKind, SourceKind> = { similar: 'radio', radio: 'radio', describe: 'radio', search: 'search', chat: 'chat', other: 'playlist' };

/** trackKey -> a playable track (the first playable file with that identity). */
function useTracksByKey(): Map<string, Track> {
  const lib = useLibrary();
  return useMemo(() => {
    const m = new Map<string, Track>();
    for (const t of lib.tracks) if (!t.unplayable && !m.has(t.trackKey)) m.set(t.trackKey, t);
    return m;
  }, [lib.tracks]);
}

export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? '1 hour ago' : `${h} hours ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}
const songsWord = (n: number) => (n === 1 ? '1 song' : `${n} songs`);
const countWord = (e: Pick<Entry, 'tracks' | 'gone'>) => songsWord(e.tracks.length + (e.gone ?? 0)) + (e.gone ? ` · ${e.gone} unavailable` : '');

type Entry = { ref: ListRef; name: string; kicker: string; tracks: Track[]; temp: TempPlaylist | null; when: string | null; playing: boolean; folder?: boolean; made?: boolean; /** M11b: a saved filter preset, live */ smart?: boolean; /** Its songs that are not on this device. */ gone?: number; old?: OldQueue };

function useEntries() {
  const temps = useTempPlaylists();
  const { playlists } = useCollections();
  const byKey = useTracksByKey();
  const now = usePlayingPlaylist();
  const folderLists = useFolderPlaylists();
  // M11b: saved filters with "Also show in Playlists" on, their songs found again from the filters on every change.
  const presets = useFilterPresets();
  const runPreset = usePresetRunner();
  const history = useQueueHistory();
  const auto = useAutoLists();
  return useMemo(() => {
    // Each song once (M11 WP5), whatever the stored list holds.
    const list = (keys: readonly string[]) => uniqKeys(keys).map((k) => byKey.get(k)).filter((t): t is Track => !!t);
    const isPlaying = (ref: ListRef) => !!now && now.ref.kind === ref.kind && now.ref.id === ref.id;
    const tempEntry = (p: TempPlaylist): Entry => {
      const ref: ListRef = { kind: 'temp', id: p.id };
      return { ref, name: p.name, kicker: KIND_WORD[p.kind], tracks: list(p.items), temp: p, when: p.endedAt ? ago(p.endedAt) : null, playing: isPlaying(ref), gone: uniqKeys(p.items).filter((k) => !byKey.has(k)).length };
    };
    const current = temps.current && !temps.current.savedAs ? tempEntry(temps.current) : null;
    const saved: Entry[] = playlists.map((p) => {
      const ref: ListRef = { kind: 'saved', id: p.id };
      return { ref, name: p.name, kicker: 'Playlist', tracks: list(p.items), temp: null, when: null, playing: isPlaying(ref), gone: uniqKeys(p.items).filter((k) => !byKey.has(k)).length };
    });
    const queues: Entry[] = history.list.map((q) => {
      const keys = uniqKeys(q.songs.map((s) => s.k));
      return { ref: { kind: 'queue', id: q.id }, name: q.name, kicker: q.kind === 'remote' ? 'Remote queue' : 'Queue', tracks: list(keys), temp: null, when: ago(q.at), playing: false, gone: keys.filter((k) => !byKey.has(k)).length, old: q };
    });
    const folders: Entry[] = folderLists.map((f) => {
      const ref: ListRef = { kind: 'folder', id: f.id };
      return { ref, name: f.name, kicker: 'Folder', tracks: list(f.items), temp: null, when: null, playing: isPlaying(ref), folder: true };
    });
    const smart: Entry[] = smartPlaylists(presets.presets).map((p) => {
        const ref: ListRef = { kind: 'smart', id: p.id };
      return { ref, name: p.name, kicker: 'Smart', tracks: runPreset(p), temp: null, when: null, playing: isPlaying(ref), smart: true };
    });
    const made: Entry[] = auto.map((l) => {
      const ref: ListRef = { kind: 'auto', id: l.id };
      return { ref, name: l.name, kicker: l.description, tracks: list(l.songs.map((x) => x.trackKey)), temp: null, when: null, playing: isPlaying(ref), made: true };
    });
    return { ready: temps.ready, current, saved, smart, made, folders, recent: temps.recent.map(tempEntry), queues };
  }, [temps, playlists, byKey, now, folderLists, presets, runPreset, history, auto]);
}

/** Four covers in a 2 x 2 square (fewer songs: the first cover repeats; none: the quiet tile). */
export function Mosaic({ tracks, label, className }: { tracks: readonly Track[]; label: string; className?: string }) {
  const ids: (string | null)[] = [];
  for (const t of tracks) if (t.coverId && !ids.includes(t.coverId) && ids.length < 4) ids.push(t.coverId);
  if (ids.length < 4) return <span className={`pl-mosaic is-one ${className ?? ''}`}><Cover coverId={ids[0] ?? null} size={160} label={label} fill /></span>;
  return (
    <span className={`pl-mosaic ${className ?? ''}`}>
      {ids.map((id, i) => (
        <Cover key={`${id}-${i}`} coverId={id} size={80} label={i === 0 ? label : ''} fill />
      ))}
    </span>
  );
}

/* ---------------- save ---------------- */

/** Save at once under the temporary name (M5-R4 note: "when i click save just save it with its temporary name, let me
 * double click edit or click pencil icon on playlist page"); rename on the playlist page. */
export async function saveTemp(p: TempPlaylist) {
  try {
    const saved = await tempPlaylists().save(p.id, p.name);
    if (!saved) return;
    toast(`Saved “${saved.name}” to your playlists · rename it on its page`);
    const v = playlistsView.get().open;
    if (v?.kind === 'temp' && v.id === p.id) playlistsView.open({ kind: 'saved', id: saved.id });
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  }
}

/** The playlist page's title: double-click it or press the pencil to rename (saved playlists). */
export function EditableTitle({ name, onRename, bare }: { name: string; onRename?: (name: string) => Promise<void>; /** Inside the shell's own <h1> (its type and size). */ bare?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);
  if (!onRename) return bare ? <>{name}</> : <h2 className="snd-title">{name}</h2>;
  const start = () => (setText(name), setEditing(true));
  const commit = async () => {
    const next = text.trim();
    setEditing(false);
    if (next && next !== name) {
      try {
        await onRename(next);
        toast(`Renamed to “${next}”`);
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e));
      }
    }
  };
  if (editing)
    return (
      <input
        ref={input}
        className={bare ? 'pl-title-edit is-bare' : 'snd-title pl-title-edit'}
        value={text}
        maxLength={120}
        aria-label="Playlist name"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.preventDefault(), void commit());
          else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), setEditing(false));
        }}
      />
    );
  const pencil = (
    <button type="button" className="pl-pencil" onClick={start} onDoubleClick={(e) => e.stopPropagation()} aria-label={`Rename ${name}`} title="Rename">
      <PencilIcon />
    </button>
  );
  if (bare)
    return (
      <span className="pl-title is-bare" onDoubleClick={start} title="Double-click to rename">
        <span className="pl-title-t">{name}</span>
        {pencil}
      </span>
    );
  return (
    // The pencil rides inside the title so it sits right after the (horizontally squeezed) name.
    <h2 className="snd-title pl-title" onDoubleClick={start} title="Double-click to rename">
      {name}
      {pencil}
    </h2>
  );
}
const PencilIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M4 20h4L19 9l-4-4L4 16v4z" />
    <path d="M13.5 6.5l4 4" />
  </svg>
);

/* ---------------- shared bits ---------------- */

const open = (e: Entry) => playlistsView.open(e.ref);
function removeOld(q: OldQueue) {
  void queueHistory().remove(q.id);
  toast(`Removed “${q.name}” from Queue history`, { label: 'Undo', run: () => void queueHistory().restore([q]) });
}
function Actions({ e, className }: { e: Entry; className?: string }) {
  if (e.old)
    return (
      <span className={`pl-acts ${className ?? ''}`}>
        <button type="button" className="pl-act" onClick={() => void saveSongs(e.old!.name, e.old!.songs)} aria-label={`Save ${e.name} as a playlist`}>Save</button>
        <button type="button" className="pl-act" onClick={() => removeOld(e.old!)} aria-label={`Remove ${e.name} from Queue history`}>Remove</button>
        <AddAllRemote tracks={e.tracks} className="pl-act pl-far" short />
      </span>
    );
  if (!e.temp) return <AddAllRemote tracks={e.tracks} className={`pl-act pl-far self-center ${className ?? ''}`} short />;
  const t = e.temp;
  const recent = !!t.endedAt;
  return (
    <span className={`pl-acts ${className ?? ''}`}>
      <button type="button" className="pl-act" onClick={() => saveTemp(t)} aria-label={`Save ${e.name}`}>
        Save
      </button>
      <AddAllRemote tracks={e.tracks} className="pl-act pl-far" short />
      {recent && (
        <button type="button" className="pl-act" onClick={() => (tempPlaylists().remove(t.id), toast(`Removed “${e.name}” from Recent temporary`))} aria-label={`Remove ${e.name} from Recent temporary`}>
          Remove
        </button>
      )}
    </span>
  );
}
function Stamp() {
  return <span className="pl-stamp">Temporary</span>;
}
function Heading({ k, n, note }: { k: string; n?: string; note?: string }) {
  return (
    <h2 className="pl-h">
      <span>{k}</span>
      {n && <span className="pl-h-n">{n}</span>}
      {note && <span className="pl-h-note">{note}</span>}
    </h2>
  );
}
const foot = (e: Entry) => (e.old ? `${e.kicker} · ${e.when}` : e.playing ? 'Playing now' : e.when ? `Ended ${e.when}` : e.temp ? 'Not playing' : e.folder ? 'From the folder' : e.made ? 'From the sound' : e.smart ? 'Live filters' : e.kicker);
/** The smart playlists' heading note (M11b). */
const SMART_NOTE = 'Your saved filters; the songs are found again each time you open or play one';

/** M11b: the "Smart" heading (saved filters shown in Playlists), in each look's own pieces; nothing when there are none. */
function SmartSec({ m, look }: { m: ReturnType<typeof useEntries>; look: PlaylistsLook }) {
  if (!m.smart.length) return null;
  return (
    <section className="pl-sec" aria-label="Smart playlists">
      <Heading k="Smart" n={String(m.smart.length)} note={SMART_NOTE} />
      {look === 'index' ? (
        <ol className="pl-index">
          {m.smart.map((e, i) => (
            <IndexRow key={e.ref.id} e={e} n={i + 1} />
          ))}
        </ol>
      ) : look === 'shelf' ? (
        <Shelf items={m.smart} label="Smart playlists" start={m.saved.length} />
      ) : (
        <div className="va-deck pl-ddeck">
          {m.smart.map((e, i) => (
            <DeckCard key={e.ref.id} e={e} i={i + 1 + m.saved.length} />
          ))}
        </div>
      )}
    </section>
  );
}
/** The lists made from the sound, in each look's own pieces; nothing before the songs are measured. */
function MadeSec({ m, look }: { m: ReturnType<typeof useEntries>; look: PlaylistsLook }) {
  if (!m.made.length) return null;
  const at = m.saved.length + m.smart.length;
  return (
    <section ref={fold} className="pl-sec" aria-label="Playlists made from the sound">
      <Heading k="Made from the sound" n={String(m.made.length)} note="By energy and tempo; they change as songs are added and measured" />
      {look === 'index' ? (
        <ol className="pl-index">{m.made.map((e, i) => <IndexRow key={e.ref.id} e={e} n={i + 1} />)}</ol>
      ) : look === 'shelf' ? (
        <Shelf items={m.made} label="Playlists made from the sound" start={at} />
      ) : (
        <div className="va-deck pl-ddeck">{m.made.map((e, i) => <DeckCard key={e.ref.id} e={e} i={i + 1 + at} />)}</div>
      )}
    </section>
  );
}
/** The folder playlists' heading note (M11 WP5). */
const FOLDER_NOTE = 'One per linked folder, in folder order; it updates when the folder is scanned';

/** The queues that were: what a session or another list replaced. In each look's own pieces; nothing before the first. */
function QueueSec({ m, look }: { m: ReturnType<typeof useEntries>; look: PlaylistsLook }) {
  if (!m.queues.length) return null;
  const at = m.saved.length + m.recent.length;
  return (
    <section ref={fold} className="pl-sec" aria-label="Queue history">
      <Heading k="Queue history" n={`${m.queues.length} of ${HISTORY_MAX}`} note="Queues you left, cleared or replaced" />
      {look === 'index' ? (
        <ol className="pl-index">{m.queues.map((e, i) => <IndexRow key={e.ref.id} e={e} n={i + 1} />)}</ol>
      ) : look === 'shelf' ? (
        <Shelf items={m.queues} label="Queue history" start={at} />
      ) : (
        <div className="va-deck pl-ddeck">{m.queues.map((e, i) => <DeckCard key={e.ref.id} e={e} i={i + 1 + at} />)}</div>
      )}
    </section>
  );
}

/* ---------------- look: deck ---------------- */

function DeckCard({ e, i, big }: { e: Entry; i: number; big?: boolean }) {
  return (
    <div ref={fade} className={`pl-dcard ${big ? 'is-big' : ''} ${e.temp ? 'is-temp' : ''}`} style={{ ['--i' as string]: Math.min(i, 12) }}>
      <button type="button" className="va-card pl-dcard-open" onClick={() => open(e)} aria-label={`Open ${e.name}${e.temp ? ', temporary' : ''}, ${countWord(e)}`}>
        <span className="va-window pl-dwin">
          <Mosaic tracks={e.tracks} label={e.name} />
        </span>
        <span className="pl-dtext">
          {big && <span className="pl-dkick">{e.kicker}</span>}
          <span className="va-name pl-dname">{e.name}</span>
          <span className="va-foot">
            <span>{countWord(e)}</span>
            <span>{foot(e)}</span>
          </span>
        </span>
        {e.temp && <Stamp />}
      </button>
      <Actions e={e} className="pl-dacts" />
    </div>
  );
}

function DeckFolders({ m }: { m: ReturnType<typeof useEntries> }) {
  if (!m.folders.length) return null;
  return (
    <section className="pl-sec" aria-label="Folder playlists">
      <Heading k="Folders" n={String(m.folders.length)} note={FOLDER_NOTE} />
      <div className="va-deck pl-ddeck">
        {m.folders.map((e, i) => (
          <DeckCard key={e.ref.id} e={e} i={i + 1 + m.saved.length} />
        ))}
      </div>
    </section>
  );
}

function DeckLook({ m, place }: { m: ReturnType<typeof useEntries>; place: FolderPlace }) {
  return (
    <>
      {place === 'first' && <DeckFolders m={m} />}
      {m.current && (
        <section ref={fold} className="pl-sec" aria-label="Current temporary playlist">
          <Heading k={m.current.playing ? 'Playing from' : 'Temporary'} note="It moves to Recent temporary when something else plays" />
          <div className="pl-dfeature">
            <DeckCard e={m.current} i={0} big />
          </div>
        </section>
      )}
      <section className="pl-sec" aria-label="Saved playlists">
        <Heading k="Saved" n={String(m.saved.length)} />
        {m.saved.length ? (
          <div className="va-deck pl-ddeck">
            {m.saved.map((e, i) => (
              <DeckCard key={e.ref.id} e={e} i={i + 1} />
            ))}
          </div>
        ) : (
          <Empty saved />
        )}
      </section>
      <SmartSec m={m} look="deck" />
      <MadeSec m={m} look="deck" />
      {place === 'after' && <DeckFolders m={m} />}
      <section className="pl-sec" aria-label="Recent temporary playlists">
        <Heading k="Recent temporary" n={`${m.recent.length} of ${RECENT_MAX}`} />
        {m.recent.length ? (
          <div className="va-deck pl-ddeck">
            {m.recent.map((e, i) => (
              <DeckCard key={e.ref.id} e={e} i={i + 1 + m.saved.length} />
            ))}
          </div>
        ) : (
          <Empty />
        )}
      </section>
    </>
  );
}

/* ---------------- look: index ---------------- */

function IndexRow({ e, n }: { e: Entry; n: number }) {
  return (
    <li className={`pl-irow ${e.temp ? 'is-temp' : ''}`}>
      <button type="button" className="pl-iopen" onClick={() => open(e)} aria-label={`Open ${e.name}${e.temp ? ', temporary' : ''}, ${countWord(e)}`}>
        <span className="pl-inum" aria-hidden>
          {String(n).padStart(2, '0')}
        </span>
        <span className="pl-icover">
          <Mosaic tracks={e.tracks} label={e.name} />
        </span>
        <span className="pl-itext">
          <span className="pl-iname">{e.name}</span>
          <span className="pl-isub">{foot(e)}</span>
        </span>
        <span className="pl-ilead" aria-hidden />
        <span className="pl-icount">{countWord(e)}</span>
      </button>
      <Actions e={e} className="pl-iacts" />
    </li>
  );
}

function IndexFolders({ m }: { m: ReturnType<typeof useEntries> }) {
  if (!m.folders.length) return null;
  return (
    <section className="pl-sec" aria-label="Folder playlists">
      <Heading k="Folders" n={String(m.folders.length)} note={FOLDER_NOTE} />
      <ol className="pl-index">
        {m.folders.map((e, i) => (
          <IndexRow key={e.ref.id} e={e} n={i + 1} />
        ))}
      </ol>
    </section>
  );
}

function IndexLook({ m, place }: { m: ReturnType<typeof useEntries>; place: FolderPlace }) {
  return (
    <>
      {place === 'first' && <IndexFolders m={m} />}
      {m.current && (
        <section className="pl-sec" aria-label="Current temporary playlist">
          <div className="pl-slip">
            <button type="button" className="pl-slip-open" onClick={() => open(m.current!)} aria-label={`Open ${m.current.name}, temporary, ${countWord(m.current)}`}>
              <span className="pl-slip-cover">
                <Mosaic tracks={m.current.tracks} label={m.current.name} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="pl-slip-k">
                  Temporary · {m.current.kicker} · {m.current.playing ? 'playing now' : 'waiting to play'}
                </span>
                <span className="pl-slip-t">{m.current.name}</span>
                <span className="pl-slip-sub">{countWord(m.current)} · moves to Recent temporary when something else plays</span>
              </span>
            </button>
            <Actions e={m.current} className="pl-slip-acts" />
          </div>
        </section>
      )}
      <section className="pl-sec" aria-label="Saved playlists">
        <Heading k="Saved" n={String(m.saved.length)} />
        {m.saved.length ? (
          <ol className="pl-index">
            {m.saved.map((e, i) => (
              <IndexRow key={e.ref.id} e={e} n={i + 1} />
            ))}
          </ol>
        ) : (
          <Empty saved />
        )}
      </section>
      <SmartSec m={m} look="index" />
      <MadeSec m={m} look="index" />
      {place === 'after' && <IndexFolders m={m} />}
      <section className="pl-sec" aria-label="Recent temporary playlists">
        <Heading k="Recent temporary" n={`${m.recent.length} of ${RECENT_MAX}`} />
        {m.recent.length ? (
          <ol className="pl-index">
            {m.recent.map((e, i) => (
              <IndexRow key={e.ref.id} e={e} n={i + 1} />
            ))}
          </ol>
        ) : (
          <Empty />
        )}
      </section>
    </>
  );
}

/* ---------------- look: shelf ---------------- */

function Sleeve({ e, i }: { e: Entry; i: number }) {
  return (
    <li className={`pl-sleeve ${e.temp ? 'is-temp' : ''}`} style={{ ['--i' as string]: Math.min(i, 12) }}>
      <button type="button" className="pl-sleeve-open" onClick={() => open(e)} aria-label={`Open ${e.name}${e.temp ? ', temporary' : ''}, ${countWord(e)}`}>
        <span className="pl-sleeve-art">
          <Mosaic tracks={e.tracks} label={e.name} />
          {e.temp && <Stamp />}
        </span>
        <span className="pl-sleeve-t">{e.name}</span>
        <span className="pl-sleeve-sub">
          {countWord(e)} · {foot(e)}
        </span>
      </button>
      <Actions e={e} className="pl-sleeve-acts" />
    </li>
  );
}

function Shelf({ items, label, start = 0 }: { items: Entry[]; label: string; start?: number }) {
  return (
    <div className="pl-shelf">
      <ul className="pl-shelf-row" aria-label={label}>
        {items.map((e, i) => (
          <Sleeve key={e.ref.id} e={e} i={start + i} />
        ))}
      </ul>
      <span className="pl-ledge" aria-hidden />
    </div>
  );
}

function ShelfFolders({ m }: { m: ReturnType<typeof useEntries> }) {
  if (!m.folders.length) return null;
  return (
    <section className="pl-sec" aria-label="Folder playlists">
      <Heading k="Folders" n={String(m.folders.length)} note={FOLDER_NOTE} />
      <Shelf items={m.folders} label="Folder playlists" start={m.saved.length} />
    </section>
  );
}

function ShelfLook({ m, place }: { m: ReturnType<typeof useEntries>; place: FolderPlace }) {
  const c = m.current;
  return (
    <>
      {place === 'first' && <ShelfFolders m={m} />}
      {c && (
        <section className="pl-sec" aria-label="Current temporary playlist">
          <div className="pl-stand">
            <button type="button" className="pl-stand-art" onClick={() => open(c)} aria-label={`Open ${c.name}, temporary, ${countWord(c)}`}>
              <Mosaic tracks={c.tracks} label={c.name} />
              <Stamp />
            </button>
            <div className="pl-stand-text">
              <p className="pl-stand-k">On the stand · {c.kicker}</p>
              <p className="pl-stand-t">{c.name}</p>
              <p className="pl-stand-sub">
                {countWord(c)} · {c.playing ? 'playing now' : 'waiting to play'} · goes back on the Recent shelf when something else plays
              </p>
              <div className="pl-stand-btns">
                <button type="button" className="px-pill is-gold" onClick={() => open(c)}>
                  Open
                </button>
                <button type="button" className="px-pill" onClick={() => c.temp && saveTemp(c.temp)}>
                  Save
                </button>
              </div>
            </div>
          </div>
        </section>
      )}
      <section className="pl-sec" aria-label="Saved playlists">
        <Heading k="Saved" n={String(m.saved.length)} />
        {m.saved.length ? <Shelf items={m.saved} label="Saved playlists" /> : <Empty saved />}
      </section>
      <SmartSec m={m} look="shelf" />
      <MadeSec m={m} look="shelf" />
      {place === 'after' && <ShelfFolders m={m} />}
      <section className="pl-sec" aria-label="Recent temporary playlists">
        <Heading k="Recent temporary" n={`${m.recent.length} of ${RECENT_MAX}`} />
        {m.recent.length ? <Shelf items={m.recent} label="Recent temporary playlists" start={m.saved.length} /> : <Empty />}
      </section>
    </>
  );
}

function Empty({ saved }: { saved?: boolean }) {
  return (
    <p className="pl-empty">
      {saved
        ? 'No saved playlists yet. Save a temporary one here, or use “Add to playlist” in a song’s menu.'
        : `Lists you play from “More like this” land here when something else plays. The last ${RECENT_MAX} are kept.`}
    </p>
  );
}

/**
 * m11r1-c: the folder playlists as a strip of index-card tabs across the top of the tab (a folder glyph, the name, the
 * song count); each opens its playlist page. Scrolls sideways when there are many.
 */
function FolderStrip({ m }: { m: ReturnType<typeof useEntries> }) {
  if (!m.folders.length) return null;
  return (
    <nav className="pl-fstrip" aria-label="Folder playlists">
      <span className="pl-fstrip-k">Folders</span>
      <ul className="pl-fstrip-row">
        {m.folders.map((e) => (
          <li key={e.ref.id}>
            <button type="button" className="pl-ftab" onClick={() => open(e)} aria-label={`Open folder playlist ${e.name}, ${countWord(e)}`} data-playing={e.playing || undefined}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" aria-hidden>
                <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
              </svg>
              <span className="pl-ftab-t">{e.name}</span>
              <span className="pl-ftab-n">{e.tracks.length}</span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The Playlists tab's list. `folderPlace` (M11 WP5, round m11r1): where the folder playlists sit. */
export function PlaylistsTab({ look = 'deck', folderPlace = 'after' }: { look?: PlaylistsLook; folderPlace?: FolderPlace }) {
  const m = useEntries();
  let body: ReactNode = null;
  // The strip replaces the heading: the looks below then show no Folders section.
  const place: FolderPlace = folderPlace;
  if (m.ready) body = look === 'index' ? <IndexLook m={m} place={place} /> : look === 'shelf' ? <ShelfLook m={m} place={place} /> : <DeckLook m={m} place={place} />;
  return (
    <div className={`pl-root pl-${look}`}>
      {/* The remote mix, on top while a session runs. */}
      <RemoteSection />
      {m.ready && place === 'strip' && <FolderStrip m={m} />}
      {body}
      {m.ready && <QueueSec m={m} look={look} />}
      <YearCard />
      <Suspense fallback={null}>
        <LastSession />
      </Suspense>
    </div>
  );
}

/** Counts for the shell's title card ("Playlists · 3 saved · 1 temporary"). */
export function usePlaylistCounts() {
  const temps = useTempPlaylists();
  const { playlists } = useCollections();
  const folders = useFolderPlaylists().length;
  const queues = useQueueHistory().list.length;
  const smart = smartPlaylists(useFilterPresets().presets).length;
  const auto = useAutoLists().length;
  const temporary = (temps.current && !temps.current.savedAs ? 1 : 0) + temps.recent.length;
  return { saved: playlists.length, temporary, folders, smart, queues, total: playlists.length + temporary + folders + smart + queues + auto };
}

/* ---------------- the opened playlist (deck page) ---------------- */

/** The page ends where the player bar starts (same rule as the "More like this" deck page). */
export function useBarGap(on: boolean) {
  const ref = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!on || !el) return;
    const bar = () => el.parentElement?.querySelector<HTMLElement>('.pb') ?? null;
    const fit = () => {
      const b = bar(),
        host = el.parentElement;
      el.style.bottom = b && host ? `${Math.max(0, host.getBoundingClientRect().bottom - b.getBoundingClientRect().top)}px` : '0px';
    };
    fit();
    const ro = new ResizeObserver(fit);
    const mo = new MutationObserver(() => (fit(), bar() && ro.observe(bar()!)));
    const b = bar();
    if (b) ro.observe(b);
    if (el.parentElement) mo.observe(el.parentElement, { childList: true, subtree: true });
    return () => (ro.disconnect(), mo.disconnect());
  }, [on]);
  return ref;
}

export type PageData = { /** The songs as listed: the unavailable ones in their places (unless they are hidden). */ all: Track[]; /** Those and the hidden ones. */ every: Track[]; /** The unavailable ones. */ gone: Track[]; old?: OldQueue; /** The page's one quiet line under the artist bar (absent = nothing worth saying). */ note?: string; savedId?: string; name: string; kicker: string; basis: string; tracks: Track[]; temp: TempPlaylist | null; label: string; origin: 'playlist' | TempPlaylist['origin']; source: SourceKind; folder?: boolean; /** M11b */ smartId?: string };

export function usePage(ref: ListRef | null): PageData | null {
  const temps = useTempPlaylists();
  const { playlists } = useCollections();
  const byKey = useTracksByKey();
  const folderLists = useFolderPlaylists();
  const presets = useFilterPresets();
  const runPreset = usePresetRunner();
  const history = useQueueHistory();
  const auto = useAutoLists();
  const { hideMissing } = usePrefs();
  return useMemo(() => {
    if (!ref) return null;
    const whole = (tracks: Track[]) => ({ tracks, all: tracks, every: tracks, gone: [] });
    const withGone = (keys: readonly string[], info?: InfoMap) => {
      const { all, missing } = withMissing(keys, byKey, info);
      const tracks = missing.length ? all.filter((t) => !isMissing(t)) : all;
      return { tracks, all: hideMissing ? tracks : all, every: all, gone: missing };
    };
    if (ref.kind === 'queue') {
      const q = history.list.find((x) => x.id === ref.id);
      if (!q) return null;
      const s = withGone(q.songs.map((x) => x.k), Object.fromEntries(q.songs.map((x) => [x.k, x])));
      const basis = `${q.kind === 'remote' ? 'What you listened to together' : 'A queue of this device'} · ${ago(q.at)}`;
      return { ...s, note: basis, old: q, name: q.name, kicker: 'Queue history', basis, temp: null, label: q.name, origin: 'other', source: 'queue' };
    }
    if (ref.kind === 'auto') {
      const l = auto.find((x) => x.id === ref.id);
      if (!l) return null;
      const tracks = l.songs.flatMap((x) => byKey.get(x.trackKey) ?? []);
      return { note: l.description, name: l.name, kicker: 'Made from the sound', basis: `${songsWord(tracks.length)} · ${l.description}`, ...whole(tracks), temp: null, label: l.name, origin: 'playlist', source: 'playlist', made: true };
    }
    if (ref.kind === 'smart') {
      // M11b: the songs are found again from the filters every time this page opens or the library, likes or
      // playlists change; Play and Shuffle take the list as it is at that moment.
      const p = presets.presets.find((x) => x.id === ref.id);
      if (!p) return null;
      const tracks = runPreset(p);
      const ms = tracks.reduce((s, t) => s + t.durationMs, 0);
      return { smartId: p.id, note: 'Found again from your filters each time', name: p.name, kicker: 'Smart playlist', basis: `${songsWord(tracks.length)} · ${formatDuration(ms)} · found again from your filters each time`, ...whole(tracks), temp: null, label: p.name, origin: 'playlist', source: 'playlist' };
    }
    // Each song once (M11 WP5): a stored list that holds a song twice shows it once (the record itself is left as it is).
    const list = (keys: readonly string[]) => uniqKeys(keys).map((k) => byKey.get(k)).filter((t): t is Track => !!t);
    if (ref.kind === 'folder') {
      const f = folderLists.find((x) => x.id === ref.id);
      if (!f) return null;
      const tracks = list(f.items);
      const ms = tracks.reduce((s, t) => s + t.durationMs, 0);
      return { note: 'In folder order · updates when the folder is scanned', name: f.name, kicker: 'Folder playlist', basis: `${songsWord(tracks.length)} · ${formatDuration(ms)} · in folder order · updates when the folder is scanned`, ...whole(tracks), temp: null, label: f.name, origin: 'playlist', source: 'folder', folder: true };
    }
    if (ref.kind === 'saved') {
      const p = playlists.find((x) => x.id === ref.id);
      if (!p) return null;
      const s = withGone(p.items, p.info);
      const { tracks } = s;
      const ms = tracks.reduce((s, t) => s + t.durationMs, 0);
      return { savedId: p.id, name: p.name, kicker: 'Playlist', basis: `Saved playlist · ${songsWord(tracks.length)} · ${formatDuration(ms)}`, ...s, temp: null, label: p.name, origin: 'playlist', source: 'playlist' };
    }
    const t = temps.current?.id === ref.id ? temps.current : temps.recent.find((x) => x.id === ref.id);
    if (!t) return null;
    const s = withGone(t.items);
    const basis = t.savedAs
      ? `Saved as “${t.savedAs.name}”`
      : t.endedAt
        ? `Recent temporary · ended ${ago(t.endedAt)} · kept with the last ${RECENT_MAX}`
        : t.kind === 'radio'
          ? 'Songs join as the radio plays · moves to Recent temporary when something else plays'
          : 'Moves to Recent temporary when something else plays or the list ends';
    return { note: basis, name: t.name, kicker: `Temporary · ${KIND_WORD[t.kind]}`, basis, ...s, temp: t, label: t.label, origin: t.origin, source: SOURCE_OF[t.kind] };
  }, [ref, temps, playlists, byKey, folderLists, presets, runPreset, history, hideMissing, auto]);
}

/** Rename, for the playlists that can be. */
export const renameList = (d: PageData) => (d.savedId ? (n: string) => collections().renamePlaylist(d.savedId!, n) : d.smartId ? async (n: string) => void filterPresets().rename(d.smartId!, n) : undefined);
/** Playing a recent temporary playlist makes it the current one again. */
export const reopenList = (d: PageData) => reopen(d.temp);
function reopen(t: TempPlaylist | null) {
  if (!t?.endedAt) return;
  const make = () => void tempPlaylists().reopen(t.id, t);
  if (!playerStore.get().sessionMode) return (tempWhenHere(null), make());
  tempWhenHere({ label: t.label, origin: t.origin, make }); // (on Remote the session asks first)
}
/** The playlist's own keys, beside Play and Shuffle: Save / Remove (temporary), Apply filters / Hide (smart). */
export function ListKeys({ data }: { data: PageData }) {
  const t = data.temp;
  const close = () => playlistsView.close();
  return (
    <>
      {t && !t.savedAs && (
        <button type="button" className="px-pill shrink-0" onClick={() => saveTemp(t)}>
          Save
        </button>
      )}
      {data.smartId && <SmartPageKeys id={data.smartId} name={data.name} onClose={close} />}
      {data.old && <OldKeys q={data.old} tracks={data.tracks} />}
      <MissingKeys gone={data.gone} />
      {data.savedId && <DeleteKey id={data.savedId} onClose={close} />}
      {t && t.endedAt && !t.savedAs && (
        <button type="button" className="px-pill shrink-0" onClick={() => (tempPlaylists().remove(t.id), toast(`Removed “${data.name}” from Recent temporary`), close())}>
          Remove
        </button>
      )}
    </>
  );
}

/** An old queue: go on where it was, keep it as a playlist, or let it go. */
function OldKeys({ q, tracks }: { q: OldQueue; tracks: readonly Track[] }) {
  const after = new Set(q.songs.slice(q.i).map((s) => s.k));
  const i = tracks.findIndex((t) => after.has(t.trackKey));
  return (
    <>
      {i > 0 && (
        <button type="button" className="px-pill shrink-0" title={`From “${tracks[i].title}”`} onClick={() => play(tracks, i, 'queue', { label: q.name, origin: 'other' })}>
          Go on where it was
        </button>
      )}
      <button type="button" className="px-pill shrink-0" onClick={() => void saveSongs(q.name, q.songs)}>Save</button>
      <button type="button" className="px-pill shrink-0" onClick={() => (playlistsView.close(), removeOld(q))}>Remove</button>
    </>
  );
}

function PlaylistPage({ data, onClose }: { data: PageData; onClose: () => void }) {
  const pageRef = useBarGap(true);
  const o = { label: data.label, origin: data.origin };
  const t = data.temp;
  // Playing a recent temporary playlist makes it the current one again.
  const before = () => reopen(t);
  const n = data.all.length;
  return (
    <section ref={pageRef} className="snd-page snd-deck pl-page" role="dialog" aria-label={data.name}>
      <header className="va-titlecard snd-deck-card">
        <button type="button" aria-label="Back to playlists" onClick={onClose} className="px-ibtn snd-deck-back">
          <I.back size={20} />
        </button>
        <div className="snd-page-head">
          <Mosaic tracks={data.tracks} label={data.name} className="snd-page-cover pl-page-cover" />
          <div className="min-w-0 flex-1">
            <p className="snd-kicker">{data.kicker}</p>
            <EditableTitle key={data.name} name={data.name} onRename={data.savedId ? (n) => collections().renamePlaylist(data.savedId!, n) : data.smartId ? async (n) => void filterPresets().rename(data.smartId!, n) : undefined} />
            <p className="snd-basis">{data.basis}</p>
            <div className="snd-actions">
              <button type="button" className="px-pill is-gold" disabled={!n} onClick={() => (before(), playInOrder(data.tracks, data.source, o))}>
                <I.play size={14} /> Play
              </button>
              <button type="button" className="px-pill" disabled={!n} onClick={() => (before(), shufflePlay(data.tracks, data.source, o))}>
                <I.shuffle size={14} /> Shuffle
              </button>
              {t && !t.savedAs && (
                <button type="button" className="px-pill" onClick={() => saveTemp(t)}>
                  Save
                </button>
              )}
              {data.smartId && <SmartPageKeys id={data.smartId} name={data.name} onClose={onClose} />}
              {data.savedId && <DeleteKey id={data.savedId} onClose={onClose} />}
              {t && t.endedAt && !t.savedAs && (
                <button type="button" className="px-pill" onClick={() => (tempPlaylists().remove(t.id), toast(`Removed “${data.name}” from Recent temporary`), onClose())}>
                  Remove
                </button>
              )}
            </div>
          </div>
        </div>
        {n > 0 && (
          <span key={n} className="va-rank snd-deck-rank" aria-hidden>
            {n}
          </span>
        )}
      </header>
      <div className="snd-page-body snd-deck-body">
        {n ? (
          <div className="snd-list" role="list" aria-label={data.name}>
            {data.all.map((tr, i) => (
              <div role="listitem" key={`${tr.trackKey}-${i}`}>
                <SongRow t={tr} index={i} onPlay={() => (before(), play(data.all, i, data.source, o))} />
              </div>
            ))}
          </div>
        ) : (
          <p className="snd-empty">None of this playlist’s songs are in the library right now.</p>
        )}
      </div>
    </section>
  );
}

/** M11b, a smart playlist's page: apply its filters on Songs, or take it out of Playlists (the filters stay; Undo). */
/** Delete a saved playlist (the songs stay in the library); Undo brings it back as it was. */
function DeleteKey({ id, onClose }: { id: string; onClose: () => void }) {
  const p = useCollections().playlists.find((x) => x.id === id);
  if (!p) return null;
  return (
    <button
      type="button"
      className="px-pill shrink-0"
      onClick={() => {
        onClose();
        void collections()
          .deletePlaylist(id)
          .then(() => toast(`Deleted the playlist “${p.name}”`, { label: 'Undo', run: () => void collections().restorePlaylist(p) }))
          .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e)));
      }}
    >
      Delete
    </button>
  );
}

function SmartPageKeys({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const p = useFilterPresets().presets.find((x) => x.id === id);
  const { missing } = usePresetTools();
  if (!p) return null;
  return (
    <>
      {missing(p).map((m) => (
        <MissingFilter key={`${m.kind}:${m.value}`} kind={m.kind} label={m.label} className="px-pill" onRemove={() => removeFromPreset(p, m.kind, m.value, m.label)} />
      ))}
      <button type="button" className="px-pill" onClick={() => (onClose(), applyPreset(p))}>
        <I.sliders size={14} /> Apply filters
      </button>
      <button
        type="button"
        className="px-pill"
        onClick={() => {
          filterPresets().setShow(id, false);
          onClose();
          toast(`“${name}” left Playlists · its filters stay in Your filters`, { label: 'Undo', run: () => void filterPresets().setShow(id, true) });
        }}
      >
        Hide from Playlists
      </button>
    </>
  );
}

/** Mount once per shell (next to SoundResultsHost). Escape goes back; focus returns to where it was. `inShell`: the shell
 *  draws the playlists itself (ProtoA3 LISTS_IN_SHELL); only the host's remote queue still opens here. */
export function PlaylistPageHost({ inShell }: { inShell?: boolean }) {
  const v = usePlaylistsView();
  const data = usePage(inShell ? null : v.open);
  const back = useRef<HTMLElement | null>(null);
  const isOpen = !!data;
  useEffect(() => playlistsView.host(), []);
  useBack(isOpen, () => playlistsView.close());
  useEffect(() => {
    if (!isOpen) return;
    back.current = (document.activeElement as HTMLElement | null) ?? null;
    // The save dialog's own Escape closes only the dialog.
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.pl-save') && (e.preventDefault(), playlistsView.close());
    window.addEventListener('keydown', k, true);
    return () => {
      window.removeEventListener('keydown', k, true);
      back.current?.focus?.();
    };
  }, [isOpen]);
  return (
    <>
      {data && <PlaylistPage key={`${v.open?.kind}:${v.open?.id}`} data={data} onClose={() => playlistsView.close()} />}
    </>
  );
}

/* ---------------- queue card ---------------- */

/** "Playing from ‹name›" as a button that opens the playlist (Queue card). */
export function PlayingFromButton({ p, onOpen }: { p: PlayingPlaylist; onOpen?: () => void }) {
  return (
    <button type="button" className="pl-from" onClick={() => (playlistsView.open(p.ref), onOpen?.())} aria-label={`Playing from ${p.name}${p.temporary ? ', a temporary playlist' : ''}. Open it in Playlists`}>
      <span className="pl-from-t">
        Playing from <b>{p.name}</b>
      </span>
      {p.temporary && <span className="pl-from-tag">Temporary</span>}
      <span className="pl-from-go" aria-hidden>
        Open <I.chevronDown size={12} className="-rotate-90" />
      </span>
    </button>
  );
}
