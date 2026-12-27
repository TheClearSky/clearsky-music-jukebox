import { pop, useBoth } from '@/ui/motion';
import { useBack } from '@/lib/back';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useCollections } from '@/collections/collections';
import {
  DURATIONS, FACET_LABEL, LIKED, VIBES, allOptions, applyFilters, facetCounts, isSmartKind, labelOf, splitMissing, suggestFilters, type Ctx, type FacetKind, type Filters, type Option, type Suggestion,
} from '@/library/filters';
import { folderCtx } from '@/library/copies';
import { PENDING, SMART_VALUES } from '@/understand/smart';
import { useSmartCtx } from '@/understand/smartIndex';
import { SmartListNote } from '@/understand/ui/SmartFilters';
import { useData, type Track } from '../kit';
import { missingName, rememberNames } from '@/library/filterNames';
import { filterPresets, useFilterPresets } from '@/collections/filterPresets';
import { MissingFilter, useSettled } from './MissingFilter';

/**
 * Everything a filter UI needs: options (labels), faceted counts, the filtered list, and suggestions for a query.
 * `smart` (M9 WP6 boards, round m9r4): the measured kinds (tempo, energy, intro, moment, shape) join the model, and
 * `phrases` also puts them in the sentence. Absent = the model exactly as before (nothing measured is loaded).
 */
export type SmartOpts = { on: boolean; phrases?: boolean };
/** `list`: the open playlist's songs, when the filters work on it (a Listen together list has songs the library lacks). */
export function useFilterModel(base: readonly Track[], chosen: Filters, query: string, smartOpts?: SmartOpts, list?: readonly Track[]) {
  const { lib, artists } = useData();
  const col = useCollections();
  const sm = useSmartCtx(!!smartOpts?.on);
  // M11 WP5: a song is in every folder any of its copies is in (the library's copy index, by linked folder name).
  const folders = useMemo(() => folderCtx(lib.copies, new Map(lib.folders.map((f) => [f.id, f.name]))), [lib.copies, lib.folders]);
  const ctx: Ctx = useMemo(() => ({ likes: col.likes, playlists: col.playlists, smart: sm, folders }), [col.likes, col.playlists, sm, folders]);
  const names = useMemo(() => new Map(artists.map((a) => [a.key, a.artist])), [artists]);
  const options = useMemo(() => allOptions(lib.tracks, ctx, names), [lib.tracks, ctx, names]);
  // Names first: a playlist deleted while its filter is on is still called by its name.
  useMemo(() => rememberNames(options), [options]);
  const loaded = useSettled(lib.ready && col.ready);
  const { live: filters, missing } = useMemo(() => (loaded ? splitMissing(chosen, ctx, list ? [lib.tracks, list] : [lib.tracks]) : { live: chosen, missing: [] }), [loaded, chosen, ctx, lib.tracks, list]);
  const { presets } = useFilterPresets();
  useEffect(() => {
    if (loaded && !lib.scan) filterPresets().learn(options);
  }, [loaded, lib.scan, options, presets]);
  const counts = useMemo(() => facetCounts(base, filters, ctx), [base, filters, ctx]);
  const shown = useMemo(() => applyFilters(base, filters, ctx), [base, filters, ctx]);
  const suggestions = useMemo(() => suggestFilters(query, options, chosen), [query, options, chosen]);
  const hasGenres = options.some((o) => o.kind === 'genre');
  // The Folder filter shows as soon as a folder is linked.
  // (2026-12-21: "where is the folder filter": there with one folder too, so it can be found)
  const hasFolders = folders.options.length > 0 || chosen.folder.length > 0;
  const smart = sm ? { ...sm, phrases: !!smartOpts?.phrases } : null;
  return { ctx, options, counts, shown, suggestions, hasGenres, hasFolders, smart, base, /** The ones that count; the red ones (`missing`) are left out. */ filters, missing, isMissing: (k: FacetKind, v: string) => missing.some((m) => m.kind === k && m.value === v), label: (k: FacetKind, v: string) => (options.some((o) => o.kind === k && o.value === v) ? labelOf(options, k, v) : missingName(k, v)) };
}
export type FilterModel = ReturnType<typeof useFilterModel>;

