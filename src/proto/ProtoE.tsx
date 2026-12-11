import { useEffect, useMemo, useRef, useState } from 'react';
import { player, playerStore, useQueue, useTrack } from '@/player/player';
import { prefs, usePrefs } from '@/prefs/prefs';
import {
  AddHost, NpCoverSrc, Cover, EmptyLibrary, I, NowPlayingOverlay, PlayAll, PrefsPanel, QueuePanel, Seek, SongList, Toaster, Transport, Volume, azLetter, formatDuration, go, play, shufflePlay, toast, useBoot, useData, useEscape, useMotionAttr, useSearch,
  type ArtistGroup, type Track,
} from './kit';
import './shells.css';

/**
 * E · Command Bar. One library screen (a paper title card, artist chips, Today rows) and one bar that finds
 * everything: songs, artists, AND actions ("shuffle all", "open queue", "stage: orrery", "lyrics online: off").
 * Ctrl/Cmd+K or "/" focuses it. The queue is a labelled fan of the next three covers beside the player; Queue,
 * All artists and Settings share one drawer. Clicks: search 0-1, any artist 2 (All artists, the name), queue 1,
 * settings 1, now playing 1, play next 2.
 */
type Cmd = { id: string; label: string; hint?: string; run: () => void };
type Drawer = null | 'queue' | 'artists' | 'settings';

