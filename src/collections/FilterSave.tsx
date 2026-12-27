import { fold, pop, useBoth } from '@/ui/motion';
import { useBack } from '@/lib/back';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { folderCtx } from '@/library/copies';
import { missingName, rememberLabels } from '@/library/filterNames';
import { splitMissing, type Ctx, type FacetKind, type Filters } from '@/library/filters';
import { searchTracks } from '@/library/search';
import { I, toast, useData, type Track } from '@/proto/kit';
import { useSmartCtx } from '@/understand/smartIndex';
import { collections, useCollections } from './collections';
import { applyPreset, filterPresets, isEmptyPreset, expandFilters, isPresetOn, runPreset, savedAs, saveSnapshotWith, snapshotKeys, useFilterPresets, type FilterPreset } from './filterPresets';
import { playlistsView } from './playlistsView';
import './filterSave.css';

/**
 * M11 WP2 + WP3 + M11b on screen: "Save these songs as a playlist" (a frozen snapshot), "Save these filters" (a preset,
 * with "Also show in Playlists" ticked by default) and the presets themselves, one tap to apply. Built from the app's
 * paper pieces (the ⋯ menu's paper, the ink keys of the search line). Every save answers with a toast + Undo.
 *
 * Placement (picker round m11r3, ids FROZEN): APP_FILTER_SAVE is the app's default, one switch.
 *   line  a · A line under the "+ Filter" sentence ("Your filters: [Gym] [Focus] · Save ▾"), the same presets at the top
 *           of the All filters sheet, and a "Save ▾" key in the sheet's footer beside "Show N songs".
 *   key   b · One "Saved ▾" key in the search line (beside All filters), always there: the presets on top, then both
 *           saves; the sheet's footer gets the same key.
 *   strip c · The presets as bookmark tabs across the top of the song list, always in sight; the saves as two ink links
 *           at the end of the sentence and two keys in the sheet's footer.
 * Phones: the "Filters ▾" key's menu (PhoneMenu.tsx) lists both saves and the presets in every look.
 */
export type FilterSaveLook = 'line' | 'key' | 'strip';
export const APP_FILTER_SAVE: FilterSaveLook = 'line';

/** What a save needs from the Songs screen: the filters, the search words, the songs shown now, and the labels. */
export type FilterSaveCtx = { /** Without the red ones (what the shown songs come from). */ live?: Filters; filters: Filters; query: string; shown: readonly Track[]; label: (k: FacetKind, v: string) => string };

export const songsWord = (n: number) => (n === 1 ? '1 song' : `${n} songs`);

/* ---------------- actions ---------------- */

/** WP2: save the songs shown now as a playlist, at once, under a name read off the filters. Undo deletes it again. */
export async function saveShownNow(c: FilterSaveCtx): Promise<void> {
  try {
    const p = await saveSnapshotWith({ playlistNames: () => collections().get().playlists.map((x) => x.name), createPlaylist: (n, k) => collections().createPlaylist(n, k) }, { ...c, filters: c.live ?? c.filters });
    if (!p) return void toast('No songs to save: these filters show none');
    toast(`Saved “${p.name}” · ${songsWord(p.count)} · in Playlists, rename it there`, { label: 'Undo', run: () => void collections().deletePlaylist(p.id) });
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  }
}

/** WP3: save the filters under `name`; `show` = also a live playlist in Playlists (M11b). Undo removes it again. */
export async function savePresetNow(c: FilterSaveCtx, name: string, show: boolean): Promise<FilterPreset | null> {
  if (isEmptyPreset(c.filters, c.query)) return (toast('Pick a filter first: there is nothing to save'), null);
  const same = savedAs(filterPresets().get().presets, c.filters, c.query);
  if (same) return (toast(`These filters are already saved as “${same.name}”`), null);
  try {
    const p = await filterPresets().save({ name, filters: c.filters, query: c.query, show, label: c.label });
    toast(`Saved filters “${p.name}”${p.show ? ' · also in Playlists' : ''}`, { label: 'Undo', run: () => void filterPresets().remove(p.id) });
    return p;
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
    return null;
  }
}

