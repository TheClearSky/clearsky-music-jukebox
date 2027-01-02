import type { LightAsk, LightReply } from '../bytes/protocol';
import { levelFor, LEVELS, needOf, newLine, stepLevel, type Kbps, type Level, type LineEvent, type LineState, type Quality } from './level';
import { Meter } from './meter';
import { lightId, SMALLER } from './shelf';

/**
 * The LISTENER's side: which copy of a song this device fetches and plays. One song = one choice, made before it starts: the song
 * as it is, or the owner's lighter copy when the line asks for one (level.ts) and the copy is ready. While it plays the
 * choice stands, whatever the line does. A copy that stops coming (its owner left or reloaded) plays on with what is here, and then the
 * song goes on as it is, from the same place (`giveUp`).
 *
 * Everything outside keeps calling a song by its own id; `idOf` says under which id its bytes lie.
 */
export type LightSong = { sid: string; owner: string; size: number; ms: number };
/** What a song's start waits for its copy, while it is not needed yet. */
export const COPY_WAIT_MS = 10_000;
/** Asked again after this long without a word, and after "later". */
const ASK_AGAIN_MS = 8000;
const LATER_MS = 30_000;
/** A song that starts waits this long for the copy's manifest (its owner may be silent), then it plays as it is. */
const OPEN_MS = 3000;
/** A copy that its owner no longer had is asked for again so often. */
const GONE_MAX = 3;
/** What the owner says about the line holds for so long. */
const PACE_MS = 9000;
/** A song dry for this long, after it has played (or tried to) for START_MS from where it is. */
const DRY_MS = 1000;
const START_MS = 8000;
const DRY_S = 0.3;
/** It has to have this much again before it can run dry another time. */
const WET_S = 3;
/** The copy's length may differ from what the list says by this much (tags round). */
const OFF_MS = 1500;

export type ListenerDeps = {
  tell(owner: string, m: LightAsk): boolean;
  /** Can this browser play such a file at all? */
  canPlay(): boolean;
  quality(): Quality;
  /** Bytes of it that are here, all of it here, it failed; `gone`: only because its owner has it no more, or is silent. */
  here(id: string): { bytes: number; complete: boolean; failed: boolean; gone?: boolean };
  /** Its bytes come from another device than its owner now. */
  routed(sid: string): boolean;
  /** Gets the copy's manifest. Rejects when it is not there. */
  open(id: string, owner: string): Promise<{ size: number; mime: string; /** From its table of places. */ ms: number | null }>;
  /** Stop fetching it; what is here still plays. */
  giveUp(id: string): void;
  /** As if it had never been fetched. */
  forget(id: string): void;
  log(event: string, data?: Record<string, unknown>): void;
  now(): number;
  /** The level of this page before a reload. */
  saved?: Level;
  save?(l: Level): void;
  told?(): void;
};
type Ask = { owner: string; is: 'asked' | 'wait' | 'ready' | 'no' | 'later'; first: number; at: number };
const asLevel = (id: string | undefined): Level => (id?.startsWith('l64-') ? 64 : id?.startsWith('l48-') ? 48 : 0);

export class LightListener {
  private line: LineState;
  private readonly using = new Map<string, string>();
  private readonly asks = new Map<string, Ask>();
  /** No copy of these any more: one did not work here. */
  private readonly bad = new Set<string>();
  /** How often its copy was gone at the owner. */
  private readonly gone = new Map<string, number>();
  /** Copies that were played: next time it is a new choice. */
  private readonly played = new Set<string>();
  private locked: string | null = null;
  private pace: { line: boolean; at: number } | null = null;
  private orig = 16_000;
  private speed = 1;
  private dry: { since: number | null; told: boolean } = { since: null, told: false };
  private go: { sid: string; at: number; pos: number } | null = null;
  readonly meter: Meter;

  constructor(private readonly d: ListenerDeps) {
    this.line = newLine(d.saved ?? 0, d.now());
    this.meter = new Meter((x) => this.event({ k: 'speed', bps: x.bps, ms: x.ms, at: x.at, orig: this.orig, speed: this.speed, line: !!this.pace?.line && x.at - this.pace.at < PACE_MS }));
  }

