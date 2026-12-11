import { useRef, useState } from 'react';
import { useTrack } from '@/player/player';
import {
  AddHost, ArtistHeader, Cover, EmptyLibrary, I, LikeToggle, PlayAll, PrefsPanel, QueuePanel, Seek, SongList, Stage, Toaster, Transport, go, useBoot, useData, useEscape, useMotionAttr, useSearch,
} from './kit';
import './shells.css';

/**
 * D · Stage Home. The 3D stage is the home screen; the library is a sheet that rises over it (Gallery frames for
 * artists, Today rows for songs, a paper strip with the search and red-swash tabs). Peek = the song, controls and
 * three shortcuts; open = Songs · Artists · Queue. The sheet follows the finger. Settings slide in from the side.
 * Clicks: songs/artists/queue 1, search 1, settings 1, an artist's songs 2; a song's ⋯ actions are 3 from the
 * closed stage (2 once the sheet is open: it stays open). The stage stops drawing while anything covers it.
 */
type Tab = 'songs' | 'artists' | 'queue';

export function ProtoD() {
  useBoot();
  const { lib, songs, artists } = useData();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('songs');
  const [artistKey, setArtistKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [settings, setSettingsRaw] = useState(false);
  const res = useSearch(query);
  const artist = artists.find((a) => a.key === artistKey) ?? null;
  const motion = useMotionAttr();
  const search = useRef<HTMLInputElement>(null);
  const sheet = useRef<HTMLElement>(null);
  const setSettings = (v: boolean) => go(() => setSettingsRaw(v));
  const openTab = (x: Tab) => (setOpen(true), setTab(x), setArtistKey(null), setQuery(''));
  const openArtist = (name: string) => (setOpen(true), setTab('artists'), setQuery(''), setArtistKey(name.toLowerCase()));
  useEscape(settings, () => setSettings(false));
  useEscape(!settings && open, () => (query ? setQuery('') : artist ? go(() => setArtistKey(null)) : setOpen(false)));

  // The sheet follows the finger; on release a flick or a 60 px pull decides.
  const drag = useRef<{ y: number; t: number; base: number; max: number } | null>(null);
  const onDown = (e: React.PointerEvent) => {
    const el = sheet.current;
    if (!el) return;
    const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
    const peek = parseFloat(getComputedStyle(el).getPropertyValue('--peek')) || 236;
    drag.current = { y: e.clientY, t: performance.now(), base: m.m42, max: el.offsetHeight - peek };
    el.style.transition = 'none';
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const el = sheet.current;
    if (!d || !el) return;
    el.style.transform = `translateY(${Math.max(0, Math.min(d.max, d.base + e.clientY - d.y))}px)`;
  };
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    const el = sheet.current;
    drag.current = null;
    if (!d || !el) return;
    el.style.transition = '';
    el.style.transform = '';
    const dy = e.clientY - d.y;
    const v = dy / Math.max(1, performance.now() - d.t);
    if (Math.abs(dy) < 6) setOpen((o) => !o);
    else if (dy < -60 || v < -0.5) setOpen(true);
    else if (dy > 60 || v > 0.5) setOpen(false);
  };

  return (
    <div className="px-root sd" {...motion}>
      <Stage className="absolute inset-0" paused={open || settings} />
      <div className={`sd-dim ${open ? 'is-on' : ''}`} aria-hidden />
      <header className="sd-top">
        <p className="sd-brand">ClearSky <span>Jukebox</span></p>
        <div className="flex gap-1">
          <button type="button" aria-label="Search" onClick={() => (setOpen(true), setArtistKey(null), setTimeout(() => search.current?.focus(), 80))} className="px-ibtn sd-glass">
            <I.search size={20} />
          </button>
          <button type="button" aria-label="Settings" onClick={() => setSettings(true)} className="px-ibtn sd-glass">
            <I.gear size={20} />
          </button>
        </div>
      </header>

      <section ref={sheet} className={`sd-sheet ${open ? 'is-open' : ''}`} aria-label="Library">
        <div className="sd-handle-zone" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          <span className="sd-handle" aria-hidden />
          {open && (
            <button type="button" className="sd-close" onPointerDown={(e) => e.stopPropagation()} onClick={() => setOpen(false)} aria-label="Close the library, show the stage">
              <I.chevronDown size={16} /> Stage
            </button>
          )}
        </div>
        <SheetNow open={open} onArtist={openArtist} songsCount={songs.length} />
        {!open && (
          <div className="sd-quick">
            {(['songs', 'artists', 'queue'] as const).map((x) => (
              <button key={x} type="button" onClick={() => openTab(x)} className="px-pill">
                {x === 'songs' ? <I.songs size={15} /> : x === 'artists' ? <I.artists size={15} /> : <I.queue size={15} />}
                {x === 'songs' ? `Songs ${songs.length}` : x === 'artists' ? `Artists ${artists.length}` : 'Queue'}
              </button>
            ))}
          </div>
        )}
        <div className="sd-body" inert={!open}>
          <div className="sd-strip">
            <label className="sa-search sd-search">
              <I.search size={17} />
              <input ref={search} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search songs and artists" />
            </label>
          </div>
          <nav className="va-tabs sd-tabs" aria-label="Library view">
            {(['songs', 'artists', 'queue'] as const).map((x) => (
              <button key={x} type="button" className="va-tab" aria-current={tab === x && !query} onClick={() => go(() => (setTab(x), setArtistKey(null), setQuery('')))}>
                {x === 'songs' ? `Songs ${songs.length}` : x === 'artists' ? `Artists ${artists.length}` : 'Queue'}
              </button>
            ))}
          </nav>
          <div className="relative min-h-0 flex-1">
            {!lib.ready ? null : lib.tracks.length === 0 ? (
              <EmptyLibrary />
            ) : query.trim() ? (
              <div className="flex h-full flex-col">
                {res.artists.length > 0 && (
                  <div className="sa-chips">
                    {res.artists.map((a) => (
                      <button key={a.key} type="button" onClick={() => openArtist(a.artist)} className="sa-chip">
                        <Cover coverId={a.coverId} size={26} label={a.artist} className="rounded-full" />
                        {a.artist}
                      </button>
                    ))}
                  </div>
                )}
                <SongList tracks={res.songs} source="search" onArtist={openArtist} className="min-h-0 flex-1" empty={`Nothing matches “${res.q}”.`} />
              </div>
            ) : (
              <>
                <div className="sd-pane" hidden={tab !== 'songs'}>
                  <SongList tracks={songs} source="songs" onArtist={openArtist} className="h-full" />
                </div>
                <div className="sd-pane" hidden={tab !== 'queue'}>
                  <QueuePanel onArtist={openArtist} compact />
                </div>
                <div className="sd-pane sd-artists" hidden={tab !== 'artists' || !!artist}>
                  {artists.map((a, i) => (
                    <button key={a.key} type="button" onClick={() => go(() => setArtistKey(a.key))} className="ve-item text-left" style={{ ['--i' as string]: Math.min(i, 12) }}>
                      <div className="ve-frame sb-round">
                        <div>
                          <Cover coverId={a.coverId} size={140} label={a.artist} fill />
                        </div>
                      </div>
                      <p className="ve-t text-center">{a.artist}</p>
                      <p className="ve-a text-center">{a.tracks.length} songs</p>
                    </button>
                  ))}
                </div>
                {tab === 'artists' && artist && (
                  <div className="sd-pane flex flex-col">
                    <ArtistHeader a={artist} skin="gallery" onBack={() => go(() => setArtistKey(null))} />
                    <SongList tracks={artist.tracks} source="artist" className="min-h-0 flex-1" />
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </section>

      {settings && (
        <div className="sc-scrim" onClick={() => setSettings(false)} role="presentation">
          <aside className="sc-settings" role="dialog" aria-label="Settings" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 pt-4">
              <h2 className="font-[Cormorant_Garamond,serif] text-2xl font-semibold text-gold-100">Settings</h2>
              <button type="button" aria-label="Close settings" onClick={() => setSettings(false)} className="px-ibtn">
                <I.close size={20} />
              </button>
            </div>
            <PrefsPanel />
          </aside>
        </div>
      )}
      <Toaster />
      <AddHost />
    </div>
  );
}

/** The song strip at the top of the sheet: its own subscription, so the sheet and its lists never re-render with it. */
function SheetNow({ open, onArtist, songsCount }: { open: boolean; onArtist: (name: string) => void; songsCount: number }) {
  const t = useTrack();
  const { songs } = useData();
  if (!t)
    return (
      <div className="sd-now">
        <p className="flex-1 text-sm text-lilac">Pick something to play.</p>
        {songsCount > 0 && <PlayAll tracks={songs} source="songs" />}
      </div>
    );
  return (
    <>
      <div className="sd-now">
        <Cover coverId={t.coverId} size={52} label={t.title} className="ring-1 ring-gold-500/50" />
        <div className="min-w-0 flex-1">
          <p className="px-cap px-now">Now playing</p>
          <p className="truncate font-[Cormorant_Garamond,serif] text-xl font-semibold leading-tight text-gold-100">{t.title}</p>
          <button type="button" onClick={() => onArtist(t.artist)} className="max-w-full truncate text-left text-sm text-paper/85 hover:text-gold-100">
            {t.artist}
          </button>
        </div>
        <LikeToggle t={t} />
        <Transport size={46} extras={!open} minimal={open} className="sd-transport" />
      </div>
      <Seek className="sd-seek" times={!open} />
    </>
  );
}
