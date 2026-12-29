import { useRefusal } from '@/together/may';
import { pop, useBoth } from '@/ui/motion';
import { useBack } from '@/lib/back';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { player, useQueue, useTrack } from '@/player/player';
import { isNeutral, useSound } from '@/player/sound';
import { useLyricsOpen, lyricsUi } from '@/lyrics/ui';
import { AlikeIcon, openMoreLike, useSeed } from '@/understand/ui/entries';
import { soundView } from '@/understand/ui/view';
import { Cover, I, NpCoverSrc, PlayButton, useData, useSongMenu, type Track } from '../kit';
import { useDecks } from '../deck';
import { useSessionLib } from '@/together/sessionLib';
import type { PhoneBarCtx, PhoneCardCtx, PhoneSlots } from './slots';
import './phone.css';

/**
 * The m14r1-a pieces (⋯ overflow menu), shared by the picker boards (PhoneBoards.tsx, frozen) and the app (App.tsx
 * APP_PHONE). Moved here unchanged from PhoneBoards.tsx when the pick was applied; the app's one change is `transport`
 * (2026-12-19: "have a next and previous button besides too, rest is good"): Previous and Next sit in the bar beside
 * Play and leave the menu.
 */

/** Open/close a popup: outside tap and Escape close it, the first item gets focus, focus returns to the opener. */
export function usePopup() {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useBack(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => !box.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), setOpen(false), btn.current?.focus({ preventScroll: true }));
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc, true);
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('[role="menuitem"], button')?.focus({ preventScroll: true }));
    return () => (window.removeEventListener('pointerdown', away), window.removeEventListener('keydown', esc, true));
  }, [open]);
  return { open, setOpen, btn, box, close: () => setOpen(false) };
}

/** The shell root a popup portals into (the title card and the bar clip), and the picker frame's scale. */
export function rootOf(el: HTMLElement | null): { root: HTMLElement; scale: number } | null {
  const root = el?.closest<HTMLElement>('.px-root');
  if (!root) return null;
  return { root, scale: root.offsetWidth ? root.getBoundingClientRect().width / root.offsetWidth : 1 };
}

/** A paper menu hung from its opener, above (`up`) or below it, in the shell root's own px. */
export function PopMenu({ p, dir, label, className = '', children }: { p: ReturnType<typeof usePopup>; dir: 'up' | 'down'; label: string; className?: string; children: ReactNode }) {
  const [style, setStyle] = useState<CSSProperties | null>(null);
  const boxRef = useBoth(p.box, pop);
  useLayoutEffect(() => {
    const r = rootOf(p.btn.current);
    if (!r || !p.btn.current) return;
    const a = p.btn.current.getBoundingClientRect();
    const rr = r.root.getBoundingClientRect();
    // Right edge under the opener's right edge, then kept 8 px inside the shell on both sides.
    const mw = p.box.current?.offsetWidth ?? 0;
    const left = Math.min(Math.max(8, (a.right - rr.left) / r.scale - mw), r.root.offsetWidth - mw - 8);
    setStyle({ left, ...(dir === 'up' ? { bottom: (rr.bottom - a.top) / r.scale + 10 } : { top: (a.bottom - rr.top) / r.scale + 8 }) });
  }, [p, dir]);
  const r = rootOf(p.btn.current);
  if (!r) return null;
  return createPortal(
    <div ref={boxRef} role="menu" aria-label={label} className={`ph-paper ph-menu ${className}`} style={style ?? { visibility: 'hidden' }}>
      {children}
    </div>,
    r.root,
  );
}

export const LyricsIcon = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden>
    <path d="M4 6h10M4 11h10M4 16h6M17 17.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM17 17.5V6l3-1" />
  </svg>
);
export const TogetherIcon = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
    <circle cx="9" cy="12" r="5" />
    <circle cx="15" cy="12" r="5" />
  </svg>
);
/** Listen together lives in the title card's seal (lazy chunk); the menus press it. */
export const openTogether = () => document.querySelector<HTMLButtonElement>('.px-root .tg-seal')?.click();