export function ProtoE() {
  useBoot();
  const { lib, songs, artists, artistsAZ, byId, hours } = useData();
  const pr = usePrefs();
  const [query, setQuery] = useState('');
  const [focus, setFocus] = useState(false);
  const [sel, setSel] = useState(-1);
  const [artistKey, setArtistKey] = useState<string | null>(null);
  const [drawer, setDrawerRaw] = useState<Drawer>(null);
  const [np, setNp] = useState(false);
  const res = useSearch(query);
  const artist = artists.find((a) => a.key === artistKey) ?? null;
  const input = useRef<HTMLInputElement>(null);
  const motion = useMotionAttr();
  const setDrawer = (d: Drawer) => go(() => setDrawerRaw(d));
  const openArtist = (name: string) => go(() => (setNp(false), setDrawerRaw(null), setArtistKey(name.toLowerCase())));
  useEscape(drawer !== null && !np, () => setDrawer(null));
  useEscape(drawer === null && !np && !focus && artist !== null, () => go(() => setArtistKey(null)));

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const typing = /^(INPUT|TEXTAREA)$/.test((e.target as HTMLElement).tagName);
      if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !typing)) {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  const commands: Cmd[] = useMemo(
    () => [
      { id: 'queue', label: 'Open the queue', run: () => setDrawer('queue') },
      { id: 'artists', label: 'Browse all artists', run: () => setDrawer('artists') },
      { id: 'prefs', label: 'Open settings', run: () => setDrawer('settings') },
      { id: 'shuffle', label: 'Shuffle all songs', run: () => shufflePlay(songs, 'songs') },
      { id: 'np', label: 'Open now playing', run: () => go(() => setNp(true)) },
      ...(['turntable', 'orrery', 'constellation', 'off'] as const).map((s) => ({ id: `stage-${s}`, label: `Stage: ${s === 'off' ? 'off (cover only)' : s}`, hint: pr.stage === s ? 'current' : undefined, run: () => (prefs.set({ stage: s }), toast(`Stage: ${s}`)) })),
      { id: 'lrclib', label: `Lyrics online (LRCLIB): turn ${pr.lyricsOnline ? 'off' : 'on'}`, run: () => prefs.set({ lyricsOnline: !pr.lyricsOnline }) },
      {
        id: 'repeat',
        label: 'Repeat: cycle off / all / one',
        run: () => {
          const r = playerStore.get().queue.repeat;
          player.repeat(r === 'off' ? 'all' : r === 'all' ? 'one' : 'off');
        },
      },
    ],
    [songs, pr.stage, pr.lyricsOnline], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const q = res.q.toLowerCase();
  const cmdHits = q ? commands.filter((c) => q.split(/\s+/).every((w) => c.label.toLowerCase().includes(w))) : commands.slice(0, 4);
  type Item = { kind: 'artist' | 'song' | 'cmd'; key: string; label: string; sub?: string; cover?: string | null; run: () => void };
  const items: Item[] = [
    ...res.artists.slice(0, 4).map((a) => ({ kind: 'artist' as const, key: a.key, label: a.artist, sub: `${a.tracks.length} songs`, cover: a.coverId, run: () => openArtist(a.artist) })),
    ...res.songs.slice(0, 6).map((t, i) => ({ kind: 'song' as const, key: t.fileKey, label: t.title, sub: t.artist, cover: t.coverId, run: () => play(res.songs, i, 'search') })),
    ...cmdHits.slice(0, 6).map((c) => ({ kind: 'cmd' as const, key: c.id, label: c.label, sub: c.hint, run: c.run })),
  ];
  const close = () => (setFocus(false), input.current?.blur());
  const runItem = (it: Item) => {
    it.run();
    setQuery('');
    setSel(-1);
    close();
  };
  const listTracks = artist ? artist.tracks : songs;

  return (
    <div className="px-root se" {...motion}>
      <div className="flex h-full flex-col">
        <div className="se-barwrap">
          <div className={`se-cmd ${focus ? 'is-focus' : ''}`}>
            <I.search size={18} />
            <input
              ref={input}
              type="search"
              role="combobox"
              aria-expanded={focus}
              aria-controls="se-palette"
              aria-activedescendant={focus && sel >= 0 ? `se-opt-${sel}` : undefined}
              aria-label="Search songs, artists or commands"
              value={query}
              placeholder="Search or type a command"
              onChange={(e) => (setQuery(e.target.value), setSel(e.target.value.trim() ? 0 : -1))}
              onFocus={() => setFocus(true)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') (e.preventDefault(), setSel((s) => Math.min(items.length - 1, s + 1)));
                else if (e.key === 'ArrowUp') (e.preventDefault(), setSel((s) => Math.max(0, s - 1)));
                else if (e.key === 'Enter' && sel >= 0 && items[sel]) (e.preventDefault(), runItem(items[sel]));
                else if (e.key === 'Escape') (e.preventDefault(), query ? (setQuery(''), setSel(-1)) : close());
              }}
            />
            <kbd className="se-kbd">Ctrl K</kbd>
            <button type="button" aria-label="Settings" onClick={() => setDrawer('settings')} className="px-ibtn">
              <I.gear size={19} />
            </button>
          </div>
          {focus && (
            <div id="se-palette" role="listbox" aria-label="Results and commands" className="se-palette">
              {(['artist', 'song', 'cmd'] as const).map((k) => {
                const group = items.map((it, i) => ({ it, i })).filter((x) => x.it.kind === k);
                if (!group.length) return null;
                return (
                  <div key={k} role="group" aria-label={k === 'artist' ? 'Artists' : k === 'song' ? 'Songs' : 'Actions'}>
                    <p className="px-cap px-3 pt-2 pb-1 text-violet-300">{k === 'artist' ? 'Artists' : k === 'song' ? 'Songs' : q ? 'Actions' : 'Try'}</p>
                    {group.map(({ it, i }) => (
                      <button key={it.key} id={`se-opt-${i}`} type="button" role="option" aria-selected={sel === i} onMouseEnter={() => setSel(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => runItem(it)} className="se-opt">
                        {it.kind === 'cmd' ? <span className="se-cmd-ico">›</span> : <Cover coverId={it.cover ?? null} size={30} label={it.label} className={it.kind === 'artist' ? 'rounded-full' : ''} />}
                        <span className="min-w-0 flex-1 truncate">{it.label}</span>
                        {it.sub && <span className="truncate text-xs text-lilac">{it.sub}</span>}
                      </button>
                    ))}
                  </div>
                );
              })}
              {items.length === 0 && <p className="p-3 text-sm text-lilac">Nothing matches “{res.q}”.</p>}
            </div>
          )}
        </div>
        {/* Clicking outside the palette only closes it (never the row underneath). */}
        {focus && <div className="se-scrim" onMouseDown={(e) => (e.preventDefault(), close())} aria-hidden />}

        <main className="flex min-h-0 flex-1 flex-col">
          {!lib.ready ? null : lib.tracks.length === 0 ? (
            <EmptyLibrary />
          ) : (
            <>
              <header className="va-titlecard se-card">
                {artist && (
                  <button type="button" aria-label="Back to all songs" onClick={() => go(() => setArtistKey(null))} className="px-ibtn se-back">
                    <I.back size={20} />
                  </button>
                )}
                <p className="va-kicker">{artist ? `Artist · ${formatDuration(artist.tracks.reduce((s, t) => s + t.durationMs, 0))}` : `Every song · ${hours} hours`}</p>
                <h1 className="va-title se-title">{artist ? artist.artist : 'All Songs'}</h1>
                <span className="va-rank" aria-hidden>{listTracks.length}</span>
              </header>
              <div className="se-chips">
                <PlayAll tracks={listTracks} source={artist ? 'artist' : 'songs'} />
                {!artist && (
                  <>
                    <span className="mx-1 h-5 w-px shrink-0 bg-violet-300/30" aria-hidden />
                    <button type="button" onClick={() => setDrawer('artists')} className="sa-chip se-all">
                      <I.artists size={16} /> All artists {artists.length}
                    </button>
                    {artists.slice(0, 24).map((a) => (
                      <button key={a.key} type="button" onClick={() => openArtist(a.artist)} className="sa-chip">
                        <Cover coverId={a.coverId} size={24} label={a.artist} className="rounded-full" />
                        {a.artist}
                      </button>
                    ))}
                  </>
                )}
              </div>
              <div className="relative min-h-0 flex-1">
                <div className="se-list" hidden={!!artist}>
                  <SongList tracks={songs} source="songs" onArtist={openArtist} className="min-h-0 flex-1" />
                </div>
                {artist && (
                  <div className="se-list">
                    <SongList tracks={artist.tracks} source="artist" className="min-h-0 flex-1" />
                  </div>
                )}
              </div>
            </>
          )}
        </main>
        <BarE onOpen={() => go(() => setNp(true))} onQueue={() => setDrawer('queue')} byId={byId} />
      </div>

      {drawer && (
        <div className="sc-scrim" onClick={() => setDrawer(null)} role="presentation">
          <aside className="sc-settings" role="dialog" aria-label={drawer} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2 px-4 pt-4">
              <div className="px-seg">
                {(['queue', 'artists', 'settings'] as const).map((d) => (
                  <button key={d} type="button" aria-pressed={drawer === d} onClick={() => setDrawerRaw(d)}>
                    {d === 'queue' ? 'Queue' : d === 'artists' ? 'Artists' : 'Settings'}
                  </button>
                ))}
              </div>
              <button type="button" aria-label="Close" onClick={() => setDrawer(null)} className="px-ibtn">
                <I.close size={20} />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {drawer === 'queue' ? <QueuePanel onArtist={openArtist} /> : drawer === 'artists' ? <ArtistIndex artists={artistsAZ} onPick={(a) => openArtist(a.artist)} /> : <PrefsPanel />}
            </div>
          </aside>
        </div>
      )}
      {np && <NowPlayingOverlay onClose={() => go(() => setNp(false))} onQueue={() => go(() => (setNp(false), setDrawerRaw('queue')))} onArtist={openArtist} />}
      <Toaster />
      <AddHost />
    </div>
  );
}

function ArtistIndex({ artists, onPick }: { artists: ArtistGroup[]; onPick: (a: ArtistGroup) => void }) {
  let last = '';
  return (
    <ul className="pb-4">
      {artists.map((a) => {
        const L = azLetter(a.artist);
        const head = L !== last;
        last = L;
        return (
          <li key={a.key}>
            {head && <p className="se-letter">{L}</p>}
            <button type="button" onClick={() => onPick(a)} className="sc-artist">
              <Cover coverId={a.coverId} size={36} label={a.artist} className="rounded-full" />
              <span className="min-w-0 flex-1 truncate text-sm text-paper">{a.artist}</span>
              <span className="text-xs tabular-nums text-lilac">{a.tracks.length}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function BarE({ onOpen, onQueue, byId }: { onOpen: () => void; onQueue: () => void; byId: Map<string, Track> }) {
  const t = useTrack();
  const q = useQueue();
  const next3 = useMemo(() => player.upcoming(3).map((id) => byId.get(id)).filter((x): x is Track => Boolean(x)), [q, byId]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="se-bar px-bar" role="region" aria-label="Player">
      {t ? (
        <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left @3xl:max-w-80" aria-label="Open now playing">
          <NpCoverSrc>
            <Cover coverId={t.coverId} size={46} label={t.title} className="ring-1 ring-gold-500/50" />
          </NpCoverSrc>
          <span className="min-w-0">
            <span className="block truncate text-sm text-paper">{t.title}</span>
            <span className="block truncate text-xs text-lilac">{t.artist}</span>
          </span>
        </button>
      ) : (
        <span className="flex-1 text-xs text-lilac">Nothing playing. Pick a song, or press Ctrl K.</span>
      )}
      {t && (
        <div className="hidden flex-1 flex-col items-center @3xl:flex">
          <Transport size={40} />
          <Seek className="w-full max-w-xl" />
        </div>
      )}
      {t && <Transport size={40} minimal className="@3xl:hidden" />}
      <Volume className="hidden @5xl:block" />
      <button type="button" onClick={onQueue} className="se-queue" aria-label={`Queue${next3.length ? `, next: ${next3[0].title}` : ', empty'}`}>
        <span className="se-fan">
          {next3.length === 0 ? (
            <I.queue size={20} />
          ) : (
            next3
              .slice()
              .reverse()
              .map((s, i, arr) => (
                <span key={s.fileKey} className="se-fan-card" style={{ ['--k' as string]: arr.length - 1 - i }}>
                  <Cover coverId={s.coverId} size={30} label={s.title} />
                </span>
              ))
          )}
        </span>
        <span className="se-queue-label">Queue</span>
      </button>
    </div>
  );
}
