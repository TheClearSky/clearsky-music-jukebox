import { fold, pop, useBoth } from '@/ui/motion';
import { playerStore } from '@/player/player';
import { tempWhenHere } from '@/collections/tempWhenHere';
import { useBack } from '@/lib/back';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Track } from '@/library/model';
import { useLibrary } from '@/library/store';
import { AddAllRemote, Cover, I, play, playInOrder, shufflePlay, SongRow, toast } from '@/proto/kit';
import { usePrefs } from '@/prefs/prefs';
import { understanding, type SimilarSong } from '../api';
import { useClapQueue } from '../clap/clapService';
import { resolveTrack } from '../pool';
import { useSoundIndex } from '../soundIndex';
import { soundView, useSoundView, type SoundLook, type SoundView } from './view';
import { radioLabel } from '../radio';
import { tempPlaylists } from '@/collections/tempPlaylists';
import { playlistsView } from '@/collections/playlistsView';
import './sound.css';

/**
 * M5 WP3/WP4: where "More like this" and "Search by description" results appear. One results list, three looks (the
 * picker round m5r1 compares them): `card` rises like the queue card, `sheet` slides in from the side like the filter
 * sheet (bottom on phones) with a cover strip, `page` covers the library like a title-card page. Opened from the song
 * menu (More like this) or the search box (describe), through `soundView`.
 */
export type { SoundLook } from './view';

type Loaded = { songs: Track[]; scores: Map<string, number>; by: SimilarSong['by'] | 'words' | null; error: string | null; loading: boolean };

function basisLine(by: Loaded['by']): string {
  if (by === 'words') return 'Matched by the sound model to your words';
  if (by === 'sound-model' || by === 'both') return 'Picked by the sound model (CLAP), with tempo and timbre';
  if (by === 'signal') return 'Picked by signal maths: tempo, loudness, brightness and timbre';
  return '';
}

