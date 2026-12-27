import { normKey, trackKeyOf } from '@/library/identity';
import { KEY_MAX, LIB_FIND_MAX, LIB_MAX_CHARS, LIB_PAGE, LibRowSchema, MAX_SOURCES, type DeltaMsg, type LibRow, type LibSource, type Refusal, type ShareRow } from './protocol';

/**
 * M13 WP-C, the HOST's session library index (pure: no DOM, no network, no clock). Host-authoritative: members send
 * share / unshare, the host decides (P10 and caps are decided before `share` is called, see powers.ts), keeps the
 * index and broadcasts deltas.
 *
 *   entry  = one song (trackKey, M11 WP5), one row in every list, in the order songs were first shared
 *   source = one shared copy: sid (random) on one owner, whole-file SHA-256, size, format, the owner's sound ref
 *
 * Dedupe (EDGE-CASES F1 / F9): the same song by trackKey for display (one row, several owners); the same bytes by hash
 * for sources (`sourcesFor`); one owner sharing the same bytes twice (two folders) keeps ONE source (`dup`, with the
 * sid already there). A sid is unique in the session: another owner reusing it is refused `bad` (C4).
 *
 * Deltas: changes since the last `takeDelta` are kept as three sets (added / changed / removed keys); `takeDelta`
 * turns them into messages, each a step `from -> rev` under the size budget, so a member applying them in order holds
 * the same list as the host. Entries only ever APPEND (a new song goes to the end), so a member that loaded a prefix of
 * the list stays correct: gone keys leave it, changed rows are replaced in place, added rows extend a fully loaded list.
 */

export type Source = LibSource & {
  title: string;
  artist: string;
  ft?: string[];
  album?: string;
  ms: number;
  /** WP-D marks a source played (the "3 waiting per guest" cap counts the ones not played yet). */
  played: boolean;
  /** WP-G: its owner is not reachable / waits for a tap to read its files (both can be true; `away` on the wire). */
  drop?: boolean;
  tap?: boolean;
  /** Its owner left the session, or came back without its files. */
  lost?: boolean;
  /** The revision that brought it into the list (a member that saw an older list has not seen it). */
  since?: number;
};
/** WP-G: the index as plain data (what a host reload brings back). */
export type IndexDump = { rev: number; entries: Entry[] };
export type Entry = { key: string; src: Source[] };
export type ShareResult = { took: string[]; refused: { sid: string; why: Refusal; as?: string }[] };

export const keyOfRow = (r: Pick<ShareRow, 'artist' | 'title' | 'ms'>) => trackKeyOf(r.artist, r.title, r.ms);

const wire = (s: Source): LibSource => ({
  sid: s.sid,
  owner: s.owner,
  hash: s.hash,
  size: s.size,
  mime: s.mime,
  ...(s.codec ? { codec: s.codec } : {}),
  ...(s.container ? { container: s.container } : {}),
  ...(s.mh ? { mh: s.mh } : {}),
  snd: { ref: s.snd.ref, ver: s.snd.ver },
  ...(s.by ? { by: s.by } : {}),
  ...(s.lost ? { away: 'left' as const, ...(s.was ? { was: s.was } : {}) } : s.drop ? { away: 'drop' as const } : s.tap ? { away: 'tap' as const } : {}),
  ...(s.held && (s.lost || s.drop || s.tap) ? { held: s.held } : {}),
});

/** The row members see: the entry's words come from its FIRST remaining source. */
export function rowOf(e: Entry): LibRow {
  const f = e.src[0];
  return { key: e.key, title: f.title, artist: f.artist, ...(f.ft ? { ft: f.ft } : {}), ...(f.album ? { album: f.album } : {}), ms: f.ms, src: e.src.map(wire) };
}
/** The distinct owners of a row, in share order. */
export const ownersOf = (r: Pick<LibRow, 'src'>) => [...new Set(r.src.map((s) => s.owner))];
const cost = (x: unknown) => JSON.stringify(x).length + 1;

