import { ByTag } from './GuestTag';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useBarGap } from '@/collections/PlaylistsTab';
import { I } from '@/proto/kit';
import { allows, canSearch, leastPower, POWER_INFO, POWERS, PRESET_INFO, type EditOp, type GuestAction, type Power } from '../powers';
import type { RemoteRow } from '../protocol';
import { askFirst } from './AskDialog';
import { sessionLib } from '../sessionLib';
import { remoteApi, remoteName, useRemote, type RemoteState } from '../remote';
import { firstMissing, loadedRun } from '../remoteQueue';
import { keyColumns, useM12Look, type RemoteLook } from './m12Look';
import { LibraryStrip } from './parts';
import './remote.css';

/**
 * M12 WP4 (D1, D1b, D3, D5, D6 C): the guest's REMOTE temporary playlist "Remote · from <host>", opened in the Playlists
 * tab on joining. It is the host's queue (Now, the replays, Added, the List), loaded page by page as it scrolls, live
 * (every change on the host sends a new revision), not savable yet. With an add power the guest can search the host's
 * whole library. A power the guest lacks shows DIMMED (a dashed key with a lock); tapping it offers to ask the host
 * for the least power that would allow it. Built on the playlist page's look (title card, black ground).
 * Text >= 7:1; no green; cyan only for focus rings; nothing follows the beat; motion off under reduced motion.
 */

type Act = { action: GuestAction; op: EditOp; label: string; keys: readonly string[]; by?: number; words: string; /** the song, for the answer's toast */ song?: string; icon: 'play' | 'next' | 'up' | 'down' | 'plus' | 'close' };
type Asking = { power: Power; what: string; edit?: { op: EditOp; keys: readonly string[]; by?: number } };

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const q = (r: { title: string }) => `“${r.title}”`;

function actsFor(r: RemoteRow, first: boolean, last: boolean): Act[] {
  const k = [r.key];
  const song = q(r);
  if (r.part === 'now') return [];
  if (r.part === 'lib')
    return [
      { action: 'next', op: 'next', label: 'Play next', keys: k, song, words: `play ${q(r)} next`, icon: 'next' },
      { action: 'add', op: 'add', label: 'Add to the end', keys: k, song, words: `add ${q(r)} to the end`, icon: 'plus' },
      { action: 'now', op: 'now', label: 'Play now', keys: k, song, words: `play ${q(r)} now`, icon: 'play' },
    ];
  const out: Act[] = [
    { action: 'now', op: 'now', label: 'Play now', keys: k, song, words: `play ${q(r)} now`, icon: 'play' },
    { action: 'next', op: 'next', label: 'Play next', keys: k, song, words: `play ${q(r)} next`, icon: 'next' },
  ];
  if (!first) out.push({ action: 'move', op: 'move', label: 'Move up', keys: k, song, by: -1, words: `move ${q(r)} up`, icon: 'up' });
  if (!last) out.push({ action: 'move', op: 'move', label: 'Move down', keys: k, song, by: 1, words: `move ${q(r)} down`, icon: 'down' });
  out.push({ action: 'remove', op: 'remove', label: 'Remove', keys: k, song, words: `remove ${q(r)}`, icon: 'close' });
  return out;
}