/** Options of one kind in a sensible order, with the live faceted count. */
export function kindOptions(m: FilterModel, kind: FacetKind): (Option & { n: number })[] {
  const list = m.options.filter((o) => o.kind === kind);
  // Folders keep their tree order (each linked folder, then its sub-folders).
  if (kind === 'folder') return list.map((o) => ({ ...o, n: m.counts.folder.get(o.value) ?? 0 }));
  const order =
    kind === 'duration' ? DURATIONS.map((d) => d.id as string) : kind === 'vibe' ? VIBES.map((v) => v.id as string) : isSmartKind(kind) ? [...SMART_VALUES[kind].map((v) => v.id), PENDING] : null;
  const sorted = order
    ? [...list].sort((a, b) => order.indexOf(a.value) - order.indexOf(b.value))
    : kind === 'playlist'
      ? [...list].sort((a, b) => (a.value === LIKED ? -1 : b.value === LIKED ? 1 : a.label.localeCompare(b.label)))
      : [...list].sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
  return sorted.map((o) => ({ ...o, n: m.counts[kind].get(o.value) ?? 0 }));
}

/** Small line icons per kind (stroke = currentColor). */
export function KindIcon({ kind, size = 14 }: { kind: FacetKind; size?: number }) {
  const d = {
    artist: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1.5-4 4.5-6 8-6s6.5 2 8 6',
    duration: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
    vibe: 'M12 3l2.2 5.6L20 9.5l-4.5 3.8L17 19l-5-3-5 3 1.5-5.7L4 9.5l5.8-.9z',
    genre: 'M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
    playlist: 'M4 6h12M4 12h12M4 18h7M17 15v6l5-3z',
    folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
    tempo: 'M5 21h14L15 3H9zM12 17l4-9',
    energy: 'M13 2L4 14h7l-1 8 9-12h-7z',
    intro: 'M3 12h4M10 5v14M14 8v8M18 10v4M21 12h0',
    moment: 'M3 7h4l3 10 3-14 3 10h5',
    shape: 'M3 18c3 0 4-3 6-6s4-6 6-6 3 2 6 2',
  }[kind];
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
}

/** A checklist of one kind's options (search box for long lists). */
export function FacetList({ m, kind, filters, onToggle, autoFocus }: { m: FilterModel; kind: FacetKind; filters: Filters; onToggle: (k: FacetKind, v: string) => void; autoFocus?: boolean }) {
  const [q, setQ] = useState('');
  const all = kindOptions(m, kind);
  const long = all.length > 12;
  const fq = q.trim().toLowerCase();
  const list = (fq ? all.filter((o) => o.label.toLowerCase().includes(fq)) : all).slice(0, 80).filter((o) => o.value !== PENDING || o.n > 0 || filters[kind].includes(o.value));
  const hints = isSmartKind(kind) ? new Map(SMART_VALUES[kind].map((v) => [v.id, v.hint])) : null;
  return (
    <div className="fx-list" data-smart={isSmartKind(kind) || undefined}>
      {long && <input className="fx-list-q" type="search" placeholder={`Find ${FACET_LABEL[kind].toLowerCase()}`} value={q} onChange={(e) => setQ(e.target.value)} autoFocus={autoFocus} aria-label={`Find ${FACET_LABEL[kind].toLowerCase()}`} />}
      <ul role="group" aria-label={FACET_LABEL[kind]}>
        {m.missing
          .filter((x) => x.kind === kind)
          .map((x) => (
            <li key={`gone:${x.value}`}>
              <button type="button" className="fx-opt is-missing" role="checkbox" aria-checked onClick={() => onToggle(kind, x.value)}>
                <span className="fx-box" aria-hidden>
                  !
                </span>
                <span className="fx-opt-label">{m.label(kind, x.value)}</span>
                <span className="fx-opt-n">not in your library, skipped</span>
              </button>
            </li>
          ))}
        {list.map((o) => {
          const on = filters[kind].includes(o.value);
          return (
            <li key={o.value} className={o.value === PENDING ? 'fx-opt-pending' : undefined}>
              <button type="button" className="fx-opt" role="checkbox" aria-checked={on} disabled={!on && o.n === 0} onClick={() => onToggle(kind, o.value)}>
                <span className="fx-box" aria-hidden>
                  {on ? '✓' : ''}
                </span>
                <span className="fx-opt-label" style={kind === 'folder' && o.value.includes('/') ? { paddingInlineStart: `${Math.min(4, o.value.split('/').length - 1) * 0.9}em` } : undefined}>
                  {/* A sub-folder sits indented under its folder, by its own name; chips and the sentence keep the whole path. */}
                  {kind === 'folder' && o.value.includes('/') ? `› ${o.label.split(' › ').pop()}` : o.label}
                </span>
                {hints?.get(o.value) && <span className="fx-opt-hint">{hints.get(o.value)}</span>}
                <span className="fx-opt-n">{o.n}</span>
              </button>
            </li>
          );
        })}
        {list.length === 0 && <li className="fx-empty">{kind === 'playlist' ? 'No playlists yet.' : kind === 'folder' ? 'No folders yet.' : 'Nothing here.'}</li>}
      </ul>
      {kind === 'vibe' && !m.smart && <p className="fx-note">Guessed from song titles for now; real vibe comes with sound analysis (M5).</p>}
      {kind === 'vibe' && m.smart && <p className="fx-note">Chill and Party also take songs measured as calm or intense; the rest are guessed from titles.</p>}
      {isSmartKind(kind) && <SmartListNote m={m} kind={kind} />}
      {kind === 'folder' && <p className="fx-note">A song kept in several folders counts in each; it still shows once.</p>}
    </div>
  );
}

