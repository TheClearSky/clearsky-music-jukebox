import { localKey } from '@/library/localKey';
import { FLAT, SoundSchema, type Sound } from '@/player/sound';
import { getSessionPlayer, SessionUnplayable, setSessionProvider, type OwnerSound, type SessionProvider, type SessionTrack, type UnplayableWhy } from '@/player/sessionTrack';
import type { SessionBytes } from '../bytes/attach';
import { SND_NOW, type LibRow, type LibSource } from './protocol';
import { canPlayHere, checkManifest, wholeHashOf } from './verify';
import type { SessionLibrary } from './attach';

/**
 * M13 WP-D wired: this device plays songs it does not own (session-library flag only; loaded with the library).
 *
 *   play(sids) ─> SessionTrack[] (from the session library rows) ─> player.playSession (the own queue is set aside, T6)
 *   player.load(session id) ─> provider.source(t):
 *        owner = this device  -> its own shared file (Blob URL)
 *        else  -> F2 canPlayType ─> the byte manifest from the owner ─> checked against the row (size, type, mh) ─>
 *                 the service-worker URL of the session cache (WP-B; whole-file Blob URL without a worker)
 *                 + after the whole song is here: its SHA-256 against the row's hash
 *        any failure -> unplayable on THIS device (skipped there), reported to the host (`unp`)
 *   player.load ─> provider.sound(t): the OWNER's sound snapshot (Q1/Q3), applied before the first sample; a newer
 *        version on the row (the owner changed it, or an allowed P11 edit) is fetched and applied while it plays.
 *
 * Volume stays this device's. Debug / e2e API (flag only): `window.__jukeboxSessionPlay`.
 */
type Log = (event: string, data?: Record<string, unknown>) => void;
export type RemotePlay = {
  /** Play these session songs (by sid, from the session library) from `index`. */
  play(sids: readonly string[], index?: number, /** They come already shuffled / in order; absent: shuffle stays as it is. */ shuffled?: boolean, how?: { keep?: boolean; fresh?: boolean }): Promise<boolean>;
  /** Give this device its own queue and sound back (the session continues). */
  leave(): Promise<void>;
  /** P11: change the playing session song's sound on its owner's device (the host decides). */
  editSound(patch: Partial<Sound>): Promise<{ ok: boolean; need?: 'P11'; reason?: string }>;
  state(): Record<string, unknown>;
  /** WP-H: the session song this device plays (its sid), and why a song cannot play here. */
  current(): string | null;
  blocked(src: LibSource): UnplayableWhy | null;
  /** WP-G: forget that this song could not be fetched (its owner was away). False = it failed for good (format, hash). */
  retry(sid: string): boolean;
  end(): void;
};

export const WHOLE_CHECK_EVERY_MS = 1000;
const MANIFEST_TIMEOUT_MS = 20_000;

/** Who decides the sound of a song: whoever added it. */
export const adderOf = (t: { owner: string; by?: string }) => t.by ?? t.owner;

/** A row's source as the player's SessionTrack. */
export function sessionTrackOf(row: LibRow, src: LibSource, ownerName: string): SessionTrack {
  return {
    sid: src.sid,
    trackKey: localKey(row.key), // (likes, plays and measurements hang on this library's own key)
    title: row.title,
    artist: row.artist,
    featuring: row.ft ?? [],
    album: row.album ?? null,
    durationMs: row.ms,
    owner: src.owner,
    ownerName,
    size: src.size,
    mime: src.mime,
    codec: src.codec ?? null,
    hash: src.hash,
    ...(src.mh ? { mh: src.mh } : {}),
    snd: { ref: src.snd.ref, ver: src.snd.ver },
    ...(src.by ? { by: src.by } : {}),
  };
}

const elementProbe = (): ((t: string) => string) | null => {
  try {
    const a = typeof document !== 'undefined' ? document.createElement('audio') : null;
    return a ? (t: string) => a.canPlayType(t) : null;
  } catch {
    return null;
  }
};

