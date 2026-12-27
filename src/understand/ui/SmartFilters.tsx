import { fold } from '@/ui/motion';
import { useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { FACET_LABEL, pendingHidden, type FacetKind, type Filters } from '@/library/filters';
import type { SourceKind } from '@/player/playLog';
import type { ListOrigin } from '@/player/queue';
import { VirtualList } from '@/library/ui/VirtualList';
import { SongRow, play, type Track } from '@/proto/kit';
import { KindIcon, type FilterModel } from '@/proto/filters/FilterUi';
import { TAB_EVENT } from '@/proto/menuSkin';
import { PENDING, SMART_VALUES, orderByLens, type Lens, type SmartKind, type SmartTags, type SongFacts } from '../smart';
import type { SmartStatus } from '../smartIndex';
import './smart.css';

/**
 * M9 WP6 picker round m9r4 "Smart filters": three ways the measured categories (tempo, energy, intro, moments, shape;
 * src/understand/smart.ts) appear on the app as App.tsx builds it.
 *   a  new phrases in the filter sentence + tokens (the same paper menus; FilterModes.tsx / FilterUi.tsx)
 *   b  a row of smart chips under the title card that toggle, each with its count (SmartChips)
 *   c  lenses: order the list by tempo / energy / intro / shape, grouped under paper band headers you can keep, and a
 *      shape glyph on every row drawn from the song's sections (LensBar, SmartSongList, ShapeGlyph)
 * All three: typed words become tokens ("fast", "no intro", "with a drop", "tez gaane"), and songs not measured yet are
 * never silently dropped: menus count them as "Not measured yet" (pickable), and a note over the list says how many a
 * smart filter leaves out, with "Show them too" (SmartHiddenNote).
 * Colours: paper / ink / gold / lilac / red rule; no green; cyan only for focus rings. Nothing here follows the beat.
 */
export type SmartLook = 'a' | 'b' | 'c';
type Toggle = (k: FacetKind, v: string) => void;

const settings = () => window.dispatchEvent(new CustomEvent(TAB_EVENT, { detail: { tab: 'settings' } }));
const songs = (n: number) => (n === 1 ? '1 song' : `${n} songs`);

/** "12 songs still being measured" / "12 songs not measured yet" / the analysis is off. */
export function pendingText(n: number, st: SmartStatus): string {
  if (!st.analysisOn) return `Sound analysis is off in Settings · ${songs(n)} not measured`;
  return st.measuring || !st.loaded ? `${songs(n)} still being measured` : `${songs(n)} not measured yet`;
}

/** Under a smart kind's menu: how many songs it cannot place yet, or how it is measured. */
export function SmartListNote({ m, kind }: { m: FilterModel; kind: SmartKind }) {
  if (!m.smart) return null;
  const n = m.counts[kind].get(PENDING) ?? 0;
  const how: Record<SmartKind, string> = {
    tempo: 'From the beat; songs read at double speed are halved.',
    energy: 'From how loud, busy and bright the song is, and its loud sections.',
    intro: 'From the song’s sections: the time before the song proper starts.',
    moment: 'From the song’s sections: a beat drop after a build; choruses well over the verses.',
    shape: 'From the loudness of the song’s sections, start to end.',
  };
  return (
    <p className="fx-note sm-note">
      {n > 0 && (
        <>
          <b>{pendingText(n, m.smart.status)}</b>
          {m.smart.status.analysisOn ? '; pick “Not measured yet” to keep them. ' : '. '}
        </>
      )}
      {how[kind]}
      {!m.smart.status.analysisOn && (
        <button type="button" className="sm-link" onClick={settings}>
          Settings
        </button>
      )}
    </p>
  );
}

/** Over the song list while a smart filter leaves unmeasured songs out: how many, and "Show them too". */
export function SmartHiddenNote({ m, onToggle }: { m: FilterModel; onToggle: Toggle }) {
  const hidden = useMemo(() => (m.smart ? pendingHidden(m.base, m.filters, m.ctx).length : 0), [m.smart, m.base, m.filters, m.ctx]);
  if (!m.smart || hidden === 0) return null;
  const active = (Object.keys(SMART_VALUES) as SmartKind[]).filter((k) => m.filters[k].length > 0 && !m.filters[k].includes(PENDING));
  return (
    <div ref={fold} className="sm-hidden" role="status">
      <span className={`sm-hidden-dot${m.smart.status.measuring ? '' : ' is-still'}`} aria-hidden />
      {m.smart.status.analysisOn ? (
        <p>
          <b>{pendingText(hidden, m.smart.status)}</b> {hidden === 1 ? 'is' : 'are'} not in this list yet; they join when measured.
        </p>
      ) : (
        <p>
          <b>{songs(hidden)} not measured</b> {hidden === 1 ? 'is' : 'are'} not in this list: Sound analysis is off in Settings.
        </p>
      )}
      <button type="button" className="sm-hidden-btn" onClick={() => active.forEach((k) => onToggle(k, PENDING))}>
        Show them too
      </button>
      {!m.smart.status.analysisOn && (
        <button type="button" className="sm-hidden-btn" onClick={settings}>
          Settings
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ b: smart chips */

const CHIPS: [SmartKind, string][] = [
  ['tempo', 'fast'], ['tempo', 'slow'], ['energy', 'calm'], ['energy', 'intense'], ['intro', 'instant'], ['moment', 'drop'],
  ['moment', 'chorus'], ['shape', 'builds'], ['intro', 'long'], ['shape', 'even'],
];
const chipLabel = (k: SmartKind, v: string) => SMART_VALUES[k].find((x) => x.id === v)?.chip ?? v;

/** b: one row of toggles under the title card ("Fast 112", "Starts right away 40" ...); counts are live (faceted). */
export function SmartChips({ m, filters, onToggle }: { m: FilterModel; filters: Filters; onToggle: Toggle }) {
  if (!m.smart) return null;
  const pending = Math.max(m.counts.tempo.get(PENDING) ?? 0, m.counts.energy.get(PENDING) ?? 0);
  return (
    <div className="sm-chips-wrap">
      <div className="sm-chips" role="group" aria-label="Smart filters: what the music does">
        <span className="sm-chips-k" aria-hidden>
          Sounds
        </span>
        {CHIPS.map(([k, v]) => {
          const on = filters[k].includes(v);
          const n = m.counts[k].get(v) ?? 0;
          return (
            <button key={`${k}:${v}`} type="button" className="sm-chip" aria-pressed={on} disabled={!on && n === 0} onClick={() => onToggle(k, v)} aria-label={`${chipLabel(k, v)}, ${songs(n)}`}>
              <KindIcon kind={k} size={13} />
              {chipLabel(k, v)}
              <span className="sm-chip-n">{n}</span>
            </button>
          );
        })}
        {pending > 0 && (
          <span className="sm-chip-wait" role="status">
            {pendingText(pending, m.smart.status)}
          </span>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ c: lenses + shape glyphs */

let lens: Lens = 'none';
const lensListeners = new Set<() => void>();
export const lensStore = {
  get: () => lens,
  set(l: Lens) {
    lens = l;
    lensListeners.forEach((f) => f());
  },
  subscribe(f: () => void) {
    lensListeners.add(f);
    return () => lensListeners.delete(f);
  },
};
export const useLens = () => useSyncExternalStore(lensStore.subscribe, lensStore.get);

/** The list in the order a Play button should play: under a lens (look c), grouped and ordered; else as shown. */
export function useSmartShown(m: FilterModel, look: SmartLook | undefined): readonly Track[] {
  const l = useLens();
  return useMemo(() => (look === 'c' && l !== 'none' && m.smart ? orderByLens(m.shown, m.smart.tags, l).items : m.shown), [look, l, m.shown, m.smart]);
}

const LENSES: { id: Lens; label: string }[] = [
  { id: 'none', label: 'Library' },
  { id: 'tempo', label: 'Tempo' },
  { id: 'energy', label: 'Energy' },
  { id: 'intro', label: 'Intro' },
  { id: 'shape', label: 'Shape' },
];

/** c: "Order by" Library / Tempo / Energy / Intro / Shape. */
export function LensBar({ m }: { m: FilterModel }) {
  const l = useLens();
  if (!m.smart) return null;
  return (
    <div className="sm-lens" role="group" aria-label="Order the songs by">
      <span className="sm-lens-k">Order by</span>
      {LENSES.map((x) => (
        <button key={x.id} type="button" className="sm-lens-btn" aria-pressed={l === x.id} onClick={() => lensStore.set(x.id)}>
          {x.label}
        </button>
      ))}
    </div>
  );
}

const GROUP_NAME: Record<string, string> = { mid: 'Intro of 8 to 30 s', other: 'No clear shape', [PENDING]: 'Not measured yet' };
function groupInfo(l: Exclude<Lens, 'none'>, g: string): { name: string; hint: string; kind: SmartKind | null } {
  const kind: SmartKind = l === 'intro' ? 'intro' : l;
  const v = SMART_VALUES[kind].find((x) => x.id === g);
  if (v) return { name: v.label, hint: v.hint, kind };
  return { name: GROUP_NAME[g] ?? g, hint: g === PENDING ? '' : l === 'intro' ? 'a short intro' : 'no clear rise or dips', kind: g === PENDING ? kind : null };
}

type Item = { h: true; group: string; n: number } | { h: false; t: Track; i: number };

/** c: the song list under a lens: paper band headers per group (keep a group with "Only these"), glyph on every row. */
export function SmartSongList({ m, tracks, filters, onToggle, source, label, origin, onArtist, empty, className }: {
  m: FilterModel; tracks: readonly Track[]; filters: Filters; onToggle: Toggle; source: SourceKind; label: string; origin: ListOrigin; onArtist?: (name: string) => void; empty: string; className?: string;
}) {
  const l = useLens();
  const sm = m.smart;
  const { items, ordered } = useMemo<{ items: Item[]; ordered: readonly Track[] }>(() => {
    if (l === 'none' || !sm) return { items: tracks.map((t, i) => ({ h: false, t, i })), ordered: tracks };
    const { items: ts, groups } = orderByLens(tracks, sm.tags, l);
    const out: Item[] = [];
    for (const g of groups) {
      out.push({ h: true, group: g.group, n: g.n });
      for (let j = g.start; j < g.start + g.n; j++) out.push({ h: false, t: ts[j], i: j });
    }
    return { items: out, ordered: ts };
  }, [l, sm, tracks]);
  if (tracks.length === 0) return <p className="p-6 text-sm text-lilac">{empty}</p>;
  const glyph = (t: Track): ReactNode => (sm ? <ShapeGlyph facts={sm.tags.get(t.trackKey)?.analysed ? (sm.facts.get(t.trackKey) ?? null) : null} tags={sm.tags.get(t.trackKey)} status={sm.status} /> : null);
  return (
    <VirtualList
      items={items}
      rowHeight={56}
      className={className ?? 'h-full'}
      render={(it) =>
        it.h ? (
          <GroupHead lens={l as Exclude<Lens, 'none'>} group={it.group} n={it.n} filters={filters} onToggle={onToggle} status={sm!.status} />
        ) : (
          <SongRow t={it.t} index={it.i} onPlay={() => play(ordered, it.i, source, { label, origin })} onArtist={onArtist} extra={glyph(it.t)} />
        )
      }
    />
  );
}

function GroupHead({ lens: l, group, n, filters, onToggle, status }: { lens: Exclude<Lens, 'none'>; group: string; n: number; filters: Filters; onToggle: Toggle; status: SmartStatus }) {
  const g = groupInfo(l, group);
  const on = g.kind ? filters[g.kind].includes(group) : false;
  return (
    <div className="sm-ghead">
      <div className="sm-ghead-band">
        <span className="sm-ghead-k">{FACET_LABEL[l === 'intro' ? 'intro' : l]}</span>
        <span className="sm-ghead-name">{g.name}</span>
        <span className="sm-ghead-hint">{group === PENDING ? pendingText(n, status) : g.hint}</span>
        <span className="sm-ghead-n">{n}</span>
        {g.kind && (
          <button type="button" className="sm-ghead-keep" aria-pressed={on} onClick={() => onToggle(g.kind!, group)}>
            {on ? 'Kept ✓' : 'Only these'}
          </button>
        )}
      </div>
    </div>
  );
}

const SECTION_FILL: Record<string, string> = {
  intro: 'rgb(179 153 203 / .5)', outro: 'rgb(179 153 203 / .5)', verse: '#b399cb', bridge: '#9c8fbf', build: '#e9d3a8', chorus: '#d9a93c', drop: '#c8102e',
};
/** The song's sections as a tiny ribbon: width = time, height = loudness, chorus gold, drop red, build cream. */
export function ShapeGlyph({ facts, tags, status }: { facts: SongFacts | null; tags: SmartTags | undefined; status: SmartStatus }) {
  const W = 84, H = 22;
  if (!facts) {
    return (
      <span className="sm-glyph is-wait" title={status.analysisOn ? 'Still being measured' : 'Sound analysis is off in Settings'}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden>
          <line x1={1} y1={H - 2} x2={W - 1} y2={H - 2} stroke="#9c8fbf" strokeWidth={1.5} strokeDasharray="2 4" />
        </svg>
        <span className="sm-glyph-bpm">…</span>
      </span>
    );
  }
  const d = facts.durationSec || 1;
  const words = [
    tags?.tempo === 'free' ? 'no steady beat' : tags?.felt ? `${Math.round(tags.felt)} BPM` : null,
    tags?.intro === 'instant' ? 'starts right away' : tags?.intro === 'long' ? 'long intro' : null,
    tags?.moments.includes('drop') ? 'with a drop' : null,
    tags?.moments.includes('chorus') ? 'big chorus' : null,
    tags?.shape ? SMART_VALUES.shape.find((x) => x.id === tags.shape)?.label.toLowerCase() : null,
  ].filter(Boolean);
  return (
    <span className="sm-glyph" role="img" aria-label={`Shape: ${words.join(', ') || 'measured'}`} title={words.join(' · ')}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden>
        <line x1={0} y1={H - 0.5} x2={W} y2={H - 0.5} stroke="rgb(179 153 203 / .35)" strokeWidth={1} />
        {facts.sections.map((s, i) => {
          const x = (s.start / d) * W, w = Math.max(1, ((s.end - s.start) / d) * W - 1);
          const h = Math.max(2, Math.min(1, (s.loud + 24) / 24) * (H - 2));
          return <rect key={i} x={x} y={H - 1 - h} width={w} height={h} fill={SECTION_FILL[s.label] ?? '#b399cb'} rx={0.5} />;
        })}
      </svg>
      <span className="sm-glyph-bpm">{tags?.tempo === 'free' ? '—' : tags?.felt ? Math.round(tags.felt) : ''}</span>
    </span>
  );
}

/** Above the artist bar, per look: b's chips, c's lens bar (a needs nothing here: its phrases live in the sentence). */
export function SmartTop({ look, m, filters, onToggle }: { look: SmartLook; m: FilterModel; filters: Filters; onToggle: Toggle }) {
  if (look === 'b') return <SmartChips m={m} filters={filters} onToggle={onToggle} />;
  if (look === 'c') return <LensBar m={m} />;
  return null;
}
