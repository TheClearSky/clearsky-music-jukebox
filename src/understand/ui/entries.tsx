import { pop } from '@/ui/motion';
import { useEffect, useMemo, useState } from 'react';
import type { Track } from '@/library/model';
import { tooLongToAnalyse } from '@/analysis/heavy';
import { useLibrary } from '@/library/store';
import { SESSION_FOLDER } from '@/player/sessionTrack';
import { usePlayerSel, useQueue, useTrack } from '@/player/player';
import { queueView } from '@/player/queue';
import { usePrefs } from '@/prefs/prefs';
import { Cover, I, toast } from '@/proto/kit';
import { understanding } from '../api';
import { requestEmbedding } from '../clap/clapService';
import { resolveTrack } from '../pool';
import { requestProfile } from '../signalService';
import { useSoundIndex } from '../soundIndex';
import { soundView, useSoundView } from './view';
import './sound.css';

/**
 * M5 round m5r2 "Where More like this opens" (feedback on m5r1-c: "good idea but where does it even open from? where is
 * try more button when i play something?"). Five ways in, all for the song that is PLAYING; every one opens the same
 * results page (SoundResults, look `page`). Each says what it does in words and explains itself when it cannot work:
 *   none       - nothing is loaded (the bar is gone; Now Playing and the queue say "Play a song first")
 *   off        - Sound analysis and the sound model are both off in Settings (disabled, says where to turn it on)
 *   measuring  - this song has not been measured yet: still opens (the page says it is measuring, and fills in); the
 *                song is asked for first in the background queue the moment it plays
 *   ready      - measured: results are there at once
 * Colours: paper / gold / lilac on the night panels and on the cover tint (paper on --cv-deep >= 7:1); no green; cyan
 * only as the focus ring. Nothing here follows the beat.
 *   cant       - it will never be measured here (a friend's song that is not in this library, or a very long file):
 *                disabled, says why, and never "measuring" for ever (2026-12-20)
 */
export type SeedState = 'none' | 'off' | 'cant' | 'measuring' | 'ready';
export type Seed = { t: Track | null; state: SeedState; open: boolean };

/** The playing song as a "More like this" seed: can it be used yet, and is its page open now. */
export function useSeed(): Seed {
  const t = useTrack();
  const p = usePrefs();
  const ix = useSoundIndex();
  const v = useSoundView();
  const key = t?.trackKey ?? null;
  const off = !p.signalMaths && !p.clapAudio;
  const { tracks } = useLibrary();
  const cant = useMemo(() => !!t && (tooLongToAnalyse(t) || (t.folderId === SESSION_FOLDER && !tracks.some((x) => x.trackKey === t.trackKey && !x.unplayable))), [t, tracks]);
  const measured = !!key && (ix.profiles.has(key) || (p.clapAudio && ix.vecs.has(key)));
  // A song you are listening to is the one you are most likely to ask about: measure it next.
  useEffect(() => {
    if (!key || off || cant || !ix.loaded || measured) return;
    requestProfile(key);
    if (p.clapAudio) requestEmbedding(key);
  }, [key, off, cant, ix.loaded, measured, p.clapAudio]);
  const state: SeedState = !t ? 'none' : off ? 'off' : measured ? 'ready' : cant ? 'cant' : 'measuring';
  return { t, state, open: !!t && v?.kind === 'similar' && v.seedKey === t.trackKey };
}

/** Open the page for the playing song. Now Playing closes first (the page lives under it); `close` shuts a card. */
export function openMoreLike(t: Track, close?: () => void) {
  window.dispatchEvent(new CustomEvent('jukebox:now-playing', { detail: { open: false } }));
  close?.();
  soundView.openSimilar(t);
}

export function startRadioFrom(t: Track) {
  void understanding
    .startRadio(t.trackKey)
    .then((r) => !r.asked && toast(r.songs ? `${r.label}: ${r.songs} songs, more as it plays` : `${r.label}: songs join as they are measured`))
    .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e)));
}

/** One sentence per state, for titles and screen readers. */
export function seedHint(s: Seed): string {
  if (s.state === 'none') return 'Play a song first, then find songs that sound like it';
  if (s.state === 'off') return 'Sound analysis is off: turn it on in Settings to find songs that sound alike';
  if (s.state === 'cant') return s.t!.folderId === SESSION_FOLDER ? `“${s.t!.title}” is not in your library, so similar songs cannot be found for it here` : `“${s.t!.title}” is too long to compare with other songs`;
  if (s.state === 'measuring') return `Measuring “${s.t!.title}” first; similar songs appear in a moment`;
  return s.open ? 'Close the songs like this one' : `Songs that sound like “${s.t!.title}”`;
}