/** Remove a preset (the user's own choice), with Undo. */
export function removePresetNow(p: FilterPreset) {
  filterPresets().remove(p.id);
  toast(`Removed the filters “${p.name}”`, { label: 'Undo', run: () => filterPresets().restore(p) });
}

/** A red filter's "Remove" on saved filters, with Undo. */
export function removeFromPreset(p: FilterPreset, kind: FacetKind, value: string, label: string, undone?: () => void) {
  const before = filterPresets().removeValue(p.id, kind, value);
  if (before) toast(`Removed “${label}” from “${p.name}”`, { label: 'Undo', run: () => (filterPresets().putBack(before), undone?.()) });
}

/* ---------------- the "Save these filters" form (one host per shell) ---------------- */

let formAnchor: HTMLElement | null = null;
const formListeners = new Set<() => void>();
const formStore = {
  get: () => formAnchor,
  subscribe: (l: () => void) => (formListeners.add(l), () => void formListeners.delete(l)),
  set(a: HTMLElement | null) {
    formAnchor = a;
    formListeners.forEach((l) => l());
  },
};
/** Open the form under `anchor` (any look, the phone menu too). */
export const openPresetForm = (anchor: HTMLElement | null) => formStore.set(anchor);

/** The form's own chunk (M14 item 13): fetched the first time the form opens, like download/open.tsx's dialog. */
const PresetForm = lazy(() => import('./FilterSaveForm'));

/** Mount once per shell (ProtoA3): the form, when asked for. */
export function FilterSaveHost({ ctx }: { ctx: FilterSaveCtx }) {
  const anchor = useSyncExternalStore(formStore.subscribe, formStore.get);
  if (!anchor || !anchor.isConnected) return null;
  return (
    // The boundary sits OUTSIDE PaperPop: it mounts (and measures where to sit) only once the form's code is here.
    <Suspense fallback={null}>
      <PaperPop anchor={anchor} onClose={() => formStore.set(null)} label="Save these filters" role="dialog" className="fs-form-pop">
        <PresetForm ctx={ctx} onDone={() => formStore.set(null)} />
      </PaperPop>
    </Suspense>
  );
}

/* ---------------- a paper popup hung from an element (above the filter sheet too) ---------------- */

export function PaperPop({ anchor, onClose, label, role = 'menu', className = '', children }: { anchor: HTMLElement; onClose: () => void; label: string; role?: 'menu' | 'dialog'; className?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const boxRef = useBoth(box, pop);
  const root = anchor.closest<HTMLElement>('.px-root');
  const [style, setStyle] = useState<CSSProperties | null>(null);
  useBack(true, onClose);
  useLayoutEffect(() => {
    if (!root || !box.current) return;
    const scale = root.offsetWidth ? root.getBoundingClientRect().width / root.offsetWidth : 1;
    const a = anchor.getBoundingClientRect();
    const rr = root.getBoundingClientRect();
    const mw = box.current.offsetWidth, mh = box.current.offsetHeight;
    const left = Math.min(Math.max(8, (a.right - rr.left) / scale - mw), root.offsetWidth - mw - 8);
    const below = (a.bottom - rr.top) / scale + 8;
    const up = below + mh > root.offsetHeight - 8 && (a.top - rr.top) / scale - mh - 8 > 8;
    setStyle(up ? { left, top: (a.top - rr.top) / scale - mh - 8 } : { left, top: Math.min(below, Math.max(8, root.offsetHeight - mh - 8)) });
  }, [anchor, root]);
  useEffect(() => {
    const away = (e: Event) => !box.current?.contains(e.target as Node) && !anchor.contains(e.target as Node) && onClose();
    // Window capture runs before the filter sheet's own Escape (document): Escape closes this popup only.
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), onClose(), anchor.focus({ preventScroll: true }));
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc, true);
    if (role === 'menu') requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('[role="menuitem"], button')?.focus({ preventScroll: true }));
    return () => (window.removeEventListener('pointerdown', away), window.removeEventListener('keydown', esc, true));
  }, [anchor, onClose, role]);
  if (!root) return null;
  return createPortal(
    <div ref={boxRef} role={role} aria-label={label} className={`ph-paper ph-menu fs-pop ${className}`} style={style ?? { visibility: 'hidden', left: 0, top: 0 }}>
      {children}
    </div>,
    root,
  );
}