/**
 * A floating menu anchored under a button; closes on Escape or a click outside.
 * It is portalled into the app root (`.px-root`) and placed in that root's own coordinates. The root is a size
 * container and the picker scales it with a CSS transform, so `position: fixed` + screen coordinates landed far from
 * the button (R3c: "+ Filter does nothing", "dropdowns don't open on the element clicked"). `paper` = the
 * title card's look (paper, ink, serif) with a caret pointing at the button.
 */
export function Popover({ anchor, onClose, children, label, wide, paper }: { anchor: HTMLElement; onClose: () => void; children: ReactNode; label: string; wide?: boolean; paper?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const popRef = useBoth(ref, pop);
  useBack(true, onClose);
  const root = (anchor.closest('.px-root') as HTMLElement | null) ?? document.body;
  const [pos, setPos] = useState<{ top: number; left: number; caret: number; up: boolean } | null>(null);
  const heldRef = useRef<{ left: number; up: boolean } | null>(null);
  const place = useCallback(() => {
    const rr = root.getBoundingClientRect();
    const s = root.offsetWidth ? rr.width / root.offsetWidth : 1;
    const r = anchor.getBoundingClientRect();
    const w = ref.current?.offsetWidth ?? 280, h = ref.current?.offsetHeight ?? 300;
    const ax = (r.left - rr.left) / s, ay = (r.top - rr.top) / s, aw = r.width / s, ah = r.height / s;
    // Left edge and up/down are decided once when the menu opens, then held: the phrase under it changes width as you
    // pick ("Any vibe" -> "Chill"), and re-deciding them made the menu hop sideways and flip (R3d note "keeps re anchoring").
    const held = heldRef.current;
    const left = held?.left ?? Math.max(8, Math.min(root.clientWidth - w - 8, ax + (paper ? Math.min(aw / 2 - 28, 0) : 0)));
    const below = ay + ah + (paper ? 10 : 6);
    const up = held?.up ?? (below + h > root.clientHeight - 8 && ay - h - 10 > 8);
    if (!held && ref.current) heldRef.current = { left, up };
    const next = { left, top: up ? ay - h - (paper ? 10 : 6) : below, caret: Math.max(14, Math.min(w - 22, ax + Math.min(aw / 2, 40) - left)), up };
    setPos((p) => (p && p.left === next.left && p.top === next.top && p.caret === next.caret && p.up === next.up ? p : next));
  }, [anchor, root, paper]);
  // Re-place after every render: the phrase under a menu grows as you tick options ("anyone" -> "Rinoa or Kai Morrow").
  useLayoutEffect(place);
  useEffect(() => {
    const onResize = () => ((heldRef.current = null), place());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [place]);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchor.contains(t)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        anchor.focus();
      }
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('keydown', key, true);
    };
  }, [anchor, onClose]);
  return createPortal(
    <div
      ref={popRef}
      className={`fx-pop ${wide ? 'is-wide' : ''} ${paper ? 'is-paper' : ''} ${pos?.up ? 'is-up' : ''}`}
      style={{ top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? undefined : 'hidden', ['--caret' as string]: `${pos?.caret ?? 24}px` }}
      role="dialog"
      aria-label={label}
    >
      {children}
    </div>,
    root,
  );
}