/** Two overlapping circles: "alike". */
export const AlikeIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth={1.8}>
    <circle cx="9" cy="12" r="5.5" />
    <circle cx="15" cy="12" r="5.5" />
  </svg>
);

/* ---------------- a · chip on the title line (bar, every width) ---------------- */

/** Right after the song's title in the player bar. PC: "More like this"; phones: "Like this" (the bar is narrow). */
export function TitleChip() {
  const s = useSeed();
  if (!s.t) return null;
  const run = () => (s.open ? soundView.close() : openMoreLike(s.t!));
  return (
    <button type="button" className={`mlt-chip is-${s.state}`} disabled={s.state === 'off' || s.state === 'cant'} aria-pressed={s.open} aria-label={seedHint(s)} title={seedHint(s)} onClick={run}>
      <AlikeIcon size={14} />
      <span className="mlt-wide">{s.state === 'off' ? 'Analysis off' : 'More like this'}</span>
      <span className="mlt-narrow">{s.state === 'off' ? 'Analysis off' : 'Like this'}</span>
      {s.state === 'measuring' && <span className="mlt-chip-wait">measuring</span>}
    </button>
  );
}

/* ---------------- b · bar button (PC) + Now Playing pill (every width), like Lyrics ---------------- */

/** Beside Lyrics and Sound in the bar, styled like them. PC widths only: the phone bar is full (phones get the pill). */
export function BarButton() {
  const s = useSeed();
  return (
    <button
      type="button"
      className={`pb-snd mlt-barbtn ${s.open ? 'is-active' : ''}`}
      disabled={s.state === 'off' || s.state === 'cant' || s.state === 'none'}
      aria-pressed={s.open}
      aria-label={seedHint(s)}
      title={seedHint(s)}
      onClick={() => s.t && (s.open ? soundView.close() : openMoreLike(s.t))}
    >
      <span className="relative">
        <AlikeIcon size={20} />
        {s.state === 'measuring' && <span className="mlt-dot" aria-hidden />}
      </span>
      <span>{s.state === 'measuring' ? 'Measuring' : 'Like this'}</span>
    </button>
  );
}

/** In Now Playing's top bar, before Lyrics and Queue (every width). */
export function NpPill() {
  const s = useSeed();
  if (!s.t) return null;
  return (
    <button type="button" className="px-pill mlt-nppill bg-black/50" disabled={s.state === 'off' || s.state === 'cant'} aria-label={seedHint(s)} title={seedHint(s)} onClick={() => openMoreLike(s.t!)}>
      <AlikeIcon size={16} />
      {s.state === 'off' ? 'Analysis off' : s.state === 'measuring' ? 'More like this · measuring' : 'More like this'}
    </button>
  );
}

/* ---------------- c · a peek of the matches in Now Playing, under the title ---------------- */

/** The first few matches for a song (re-asked as more songs get measured, until there are enough). */
function usePeek(key: string | null, ready: boolean, n: number): Track[] {
  const ix = useSoundIndex();
  const [songs, setSongs] = useState<{ key: string | null; list: Track[] }>({ key: null, list: [] });
  const full = songs.key === key && songs.list.length >= n;
  const tick = full ? -1 : ix.v >> 2;
  useEffect(() => {
    if (!key || !ready) return;
    let live = true;
    understanding
      .similarTo(key, n)
      .then((hits) => live && setSongs({ key, list: hits.map((h) => resolveTrack(h.trackKey)).filter((x): x is Track => !!x) }))
      .catch(() => {});
    return () => void (live = false);
  }, [key, ready, n, tick]);
  return songs.key === key && ready ? songs.list : [];
}