function Glyph({ icon }: { icon: Act['icon'] }) {
  if (icon === 'play') return <I.play size={14} />;
  if (icon === 'next') return <I.next size={14} />;
  if (icon === 'up') return <I.up size={14} />;
  if (icon === 'down') return <I.up size={14} className="rotate-180" />;
  if (icon === 'close') return <I.close size={14} />;
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
const Lock = () => (
  <svg className="rq-lock" width="11" height="11" viewBox="0 0 12 12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.5">
    <rect x="2.2" y="5.2" width="7.6" height="5.4" rx="1" />
    <path d="M4 5.2V3.8a2 2 0 0 1 4 0v1.4" />
  </svg>
);

/** One action key: live, or DIMMED (no power: dashed, a lock, "asks <host>" in its name) which opens the ask slip. */
function ActKey({ a, has, host, onDo, onAsk, iconOnly = false }: { a: Act; has: boolean; host: string; onDo: (a: Act) => void; onAsk: (a: Act) => void; iconOnly?: boolean }) {
  return (
    <button
      type="button"
      className={`rq-key${has ? '' : ' is-dim'}${iconOnly ? ' is-icon' : ''}`}
      aria-label={has ? a.label : `${a.label}: ${host} hasn’t allowed it. Ask for it`}
      title={has ? a.label : `${a.label} · ask ${host} for it`}
      onClick={() => (has ? onDo(a) : onAsk(a))}
    >
      <Glyph icon={a.icon} />
      {!iconOnly && <span>{a.label}</span>}
      {!has && <Lock />}
    </button>
  );
}

export function useGuestPowers(r: RemoteState) {
  return useMemo(() => {
    const powers = r.rules?.powers ?? new Set<Power>();
    return { powers, has: (a: GuestAction) => allows(powers, a), search: canSearch(powers) };
  }, [r.rules]);
}

/** The slip that asks the host for the least power (D3): one tap sends the request (and the change that needed it). */
function AskSlip({ ask, r, onClose }: { ask: Asking; r: RemoteState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('.rq-ask-go')?.focus({ preventScroll: true });
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && (e.preventDefault(), onClose());
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);
  const name = POWER_INFO[ask.power].name;
  const denied = r.rules?.denied.has(ask.power);
  const asked = r.rules?.asked.has(ask.power);
  return (
    <div className="rq-ask-wrap" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className="rq-ask" role="dialog" aria-label={`Ask ${r.host} for ${name}`}>
        <p className="rq-ask-k">Needs a power</p>
        <p className="rq-ask-t">
          To {ask.what}, {r.host || 'the host'} has to allow <b>{name}</b>.
        </p>
        <p className="rq-ask-l">{POWER_INFO[ask.power].hint}. Asking sends {r.host || 'the host'} a card; if they allow it, it happens at once.</p>
        {asked && <p className="rq-ask-l">You asked already; it is waiting for them.</p>}
        {denied && <p className="rq-ask-l">They said not now before; asking again reaches them quietly.</p>}
        <div className="rq-ask-row">
          <button type="button" className="rq-btn is-main rq-ask-go" onClick={() => (remoteApi().ask(ask.power, ask.what, ask.edit), onClose())}>
            Ask for {name}
          </button>
          <button type="button" className="rq-btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

/** This guest's powers in a line (chips), with the rule's name. */
function PowersLine({ r }: { r: RemoteState }) {
  if (!r.rules) return <p className="rq-powers">Waiting for {r.host || 'the host'}’s rules…</p>;
  const mine = POWERS.filter((p) => r.rules!.powers.has(p));
  return (
    <p className="rq-powers">
      <span className="rq-powers-k">{r.rules.exception ? 'Your own rule' : PRESET_INFO[r.rules.preset].name}</span>
      {mine.length ? mine.map((p) => <span key={p} className="rq-chip">{POWER_INFO[p].name}</span>) : <span className="rq-chip is-none">Listen only</span>}
      {r.rules.cap !== null && <span className="rq-chip is-cap">{r.rules.waiting} of {r.rules.cap} of your songs waiting</span>}
    </p>
  );
}

/** D1b: search the host's whole library (guests with an add power); without one the field is dimmed and asks for P3. */
function Search({ r, look, onAsk, onDo, sel, setSel }: { r: RemoteState; look: RemoteLook; onAsk: (a: Asking) => void; onDo: (a: Act) => void; sel: string | null; setSel: (k: string | null) => void }) {
  const g = useGuestPowers(r);
  const [text, setText] = useState(r.find?.q ?? '');
  const t = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(t.current), []);
  const run = (v: string) => {
    window.clearTimeout(t.current);
    t.current = window.setTimeout(() => remoteApi().find(v), 280);
  };
  const f = r.find;
  const songs = f?.songs ?? [];
  const keys = songs.map((s) => s.key);
  const bulk: Act[] = songs.length
    ? [
        { action: 'many', op: 'many', label: `Add all ${songs.length}`, keys, words: `add ${songs.length} songs`, icon: 'plus' },
        { action: 'replace', op: 'replace', label: 'Replace what comes next', keys, words: `replace what comes next with ${songs.length} songs`, icon: 'next' },
      ]
    : [];
  const askFor = (a: Act) => onAsk({ power: leastPower(a.action), what: a.words, edit: { op: a.op, keys: a.keys, by: a.by } });
  return (
    <section className={`rq-search is-${look}`} aria-label={`Search ${r.host}’s songs`}>
      <label className={`rq-field${g.search ? '' : ' is-dim'}`}>
        <I.search size={16} />
        <span className="sr-only">Search {r.host}’s songs</span>
        <input
          value={text}
          placeholder={g.search ? `Search ${r.host || 'the host'}’s songs` : `Searching needs a power to add songs`}
          readOnly={!g.search}
          onClick={() => !g.search && onAsk({ power: 'P3', what: `search ${r.host || 'the host'}’s songs and add one` })}
          onChange={(e) => (setText(e.target.value), run(e.target.value))}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
        />
        {!g.search && <Lock />}
        {text && (
          <button type="button" className="rq-clear" aria-label="Clear the search" onClick={() => (setText(''), remoteApi().find(''))}>
            <I.close size={14} />
          </button>
        )}
      </label>
      {f && (
        <div className="rq-found">
          <p className="rq-h">
            <span>{f.busy ? 'Searching…' : f.refused ? 'Searching needs a power to add songs' : `${songs.length}${f.more ? '+' : ''} found on ${r.host}’s device`}</span>
            {!f.busy && songs.length > 0 && (
              <span className="rq-bulk">
                {bulk.map((a) => (
                  <ActKey key={a.label} a={a} has={g.has(a.action)} host={r.host} onDo={onDo} onAsk={askFor} />
                ))}
              </span>
            )}
          </p>
          {!f.busy && !songs.length && !f.refused && <p className="rq-empty">Nothing on {r.host}’s device matches “{f.q}”.</p>}
          <ol className="rq-list">
            {songs.map((s) => (
              <Row key={s.key} r={s} acts={actsFor(s, false, false)} look={look} rs={r} onDo={onDo} onAsk={askFor} selected={sel === `lib:${s.key}`} onSelect={(k) => setSel(k ? `lib:${k}` : null)} />
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

function Tag({ r, me }: { r: RemoteRow; me: string }) {
  if (!r.by) return null;
  return <ByTag parts={[r.by === me ? { text: 'added by you', who: 'you' } : { text: `added by ${r.by}`, who: 'guest' }]} />;
}

/** One song. a: a ⋯ opens its actions under it; b: the keys are always there; c: tap selects it (the foot bar acts). */
function Row({ r, n, acts, look, rs, onDo, onAsk, selected, onSelect }: { r: RemoteRow; n?: number; acts: Act[]; look: RemoteLook; rs: RemoteState; onDo: (a: Act) => void; onAsk: (a: Act) => void; selected?: boolean; onSelect?: (key: string | null) => void }) {
  const g = useGuestPowers(rs);
  const [open, setOpen] = useState(false);
  const main = (
    <>
      {n !== undefined && (
        <span className="rq-n" aria-hidden>
          {r.part === 'now' ? <I.play size={12} /> : n}
        </span>
      )}
      <span className="rq-tx">
        <span className="rq-t">{r.title}</span>
        <span className="rq-a">
          {r.artist}
          {r.queued && <span className="rq-tag is-q">in the queue</span>}
          <Tag r={r} me={rs.me} />
        </span>
      </span>
      <span className="rq-d">{fmt(r.dur)}</span>
    </>
  );
  if (look === 'c' && acts.length)
    return (
      <li className={`rq-row is-sel-${selected ? 'on' : 'off'}`}>
        <button type="button" className="rq-main" aria-pressed={!!selected} onClick={() => onSelect?.(selected ? null : r.key)} aria-label={`${r.title}, ${r.artist}${selected ? ', selected' : ''}`}>
          {main}
        </button>
      </li>
    );
  return (
    <li className={`rq-row${r.part === 'now' ? ' is-now' : ''}${open ? ' is-open' : ''}`}>
      <div className="rq-main">{main}</div>
      {acts.length > 0 && look === 'a' && (
        <button type="button" className="rq-more" aria-expanded={open} aria-label={`${r.title}: actions`} onClick={() => setOpen((o) => !o)}>
          <I.more size={18} />
        </button>
      )}
      {acts.length > 0 && look === 'b' && (
        <span className="rq-keys">
          {keyColumns(acts).map((a, i) => (a ? <ActKey key={a.label} a={a} has={g.has(a.action)} host={rs.host} onDo={onDo} onAsk={onAsk} iconOnly /> : <span key={`gap-${i}`} className="rq-key-gap" aria-hidden />))}
        </span>
      )}
      {open && look === 'a' && (
        <span className="rq-acts">
          {acts.map((a) => (
            <ActKey key={a.label} a={a} has={g.has(a.action)} host={rs.host} onDo={(x) => (setOpen(false), onDo(x))} onAsk={(x) => (setOpen(false), onAsk(x))} />
          ))}
        </span>
      )}
    </li>
  );
}

const PART_HEAD: Record<RemoteRow['part'], string> = { now: 'Now playing', again: 'Coming back (after Previous)', added: 'Added', list: 'Next from', lib: 'Found' };

/** The rows loaded so far, by part; the next page is asked for when the end comes into sight (D1 "progressive load"). */
function Rows({ r, look, onDo, onAsk, sel, setSel }: { r: RemoteState; look: RemoteLook; onDo: (a: Act) => void; onAsk: (a: Act) => void; sel: string | null; setSel: (k: string | null) => void }) {
  const rows = loadedRun(r.cache);
  const missing = firstMissing(r.cache, rows.length);
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => {
    const el = end.current;
    if (!el || missing < 0) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && remoteApi().page(missing), { rootMargin: '400px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [missing, r.cache.rev]);
  if (!r.cache.total && r.cache.rev < 0) return <p className="rq-empty">Loading {r.host || 'the host'}’s queue…</p>;
  if (!r.cache.total) return <p className="rq-empty">{r.host || 'The host'}’s queue is empty.</p>;
  const out: React.ReactNode[] = [];
  let part: RemoteRow['part'] | null = null;
  let n = 0;
  rows.forEach((row, i) => {
    if (row.part !== part) {
      part = row.part;
      out.push(
        <li key={`h-${part}`} className="rq-part" aria-hidden={false}>
          {PART_HEAD[part]}
          {part === 'list' ? <b> {r.label}</b> : null}
          <span className="rq-part-n">{part === 'now' ? '' : part === 'list' ? r.counts.list : part === 'added' ? r.counts.added : r.counts.again}</span>
        </li>,
      );
    }
    n++;
    const same = (j: number) => rows[j]?.part === row.part;
    const acts = actsFor(row, !same(i - 1), !same(i + 1) && (row.part !== 'list' || i + 1 >= r.cache.total));
    out.push(<Row key={row.key} r={row} n={row.part === 'now' ? undefined : n - (rows[0]?.part === 'now' ? 1 : 0)} acts={acts} look={look} rs={r} onDo={onDo} onAsk={onAsk} selected={sel === row.key} onSelect={setSel} />);
  });
  return (
    <ol className="rq-list" aria-label={`${remoteName(r.host)}, ${r.cache.total} songs`}>
      {out}
      {missing >= 0 && (
        <li ref={end} className="rq-more-rows" role="status">
          Loading more… ({rows.length} of {r.cache.total})
        </li>
      )}
    </ol>
  );
}

/** c: the action bar for the selected row (queue or search result). */
function SelBar({ r, sel, onDo, onAsk, onClear }: { r: RemoteState; sel: string; onDo: (a: Act) => void; onAsk: (a: Act) => void; onClear: () => void }) {
  const g = useGuestPowers(r);
  // A search result is selected as `lib:<key>` (the same song may also sit in the queue, with other actions).
  const lib = sel.startsWith('lib:');
  const rows = loadedRun(r.cache);
  const i = lib ? -1 : rows.findIndex((x) => x.key === sel);
  const row = i >= 0 ? rows[i] : lib ? r.find?.songs.find((x) => x.key === sel.slice(4)) : undefined;
  if (!row) return null;
  const acts = i >= 0 ? actsFor(row, rows[i - 1]?.part !== row.part, rows[i + 1]?.part !== row.part) : actsFor(row, false, false);
  return (
    <div className="rq-selbar" role="toolbar" aria-label={`Actions for ${row.title}`}>
      <span className="rq-selbar-t">{row.title}</span>
      <span className="rq-selbar-k">
        {acts.map((a) => (
          <ActKey key={a.label} a={a} has={g.has(a.action)} host={r.host} onDo={(x) => (onClear(), onDo(x))} onAsk={(x) => (onClear(), onAsk(x))} />
        ))}
      </span>
      <button type="button" className="rq-clear" aria-label="Clear the selection" onClick={onClear}>
        <I.close size={16} />
      </button>
    </div>
  );
}

export default function RemotePage({ onClose }: { onClose: () => void }) {
  const r = useRemote();
  const look = useM12Look().remote;
  const pageRef = useBarGap(true);
  const [ask, setAsk] = useState<Asking | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const back = useRef<HTMLElement | null>(null);
  useEffect(() => {
    back.current = document.activeElement as HTMLElement | null;
    pageRef.current?.focus({ preventScroll: true });
    return () => back.current?.focus?.({ preventScroll: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && !ask && (e.preventDefault(), sel ? setSel(null) : onClose());
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [ask, sel, onClose]);
  const send = (a: Act) => remoteApi().edit(a.op, a.keys, { by: a.by, words: a.song ?? '' });
  const waiting = Math.max(0, r.cache.total - 1);
  const doIt = (a: Act) => {
    if (a.op !== 'replace' || !waiting) return send(a);
    askFirst({
      title: 'Replace the playlist?',
      text: <p>{waiting === 1 ? 'The song' : `The ${waiting} songs`} that would play next on {r.host || 'the host'}’s device will go. Add these to the end to keep them.</p>,
      actions: [
        { label: 'Add to end', main: true, run: () => (g.has('many') ? send : askFor)({ ...a, action: 'many', op: 'many', words: `add ${a.keys.length} songs` }) },
        { label: 'Replace the playlist', run: () => send(a) },
      ],
    });
  };
  const askFor = (a: Act) => setAsk({ power: leastPower(a.action), what: a.words, edit: { op: a.op, keys: a.keys, by: a.by } });
  const total = r.cache.total;
  const search = <Search r={r} look={look} onAsk={setAsk} onDo={doIt} sel={sel} setSel={setSel} />;
  const g = useGuestPowers(r);
  const clear: Act = { action: 'clear', op: 'clear', label: 'Clear what comes next', keys: [], words: 'clear what comes next', icon: 'close' };
  return (
    <section ref={pageRef} tabIndex={-1} className={`snd-page snd-deck pl-page rq-page is-${look}`} role="dialog" aria-label={remoteName(r.host)}>
      <header className="va-titlecard snd-deck-card">
        <button type="button" aria-label={sessionLib.get() ? 'Back to the remote mix' : 'Back to playlists'} onClick={onClose} className="px-ibtn snd-deck-back">
          <I.back size={20} />
        </button>
        <div className="snd-page-head">
          <span className="snd-page-cover rq-cover" aria-hidden>
            <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
              <circle cx="9" cy="12" r="5.5" />
              <circle cx="15" cy="12" r="5.5" />
              <path d="M12 9.6v4.8" />
            </svg>
          </span>
          <div className="min-w-0 flex-1">
            <p className="snd-kicker">Remote playlist · live · can’t be saved yet</p>
            <h2 className="snd-title rq-title">{remoteName(r.host)}</h2>
            <p className="snd-basis">
              {total === 1 ? '1 song' : `${total} songs`} · {r.host || 'the host'}’s queue{r.label ? ` · playing from ${r.label}` : ''}
              {r.demo ? ' · sample (no session)' : ''}
            </p>
            {sessionLib.get()?.comesBack() && <p className="snd-basis">A session song plays now. {r.host || 'The host'}’s playlist goes on after it.</p>}
            <PowersLine r={r} />
            <LibraryStrip />
            {g.has('clear') && total > 1 && (
              <div className="snd-actions">
                <ActKey a={clear} has host={r.host} onDo={doIt} onAsk={askFor} />
              </div>
            )}
          </div>
        </div>
        {total > 0 && (
          <span className="va-rank snd-deck-rank" aria-hidden>
            {total}
          </span>
        )}
      </header>
      <div className="snd-page-body snd-deck-body rq-body">
        {look !== 'b' && search}
        <Rows r={r} look={look} onDo={doIt} onAsk={askFor} sel={sel} setSel={setSel} />
        {look === 'b' && <div className="rq-foot">{search}</div>}
      </div>
      {look === 'c' && sel && <SelBar r={r} sel={sel} onDo={doIt} onAsk={askFor} onClear={() => setSel(null)} />}
      {ask && <AskSlip ask={ask} r={r} onClose={() => setAsk(null)} />}
    </section>
  );
}