/** Run the query for the open view; re-run as more songs get measured (at most every few seconds). */
function useResults(v: SoundView): Loaded & { seed: Track | null; measured: number; total: number } {
  const ix = useSoundIndex();
  const lib = useLibrary();
  const p = usePrefs();
  const [st, setSt] = useState<Loaded>({ songs: [], scores: new Map(), by: null, error: null, loading: true });
  const seed = v?.kind === 'similar' ? resolveTrack(v.seedKey) : null;
  const key = v ? (v.kind === 'similar' ? `s:${v.seedKey}` : `d:${v.text}`) : '';
  const hard = `${key}|${p.clapAudio}|${p.signalMaths}|${p.clapText}`;
  const last = useRef<{ hard: string; at: number; seq: number }>({ hard: '', at: 0, seq: 0 });
  const [tick, setTick] = useState(0);
  const hasSongs = st.songs.length > 0;
  useEffect(() => {
    if (!v) return;
    const fresh = last.current.hard !== hard;
    // Results stay put while you look at them: new measurements refresh the list only while it is empty, at most
    // every 3 s (a later try is scheduled so the last measurement is never missed).
    if (!fresh && hasSongs) return;
    const wait = fresh ? 0 : 3000 - (Date.now() - last.current.at);
    if (wait > 0) {
      const id = setTimeout(() => setTick((n) => n + 1), wait);
      return () => clearTimeout(id);
    }
    const seq = ++last.current.seq;
    last.current = { hard, at: Date.now(), seq };
    if (fresh) setSt({ songs: [], scores: new Map(), by: null, error: null, loading: true });
    const run = v.kind === 'similar' ? understanding.similarTo(v.seedKey, 30) : understanding.searchByDescription(v.text, 30);
    // Only a newer request discards an answer (not a re-render).
    run
      .then((hits) => {
        if (seq !== last.current.seq) return;
        const songs = hits.map((h) => resolveTrack(h.trackKey)).filter((t): t is Track => !!t);
        const by = v.kind === 'describe' ? 'words' : ((hits[0] as SimilarSong | undefined)?.by ?? null);
        setSt({ songs, scores: new Map(hits.map((h) => [h.trackKey, h.score])), by, error: null, loading: false });
      })
      .catch((e: unknown) => seq === last.current.seq && setSt({ songs: [], scores: new Map(), by: null, error: e instanceof Error ? e.message : String(e), loading: false }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hard, ix.v, lib.tracks, hasSongs, tick]);
  const total = new Set(lib.tracks.filter((t) => !t.unplayable).map((t) => t.trackKey)).size;
  const measured = v?.kind === 'describe' || (p.clapAudio && ix.vecs.size) ? ix.vecs.size : ix.profiles.size;
  return { ...st, seed, measured: Math.min(measured, total), total };
}

function Empty({ v, r }: { v: NonNullable<SoundView>; r: ReturnType<typeof useResults> }) {
  const p = usePrefs();
  const cq = useClapQueue();
  if (r.loading) return <p className="snd-empty">Listening…</p>;
  if (r.error) return <p className="snd-empty">{r.error}</p>;
  if (v.kind === 'describe')
    return (
      <p className="snd-empty">
        {r.measured === 0 ? `The sound model has not listened to any songs yet${cq.running ? '; it is working through your library now' : ''}. Matches appear as it goes.` : 'No matches yet.'}
      </p>
    );
  if (!p.signalMaths && !p.clapAudio) return <p className="snd-empty">Turn on Sound analysis (or the sound model) in Settings to find songs that sound alike.</p>;
  return <p className="snd-empty">Measuring this song first; similar songs appear in a moment. Songs are measured in the background while you listen.</p>;
}

/** The page look ends where the player bar starts (the bar shows only while a song is loaded; on phones the tabs sit under it). */
function useBarGap(on: boolean) {
  const ref = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!on || !el) return;
    const bar = () => el.parentElement?.querySelector<HTMLElement>('.pb') ?? null;
    const fit = () => {
      const b = bar(), host = el.parentElement;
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

function Results({ look, onClose }: { look: SoundLook; onClose: () => void }) {
  const v = useSoundView()!;
  const r = useResults(v);
  const title = v.kind === 'similar' ? (r.seed?.title ?? 'This song') : `“${v.text}”`;
  const kicker = v.kind === 'similar' ? 'More like this' : 'Sounds like your words';
  // M5 temporary playlists: "More like ‹song›" is also the List's name, so the playlist follows it in the player.
  const label = v.kind === 'similar' ? `More like ${r.seed?.title ?? 'this song'}` : `Sounds like “${v.text}”`;
  /** A play action on "More like this" makes (or brings back) its temporary playlist; `go` opens it once the results
   * are closed (Playlists tab, in shells that have one). */
  const temp = (radio = false): (() => void) => {
    if (v.kind !== 'similar') return () => {};
    const title = r.seed?.title ?? 'this song';
    const id = tempPlaylists().start(
      radio
        ? { name: label, label: radioLabel(title), origin: 'radio', kind: 'radio', seedKey: v.seedKey, items: [v.seedKey] }
        : { name: label, kind: 'similar', seedKey: v.seedKey, items: r.songs.map((t) => t.trackKey) },
    );
    return () => playlistsView.canOpen() && playlistsView.open({ kind: 'temp', id });
  };
  const playing = (run: () => void) => {
    // (on Remote the session asks first: a temporary playlist only if it then plays here)
    if (v.kind === 'similar') tempWhenHere(playerStore.get().sessionMode ? { label, origin: 'other', make: () => void temp()() } : null);
    if (playerStore.get().sessionMode) return run(), onClose();
    const go = temp();
    run();
    onClose();
    go();
  };
  const startRadio = () => {
    if (v.kind !== 'similar') return;
    const go = playerStore.get().sessionMode ? () => {} : temp(true); // (radio.ts makes it when it plays here)
    void understanding
      .startRadio(v.seedKey)
      .then((s) => !s.asked && toast(s.songs ? `${s.label}: ${s.songs} songs, more as it plays` : `${s.label}: songs join as they are measured`))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e)));
    onClose();
    go();
  };
  const pageRef = useBarGap(look === 'page' || look === 'deck');
  const pageOut = useBoth(pageRef, pop);
  const head = (
    <>
      <p className="snd-kicker">{kicker}</p>
      <h2 className="snd-title">{title}</h2>
      <p className="snd-basis">
        {basisLine(r.by)}
        {r.total > 0 && r.measured < r.total && ` · compared with ${r.measured} of ${r.total} songs measured so far`}
      </p>
      <div className="snd-actions">
        <button type="button" className="px-pill is-gold" disabled={!r.songs.length} onClick={() => playing(() => playInOrder(r.songs, 'radio', { label, origin: 'other' }))}>
          <I.play size={14} /> Play
        </button>
        <button type="button" className="px-pill" disabled={!r.songs.length} onClick={() => playing(() => shufflePlay(r.songs, 'radio', { label, origin: 'other' }))}>
          <I.shuffle size={14} /> Shuffle
        </button>
        <AddAllRemote tracks={r.songs} />
        {v.kind === 'similar' && (
          <button type="button" className="px-pill" disabled={!r.songs.length} onClick={startRadio} title="An endless queue of songs like this one">
            Start radio
          </button>
        )}
      </div>
    </>
  );
  const list = r.songs.length ? (
    <div className="snd-list" role="list" aria-label={kicker}>
      {r.songs.map((t, i) => (
        <div role="listitem" key={t.trackKey}>
          <SongRow t={t} index={i} onPlay={() => playing(() => play(r.songs, i, 'radio', { label, origin: 'other' }))} />
        </div>
      ))}
    </div>
  ) : (
    <Empty v={v} r={r} />
  );
  const close = (
    <button type="button" aria-label="Close" onClick={onClose} className="px-ibtn">
      <I.close size={20} />
    </button>
  );
  if (look === 'sheet')
    return (
      <>
        <div className="pb-scrim fx-scrim" onClick={onClose} aria-hidden />
        <section className="fx-sheet snd-sheet" role="dialog" aria-modal="true" aria-label={kicker} tabIndex={-1}>
          <header className="fx-sheet-h">
            <span className="min-w-0">{head}</span>
            {close}
          </header>
          {r.songs.length > 0 && (
            <div className="snd-strip" aria-hidden>
              {r.seed && (
                <span className="snd-strip-seed">
                  <Cover coverId={r.seed.coverId} size={88} label={r.seed.title} />
                </span>
              )}
              {r.songs.slice(0, 8).map((t) => (
                <Cover key={t.trackKey} coverId={t.coverId} size={64} label={t.title} />
              ))}
            </div>
          )}
          <div className="fx-sheet-body">{list}</div>
        </section>
      </>
    );
  if (look === 'deck')
    return (
      <section ref={pageOut} className="snd-page snd-deck" role="dialog" aria-label={kicker}>
        <header className="va-titlecard snd-deck-card">
          <button type="button" aria-label="Back to the library" onClick={onClose} className="px-ibtn snd-deck-back">
            <I.back size={20} />
          </button>
          <div className="snd-page-head">
            {r.seed && <Cover coverId={r.seed.coverId} size={96} label={r.seed.title} className="snd-page-cover" />}
            <div className="min-w-0 flex-1">{head}</div>
          </div>
          {r.songs.length > 0 && (
            <span key={r.songs.length} className="va-rank snd-deck-rank" aria-hidden>
              {r.songs.length}
            </span>
          )}
        </header>
        <div className="snd-page-body snd-deck-body">{list}</div>
      </section>
    );
  if (look === 'page')
    return (
      <section ref={pageOut} className="snd-page" role="dialog" aria-label={kicker}>
        <header className="snd-page-card">
          <div className="snd-page-top">
            <button type="button" aria-label="Back to the library" onClick={onClose} className="px-ibtn">
              <I.back size={20} />
            </button>
          </div>
          <div className="snd-page-head">
            {r.seed && <Cover coverId={r.seed.coverId} size={96} label={r.seed.title} className="snd-page-cover" />}
            <div className="min-w-0 flex-1">{head}</div>
          </div>
          <span className="snd-page-n" aria-hidden>
            {r.songs.length || ''}
          </span>
        </header>
        <div className="snd-page-body">{list}</div>
      </section>
    );
  return (
    <>
      <div className="pb-scrim" onClick={onClose} aria-hidden />
      <section className="pb-qcard snd-card" role="dialog" aria-label={kicker}>
        <header className="flex items-start justify-between gap-2 px-4 pt-3">
          <span className="min-w-0">{head}</span>
          {close}
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto pb-2">{list}</div>
      </section>
    </>
  );
}