/** The song's cover + title + artist; taps open Now Playing. `lines`: the title may wrap to 2 lines. */
export function NowLine({ t, onOpen, size = 44, lines = 1, src }: { /** a cover that is not in this library */ src?: string | null; t: Pick<Track, 'title' | 'artist' | 'coverId'> & { featuring?: readonly string[] }; onOpen: () => void; size?: number; lines?: 1 | 2 }) {
  return (
    <button type="button" onClick={onOpen} className={`ph-now ${lines === 2 ? 'is-2' : ''}`} aria-label={`Open now playing: ${t.title}`}>
      <NpCoverSrc>
        <span className="pb-cover">
          <Cover coverId={t.coverId} src={src} size={size} label={t.title} />
        </span>
      </NpCoverSrc>
      <span className="ph-now-t">
        <span className="ph-title">{t.title}</span>
        <span className="ph-artist">{[t.artist, ...(t.featuring ?? [])].join(', ')}</span>
      </span>
    </button>
  );
}
/** "Up next: …" for menus. */
function useUpNext(): string | null {
  const { byId } = useData();
  useQueue();
  const d = useDecks();
  const id = player.upcoming(1)[0];
  if (d.connected && d.side === 'remote' && d.next) return d.next[0]?.title ?? null;
  return id ? (byId.get(id)?.title ?? null) : null;
}

export type Item = { id: string; label: string; hint?: string; icon: ReactNode; run: () => void; on?: boolean; disabled?: boolean };
/** Every action a phone bar can fold away, in one list (the four variants arrange the same list). */
export function useBarItems(c: PhoneBarCtx): Item[] {
  const fx = useSound();
  const shaped = fx.on && !isNeutral(fx);
  const lyr = useLyricsOpen();
  const seed = useSeed();
  const next = useUpNext();
  const d = useDecks();
  const rq = useSessionLib()?.queue();
  const far = d.connected && d.side === 'remote';
  const first = rq?.next[0];
  return [
    { id: 'next', label: 'Next song', hint: far ? undefined : next ? `Up next: ${next}` : undefined, icon: <I.next size={20} />, run: () => void player.next() },
    { id: 'prev', label: 'Previous', icon: <I.prev size={20} />, run: () => void player.prev() },
    { id: 'queue', label: 'Queue', hint: far ? (first ? `Remote: ${first.ti} and on` : 'Remote: what everyone hears') : next ? `${next} and on` : 'Nothing queued', icon: <I.queue size={20} />, run: c.onQueue, on: c.queueOpen },
    { id: 'sound', label: 'Sound', hint: shaped ? 'Effects on' : 'Equalizer and effects', icon: <I.sliders size={20} />, run: c.onSound, on: shaped || c.soundOpen },
    { id: 'lyrics', label: 'Lyrics', icon: <LyricsIcon />, run: () => lyricsUi.toggle(), on: lyr },
    { id: 'like', label: 'More like this', hint: seed.state === 'measuring' ? 'Measuring this song…' : seed.state === 'off' ? 'Analysis is off' : seed.state === 'cant' ? 'Not possible for this song' : undefined, icon: <AlikeIcon size={20} />, run: () => seed.t && (seed.open ? soundView.close() : openMoreLike(seed.t)), on: seed.open, disabled: seed.state === 'off' || seed.state === 'cant' || seed.state === 'none' },
    { id: 'together', label: 'Listen together', icon: <TogetherIcon />, run: openTogether },
  ];
}

export function MenuList({ items, close, className = '' }: { items: Item[]; close: () => void; className?: string }) {
  return (
    <>
      {items.map((x) => (
        <button key={x.id} type="button" role="menuitem" className={`ph-mi ${x.on ? 'is-on' : ''} ${className}`} disabled={x.disabled} onClick={() => (close(), x.run())}>
          <span className="ph-mi-ic">{x.icon}</span>
          <span className="ph-mi-t">
            {x.label}
            {x.hint && <small>{x.hint}</small>}
          </span>
          {x.on && <span className="ph-mi-dot" aria-label="on" />}
        </button>
      ))}
    </>
  );
}