/* ---------------- pieces ---------------- */

/** A preset as a paper chip: tap applies it (pressed while it is exactly the filters on now). */
function PresetChip({ p, ctx, missing, className = '' }: { p: FilterPreset; ctx: FilterSaveCtx; missing: string; className?: string }) {
  const on = isPresetOn(p, ctx.filters, ctx.query);
  return (
    <button type="button" className={`fs-chip ${className}`} aria-pressed={on} onClick={() => applyPreset(p)} title={`${on ? `${p.name}: on now` : `Apply ${p.name}`}${missing ? ` · ${missing}` : ''}`}>
      {missing ? <span className="fx-missing-i" aria-hidden>!</span> : <StarIcon />}
      <span className="fs-chip-t">{p.name}</span>
    </button>
  );
}
const StarIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden>
    <path d="M6 3h12v18l-6-4-6 4z" />
  </svg>
);

/** The menu rows: the two saves (and, in `withPresets`, every preset with its Playlists switch and Remove). */
function MenuBody({ ctx, close, anchor, withPresets }: { ctx: FilterSaveCtx; close: () => void; anchor: () => HTMLElement | null; withPresets?: boolean }) {
  const st = useFilterPresets();
  const n = snapshotKeys(ctx.shown).length;
  const empty = isEmptyPreset(ctx.filters, ctx.query);
  const same = savedAs(st.presets, ctx.filters, ctx.query);
  return (
    <>
      {withPresets && <PresetRows ctx={ctx} close={close} presets={st.presets} />}
      <p className="ph-paper-h">Save</p>
      <button type="button" role="menuitem" className="ph-mi" disabled={!n} onClick={() => (close(), void saveShownNow(ctx))}>
        <span className="ph-mi-ic">
          <I.queue size={18} />
        </span>
        <span className="ph-mi-t">
          Save {n === 1 ? 'this song' : `these ${n} songs`} as a playlist
          <small>A fixed list: it stays as it is now</small>
        </span>
      </button>
      {same ? (
        <button type="button" role="menuitem" className="ph-mi" onClick={() => (close(), same.show ? playlistsView.open({ kind: 'smart', id: same.id }) : filterPresets().setShow(same.id, true))}>
          <span className="ph-mi-ic">
            <StarIcon />
          </span>
          <span className="ph-mi-t">
            Already saved as “{same.name}”
            <small>{same.show ? 'Open it in Playlists' : 'Not in Playlists. Show it there'}</small>
          </span>
        </button>
      ) : (
        <button type="button" role="menuitem" className="ph-mi" disabled={empty} onClick={() => (close(), openPresetForm(anchor()))}>
          <span className="ph-mi-ic">
            <StarIcon />
          </span>
          <span className="ph-mi-t">
            Save these filters…
            <small>{empty ? 'Pick a filter first' : 'Apply them again in one tap'}</small>
          </span>
        </button>
      )}
    </>
  );
}

/** Every preset: tap applies; a small switch says whether it shows in Playlists; × removes it (Undo in the toast). */
function PresetRows({ ctx, close, presets }: { ctx: FilterSaveCtx; close: () => void; presets: FilterPreset[] }) {
  const missing = useMissingWords();
  return (
    <>
      <p className="ph-paper-h">Your filters</p>
      {presets.length === 0 && <p className="fs-empty">None yet. Save the filters you use often, then apply them here in one tap.</p>}
      {presets.map((p) => (
        <div ref={fold} key={p.id} className="fs-prow">
          <button type="button" role="menuitem" className={`ph-mi fs-prow-go ${isPresetOn(p, ctx.filters, ctx.query) ? 'is-on' : ''}`} onClick={() => (close(), applyPreset(p))}>
            <span className="ph-mi-ic">
              <StarIcon />
            </span>
            <span className="ph-mi-t">
              {p.name}
              {missing(p) ? <small className="fs-missing">! {missing(p)}</small> : <small>{p.show ? 'Also in Playlists' : 'Filters only'}</small>}
            </span>
          </button>
          <button type="button" role="menuitemcheckbox" aria-checked={p.show} className="fs-mini" onClick={() => filterPresets().setShow(p.id, !p.show)} aria-label={`Show ${p.name} in Playlists`} title="Show in Playlists">
            <span className="fs-box" aria-hidden>
              {p.show ? '✓' : ''}
            </span>
          </button>
          <button type="button" role="menuitem" className="fs-mini" onClick={() => removePresetNow(p)} aria-label={`Remove the filters ${p.name}`} title="Remove">
            <I.close size={15} />
          </button>
        </div>
      ))}
    </>
  );
}