/** Mount once per shell (next to the queue card host). Escape closes; focus returns to where it was. */
export function SoundResultsHost({ look = 'card' }: { look?: SoundLook }) {
  const v = useSoundView();
  const back = useRef<HTMLElement | null>(null);
  useBack(v !== null, () => soundView.close());
  useEffect(() => {
    if (!v) return;
    back.current = (document.activeElement as HTMLElement | null) ?? null;
    // Capture phase: the panel closes first, and the shell's own Escape (clear the search, leave an artist) waits.
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && (e.preventDefault(), soundView.close());
    window.addEventListener('keydown', k, true);
    return () => {
      window.removeEventListener('keydown', k, true);
      back.current?.focus?.();
    };
  }, [v === null]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!v) return null;
  return <Results look={look} onClose={() => soundView.close()} />;
}

/**
 * The search box's describe row: shown above the songs while "Search by description" is on and something is typed.
 * One tap finds songs that SOUND like the words (the title search below stays as it is).
 */
export function DescribeRow({ query, noTextHits }: { query: string; noTextHits: boolean }) {
  const p = usePrefs();
  const q = query.trim();
  if (!p.clapText || q.length < 3) return null;
  return (
    <button ref={fold} type="button" className="snd-describe" onClick={() => soundView.openDescribe(q)}>
      <span className="snd-describe-star" aria-hidden>
        ✦
      </span>
      <span className="min-w-0 flex-1 truncate">
        {noTextHits ? 'No titles match. ' : ''}Find songs that <b>sound like</b> “{q}”
      </span>
      <I.chevronDown size={14} className="-rotate-90" />
    </button>
  );
}

/** Picker boards: open "More like this" for the playing song (or the first measured song) once the library is in. */
export function OpenSimilarOnce() {
  const lib = useLibrary();
  const ix = useSoundIndex();
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !lib.ready || !lib.tracks.length) return;
    const t = lib.tracks.find((x) => ix.profiles.has(x.trackKey) || ix.vecs.has(x.trackKey)) ?? lib.tracks[0];
    done.current = true;
    soundView.openSimilar(t);
  }, [lib.ready, lib.tracks, ix.v, ix.profiles, ix.vecs]);
  return null;
}