export class SessionIndex {
  /** Changes with every delta step (a member's list is valid for one revision). */
  rev = 0;
  private readonly entries = new Map<string, Entry>();
  private readonly bySid = new Map<string, string>();
  private rowsCache: LibRow[] | null = null;
  private added = new Set<string>();
  private changed = new Set<string>();
  private removed = new Set<string>();

  constructor(private readonly opts: { maxSources?: number } = {}) {}

  get total() {
    return this.entries.size;
  }
  get sources() {
    return this.bySid.size;
  }
  entry(key: string): Entry | undefined {
    return this.entries.get(key);
  }
  source(sid: string): Source | undefined {
    const key = this.bySid.get(sid);
    return key ? this.entries.get(key)?.src.find((s) => s.sid === sid) : undefined;
  }
  /** Sources with exactly these bytes (a byte request may go to any of them). */
  sourcesFor(hash: string): Source[] {
    const out: Source[] = [];
    for (const e of this.entries.values()) for (const s of e.src) if (s.hash === hash) out.push(s);
    return out;
  }
  /** How many sources `owner` has in the index, and how many of them have not played yet. */
  sharedBy(owner: string): number {
    let n = 0;
    for (const e of this.entries.values()) for (const s of e.src) if (s.owner === owner && !s.lost) n++; // (a lost one is not on its device any more)
    return n;
  }
  waiting(owner: string): number {
    let n = 0;
    for (const e of this.entries.values()) for (const s of e.src) if (s.owner === owner && !s.played) n++;
    return n;
  }

  private touch(key: string) {
    this.rowsCache = null;
    if (!this.added.has(key)) this.changed.add(key);
  }

  /** Rows from `owner` (already allowed by the host). Each row: taken, or refused with why. */
  share(owner: string, rows: readonly ShareRow[]): ShareResult {
    const out: ShareResult = { took: [], refused: [] };
    const max = this.opts.maxSources ?? MAX_SOURCES;
    for (const r of rows) {
      const known = this.source(r.sid);
      if (known) {
        out.refused.push(known.owner === owner ? { sid: r.sid, why: 'dup', as: r.sid } : { sid: r.sid, why: 'bad' });
        continue;
      }
      const key = keyOfRow(r);
      if (!key.split('|')[1] || key.length > KEY_MAX) {
        out.refused.push({ sid: r.sid, why: 'bad' }); // no title: not a song we can show
        continue;
      }
      const e = this.entries.get(key);
      // The same file is back from somebody: the copy its owner left behind is not needed any more.
      if (e) for (const s of e.src.filter((x) => x.lost && x.hash === r.hash)) (this.bySid.delete(s.sid), (e.src = e.src.filter((x) => x !== s)));
      const same = e?.src.find((s) => s.owner === owner && s.hash === r.hash);
      if (same) {
        out.refused.push({ sid: r.sid, why: 'dup', as: same.sid }); // F9: the same file from two folders
        continue;
      }
      if (e && e.src.length >= max) {
        out.refused.push({ sid: r.sid, why: 'full' });
        continue;
      }
      const s: Source = {
        sid: r.sid,
        owner,
        hash: r.hash,
        size: r.size,
        mime: r.mime,
        ...(r.codec ? { codec: r.codec } : {}),
        ...(r.container ? { container: r.container } : {}),
        ...(r.mh ? { mh: r.mh } : {}),
        snd: { ref: r.snd.ref, ver: r.snd.ver },
        ...(r.by && r.by !== owner ? { by: r.by } : {}),
        title: r.title,
        artist: r.artist,
        ...(r.ft ? { ft: r.ft } : {}),
        ...(r.album ? { album: r.album } : {}),
        ms: r.ms,
        played: false,
        since: this.rev + 1,
      };
      if (e) {
        e.src.push(s);
        this.touch(key);
      } else {
        this.entries.set(key, { key, src: [s] });
        this.rowsCache = null;
        this.added.add(key);
        this.changed.delete(key);
      }
      this.bySid.set(r.sid, key);
      out.took.push(r.sid);
    }
    return out;
  }