  private event(e: LineEvent) {
    const was = this.line, { s, why } = stepLevel(was, e);
    this.line = s;
    if (!why) return;
    this.d.save?.(s.level);
    this.d.log('light: level', { from: was.level || 'original', to: s.level || 'original', why, ...(e.k === 'speed' ? { kBps: Math.round(e.bps / 100) / 10 } : {}), needs: Math.round((was.level ? Math.min(needOf(was.level), e.orig) : e.orig) / 100) / 10 });
    this.d.told?.();
  }
  level(): Level {
    return this.d.canPlay() ? levelFor(this.d.quality(), this.line.level) : 0;
  }
  /** The id its bytes lie under. */
  idOf(sid: string): string {
    return this.using.get(sid) ?? sid;
  }
  songOf(id: string): string {
    return asLevel(id) ? id.slice(4) : id;
  }
  /** What the song that plays plays in. */
  playing(): Level {
    return this.locked ? asLevel(this.using.get(this.locked)) : 0;
  }

  /** The level that is worth asking for this song: a song that is small already has none, or only the smallest. */
  private worth(x: LightSong, level: Level): Kbps | null {
    if (!level || !(x.ms > 0)) return null;
    for (const l of LEVELS.slice(LEVELS.indexOf(level))) if (l && needOf(l) * (x.ms / 1000) <= SMALLER * x.size) return l;
    return null;
  }

  /**
   * Under which id this song is to be fetched, before its turn or (`now`) because it starts. Null: wait a moment, its copy is being
   * made (never when it starts).
   */
  choose(x: LightSong, now = false): string | null {
    const had = this.using.get(x.sid), here = had ? this.d.here(had) : null;
    if (this.locked === x.sid && !(had && here?.failed)) return had ?? x.sid;
    const plain = () => (this.using.delete(x.sid), x.sid);
    if (had && here?.failed) this.lost(x.sid, had, !!here.gone);
    if (this.bad.has(x.sid) || this.d.routed(x.sid)) return plain();
    // A copy that is here already is used, once; and so is the song itself when less than a copy is missing.
    if (had && here?.complete && !this.played.has(x.sid) && this.d.quality() !== 'original') return had;
    const kbps = this.worth(x, this.level()), whole = (l: Kbps) => needOf(l) * (x.ms / 1000), o = this.d.here(x.sid);
    if (o.complete) return plain();
    // The line changed while it came: it is finished when that is less to fetch than the smaller copy, or (a good line now) when most of it is here.
    const was = asLevel(had);
    if (had && was && was !== kbps && !here?.failed && !this.played.has(x.sid) && this.d.quality() !== 'original' && (kbps ? whole(was) - here!.bytes <= whole(kbps) : 2 * here!.bytes >= whole(was))) return had;
    if (!kbps || x.size - o.bytes <= whole(kbps)) return plain();
    const id = lightId(x.sid, kbps), t = this.d.now(), a = this.asks.get(id);
    if (!a || (a.is !== 'ready' && a.is !== 'no' && t - a.at > (a.is === 'later' ? LATER_MS : ASK_AGAIN_MS))) {
      if (this.d.tell(x.owner, { t: 'lite', v: 1, sid: x.sid, kbps })) this.asks.set(id, { owner: x.owner, is: a?.is === 'wait' ? 'wait' : 'asked', first: a && a.is !== 'later' ? a.first : t, at: t });
    }
    const b = this.asks.get(id);
    if (b?.is === 'ready') return this.using.set(x.sid, id), id;
    if (!now && b && b.is !== 'no' && b.is !== 'later' && t - b.first <= COPY_WAIT_MS) return null;
    // (not this one: another copy that is ready is still much less than the song as it is)
    for (const l of LEVELS) {
      const other = l && l !== kbps ? lightId(x.sid, l) : null;
      if (other && this.asks.get(other)?.is === 'ready' && !this.d.here(other).failed) return this.using.set(x.sid, other), other;
    }
    return plain();
  }
  /** Its copy failed. Gone at the owner (a reload, no room there): it may make it again. Else it does not work here: never again. */
  private lost(sid: string, id: string, gone: boolean) {
    const n = (this.gone.get(sid) ?? 0) + 1;
    this.using.delete(sid);
    if (!gone || n > GONE_MAX) return void this.bad.add(sid);
    this.gone.set(sid, n);
    this.asks.delete(id);
    this.d.forget(id);
  }