/** A key that opens a paper menu (the saves, and with `withPresets` the presets too). */
export function SaveKey({ ctx, label = 'Save', withPresets, className = '' }: { ctx: FilterSaveCtx; label?: string; withPresets?: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={btn} type="button" className={`fs-key ${className}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {withPresets && <StarIcon />}
        {label}
        <I.chevronDown size={13} />
      </button>
      {open && btn.current && (
        <PaperPop anchor={btn.current} onClose={() => setOpen(false)} label={withPresets ? 'Your filters and saving' : 'Save'}>
          <MenuBody ctx={ctx} close={() => setOpen(false)} anchor={() => btn.current} withPresets={withPresets} />
        </PaperPop>
      )}
    </>
  );
}

/** a · the line under the sentence: "Your filters" chips, then Save ▾ (the saves) and ⋯ (manage the presets). */
export function PresetLine({ ctx, className = '' }: { ctx: FilterSaveCtx; className?: string }) {
  const st = useFilterPresets();
  const missing = useMissingWords();
  return (
    <div className={`fs-line ${className}`} role="group" aria-label="Your filters">
      <span className="fs-line-k">Your filters</span>
      {/* display: contents (the chips wrap in the line as before), or one scrolling row on short phones (phoneFit presetsOneRow) */}
      {st.presets.length > 0 && (
        <span className="fs-line-chips">
          {st.presets.map((p) => (
            <PresetChip key={p.id} p={p} ctx={ctx} missing={missing(p)} />
          ))}
        </span>
      )}
      {st.ready && !st.presets.length && <span className="fs-line-none">none saved yet</span>}
      <span className="fs-line-keys">
        {st.presets.length > 0 && <ManageKey ctx={ctx} />}
        <SaveKey ctx={ctx} />
      </span>
    </div>
  );
}

function ManageKey({ ctx }: { ctx: FilterSaveCtx }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const st = useFilterPresets();
  return (
    <>
      <button ref={btn} type="button" className="fs-key is-icon" aria-haspopup="menu" aria-expanded={open} aria-label="Manage your filters" title="Manage your filters" onClick={() => setOpen((v) => !v)}>
        <I.more size={16} />
      </button>
      {open && btn.current && (
        <PaperPop anchor={btn.current} onClose={() => setOpen(false)} label="Your filters">
          <PresetRows ctx={ctx} close={() => setOpen(false)} presets={st.presets} />
        </PaperPop>
      )}
    </>
  );
}

/** The sheet's top: the presets as chips (a), when there are any. */
export function SheetPresets({ ctx }: { ctx: FilterSaveCtx }) {
  const st = useFilterPresets();
  const missing = useMissingWords();
  if (!st.presets.length) return null;
  return (
    <div ref={fold} className="fs-sheet-top" role="group" aria-label="Your filters">
      <h3 className="fx-sec-h">
        <StarIcon /> Your filters <small>one tap applies</small>
      </h3>
      <div className="fs-chips">
        {st.presets.map((p) => (
          <PresetChip key={p.id} p={p} ctx={ctx} missing={missing(p)} />
        ))}
      </div>
    </div>
  );
}

/** c · the saves as two ink links (end of the sentence) or two keys (`keys`, the sheet's footer). */
export function SaveLinks({ ctx, keys }: { ctx: FilterSaveCtx; keys?: boolean }) {
  const n = snapshotKeys(ctx.shown).length;
  const empty = isEmptyPreset(ctx.filters, ctx.query);
  const ref = useRef<HTMLButtonElement>(null);
  const cls = keys ? 'fs-key' : 'fs-link';
  return (
    <span className={keys ? 'fs-keys2' : 'fs-links'}>
      <button type="button" className={cls} disabled={!n} onClick={() => void saveShownNow(ctx)}>
        {keys ? 'Save as playlist' : `Save these ${n} as a playlist`}
      </button>
      {!keys && <span aria-hidden> · </span>}
      <button ref={ref} type="button" className={cls} disabled={empty} aria-haspopup="dialog" onClick={() => openPresetForm(ref.current)}>
        {keys ? 'Save filters' : 'Save these filters'}
      </button>
    </span>
  );
}

/** c · the presets as bookmark tabs across the top of the song list. */
export function PresetStrip({ ctx }: { ctx: FilterSaveCtx }) {
  const st = useFilterPresets();
  const missing = useMissingWords();
  const ref = useRef<HTMLButtonElement>(null);
  const empty = isEmptyPreset(ctx.filters, ctx.query);
  return (
    <nav className="fs-strip" aria-label="Your filters">
      <span className="fs-strip-k">Your filters</span>
      <ul className="fs-strip-row">
        {st.presets.map((p) => (
          <li key={p.id}>
            <PresetChip p={p} ctx={ctx} missing={missing(p)} className="is-tab" />
          </li>
        ))}
        <li>
          <button ref={ref} type="button" className="fs-chip is-tab is-add" disabled={empty} aria-haspopup="dialog" onClick={() => openPresetForm(ref.current)} title={empty ? 'Pick a filter first' : 'Save these filters'}>
            + Save filters
          </button>
        </li>
        {st.presets.length > 0 && (
          <li>
            <ManageKey ctx={ctx} />
          </li>
        )}
      </ul>
    </nav>
  );
}

/** Phones: rows for the "Filters ▾" menu (PhoneMenu.tsx): both saves, then the presets. */
export function PhoneFilterRows({ ctx, close, anchor }: { ctx: FilterSaveCtx; close: () => void; anchor: () => HTMLElement | null }) {
  return <MenuBody ctx={ctx} close={close} anchor={anchor} withPresets />;
}

/* ---------------- M11b: presets as live playlists ---------------- */

/**
 * Runs presets against the library NOW (the Songs screen's own rules: the search words narrow first, then the filters
 * with likes, playlists, folders and the measured tags). Each call re-runs, so a preset playlist is always current.
 */
export function usePresetRunner(): (p: FilterPreset) => Track[] {
  return usePresetTools().run;
}
/** "Rinoa missing, skipped" ('' = nothing is missing), for a preset's chip and row. */
export function useMissingWords(): (p: FilterPreset) => string {
  const { missing } = usePresetTools();
  return (p) => {
    const m = missing(p);
    return m.length ? `${m.length === 1 ? m[0].label : m.length} missing, skipped` : '';
  };
}
export type MissingValue = { kind: FacetKind; value: string; label: string };
export function usePresetTools(): { run: (p: FilterPreset) => Track[]; missing: (p: FilterPreset) => MissingValue[] } {
  const { lib, songs, byId } = useData();
  const col = useCollections();
  const sm = useSmartCtx(true);
  const folders = useMemo(() => folderCtx(lib.copies, new Map(lib.folders.map((f) => [f.id, f.name]))), [lib.copies, lib.folders]);
  const ctx: Ctx = useMemo(() => ({ likes: col.likes, playlists: col.playlists, smart: sm, folders }), [col.likes, col.playlists, sm, folders]);
  return useMemo(() => {
    const playable = songs.filter((t) => !t.unplayable);
    const search = (q: string) => (lib.index ? searchTracks(lib.index, q, Infinity).map((r) => byId.get(String(r.id))).filter((t): t is Track => !!t && !t.unplayable) : []);
    const library = lib.ready && col.ready ? lib.tracks : undefined;
    return {
      run: (p: FilterPreset) => runPreset(p, { songs: playable, search, ctx, library }),
      missing: (p: FilterPreset) => {
        if (!library) return [];
        rememberLabels(p.labels);
        return splitMissing(expandFilters(p.filters), ctx, [library]).missing.map((m) => ({ ...m, label: missingName(m.kind, m.value) }));
      },
    };
  }, [songs, byId, lib.index, lib.ready, lib.tracks, col.ready, ctx]);
}