  /** `owner` takes songs back (only its own sids; 'all' = every one). Returns the sids that went. */
  unshare(owner: string, sids: readonly string[] | 'all'): string[] {
    const want = sids === 'all' ? null : new Set(sids);
    const gone: string[] = [];
    for (const [key, e] of [...this.entries]) {
      const keep = e.src.filter((s) => !(s.owner === owner && (!want || want.has(s.sid))));
      if (keep.length === e.src.length) continue;
      for (const s of e.src) if (!keep.includes(s)) (gone.push(s.sid), this.bySid.delete(s.sid));
      if (keep.length) {
        e.src = keep;
        this.touch(key);
      } else this.removeEntry(key);
    }
    return gone;
  }

  private removeEntry(key: string) {
    this.entries.delete(key);
    this.rowsCache = null;
    this.changed.delete(key);
    if (this.added.has(key)) this.added.delete(key);
    else this.removed.add(key);
  }

  /** A member left or was removed: every source it shared goes. */
  dropOwner(owner: string): string[] {
    return this.unshare(owner, 'all');
  }

  /** The owner's sound settings changed: every source with that ref gets the new version (an older one changes nothing). */
  setSound(owner: string, ref: string, ver: number): number {
    let n = 0;
    for (const e of this.entries.values()) {
      let hit = false;
      for (const s of e.src) if (s.owner === owner && s.snd.ref === ref && s.snd.ver < ver) (s.snd = { ref, ver }), (hit = true), n++;
      if (hit) this.touch(e.key);
    }
    return n;
  }

