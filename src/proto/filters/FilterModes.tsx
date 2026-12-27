import { fold as folds } from '@/ui/motion';
import { useBack } from '@/lib/back';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FACET_LABEL, activeCount, suggestFilters, type FacetKind, type Filters, type Suggestion } from '@/library/filters';
import { SMART_KINDS, type SmartKind } from '@/understand/smart';
import { I, play, useSearch } from '../kit';
import { MissingFilter } from './MissingFilter';
import { ActiveChips, FacetList, KindIcon, Popover, kindOptions, useSuggestKeys, type FilterModel } from './FilterUi';

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
type Toggle = (k: FacetKind, v: string) => void;

/* ------------------------------------------------------------------ tokens */

/**
 * Mode "tokens": the filters live inside the search box as tokens. Typing shows the best match as grey ghost text
 * finishing the word; Tab turns it into a token. Other matches sit as pills under the box. Backspace on an empty box
 * removes the last token. "+ Filter" opens a menu of every kind. Scope words work too: "vibe:" lists the vibes.
 */
export function TokenSearch({ m, filters, query, onQuery, onAccept, onToggle, sentenceOpen, onSentence, canSave, after }: {
  m: FilterModel; filters: Filters; query: string; onQuery: (q: string) => void; onAccept: (s: Suggestion) => void; onToggle: Toggle;
  /** R3d: "+ Filter" opens the sentence under the search instead of its own menu; pressed again, it closes. */
  sentenceOpen?: boolean; onSentence?: () => void;
  /** The saved filters and Save sit under the sentence: the key says so (2026-12-20: "+ Filter or Save"). */
  canSave?: boolean;
  /** m3r5-b: a piece right of "+ Filter" in the search line (the "All filters" button). Absent = nothing. */
  after?: ReactNode;
}) {
  const [adder, setAdder] = useState<{ anchor: HTMLElement; kind: FacetKind | null } | null>(null);
  const tokens = (Object.keys(filters) as FacetKind[]).flatMap((k) => filters[k].map((v) => ({ k, v })));
  const top = query.trim() ? m.suggestions[0] : undefined;
  const ghost = top && fold(top.label).startsWith(fold(query)) ? top.label.slice(query.length) : '';
  const [active, onKey] = useSuggestKeys(query.trim() ? m.suggestions : [], onAccept, { tab: true });
  const kinds: FacetKind[] = ['artist', 'duration', 'vibe', 'playlist', ...(m.hasFolders ? (['folder'] as const) : []), ...(m.hasGenres ? (['genre'] as const) : []), ...(m.smart ? SMART_KINDS : [])];
  return (
    <>
      <div className="sa-search ax-search fx-tsearch">
        <I.search size={18} />
        {tokens.map(({ k, v }) => m.isMissing(k, v) ? (
          <MissingFilter key={`${k}:${v}`} kind={k} label={m.label(k, v)} className="fx-token" onRemove={() => onToggle(k, v)} />
        ) : (
          <button key={`${k}:${v}`} type="button" className="fx-token" onClick={() => onToggle(k, v)} aria-label={`Remove filter ${FACET_LABEL[k]}: ${m.label(k, v)}`}>
            <KindIcon kind={k} size={12} />
            <span className="fx-token-l">{m.label(k, v)}</span>
            <span aria-hidden>×</span>
          </button>
        ))}
        <span className="fx-tinput">
          <input
            type="search"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Backspace' && query === '' && tokens.length) {
                const last = tokens[tokens.length - 1];
                onToggle(last.k, last.v);
                return;
              }
              onKey(e);
            }}
            placeholder={tokens.length ? 'Add more…' : 'Search, or type an artist, “chill”, “short”…'}
            aria-label="Search songs; Tab turns the suggestion into a filter"
            aria-activedescendant={active >= 0 ? `fx-sug-${active}` : undefined}
          />
          {ghost && (
            <span className="fx-ghost" aria-hidden>
              <span className="fx-ghost-pad">{query}</span>
              {ghost}
            </span>
          )}
        </span>
        {top && (
          <span className="fx-tab-hint" aria-live="polite">
            <kbd>Tab</kbd> {FACET_LABEL[top.kind]}
          </span>
        )}
        {onSentence ? (
          <button type="button" className="fx-add" aria-expanded={!!sentenceOpen} aria-controls="fx-sentence-panel" onClick={onSentence}>
            {sentenceOpen ? '−' : '+'} {canSave ? 'Filter or Save' : 'Filter'}
          </button>
        ) : (
          <button type="button" className="fx-add" aria-haspopup="dialog" onClick={(e) => setAdder({ anchor: e.currentTarget, kind: null })}>
            + Filter
          </button>
        )}
        {after}
      </div>
      {top && m.suggestions.length > 0 && (
        <div ref={folds} className="fx-pills" role="listbox" aria-label="Suggested filters">
          {m.suggestions.map((s, i) => (
            <button key={`${s.kind}:${s.value}`} id={`fx-sug-${i}`} role="option" aria-selected={i === active} type="button" className="fx-pill" onMouseDown={(e) => e.preventDefault()} onClick={() => onAccept(s)}>
              <KindIcon kind={s.kind} size={12} />
              <span className="fx-pill-kind">{FACET_LABEL[s.kind]}</span> <span className="fx-pill-l">{s.label}</span> <span className="fx-pill-n">{s.total}</span>
            </button>
          ))}
        </div>
      )}
      {adder && (
        <Popover anchor={adder.anchor} onClose={() => setAdder(null)} label="Add a filter">
          {adder.kind === null ? (
            <>
              <p className="fx-pop-h">Add a filter</p>
              <ul className="fx-kinds">
                {kinds.map((k) => (
                  <li key={k}>
                    <button type="button" className="fx-opt" onClick={() => setAdder({ ...adder, kind: k })}>
                      <KindIcon kind={k} />
                      <span className="fx-opt-label">{FACET_LABEL[k]}</span>
                      <span className="fx-opt-n">›</span>
                    </button>
                  </li>
                ))}
              </ul>
              <p className="fx-pop-foot">Tip: type “vibe:” or “by:” in the box</p>
            </>
          ) : (
            <>
              <p className="fx-pop-h">
                <button type="button" className="fx-pop-back" onClick={() => setAdder({ ...adder, kind: null })} aria-label="Back to filter kinds">
                  ‹
                </button>
                <KindIcon kind={adder.kind} /> {FACET_LABEL[adder.kind]}
              </p>
              <FacetList m={m} kind={adder.kind} filters={filters} onToggle={onToggle} autoFocus />
            </>
          )}
        </Popover>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ sentence */

const lower = (xs: string[]) => joinOr(xs.map((x) => (x === 'Not measured yet' ? 'not measured yet' : x.toLowerCase())));
const joinOr = (xs: string[]) => (xs.length <= 2 ? xs.join(' or ') : `${xs.slice(0, 2).join(', ')} or ${xs.length - 2} more`);

/**
 * M11 WP5: where the Folder phrase sits in the sentence (picker round m11r1; shown only when there is a folder choice).
 *  end  - after "from all my music": "… from all my music, in any folder."   (the app's default)
 *  lead - the sentence opens with it: "In any folder: Any vibe songs by …"
 *  line - a line of its own under the sentence: "Kept in any folder."
 */
export type FolderPhrase = 'end' | 'lead' | 'line';

/**
 * Mode "sentence": the card reads as an editable sentence. Each underlined phrase opens that kind's menu. While you
 * type, the best match appears in its place in the sentence with a dashed outline ("by Rinoa?"); Enter accepts.
 */
export function SentenceLine({ m, filters, preview, onOpen, openKind, id, className = '', tail, folderPhrase = 'end', folderAlways = false }: { m: FilterModel; filters: Filters; preview: Suggestion | null; onOpen: (k: FacetKind, anchor: HTMLElement) => void; openKind?: FacetKind | null; id?: string; className?: string; /** m3r5-a: a piece at the very end of the sentence ("All filters ›"). */ tail?: ReactNode; folderPhrase?: FolderPhrase; /** Show the Folder phrase even without a folder choice (boards). */ folderAlways?: boolean }) {
  const phrase = (k: FacetKind, empty: string, fmt: (labels: string[]) => string = joinOr) => {
    const labels = filters[k].filter((v) => !m.isMissing(k, v)).map((v) => m.label(k, v));
    // (a filter that is skipped is crossed out beside the phrase; its token and the menu say why, and remove it)
    const gone = filters[k].filter((v) => m.isMissing(k, v)).map((v) => m.label(k, v));
    const ghost = preview?.kind === k ? preview.label : null;
    return (
      <button type="button" className="fx-phrase" data-set={labels.length > 0 || undefined} aria-haspopup="dialog" aria-expanded={openKind === undefined ? undefined : openKind === k} onClick={(e) => onOpen(k, e.currentTarget)} aria-label={`${FACET_LABEL[k]}: ${labels.length ? labels.join(', ') : empty}. Change`}>
        {labels.length ? fmt(labels) : ghost ? '' : empty}
        {gone.length > 0 && <s className="fx-phrase-gone">{gone.join(', ')}</s>}
        {ghost && (
          <mark className="fx-phrase-ghost">
            {labels.length ? ' or ' : ''}
            {ghost}?<kbd>Enter</kbd>
          </mark>
        )}
      </button>
    );
  };
  // A phrase and the comma or full stop after it never part at a line end (M3 2026-12-13: on a 390 px phone the "."
  // wrapped onto a line of its own; a phrase is a button, and the line may break after one). filters.css .fx-glue.
  const glue = (node: ReactNode, mark: string) => (
    <span className="fx-glue">
      {node}
      {mark}
    </span>
  );
  const dur = phrase('duration', 'any length', (l) => joinOr(l.map((x) => x.toLowerCase())));
  const folder = m.hasFolders || folderAlways ? folderPhrase : null;
  return (
    <p className={`fx-sentence ${className}`} id={id} data-folder={folder ?? undefined}>
      {folder === 'lead' && <>In {glue(phrase('folder', 'any folder'), ':')} </>}
      {phrase('vibe', folder === 'lead' ? 'any vibe' : 'Any vibe', (l) => joinOr(l))} songs by {glue(phrase('artist', 'anyone'), ',')}{' '}
      {m.hasGenres ? (
        <>
          {glue(dur, ',')} in {glue(phrase('genre', 'any genre'), ',')}
        </>
      ) : (
        glue(dur, ',')
      )}{' '}
      {folder === 'end' ? (
        <>
          from {glue(phrase('playlist', 'all my music'), ',')} in {glue(phrase('folder', 'any folder'), '.')}
        </>
      ) : (
        <>from {glue(phrase('playlist', 'all my music'), '.')}</>
      )}
      {folder === 'line' && (
        <span className="fx-sentence-folder">
          {' '}Kept in {glue(phrase('folder', 'any folder'), '.')}
        </span>
      )}
      {m.smart?.phrases && (
        <span className="fx-sentence-smart">
          {' '}Sounding {glue(phrase('tempo', 'any tempo', lower), ',')} {glue(phrase('energy', 'any energy', lower), ',')} {glue(phrase('shape', 'any shape', lower), ',')}{' '}
          {glue(phrase('intro', 'starting any way', lower), ',')} {glue(phrase('moment', 'drop or not', lower), '.')}
          {tail}
        </span>
      )}
      {!m.smart?.phrases && tail}
    </p>
  );
}

/* ------------------------------------------------------------------ sheet */

const VIBE_GLYPH: Record<string, string> = { chill: '☾', party: '✺', love: '♥', sad: '☂', anime: '✧', live: '♪' };
/** The sheet's measured sections (m3r5), in the sentence's order: "Sounding any tempo, any energy, any shape, starting any
 * way, drop or not". Their own headings: the menus' "Start" / "Has" read badly as section titles. */
const SHEET_SMART: { kind: SmartKind; title: string }[] = [
  { kind: 'tempo', title: 'Tempo' },
  { kind: 'energy', title: 'Energy' },
  { kind: 'shape', title: 'Shape' },
  { kind: 'intro', title: 'How it starts' },
  { kind: 'moment', title: 'Drop or big chorus' },
];

/** Mode "sheet": one Filters button opens every filter at once; changes apply live behind it. */
/** How long the sheet's slide-out runs before it unmounts (the .22 s slide-out in filters.css, plus a frame so it ends fully off-screen). */
const SHEET_OUT_MS = 240;

/** `top` / `foot` (M11 WP2 + WP3, FilterSave.tsx): your saved filters at the top of the body, the save key(s) in the
 * footer beside "Show N songs". Absent = the sheet exactly as before. */
export function FilterSheet({ m, filters, onToggle, onClear, onClose, count, top, foot }: { m: FilterModel; filters: Filters; onToggle: Toggle; onClear: () => void; onClose: () => void; count: number; top?: ReactNode; foot?: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  // M3-R5 (2026-12-13: "the drawer animates in but doesnt animate out"): closing first plays the slide-out
  // (.is-out, filters.css), then unmounts. Reduced motion: unmount at once. A second close while leaving is ignored.
  const [out, setOut] = useState(false);
  const leaving = useRef<number | null>(null);
  const close = useRef(() => {});
  close.current = () => {
    if (leaving.current !== null) return;
    if (ref.current?.closest('[data-motion="reduced"]')) return onClose();
    setOut(true);
    leaving.current = window.setTimeout(onClose, SHEET_OUT_MS);
  };
  const doClose = () => close.current();
  useBack(!out, doClose);
  useEffect(() => () => void (leaving.current !== null && clearTimeout(leaving.current)), []);
  useEffect(() => {
    // preventScroll (m3r5 frames): the sheet mounts while its slide-in still holds it off-screen; a plain focus() scrolled
    // the whole app root to reveal it, so the screen jumped for two frames and snapped back.
    ref.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), close.current());
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, []);
  const durs = kindOptions(m, 'duration');
  const max = Math.max(1, ...durs.map((d) => d.n));
  const vibes = kindOptions(m, 'vibe');
  return (
    <>
      <div className={`pb-scrim fx-scrim${out ? ' is-out' : ''}`} onClick={doClose} aria-hidden />
      <section ref={ref} tabIndex={-1} className={`fx-sheet${out ? ' is-out' : ''}`} role="dialog" aria-modal="true" aria-label="Filters">
        <header className="fx-sheet-h">
          <h2>Filters</h2>
          <button type="button" className="px-ibtn" onClick={doClose} aria-label="Close filters">
            <I.close size={20} />
          </button>
        </header>
        <div className="fx-sheet-body">
          {top}
          <h3 className="fx-sec-h">
            <KindIcon kind="duration" /> Length
          </h3>
          <div className="fx-bars" role="group" aria-label="Length">
            {durs.map((d) => {
              const on = filters.duration.includes(d.value);
              return (
                <button key={d.value} type="button" className="fx-barbtn" aria-pressed={on} onClick={() => onToggle('duration', d.value)} aria-label={`${d.label}, ${d.n} songs`}>
                  <span className="fx-barcol">
                    <span className="fx-barfill" style={{ height: `${Math.max(4, (d.n / max) * 100)}%` }} />
                  </span>
                  <span className="fx-barlabel">{d.label}</span>
                  <span className="fx-barn">{d.n}</span>
                </button>
              );
            })}
          </div>
          <h3 className="fx-sec-h">
            <KindIcon kind="vibe" /> Vibe <small>{m.smart ? 'from titles, and calm or intense when measured' : 'guessed from titles until sound analysis (M5)'}</small>
          </h3>
          <div className="fx-tiles" role="group" aria-label="Vibe">
            {vibes.map((v) => (
              <button key={v.value} type="button" className="fx-tile" aria-pressed={filters.vibe.includes(v.value)} disabled={!filters.vibe.includes(v.value) && v.n === 0} onClick={() => onToggle('vibe', v.value)}>
                <span className="fx-tile-g" aria-hidden>
                  {VIBE_GLYPH[v.value] ?? '✦'}
                </span>
                <span className="fx-tile-l">{v.label}</span>
                <span className="fx-tile-n">{v.n}</span>
              </button>
            ))}
          </div>
          {/* m3r5: with smart filters on, every measured kind too, the way the menus show them (counts, hints, "Not measured yet"). */}
          {m.smart && (
            <div className="fx-sheet-smart" role="group" aria-label="Sounding: measured from the music">
              <p className="fx-sheet-smart-h">
                Sounding <small>measured from the music</small>
              </p>
              {SHEET_SMART.map(({ kind, title }) => (
                <div key={kind} className="fx-sheet-smart-sec">
                  <h3 className="fx-sec-h">
                    <KindIcon kind={kind} /> {title}
                  </h3>
                  <FacetList m={m} kind={kind} filters={filters} onToggle={onToggle} />
                </div>
              ))}
            </div>
          )}
          <h3 className="fx-sec-h">
            <KindIcon kind="playlist" /> Playlists
          </h3>
          <FacetList m={m} kind="playlist" filters={filters} onToggle={onToggle} />
          {m.hasFolders && (
            <>
              <h3 className="fx-sec-h">
                <KindIcon kind="folder" /> Folders
              </h3>
              <FacetList m={m} kind="folder" filters={filters} onToggle={onToggle} />
            </>
          )}
          {m.hasGenres && (
            <>
              <h3 className="fx-sec-h">
                <KindIcon kind="genre" /> Genre
              </h3>
              <FacetList m={m} kind="genre" filters={filters} onToggle={onToggle} />
            </>
          )}
          <h3 className="fx-sec-h">
            <KindIcon kind="artist" /> Artists
          </h3>
          <FacetList m={m} kind="artist" filters={filters} onToggle={onToggle} />
        </div>
        <footer className="fx-sheet-f">
          <button type="button" className="fx-clear" onClick={onClear} disabled={activeCount(filters) === 0}>
            Clear all
          </button>
          {foot}
          <button type="button" className="fx-show" onClick={doClose}>
            Show {count} {count === 1 ? 'song' : 'songs'}
          </button>
        </footer>
      </section>
    </>
  );
}

/* ------------------------------------------------------------------ all filters (m3r5) */

/**
 * Where the app's "All filters" button sits (picker round m3r5; 2026-12-13: "i didnt even know a filter sheet even
 * exists, how does it even open?"). Each opens the same FilterSheet; absent = the app as before (no way to it).
 *  sentence - an "All filters ›" link at the end of the unfolded "+ Filter" sentence
 *  search   - a small "All filters" key right of "+ Filter" in the search line, always there
 *  menus    - a "See all filters" row at the foot of every phrase menu; the menu turns into the sheet
 *  count    - the title card's big song count is the door: "All filters" under it, with how many are on
 */
export type AllFiltersAt = 'sentence' | 'search' | 'menus' | 'count';

/** The "All filters" button in one placement's look. `n` = filters on (a small ink count after the words). */
export function AllFiltersButton({ at, n, open, onOpen }: { at: Exclude<AllFiltersAt, 'count'>; n: number; open: boolean; onOpen: (from: HTMLElement) => void }) {
  const on = n > 0 ? `, ${n} on` : '';
  if (at === 'menus')
    return (
      <button type="button" className="fx-allf fx-allf-menus" aria-haspopup="dialog" aria-expanded={open} onClick={(e) => onOpen(e.currentTarget)} aria-label={`See all filters${on}`}>
        <I.sliders size={14} />
        <span>See all filters</span>
        <span className="fx-allf-arrow" aria-hidden>
          ›
        </span>
      </button>
    );
  return (
    <button type="button" className={`fx-allf fx-allf-${at}`} aria-haspopup="dialog" aria-expanded={open} onClick={(e) => onOpen(e.currentTarget)} aria-label={`All filters${on}`}>
      <I.sliders size={at === 'sentence' ? 14 : 15} />
      <span>All filters</span>
      {at === 'search' && n > 0 && (
        <span className="fx-allf-n" aria-hidden>
          {n}
        </span>
      )}
      {at === 'sentence' && (
        <span className="fx-allf-arrow" aria-hidden>
          ›
        </span>
      )}
    </button>
  );
}

/* ------------------------------------------------------------------ palette */

/** The search field as a button that opens the palette (also Ctrl K and "/"). */
export function PaletteButton({ onOpen, query, onClearQuery }: { onOpen: () => void; query: string; onClearQuery: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest?.('input, textarea, [contenteditable]');
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        onOpen();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onOpen]);
  return (
    <div className="sa-search ax-search fx-pbtn">
      <button type="button" onClick={onOpen} className="fx-pbtn-open" aria-haspopup="dialog">
        <I.search size={18} />
        <span className={query ? 'fx-pbtn-q' : 'fx-pbtn-ph'}>{query || 'Search or filter…'}</span>
        <kbd>Ctrl K</kbd>
      </button>
      {query && (
        <button type="button" className="px-ibtn fx-pbtn-x" onClick={onClearQuery} aria-label="Clear search">
          <I.close size={16} />
        </button>
      )}
    </div>
  );
}

type Row = { id: string; run: () => void; el: React.ReactNode };

/**
 * Mode "palette": one overlay list mixes filters, songs and artists. Empty: quick filter chips. Typing: matching
 * filters first ("Filter · Artist · Rinoa"), then songs (Enter plays), then "Show all results" (keeps the text as
 * the search). Arrow keys move through every row.
 */
export function FilterPalette({ m, filters, onToggle, onClear, onClose, onSearchAll, onArtistFilter }: { m: FilterModel; filters: Filters; onToggle: Toggle; onClear: () => void; onClose: () => void; onSearchAll: (q: string) => void; onArtistFilter: (key: string) => void }) {
  const [q, setQ] = useState('');
  const res = useSearch(q);
  // The palette has its own query: its suggestions come from the same engine.
  const own = useMemo(() => suggestFilters(q, m.options, filters, 5), [q, m.options, filters]);
  const rows: Row[] = [];
  for (const s of own) rows.push({ id: `f-${s.kind}-${s.value}`, run: () => (s.kind === 'artist' ? onArtistFilter(s.value) : onToggle(s.kind, s.value), setQ('')), el: <SugEl s={s} /> });
  res.songs.slice(0, 6).forEach((t, i) =>
    rows.push({
      id: `s-${t.fileKey}`,
      run: () => (play(res.songs, i, 'search'), onClose()),
      el: (
        <span className="fx-prow">
          <span className="fx-prow-kind">
            <I.play size={12} /> Play
          </span>
          <span className="fx-prow-l">{t.title}</span>
          <span className="fx-prow-n">{t.artist}</span>
        </span>
      ),
    }),
  );
  if (q.trim()) rows.push({ id: 'all', run: () => onSearchAll(q.trim()), el: <span className="fx-prow"><span className="fx-prow-kind"><I.search size={12} /> Search</span><span className="fx-prow-l">Show all {res.songs.length} songs for “{q.trim()}”</span></span> });
  const [active, setActive] = useState(0);
  useBack(true, onClose);
  useEffect(() => setActive(0), [q]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') return (e.preventDefault(), e.stopPropagation(), onClose());
    if (!rows.length) return;
    if (e.key === 'ArrowDown') (e.preventDefault(), setActive((a) => (a + 1) % rows.length));
    else if (e.key === 'ArrowUp') (e.preventDefault(), setActive((a) => (a - 1 + rows.length) % rows.length));
    else if (e.key === 'Enter') (e.preventDefault(), rows[active]?.run());
  };
  const quick: FacetKind[] = ['duration', 'vibe', 'playlist'];
  return (
    <>
      <div className="pb-scrim fx-scrim" onClick={onClose} aria-hidden />
      <section className="fx-palette" role="dialog" aria-modal="true" aria-label="Search and filter">
        <label className="fx-pal-in">
          <I.search size={18} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} placeholder="Type a song, an artist, “chill”, “short”, a playlist…" aria-label="Search and filter" aria-activedescendant={rows[active] ? `fx-pr-${rows[active].id}` : undefined} />
          <kbd>Esc</kbd>
        </label>
        <ActiveChips m={m} filters={filters} onToggle={onToggle} onClear={onClear} className="fx-pal-active" />
        <div className="fx-pal-body">
          {q.trim() ? (
            <ul role="listbox" aria-label="Results">
              {rows.map((r, i) => (
                <li key={r.id} id={`fx-pr-${r.id}`} role="option" aria-selected={i === active}>
                  <button type="button" tabIndex={-1} className="fx-prow-btn" onMouseEnter={() => setActive(i)} onClick={r.run}>
                    {r.el}
                  </button>
                </li>
              ))}
              {rows.length === 1 && <li className="fx-empty">Nothing matches “{q.trim()}”.</li>}
            </ul>
          ) : (
            quick.map((k) => (
              <div key={k} className="fx-pal-quick">
                <p className="fx-sec-h">
                  <KindIcon kind={k} /> {FACET_LABEL[k]}
                </p>
                <div className="fx-pal-chips">
                  {kindOptions(m, k).map((o) => (
                    <button key={o.value} type="button" className="fx-qchip" aria-pressed={filters[k].includes(o.value)} disabled={!filters[k].includes(o.value) && o.n === 0} onClick={() => onToggle(k, o.value)}>
                      {k === 'vibe' && <span aria-hidden>{VIBE_GLYPH[o.value]}</span>}
                      {o.label}
                      <span className="fx-qchip-n">{o.n}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
        <p className="fx-pop-foot">↑ ↓ move · Enter choose · Esc close · try “vibe:” or “by:”</p>
      </section>
    </>
  );
}

function SugEl({ s }: { s: Suggestion }) {
  return (
    <span className="fx-prow">
      <span className="fx-prow-kind">
        <KindIcon kind={s.kind} size={12} /> Filter · {FACET_LABEL[s.kind]}
      </span>
      <span className="fx-prow-l">{s.label}</span>
      <span className="fx-prow-n">{s.total === 1 ? '1 song' : `${s.total} songs`}</span>
    </span>
  );
}

