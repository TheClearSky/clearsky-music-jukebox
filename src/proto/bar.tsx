import { useMemo } from 'react';
import { player, useQueue, useTrack } from '@/player/player';
import { isNeutral, useSound } from '@/player/sound';
import { paletteVars, useNowPalette } from '@/theme/nowPalette';
import { Cover, I, NpCoverSrc, QueuePanel, Seek, Transport, Volume, useData, type Track } from './kit';
import './bar.css';

/**
 * R3b player bar (Deepak 2026-12-10: "the bottom bar is a bit too plain ... i want the cover of the song playing to
 * influence the color of bottom bar"). Three looks, all fed by the playing cover's SAFE palette (src/theme/palette.ts:
 * paper text on the tint >= 7:1, accent on the tint >= 4.5:1):
 *   aura   - the cover's colour glows out from behind the cover thumbnail across a tinted bar
 *   frost  - the cover itself, blurred and darkened, is the bar's backdrop
 *   ribbon - a night bar with a cover-coloured ribbon on top that is also the progress line
 *   glow   - R3c: aura's tinted bar + ribbon's progress line (Deepak's R3b picks: d's "bottom bar color", c's ribbon)
 * The queue is E's fan of the next three covers at the right end (no Queue tab); it opens the queue card.
 */
export type BarLook = 'aura' | 'frost' | 'ribbon' | 'glow';

export function PlayerBar({ look, onOpen, onQueue, queueOpen, onSound, soundOpen }: { look: BarLook; onOpen: () => void; onQueue: () => void; queueOpen: boolean; onSound: () => void; soundOpen: boolean }) {
  const fxOn = useSound();
  const shaped = fxOn.on && !isNeutral(fxOn);
  const t = useTrack();
  const pal = useNowPalette();
  const vars = useMemo(() => paletteVars(pal), [pal]);
  if (!t) return null;
  return (
    <div className={`pb pb-${look} px-bar`} role="region" aria-label="Player" style={vars}>
      {look === 'frost' && (
        <div className="pb-frostbg" aria-hidden>
          <Cover coverId={t.coverId} size={64} label="" fill />
        </div>
      )}
      <Seek times={false} className="pb-seek" />
      <div className="pb-row">
        <button type="button" onClick={onOpen} className="pb-now" aria-label="Open now playing">
          <NpCoverSrc>
            <span className="pb-cover">
              <Cover coverId={t.coverId} size={48} label={t.title} />
            </span>
          </NpCoverSrc>
          <span className="min-w-0">
            <span className="pb-title">{t.title}</span>
            <span className="pb-artist">{t.artist}</span>
          </span>
        </button>
        <Transport size={42} minimal className="@3xl:hidden" />
        <Transport size={44} className="pb-transport hidden flex-1 justify-center @3xl:flex" />
        <Volume className="pb-vol hidden @4xl:block" />
        <button type="button" onClick={onSound} aria-expanded={soundOpen} className={`pb-snd ${shaped ? 'is-active' : ''}`} aria-label={`Sound: equalizer and effects${shaped ? ' (on)' : ''}`}>
          <I.sliders size={20} />
          <span>Sound</span>
        </button>
        <QueueFan onClick={onQueue} open={queueOpen} />
      </div>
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

/** The queue as a card that rises out of the fan (PC: above the bar's right end; phone: a sheet over the list). */
export function QueueCard({ onClose, onArtist }: { onClose: () => void; onArtist: (name: string) => void }) {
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
          <QueuePanel onArtist={onArtist} compact />
        </div>
      </section>
    </>
  );
}