/** The chosen filters as removable chips (artists optional: the artist bar already shows them). */
export function ActiveChips({ m, filters, onToggle, onClear, artists = true, className = '' }: { m: FilterModel; filters: Filters; onToggle: (k: FacetKind, v: string) => void; onClear: () => void; artists?: boolean; className?: string }) {
  const items = (Object.keys(filters) as FacetKind[]).filter((k) => artists || k !== 'artist').flatMap((k) => filters[k].map((v) => ({ k, v })));
  if (items.length === 0) return null;
  return (
    <div className={`fx-active ${className}`} aria-label="Active filters">
      {items.map(({ k, v }) => m.isMissing(k, v) ? (
        <MissingFilter key={`${k}:${v}`} kind={k} label={m.label(k, v)} className="fx-tag" onRemove={() => onToggle(k, v)} />
      ) : (
        <button key={`${k}:${v}`} type="button" className="fx-tag" onClick={() => onToggle(k, v)} aria-label={`Remove filter ${FACET_LABEL[k]}: ${m.label(k, v)}`}>
          <KindIcon kind={k} size={12} />
          {m.label(k, v)}
          <span aria-hidden>×</span>
        </button>
      ))}
      <button type="button" className="fx-clear" onClick={onClear}>
        Clear all
      </button>
    </div>
  );
}

/** Suggestion rows ("Artist · Rinoa · 12 songs"); `active` = keyboard highlight. */
export function SuggestRows({ items, active, onPick, onHover }: { items: readonly Suggestion[]; active: number; onPick: (s: Suggestion) => void; onHover?: (i: number) => void }) {
  return (
    <ul className="fx-sugs" role="listbox" aria-label="Suggested filters">
      {items.map((s, i) => (
        <li key={`${s.kind}:${s.value}`} role="option" aria-selected={i === active} id={`fx-sug-${i}`}>
          <button type="button" className="fx-sug" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(s)} onMouseEnter={() => onHover?.(i)}>
            <span className="fx-sug-kind">
              <KindIcon kind={s.kind} size={13} />
              {FACET_LABEL[s.kind]}
            </span>
            <span className="fx-sug-label">{s.label}</span>
            <span className="fx-sug-n">{s.total === 1 ? '1 song' : `${s.total} songs`}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Arrow-key navigation over suggestions; Enter or Tab picks. Returns [active index, keydown handler, reset]. */
export function useSuggestKeys(items: readonly Suggestion[], onPick: (s: Suggestion) => void, opts: { tab?: boolean; enterPicksFirst?: boolean } = {}) {
  const [active, setActive] = useState(-1);
  useEffect(() => setActive(opts.enterPicksFirst && items.length ? 0 : -1), [items, opts.enterPicksFirst]);
  const onKey = (e: React.KeyboardEvent) => {
    if (!items.length) return;
    if (e.key === 'ArrowDown') (e.preventDefault(), setActive((a) => (a + 1) % items.length));
    else if (e.key === 'ArrowUp') (e.preventDefault(), setActive((a) => (a <= 0 ? items.length - 1 : a - 1)));
    else if ((e.key === 'Enter' && active >= 0) || (opts.tab && e.key === 'Tab' && !e.shiftKey)) {
      e.preventDefault();
      onPick(items[Math.max(0, active)]);
    }
  };
  return [active, onKey, setActive] as const;
}