/** a · ⋯ overflow menu. `transport` (the app): Previous and Next in the bar beside Play, not in the menu. */
export function BarMenu({ transport = false, ...c }: PhoneBarCtx & { transport?: boolean }) {
  const t = useTrack();
  const skip = (a: 'next' | 'prev') => void (a === 'next' ? player.next() : player.prev());
  const no = useRefusal()('next-song');
  const dim = no ? ' is-dim' : '';
  const all = useBarItems(c);
  const p = usePopup();
  // (2026-12-28: "have the 3 dots thing on current song too in the player": its own menu hangs from the same key)
  const song = useSongMenu({ t, onArtist: c.onArtist, current: true, btn: p.btn });
  const items: Item[] = [
    { id: 'song', label: 'This song', hint: 'Add to a playlist, like, download…', icon: <I.songs size={20} />, run: song.toggle },
    ...(transport ? all.filter((x) => x.id !== 'next' && x.id !== 'prev') : all),
  ];
  if (!t) return null;
  return (
    <div className={`ph-row ph-a ${transport ? 'ph-a-tp' : ''}`}>
      <NowLine t={t} onOpen={c.onOpen} />
      {transport && (
        <button type="button" className={`ph-key ph-tp${dim}`} aria-label="Previous" title={no} onClick={() => skip('prev')}>
          <I.prev size={20} />
        </button>
      )}
      <PlayButton size={44} />
      {transport && (
        <button type="button" className={`ph-key ph-tp${dim}`} aria-label="Next" title={no} onClick={() => skip('next')}>
          <I.next size={20} />
        </button>
      )}
      <button ref={p.btn} type="button" className="ph-key ph-dots" aria-haspopup="menu" aria-expanded={p.open || song.open} aria-label={transport ? 'More: this song, queue, sound, lyrics…' : 'More: this song, next, queue, sound, lyrics…'} onClick={() => (song.open ? song.toggle() : p.setOpen((v) => !v))}>
        <I.more size={22} />
      </button>
      {p.open && (
        <PopMenu p={p} dir="up" label="Player">
          <p className="ph-paper-h">Player</p>
          <MenuList items={items} close={p.close} />
        </PopMenu>
      )}
      {song.node}
    </div>
  );
}

/** a · the search line's one "Filters ▾" key: the sentence or the filter sheet. */
export function FiltersMenu(c: PhoneCardCtx) {
  const p = usePopup();
  return (
    <span className="ph-fwrap">
      <button ref={p.btn} type="button" className="ph-fkey" aria-haspopup="menu" aria-expanded={p.open} onClick={() => p.setOpen((v) => !v)}>
        <I.sliders size={15} /> Filters{c.nFilters > 0 && <span className="ph-badge">{c.nFilters}</span>} <I.chevronDown size={14} />
      </button>
      {p.open && (
        <PopMenu p={p} dir="down" label="Filters">
          <button type="button" role="menuitem" className={`ph-mi ${c.sentOpen ? 'is-on' : ''}`} onClick={() => (p.close(), c.toggleSentence())}>
            <span className="ph-mi-ic">+</span>
            <span className="ph-mi-t">
              {c.sentOpen ? 'Fold the sentence' : 'Filter as a sentence'}
              <small>“Any vibe songs by anyone…”</small>
            </span>
          </button>
          <button type="button" role="menuitem" className="ph-mi" onClick={() => (p.close(), c.openSheet(p.btn.current!))}>
            <span className="ph-mi-ic"><I.sliders size={18} /></span>
            <span className="ph-mi-t">
              All filters
              <small>Every kind at once</small>
            </span>
          </button>
          {/* M11 WP2 + WP3: save the shown songs / the filters, and your saved filters (FilterSave.tsx PhoneFilterRows). */}
          {c.filterRows?.(p.close, () => p.btn.current)}
        </PopMenu>
      )}
    </span>
  );
}

/** The slots for ProtoA3's `phone` prop: the board (m14r1-a) without `transport`, the app with it. */
export function menuSlots({ transport = false }: { transport?: boolean } = {}): PhoneSlots {
  return { className: `ph ph-l-menu${transport ? ' ph-app' : ''}`, bar: (c) => <BarMenu {...c} transport={transport} />, searchAfter: (c) => <FiltersMenu {...c} /> };
}
