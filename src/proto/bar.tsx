import { fold, quietly } from '@/ui/motion';
import { flushSync } from 'react-dom';
import { lazy, Suspense, useMemo, useRef, useState, type ReactNode } from 'react';
import { useBack } from '@/lib/back';
import { player, useQueue, useTrack } from '@/player/player';
import { isNeutral, useSound } from '@/player/sound';
import { paletteVars, useNowPalette } from '@/theme/nowPalette';
import { Cover, I, NpCoverSrc, QueuePanel, Seek, SongMenu, Transport, Volume, useData, type Track } from './kit';
import { PlayingFromButton } from '@/collections/PlaylistsTab';
import { usePlayingPlaylist } from '@/collections/tempPlayerLink';
import { playlistsView } from '@/collections/playlistsView';
import { QueueSaveHeader, QueueSaveSlip, QueueSaveStrip, type QueueSaveLook } from '@/collections/QueueSave';
import { decks, useDecks } from './deck';
import '@/together/ui/session/mix.css';
import './bar.css';
import { LineTime } from '@/sections/LineTime';
import '@/sections/lineTime.css';

const RemoteQueue = lazy(() => import('@/together/ui/session/RemoteQueue'));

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
/** The bar shows this device's own player; while listening together the Queue card's switch picks its side (proto/deck.tsx). */
export function PlayerBar(p: Parameters<typeof Bar>[0]) {
  return <Bar {...p} />;
}
function Bar({ look, onOpen, onQueue, queueOpen, onSound, soundOpen, addon: addonIn, phone, onArtist }: { onArtist?: (name: string) => void; look: BarLook; onOpen: () => void; onQueue: () => void; queueOpen: boolean; onSound: () => void; soundOpen: boolean; addon?: BarAddon; phone?: () => ReactNode }) {
  const fxOn = useSound();
  const shaped = fxOn.on && !isNeutral(fxOn);
  const t = useTrack();
  const sides = useDecks();
  const pal = useNowPalette();
  const vars = useMemo(() => paletteVars(pal) as Record<string, string>, [pal]);
  const addon = addonIn;
  if (!t) {
    // Listening together with nothing on this side: the bar stays, so the queue and its Local / Remote switch are there.
    if (!sides.connected) return null;
    return (
      <div className={`pb pb-${look} px-bar ${addon?.className ?? ''}`} role="region" aria-label="Player" style={vars}>
        <div className="pb-row pb-idle">
          <span className="min-w-0" style={{ flex: '1 1 auto' }}>
            <span className="pb-title">{sides.side === 'remote' ? 'Nothing plays in the remote mix' : 'Nothing plays on Local'}</span>
            <span className="pb-artist">{sides.side === 'remote' ? 'Play a song: everyone hears it' : 'Only you hear what you play here'}</span>
          </span>
          <QueueFan onClick={onQueue} open={queueOpen} />
        </div>
      </div>
    );
  }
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
      {look === 'glow' && <LineTime />}
      {addon?.top}
      <div className="pb-row">
        <span className="pb-nowwrap">
          {now}
          {addon?.now}
          <SongMenu t={t} onArtist={onArtist} current className="pb-dots" />
        </span>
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
  const d = useDecks();
  const own = useMemo(() => player.upcoming(3).map((id) => byId.get(id)).filter((x): x is Track => Boolean(x)), [q, byId]); // eslint-disable-line react-hooks/exhaustive-deps
  // (listening together, Remote side: what everyone hears next, not this device's own list)
  const next = d.connected && d.side === 'remote' && d.next ? d.next : own.map((t) => ({ id: t.fileKey, coverId: t.coverId, title: t.title }));
  return (
    <button type="button" onClick={onClick} aria-expanded={open} className={`pb-fan-btn ${next.length ? '' : 'is-none'}`} aria-label={`Queue${next.length ? `, next: ${next[0].title}` : ', empty'}`}>
      <span className="pb-fan">
        {next.length === 0 ? (
          <I.queue size={20} />
        ) : (
          next
            .slice()
            .reverse()
            .map((s, i, arr) => (
              <span key={s.id} className="pb-fan-card" style={{ ['--k' as string]: arr.length - 1 - i }}>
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
 * `footer` (M5 m5r2): pinned under the list; absent = the card as before. `saveLook` (M11 WP1 + M11a, round m11r2):
 * where Save queue as playlist / Clear queue / Start new session sit; absent = the card as before. */
export function QueueCard({ onClose, onArtist, footer, saveLook }: { onClose: () => void; onArtist: (name: string) => void; footer?: ReactNode; saveLook?: QueueSaveLook }) {
  // M5: while a temporary or saved playlist plays, "Playing from ‹name›" opens it (Playlists tab).
  const playing = usePlayingPlaylist();
  const canOpen = playlistsView.canOpen();
  const d = useDecks();
  const far = d.connected && d.side === 'remote';
  // The search is folded away until it is wanted; closing it shows the whole queue again.
  const [find, setFind] = useState<string | null>(null);
  const findKey = useRef<HTMLButtonElement>(null);
  // (from the queue to what was found and back: another list, at once, not every song of it leaving by itself)
  const seek = (v: string | null) => (!!find?.trim() === !!v?.trim() ? setFind(v) : quietly(() => flushSync(() => setFind(v))));
  // (first the queue is back, then the empty field folds away: both at once would be one jump)
  const closeFind = () => (seek(''), setFind(null), findKey.current?.focus());
  useBack(find !== null, closeFind);
  return (
    <>
      <div className="pb-scrim" onClick={onClose} aria-hidden />
      <section className="pb-qcard" role="dialog" aria-label="Queue">
        <header className="flex flex-wrap items-center justify-between px-4 pt-3">
          <h2 className="pb-qtitle">Queue</h2>
          {saveLook === 'menu' && !far && <QueueSaveHeader />}
          <span className="ml-auto flex">
            <button ref={findKey} type="button" aria-label={find === null ? 'Search the queue' : 'Close the search'} aria-expanded={find !== null} onClick={() => (find === null ? seek('') : closeFind())} className="px-ibtn">
              <I.search size={20} />
            </button>
            <button type="button" aria-label="Close queue" onClick={onClose} className="px-ibtn">
              <I.close size={20} />
            </button>
          </span>
          {find !== null && (
            <div ref={fold} className="pb-qfind">
              <I.search size={16} />
              <input
                autoFocus
                type="search"
                value={find}
                placeholder="Search the queue"
                aria-label="Search the queue"
                onChange={(e) => seek(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return;
                  e.preventDefault(); // (the search closes, not the card)
                  closeFind();
                }}
              />
            </div>
          )}
        </header>
        {d.connected && (
          // 2026-12-20: "Queue panel should have a toggle at the top when im listening remote"; it also picks what the
          // bottom bar shows (proto/deck.tsx).
          <div ref={fold} className="px-4 pt-2">
            <div className="mx-sw is-wide" role="group" aria-label="Which queue to show">
              <button type="button" aria-pressed={!far} onClick={() => decks.setSide('local')}>
                Local
              </button>
              <button type="button" aria-pressed={far} onClick={() => decks.setSide('remote')}>
                Remote
              </button>
            </div>
          </div>
        )}
        {far ? (
          <Suspense fallback={<p className="px-4 py-3 text-sm text-lilac">Loading…</p>}>
            <RemoteQueue find={find ?? ''} />
          </Suspense>
        ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {saveLook === 'slip' && <QueueSaveSlip onClose={onClose} />}
          <QueuePanel onArtist={onArtist} compact find={find ?? ''} from={playing && canOpen ? <PlayingFromButton p={playing} onOpen={onClose} /> : undefined} />
        </div>
        )}
        {saveLook === 'strip' && !far && <QueueSaveStrip onClose={onClose} />}
        {!far && footer}
      </section>
    </>
  );
}
