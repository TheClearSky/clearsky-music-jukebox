import { useMemo, type ReactNode } from 'react';
import { player, useQueue, useTrack } from '@/player/player';
import { isNeutral, useSound } from '@/player/sound';
import { paletteVars, useNowPalette } from '@/theme/nowPalette';
import { Cover, I, NpCoverSrc, QueuePanel, Seek, Transport, Volume, useData, type Track } from './kit';
import { PlayingFromButton } from '@/collections/PlaylistsTab';
import { usePlayingPlaylist } from '@/collections/tempPlayerLink';
import { playlistsView } from '@/collections/playlistsView';
import './bar.css';

/**
 * R3b player bar (2026-12-10: "the bottom bar is a bit too plain ... i want the cover of the song playing to
 * influence the color of bottom bar"). Three looks, all fed by the playing cover's SAFE palette (src/theme/palette.ts:
 * paper text on the tint >= 7:1, accent on the tint >= 4.5:1):
 *   aura   - the cover's colour glows out from behind the cover thumbnail across a tinted bar
 *   frost  - the cover itself, blurred and darkened, is the bar's backdrop
 *   ribbon - a night bar with a cover-coloured ribbon on top that is also the progress line
 *   glow   - R3c: aura's tinted bar + ribbon's progress line (the R3b picks: d's "bottom bar color", c's ribbon)
 * The queue is E's fan of the next three covers at the right end (no Queue tab); it opens the queue card.
 */
export type BarLook = 'aura' | 'frost' | 'ribbon' | 'glow';

/**
 * Optional extra pieces (M9 WP4 picker boards: song sections). Without `addon` the bar is exactly as before.
 * `top`: a strip in the bar above the row; `seek`: drawn over the progress ribbon; `under`: a line under the artist;
 * `aside`: before the Sound button; `className`: on the bar root. `now` (M5 m5r2): right after the song's cover and
 * title (outside that button, so it may hold its own buttons).
 */
export type BarAddon = { className?: string; top?: ReactNode; seek?: ReactNode; under?: ReactNode; aside?: ReactNode; now?: ReactNode };

/** `phone` (picker round m14r1): a board's own row for phone widths (shown under 768 px, the usual row hidden there;
 * phone/phone.css). Absent = the bar exactly as before. */
export function PlayerBar({ look, onOpen, onQueue, queueOpen, onSound, soundOpen, addon, phone }: { look: BarLook; onOpen: () => void; onQueue: () => void; queueOpen: boolean; onSound: () => void; soundOpen: boolean; addon?: BarAddon; phone?: () => ReactNode }) {
  const fxOn = useSound();
  const shaped = fxOn.on && !isNeutral(fxOn);
  const t = useTrack();
  const pal = useNowPalette();
  const vars = useMemo(() => paletteVars(pal), [pal]);
  if (!t) return null;
  const now = (
    <button type="button" onClick={onOpen} className="pb-now" aria-label="Open now playing">
      <NpCoverSrc>
        <span className="pb-cover">
          <Cover coverId={t.coverId} size={48} label={t.title} />
        </span>
      </NpCoverSrc>
      <span className="min-w-0">
        <span className="pb-title">{t.title}</span>
        <span className="pb-artist">{t.artist}</span>
        {addon?.under}
      </span>
    </button>
  );
  return (
    <div className={`pb pb-${look} px-bar ${addon?.className ?? ''}`} role="region" aria-label="Player" style={vars}>
      {look === 'frost' && (
        <div className="pb-frostbg" aria-hidden>
          <Cover coverId={t.coverId} size={64} label="" fill />
        </div>
      )}
      <Seek times={false} className="pb-seek" />
      {addon?.seek}
      {addon?.top}
      <div className="pb-row">
        {addon?.now ? (
          <span className="pb-nowwrap">
            {now}
            {addon.now}
          </span>
        ) : (
          now
        )}
        <Transport size={42} minimal className="@3xl:hidden" />
        <Transport size={44} className="pb-transport hidden flex-1 justify-center @3xl:flex" />
        <Volume className="pb-vol hidden @4xl:block" />
        {addon?.aside}
        <button type="button" onClick={onSound} aria-expanded={soundOpen} className={`pb-snd ${shaped ? 'is-active' : ''}`} aria-label={`Sound: equalizer and effects${shaped ? ' (on)' : ''}`}>
          <I.sliders size={20} />
          <span>Sound</span>
        </button>
        <QueueFan onClick={onQueue} open={queueOpen} />
      </div>
      {phone && <div className="pb-phone">{phone()}</div>}
    </div>
  );
}

/** E's queue idea: the next three covers fanned like cards, labelled "Queue"; they spread on hover. */
export function QueueFan({ onClick, open }: { onClick: () => void; open: boolean }) {
  const { byId } = useData();
  const q = useQueue();
  const next = useMemo(() => player.upcoming(3).map((id) => byId.get(id)).filter((x): x is Track => Boolean(x)), [q, byId]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <button type="button" onClick={onClick} aria-expanded={open} className="pb-fan-btn" aria-label={`Queue${next.length ? `, next: ${next[0].title}` : ', empty'}`}>
      <span className="pb-fan">
        {next.length === 0 ? (
          <I.queue size={20} />
        ) : (
          next
            .slice()
            .reverse()
            .map((s, i, arr) => (
              <span key={s.fileKey} className="pb-fan-card" style={{ ['--k' as string]: arr.length - 1 - i }}>
                <Cover coverId={s.coverId} size={30} label={s.title} />
              </span>
            ))
        )}
      </span>
      <span className="pb-fan-label">Queue</span>
    </button>
  );
}

/** The queue as a card that rises out of the fan (PC: above the bar's right end; phone: a sheet over the list).
 * `footer` (M5 m5r2): pinned under the list; absent = the card as before. */
export function QueueCard({ onClose, onArtist, footer }: { onClose: () => void; onArtist: (name: string) => void; footer?: ReactNode }) {
  // M5: while a temporary or saved playlist plays, "Playing from ‹name›" opens it (Playlists tab).
  const playing = usePlayingPlaylist();
  const canOpen = playlistsView.canOpen();
  return (
    <>
      <div className="pb-scrim" onClick={onClose} aria-hidden />
      <section className="pb-qcard" role="dialog" aria-label="Queue">
        <header className="flex items-center justify-between px-4 pt-3">
          <h2 className="pb-qtitle">Queue</h2>
          <button type="button" aria-label="Close queue" onClick={onClose} className="px-ibtn">
            <I.close size={20} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <QueuePanel onArtist={onArtist} compact from={playing && canOpen ? <PlayingFromButton p={playing} onOpen={onClose} /> : undefined} />
        </div>
        {footer}
      </section>
    </>
  );
}