const PEEK = 5;
export function NpPeek() {
  const s = useSeed();
  const list = usePeek(s.t?.trackKey ?? null, s.state === 'ready', PEEK);
  if (!s.t) return null;
  if (s.state === 'off')
    return (
      <p className="mlt-peek is-off">
        <AlikeIcon size={16} /> Songs like this one show here when Sound analysis is on (Settings).
      </p>
    );
  if (s.state === 'cant')
    return (
      <p className="mlt-peek is-off">
        <AlikeIcon size={16} /> {seedHint(s)}.
      </p>
    );
  const waiting = s.state === 'measuring' || list.length === 0;
  return (
    <button type="button" className="mlt-peek" aria-label={seedHint(s)} onClick={() => openMoreLike(s.t!)}>
      <span className="mlt-peek-h">
        <span className="mlt-peek-k">More like this</span>
        <span className="mlt-peek-sub">{s.state === 'measuring' ? 'Measuring this song…' : waiting ? 'Finding songs…' : 'Songs that sound like it'}</span>
      </span>
      <span className="mlt-peek-covers" aria-hidden>
        {Array.from({ length: PEEK }, (_, i) =>
          list[i] ? (
            <span key={list[i].trackKey} className="mlt-peek-c" style={{ ['--i' as string]: i }}>
              <Cover coverId={list[i].coverId} size={44} label="" />
            </span>
          ) : (
            <span key={`e${i}`} className="mlt-peek-c is-empty" />
          ),
        )}
      </span>
      <span className="mlt-peek-go">
        See all <I.chevronDown size={14} className="-rotate-90" />
      </span>
    </button>
  );
}

/* ---------------- d · a prompt when the queue is about to run out ---------------- */

/**
 * Over the top edge of the bar while the LAST song of the queue plays (nothing up next, Repeat off, not already a
 * radio). Dismissed per song. `force` (picker board only) shows it whatever the queue holds.
 */
export function QueueEndPrompt({ force = false }: { force?: boolean }) {
  const s = useSeed();
  const q = useQueue();
  const [gone, setGone] = useState<string | null>(null);
  const ending = useMemo(() => {
    const v = queueView(q);
    return !!v.current && !v.ended && v.upNextCount === 0 && v.end.kind === 'stops' && q.origin !== 'radio';
  }, [q]);
  // M13: while a session's song plays, what comes next is the session's queue, not this device's.
  const session = usePlayerSel((x) => x.sessionMode);
  if (!s.t || session || s.state === 'cant' || !(force || ending) || gone === s.t.trackKey) return null;
  const t = s.t;
  const done = () => setGone(t.trackKey);
  return (
    <div ref={pop} className="mlt-end" role="status">
      <p className="mlt-end-text">
        <b>Queue ends after this song.</b> <span>Keep going with songs like “{t.title}”?</span>
        {s.state === 'measuring' && <span className="mlt-end-note"> (measuring it first)</span>}
        {s.state === 'off' && <span className="mlt-end-note"> Turn on Sound analysis in Settings first.</span>}
      </p>
      <span className="mlt-end-btns">
        <button type="button" className="mlt-end-btn is-main" disabled={s.state === 'off'} onClick={() => (done(), openMoreLike(t))}>
          <AlikeIcon size={14} /> More like this
        </button>
        <button type="button" className="mlt-end-btn" disabled={s.state === 'off'} title="An endless queue of songs like this one, after it" onClick={() => (done(), startRadioFrom(t))}>
          Start radio
        </button>
        <button type="button" className="mlt-end-x" aria-label="Not now" title="Not now" onClick={done}>
          <I.close size={16} />
        </button>
      </span>
    </div>
  );
}

/* ---------------- e · "Keep going" pinned under the queue card's list ---------------- */

export function QueueKeepGoing({ close }: { close: () => void }) {
  const s = useSeed();
  const q = useQueue();
  const left = useMemo(() => queueView(q).upNextCount, [q]);
  if (!s.t)
    return (
      <footer className="mlt-keep">
        <p className="mlt-keep-sub">Play a song, then find more that sound like it here.</p>
      </footer>
    );
  const t = s.t;
  return (
    <footer className="mlt-keep">
      <p className="mlt-keep-k">{left === 0 ? 'The queue ends after this song' : `Keep going after ${left === 1 ? 'the last song' : `these ${left}`}`}</p>
      <div className="mlt-keep-row">
        <button type="button" className="mlt-keep-go" disabled={s.state === 'off'} aria-label={seedHint(s)} onClick={() => openMoreLike(t, close)}>
          <Cover coverId={t.coverId} size={40} label="" />
          <span className="min-w-0 flex-1">
            <span className="mlt-keep-t">More like “{t.title}”</span>
            <span className="mlt-keep-sub">{s.state === 'off' ? 'Sound analysis is off (Settings)' : s.state === 'measuring' ? 'Measuring this song first…' : 'Songs that sound like the one playing'}</span>
          </span>
          <I.chevronDown size={16} className="-rotate-90 shrink-0" />
        </button>
        <button type="button" className="px-pill mlt-keep-radio" disabled={s.state === 'off'} title="An endless queue of songs like this one, after it" onClick={() => (close(), startRadioFrom(t))}>
          Start radio
        </button>
      </div>
    </footer>
  );
}