  /** WP-G: mark sources (all of an owner's, or these of its sids) as away or back. Returns how many changed. */
  setAway(owner: string, what: 'drop' | 'tap', on: boolean, sids?: readonly string[]): number {
    const want = sids ? new Set(sids) : null;
    let n = 0;
    for (const e of this.entries.values()) {
      let hit = false;
      for (const s of e.src) {
        if (s.owner !== owner || (want && !want.has(s.sid)) || !!s[what] === on) continue;
        s[what] = on;
        hit = true;
        n++;
      }
      if (hit) this.touch(e.key);
    }
    return n;
  }
  /** An owner left (or knows its songs no more): its songs stay in the list. Returns how many changed. */
  setLost(owner: string, was: string, sids?: readonly string[]): number {
    let n = 0;
    for (const e of this.entries.values()) {
      let hit = false;
      for (const s of e.src) if (s.owner === owner && !s.lost && (!sids || sids.includes(s.sid))) ((s.lost = hit = true), n++, was && (s.was = was.slice(0, 40)));
      if (hit) this.touch(e.key);
    }
    return n;
  }
  /** These songs are there again. */
  found(owner: string, sids: readonly string[]) {
    for (const sid of sids) {
      const s = this.source(sid);
      if (s?.lost && s.owner === owner) ((s.lost = false), this.touch(this.bySid.get(sid)!));
    }
  }
  /** What the host holds of the songs whose owner is away (`null`: nothing of use). True when something changed. */
  setHeld(of: (s: Source) => LibSource['held'] | null): boolean {
    let any = false;
    for (const e of this.entries.values())
      for (const s of e.src) {
        const h = s.lost || s.drop || s.tap ? (of(s) ?? undefined) : undefined;
        if (h?.sid === s.held?.sid && h?.share === s.held?.share) continue;
        s.held = h;
        any = true;
        this.touch(e.key);
      }
    return any;
  }
  /** Take out every copy `gone` says yes to; the sids that went, by owner. */
  sweep(gone: (s: Source) => boolean): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const e of this.entries.values()) for (const s of e.src) if (gone(s)) out.set(s.owner, [...(out.get(s.owner) ?? []), s.sid]);
    for (const [owner, sids] of out) this.unshare(owner, sids);
    return out;
  }
  /** WP-G: every owner in the index. */
  owners(): Set<string> {
    const out = new Set<string>();
    for (const e of this.entries.values()) for (const s of e.src) out.add(s.owner);
    return out;
  }
  dump(): IndexDump {
    return { rev: this.rev, entries: [...this.entries.values()] };
  }
  /** The first revision (the clock: a host page never uses a number an earlier page of it used, also after a crash that
   *  lost its last changes, ANALYSIS.md X15). */
  startAt(rev: number) {
    this.rev = Math.max(this.rev, Math.floor(rev));
  }
  /** Bring a dump back (a host reload). The revision moves on, so a member's old copy can never look current. False =
   *  it does not read like an index: nothing is taken. */
  restore(d: IndexDump): boolean {
    if (!Array.isArray(d?.entries) || !Number.isSafeInteger(d.rev)) return false;
    const ok = d.entries.filter((e) => e && typeof e.key === 'string' && Array.isArray(e.src) && e.src.length > 0 && LibRowSchema.safeParse(rowOf(e)).success);
    this.entries.clear();
    this.bySid.clear();
    for (const e of ok) {
      this.entries.set(e.key, { key: e.key, src: e.src.map((s) => ({ ...s, drop: false, held: undefined })) });
      for (const s of e.src) this.bySid.set(s.sid, e.key);
    }
    this.rowsCache = null;
    this.added = new Set();
    this.changed = new Set();
    this.removed = new Set();
    this.rev = d.rev + 1;
    return true;
  }

  /** WP-D: a source started playing (it no longer counts as waiting). */
  markPlayed(sid: string): boolean {
    const s = this.source(sid);
    if (!s || s.played) return false;
    s.played = true;
    return true;
  }

  /** Every row, in list order (cached until the next change). */
  rows(): LibRow[] {
    if (!this.rowsCache) this.rowsCache = [...this.entries.values()].map(rowOf);
    return this.rowsCache;
  }

  /** Rows from `from`, at most `count`, fewer when the JSON budget is reached (always at least one). */
  page(from: number, count = LIB_PAGE, budget = LIB_MAX_CHARS - 300): LibRow[] {
    const out: LibRow[] = [];
    let used = 0;
    for (const r of this.rows().slice(from, from + Math.min(count, LIB_PAGE))) {
      const c = cost(r);
      if (out.length && used + c > budget) break;
      used += c;
      out.push(r);
    }
    return out;
  }

  /** "Added" search: every word of the query in the song's title / artist / album (normalised like trackKeys);
   *  title hits first, then list order. At most `max`, `more` when there were more (or the budget cut it). */
  find(q: string, max = LIB_FIND_MAX, budget = LIB_MAX_CHARS - 500): { rows: LibRow[]; more: boolean } {
    const words = normKey(q).split(' ').filter(Boolean);
    if (!words.length) return { rows: [], more: false };
    const title: LibRow[] = [];
    const other: LibRow[] = [];
    for (const r of this.rows()) {
      const t = normKey(r.title);
      const all = `${t} ${normKey(r.artist)} ${normKey(r.album ?? '')}`;
      if (!words.every((w) => all.includes(w))) continue;
      (words.every((w) => t.includes(w)) ? title : other).push(r);
    }
    const hits = [...title, ...other];
    const rows: LibRow[] = [];
    let used = 0;
    for (const r of hits.slice(0, max)) {
      const c = cost(r);
      if (rows.length && used + c > budget) break;
      used += c;
      rows.push(r);
    }
    return { rows, more: hits.length > rows.length };
  }

  get dirty() {
    return this.added.size + this.changed.size + this.removed.size > 0;
  }

  /** The changes since the last call as delta messages (each one revision step), or [] when nothing changed. */
  takeDelta(budget = LIB_MAX_CHARS - 400): DeltaMsg[] {
    if (!this.dirty) return [];
    const order = [...this.entries.keys()];
    const add = order.filter((k) => this.added.has(k)).map((k) => rowOf(this.entries.get(k)!));
    const upd = [...this.changed].filter((k) => this.entries.has(k)).map((k) => rowOf(this.entries.get(k)!));
    const gone = [...this.removed];
    this.added = new Set();
    this.changed = new Set();
    this.removed = new Set();
    const finalTotal = this.entries.size;
    const out: DeltaMsg[] = [];
    let gi = 0;
    let ui = 0;
    let ai = 0;
    // Every message: gone keys first, then changed rows, then new rows, while they fit.
    while (gi < gone.length || ui < upd.length || ai < add.length || !out.length) {
      const m: DeltaMsg = { t: 'delta', v: 1, from: this.rev, rev: this.rev + 1, total: 0, gone: [], upd: [], add: [] };
      let used = 200;
      while (gi < gone.length && m.gone.length < 2000 && used + cost(gone[gi]) <= budget) used += cost(gone[gi]), m.gone.push(gone[gi++]);
      // A row always fits into an empty message (one row is far below the budget); else only while under it.
      const room = (c: number) => used + c <= budget || m.gone.length + m.upd.length + m.add.length === 0;
      while (ui < upd.length && m.upd.length < LIB_PAGE && room(cost(upd[ui]))) used += cost(upd[ui]), m.upd.push(upd[ui++]);
      while (ai < add.length && m.add.length < LIB_PAGE && room(cost(add[ai]))) used += cost(add[ai]), m.add.push(add[ai++]);
      // The list size after this step: the final size minus the new rows still to come.
      m.total = finalTotal - (add.length - ai);
      this.rev++;
      out.push(m);
      if (gi >= gone.length && ui >= upd.length && ai >= add.length) break;
    }
    return out;
  }

  /** Session over: everything goes (the revision keeps counting, so an old page can never look current). */
  wipe() {
    this.entries.clear();
    this.bySid.clear();
    this.rowsCache = null;
    this.added = new Set();
    this.changed = new Set();
    this.removed = new Set();
    this.rev++;
  }
}