  /** The song starts: its copy, ready to be read, or null: the song as it is. */
  async start(x: LightSong): Promise<string | null> {
    const id = this.choose(x, true);
    this.locked = null;
    let use = id && id !== x.sid ? id : null;
    if (use) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const silent = new Promise<'silent'>((r) => (timer = setTimeout(r, OPEN_MS, 'silent')));
      const m = await Promise.race([this.d.open(use, x.owner).catch(() => null), silent]);
      clearTimeout(timer);
      if (m === 'silent') {
        this.d.log('light: no answer about the copy', { kbps: asLevel(use) });
        this.using.delete(x.sid);
        this.asks.delete(use);
        this.d.forget(use);
        return null;
      }
      const ok = !!m && m.size < x.size && m.mime.startsWith('audio/ogg') && m.ms !== null && Math.abs(m.ms - x.ms) <= OFF_MS;
      if (!ok) {
        this.d.log('light: the copy is not usable', { kbps: asLevel(use), ...(m ? { off: m.ms === null ? null : Math.round(m.ms - x.ms) } : { gone: true }) });
        this.refuse(x.sid);
        use = null;
      }
    }
    return use;
  }
  /** It is what the player reads from now on. */
  lock(sid: string) {
    this.locked = sid;
    const l = this.playing();
    if (l) this.played.add(sid);
    if (l || this.level()) this.d.log('light: song', { plays: l || 'original', level: this.level() || 'original' });
    this.d.told?.();
  }
  /** The copy does not do: this song as it is from now on. False: it was not a copy. */
  refuse(sid: string): boolean {
    const id = this.using.get(sid);
    if (!id) return false;
    const h = this.d.here(id);
    this.lost(sid, id, h.failed && !!h.gone);
    this.d.giveUp(id);
    this.d.told?.();
    return true;
  }
  /** Another device sends the song from now on: it has no such copy. */
  rerouted(sid: string) {
    const id = this.using.get(sid);
    if (id && !this.d.here(id).complete) this.d.giveUp(id);
  }

  onReply(m: LightReply, from: string) {
    const id = lightId(m.sid, m.kbps), a = this.asks.get(id);
    if (!a || a.owner !== from) return; // (never asked, or not this one)
    const is = m.is === 'no' && m.why === 'later' ? 'later' : m.is;
    if (is === 'no' && a.is !== 'no') this.d.log('light: no copy', { kbps: m.kbps, why: m.why ?? null });
    this.asks.set(id, { ...a, is, at: this.d.now() });
  }
  onPace(line: boolean) {
    this.pace = { line, at: this.d.now() };
  }
  /** This device's line is what holds its songs back, as their owner said lately. */
  held(): boolean {
    return !!this.pace?.line && this.d.now() - this.pace.at < PACE_MS;
  }
  /** Of the song that plays. About twice a second. */
  tick(x: { sid: string; playing: boolean; /** s */ pos: number; /** s of sound here from `pos` on */ ahead: number; toEnd: boolean; /** Its owner can be reached. */ reach: boolean; size: number; ms: number; speed: number } | null) {
    const t = this.d.now();
    this.meter.tick(t);
    if (!x) return void ((this.go = null), (this.dry = { since: null, told: false }));
    if (x.ms > 0) this.orig = (x.size * 1000) / x.ms;
    this.speed = x.speed;
    // (a jump, another song, a pause: waiting after those is no sign of anything)
    if (!x.playing) this.go = null;
    else if (!this.go || this.go.sid !== x.sid || Math.abs(x.pos - this.go.pos) > 3) ((this.go = { sid: x.sid, at: t, pos: x.pos }), (this.dry = { since: null, told: false }));
    else this.go.pos = x.pos;
    if (!this.go || x.toEnd || !x.reach || x.ahead > DRY_S) {
      this.dry = { since: null, told: this.dry.told && !x.toEnd && x.ahead < WET_S };
      return;
    }
    this.dry.since ??= t;
    if (this.dry.told || t - this.dry.since < DRY_MS || t - this.go.at < START_MS) return;
    this.dry.told = true;
    this.event({ k: 'dry', at: t, orig: this.orig, speed: this.speed, playing: this.playing() });
  }
  stats() {
    return { level: this.line.level, playing: this.playing(), using: Object.fromEntries(this.using), asks: Object.fromEntries([...this.asks].map(([k, a]) => [k, a.is])), line: this.line };
  }
}