export function attachRemotePlay(o: {
  lib: SessionLibrary;
  bytes: SessionBytes | null;
  me: () => string;
  nameOf: (id: string) => string;
  log: Log;
  /** WP-E: the synced session (play = the host's queue for everyone; a guest asks the host). Null = WP-D thin mode. */
  sync?: { play(sids: readonly string[], index?: number, shuffled?: boolean, how?: { keep?: boolean; fresh?: boolean }): Promise<boolean>; leave(): Promise<void> } | null;
}): RemotePlay {
  const { lib, bytes, log } = o;
  let ended = false;
  const kinds = new Map<string, string>();
  /** sid -> 'manifest' (checked before play) / 'whole' (the whole file's hash matched) / 'mismatch' / 'partial'. */
  const verified = new Map<string, string>();
  const unplayableHere = new Map<string, UnplayableWhy>();
  const checking = new Set<string>();
  const canPlay = elementProbe();

  const findRow = (sid: string): { row: LibRow; src: LibSource } | null => {
    for (const row of lib.list().rows) {
      const src = row.src.find((s) => s.sid === sid);
      if (src) return { row, src };
    }
    return null;
  };
  const refuse = (t: SessionTrack, why: UnplayableWhy): never => {
    unplayableHere.set(t.sid, why);
    lib.reportUnplayable(t.sid, why);
    log('play: unplayable here', { why });
    throw new SessionUnplayable(why);
  };

  /** After the whole song arrived (the fill fetches it), its SHA-256 must be the row's. */
  async function checkWhole(t: SessionTrack) {
    if (!bytes || checking.has(t.sid)) return;
    checking.add(t.sid);
    try {
      for (let i = 0; !ended; i++) {
        const st = bytes.hub.fetcher.stats(t.sid);
        if (st && st.failed && st.badBlocks >= 3) lib.reportUnplayable(t.sid, 'hash'); // WP-G (F7): the source sends other bytes
        if (!st || st.failed) return;
        if (st.complete) break;
        if (i > 1800) return void verified.set(t.sid, 'partial'); // 30 min: the cache never held the whole song
        await new Promise((r) => setTimeout(r, WHOLE_CHECK_EVERY_MS));
      }
      if (ended) return;
      const t0 = performance.now();
      const h = await wholeHashOf(await bytes.whole(t.sid));
      const ok = h === t.hash;
      verified.set(t.sid, ok ? 'whole' : 'mismatch');
      log('play: whole-file hash', { ok, ms: Math.round(performance.now() - t0) });
      if (!ok) {
        unplayableHere.set(t.sid, 'hash');
        lib.reportUnplayable(t.sid, 'hash');
        getSessionPlayer()?.markUnplayable(t.sid, 'hash');
      }
    } catch (e) {
      log('play: whole-file check failed', { error: e instanceof Error ? e.message.slice(0, 80) : String(e) });
    } finally {
      checking.delete(t.sid);
    }
  }

  async function ownerSoundOf(t: SessionTrack): Promise<OwnerSound | null> {
    // The sound of whoever ADDED it (the owner's, when it added its own); that member plays it with its own, live.
    const by = adderOf(t);
    if (by === o.me()) return null;
    const name = by === t.owner ? t.ownerName : lib.nameOf(by) || t.byName || 'Someone';
    let got = await lib.soundOf(by, SND_NOW).catch(() => null);
    // The adder left: the owner's sound from then on.
    if (!got && by !== t.owner) {
      if (t.owner === o.me()) return null;
      got = await lib.soundOf(t.owner, SND_NOW).catch(() => null);
    }
    const p = got ? SoundSchema.safeParse(got.sound) : null;
    // No snapshot (yet): play it plain, never with this device's own sound; it is fetched again while it plays.
    if (!got || !p?.success) return { sid: t.sid, owner: t.owner, by, name, ver: -1, sound: FLAT };
    return { sid: t.sid, owner: t.owner, by, name, ver: got.ver, sound: p.data };
  }

  const provider: SessionProvider = {
    async source(t) {
      if (unplayableHere.has(t.sid)) throw new SessionUnplayable(unplayableHere.get(t.sid)!);
      const b = lib.ownBlob(t.sid, t.hash); // (WP-G: also another owner's song whose same bytes this device shared itself)
      // (this device shared it and lost its file, a phone that closed the page: another device may serve it by now)
      if (b || (t.owner === o.me() && !bytes?.hub.fetcher.routed(t.sid))) {
        if (!b) return refuse(t, 'gone');
        const url = URL.createObjectURL(b);
        kinds.set(t.sid, 'local');
        return { url, kind: 'local', revoke: () => URL.revokeObjectURL(url) };
      }
      if (!bytes) return refuse(t, 'fetch');
      if (!canPlayHere(canPlay, t.mime, t.codec)) return refuse(t, 'format');
      // (a slow line: the owner's lighter copy, when it is ready; its own hashes vouch for each block of it)
      const copy = () => bytes!.lightFor?.({ sid: t.sid, owner: t.owner, size: t.size, ms: t.durationMs });
      const play = async (id: string) => {
        bytes!.light?.lock(t.sid);
        const src = await bytes!.mediaUrl(id);
        kinds.set(t.sid, src.kind);
        return src;
      };
      const ready = await copy();
      if (ready) return (verified.set(t.sid, 'light'), play(ready));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const m = await Promise.race([
        bytes.open(t.sid, t.owner),
        new Promise<null>((r) => (timer = setTimeout(() => r(null), MANIFEST_TIMEOUT_MS))),
      ]).catch(() => null);
      clearTimeout(timer);
      if (!m) return refuse(t, 'fetch');
      const c = await checkManifest(m, t);
      if (!c.ok) {
        bytes.hub.fetcher.drop(t.sid);
        return refuse(t, c.why);
      }
      verified.set(t.sid, 'manifest');
      // (asked for just now, and the owner has one already, after a reload for example: its answer came before the manifest)
      const late = await copy();
      if (late) return (verified.set(t.sid, 'light'), play(late));
      const src = await play(t.sid);
      void checkWhole(t);
      return src;
    },
    plain: (sid) => !!bytes?.plain(sid),
    sound: (t) => ownerSoundOf(t),
    started(t) {
      log('play: session song', { own: t.owner === o.me(), kind: kinds.get(t.sid) ?? null });
      lib.markPlayed(t.sid); // the host's "waiting" count (a no-op on a member)
    },
  };
  setSessionProvider(provider);

  // ── the owner's sound, live: a newer version on the row (the owner changed it, or an allowed P11 edit) ──
  let fetching = false;
  async function syncSound() {
    const p = getSessionPlayer();
    const cur = p?.current();
    const os = p?.ownerSound();
    if (ended || fetching || !p || !cur || !os || adderOf(cur) === o.me()) return;
    const want = lib.soundVer(os.by ?? os.owner);
    if (os.ver >= 0 && (want === undefined || os.ver === want)) return; // (a reloaded member may count from 1 again)
    fetching = true;
    try {
      const next = await ownerSoundOf(cur);
      if (next && next.ver >= 0 && !ended) {
        p.setOwnerSound(next);
        log('play: owner sound updated', { ver: next.ver });
      }
    } finally {
      fetching = false;
    }
  }
  const offList = lib.subscribe(() => void syncSound());
  const timer = setInterval(() => void syncSound(), 2000);

  const api: RemotePlay = {
    async play(sids, index = 0, shuffled, how) {
      if (o.sync && !ended) return o.sync.play(sids, index, shuffled, how);
      const p = getSessionPlayer();
      if (!p || ended) return false;
      const tracks: SessionTrack[] = [];
      for (const sid of sids) {
        const f = findRow(sid);
        if (f) tracks.push(sessionTrackOf(f.row, f.src, f.src.owner === o.me() ? o.nameOf(o.me()) : o.nameOf(f.src.owner) || 'Someone'));
      }
      if (!tracks.length) return false;
      await p.playSession(tracks, Math.max(0, Math.min(index, tracks.length - 1)));
      return true;
    },
    leave: async () => void (o.sync ? await o.sync.leave() : await getSessionPlayer()?.leaveSession()),
    async editSound(patch) {
      const p = getSessionPlayer();
      const cur = p?.current();
      if (!cur) return { ok: false, reason: 'nothing-playing' };
      const by = adderOf(cur); // (the sound it plays with)
      const base = by === o.me() ? null : p?.ownerSound();
      const parsed = SoundSchema.safeParse({ ...(base?.sound ?? FLAT), preset: 'custom', ...patch });
      if (!parsed.success) return { ok: false, reason: 'bad-request' };
      return lib.editSound(by, SND_NOW, parsed.data);
    },
    state() {
      const p = getSessionPlayer();
      const cur = p?.current();
      const os = p?.ownerSound();
      return {
        inSession: p?.inSession() ?? false,
        current: cur ? { sid: cur.sid, owner: cur.owner, kind: kinds.get(cur.sid) ?? null } : null,
        ownerSound: os ? { name: os.name, ver: os.ver, speed: os.sound.speed, on: os.sound.on, preset: os.sound.preset, reverb: os.sound.reverb } : null,
        verified: Object.fromEntries(verified),
        unplayable: Object.fromEntries(unplayableHere),
      };
    },
    current: () => getSessionPlayer()?.current()?.sid ?? null,
    blocked: (src) => unplayableHere.get(src.sid) ?? (src.owner !== o.me() && !canPlayHere(canPlay, src.mime, src.codec) ? 'format' : null),
    retry(sid) {
      const why = unplayableHere.get(sid);
      if (why && why !== 'fetch' && why !== 'gone') return false;
      unplayableHere.delete(sid);
      getSessionPlayer()?.retryUnplayable(sid);
      return true;
    },
    end() {
      if (ended) return;
      ended = true;
      offList();
      clearInterval(timer);
      setSessionProvider(null);
      if (w.__jukeboxSessionPlay === api) delete w.__jukeboxSessionPlay;
      void getSessionPlayer()?.leaveSession();
    },
  };
  const w = (typeof window !== 'undefined' ? window : globalThis) as unknown as Record<string, unknown>;
  w.__jukeboxSessionPlay = api;
  return api;
}