/* ---------------- a member's copy of the list (a loaded prefix, kept current by deltas) ---------------- */

export type LibCache = { rev: number; total: number; rows: LibRow[] };
export const emptyLibCache = (): LibCache => ({ rev: -1, total: 0, rows: [] });

/** Apply one delta. null = it does not follow this copy's revision (the member pages again from 0). */
export function applyDelta(c: LibCache, d: DeltaMsg): LibCache | null {
  if (d.from !== c.rev) return null;
  const full = c.rows.length >= c.total;
  const gone = new Set(d.gone);
  const upd = new Map(d.upd.map((r) => [r.key, r]));
  let rows = c.rows.filter((r) => !gone.has(r.key)).map((r) => upd.get(r.key) ?? r);
  if (full) rows = [...rows, ...d.add];
  return { rev: d.rev, total: d.total, rows: rows.slice(0, d.total) };
}

/** Apply a page answer: it extends the loaded prefix when it starts at its end and has the same revision; a newer
 *  revision from 0 replaces it; an older one (a late answer, X16) and anything else is ignored (null: ask again from 0). */
export function applyRows(c: LibCache, m: { rev: number; from: number; total: number; rows: readonly LibRow[] }): LibCache | null {
  if (m.from === 0 && m.rev > c.rev) return { rev: m.rev, total: m.total, rows: [...m.rows] };
  if (m.rev !== c.rev) return null;
  if (m.from !== c.rows.length) return m.from < c.rows.length ? c : null;
  return { rev: m.rev, total: m.total, rows: [...c.rows, ...m.rows] };
}
