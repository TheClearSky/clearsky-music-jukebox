import type { Track } from '@/library/model';
import type { ResolvedLyrics } from '@/lyrics/sources';
import { getAnalysis } from '@/analysis/cache';
import { analysisQueue } from '@/analysis/analysisService';
import { sharedInfo } from '@/lib/sharedInfo';
import { sessionCover } from '@/library/sessionCovers';
import { libraryDb, libraryStore } from '@/library/store';
import { trackId } from '@/library/search';
import { lyricsStore } from '@/lyrics/store';
import { heardSound, playerStore, setOthersListen } from '@/player/player';
import { setSessionSince } from '@/player/sessionTrack';
import { sound } from '@/player/sound';
import { displaySections, sectionName } from '@/sections/sections';
import { stageSafe } from '@/stage/variants';
import { nowPalette } from '@/theme/nowPalette';
import { coverThumb } from './coverThumb';
import { hostRules } from './hostRules';
import { controlDecision, shareLyrics } from './model';
import { kindOf } from './once';
import { ownLyrics } from './ownLyrics';
import { effectivePowers, hasException, isLibPower, isPeoplePower, isPower, peoplePowers, POWERS, type HeldPower, type LibPower } from './powers';
import type { AckMessage, ControlMessage, NowMessage, RulesMessage } from './protocol';
import { roomNow } from './heard';
import { RULES_REPEAT_MS } from './newest';
import { answerKey } from './resend';
import { sessionLib } from './sessionLib';
import { live, safeSend, rememberNames, set, slog, state, type HostLive } from './sessionCore';

/**
 * The host's half of a session (split from session.ts 2026-12-22, bug-prevention P6): what everyone hears said in words
 * (jb.now, the cover, the lyrics), the guests' requests (jb.ctl) and powers (jb.rules / ask / answer).
 */

/* ---------------- host ---------------- */

const hex = (c: readonly number[]) => '#' + c.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('');
const rateNow = () => {
  const s = heardSound(); // M13 WP-D: a session song's speed is its owner's (= sound.get() otherwise)
  return s.on ? s.speed : 1;
};

/**
 * What everyone hears. 2026-12-21: "everything must flow through the remote mix playlist": the mix's timeline, whatever
 * this device's own player does (it may be on Local).
 */
type Heard = { key: string; title: string; artist: string; album: string | null; dur: number; playing: boolean; pos: number; rate: number; coverId: string | null; /** This library's copy. */ track: Track | null };
function heardNow(_l: HostLive): Heard | null {
  const x = sessionLib.get()?.line();
  if (!x) return null;
  const own = maps().byKey.get(x.row.key) ?? null;
  return { key: x.row.key, title: x.row.title, artist: x.row.artist, album: x.row.album ?? null, dur: x.row.ms / 1000, playing: x.playing, pos: x.position, rate: x.rate, coverId: own?.coverId ?? sessionCover(x.row.src[0].sid), track: own };
}

export function attachHost(l: HostLive) {
  setOthersListen(true);
  setSessionSince(state.resumed ? 0 : Date.now());
  // Guest requests.
  l.offs.push(
    l.ch.ctl.on((msg, from) => {
      const key = answerKey(from.memberId, msg.e, msg.id);
      if (!l.once.take(from.memberId, msg.e, msg.id, kindOf(msg.action))) {
        // (its answer may be what was lost: the same answer again; an overtaken press gets none; resend.ts)
        const again = l.answers.get(key);
        if (again) safeSend(() => l.ch.ack.send(again, from.memberId));
        return slog('a repeat or an older press, left out', { action: msg.action, answered: !!again });
      }
      const snap = l.room.getSnapshot();
      const members = snap.room ? Object.keys(snap.room.members) : [];
      // M12 WP5: this guest's powers (P1 play / pause / seek, P2 skip / previous) decide, not the old one switch.
      const d = controlDecision(msg, { allowControl: false, powers: playbackPowers(from.memberId), from: from.memberId, host: snap.me.memberId, members, hasTrack: heardNow(l) !== null });
      const ack: AckMessage = d.ok ? { id: msg.id, ok: true } : { id: msg.id, ok: false, reason: d.reason, ...(d.need ? { need: d.need } : {}) };
      l.answers.keep(key, ack);
      l.ch.ack.send(ack, from.memberId);
      if (d.ok) applyControl(msg);
    }),
  );
  l.offs.push(
    l.ch.hello.on((_m, from) => {
      sendNow(l, from.memberId);
      void sendCover(l, from.memberId);
      if (state.lyrics && state.lyrics.id === state.now?.track?.id) safeSend(() => l.ch.lyrics.send(state.lyrics!, from.memberId));
      // M12 WP5: its powers.
      l.rulesSent?.delete(from.memberId);
      syncRules(l);
    }),
  );
  attachHostQueue(l);
  // The host's own lyrics view resolving (a sidecar read, an online answer) can be better than the cache: send that.
  l.offs.push(lyricsStore.subscribe(() => void sendLyrics(l)));
  l.offs.push(playerStore.subscribe(() => onHostPlayer(l)));
  l.offs.push(hostRules.subscribe(() => l.lastSent && l.lastSent.allow !== sessionAllowsControl() && sendNow(l)));
  l.offs.push(sound.subscribe(() => l.lastSent && Math.abs(l.lastSent.rate - rateNow()) > 1e-3 && sendNow(l)));
  l.timers.push(
    setInterval(() => {
      sendNow(l);
      syncRules(l); // (a lost copy: newest.ts)
      // The picture was not there yet (its owner was still connecting): look again.
      if (l.cover && !l.cover.url && heardNow(l)?.coverId) void sendCover(l);
    }, 4000),
  );
  l.offs.push(sessionLib.subscribe(() => onHostPlayer(l)));
  onHostPlayer(l);
}

export function applyControl(m: ControlMessage) {
  const lib = sessionLib.get();
  if (m.action === 'shuffle') return lib?.setModes({ shuffle: m.on });
  if (m.action === 'repeat') return lib?.setModes({ repeat: m.mode });
  return lib?.request(m.action, m.sec);
}

/** Changes when the songs to come do. */
const queueMark = (_l: HostLive): unknown => sessionLib.get()?.queue()?.rev;
function onHostPlayer(l: HostLive) {
  const h = heardNow(l);
  const id = h?.key.slice(0, 200) ?? null;
  const queue = queueMark(l);
  const last = l.lastSent;
  if (!last) return (sendNow(l), void sendLyrics(l));
  const predicted = last.playing ? last.pos + ((roomNow() - last.at) / 1000) * last.rate : last.pos;
  const pos = h?.pos ?? 0;
  if (id !== last.id) {
    sendNow(l);
    void sendCover(l);
    void sendLyrics(l);
  } else if ((h?.playing ?? false) !== last.playing || queue !== last.queue || Math.abs(pos - predicted) > 1.2) sendNow(l);
}

function buildNow(l: HostLive): NowMessage {
  const p = playerStore.get();
  const t = heardNow(l);
  const lib = sessionLib.get();
  const q = lib?.queue();
  const upNext = (q?.next ?? []).slice(0, 5).map((x) => ({ title: x.ti, artist: x.ar }));
  const pal = nowPalette.get();
  if (t && l.sections?.id !== t.key) loadSections(l, t.key);
  l.seq += 1;
  return {
    v: 1,
    seq: l.seq,
    track: t
      ? {
          id: t.key.slice(0, 200),
          title: t.title.slice(0, 300),
          artist: t.artist.slice(0, 300),
          ...(t.album ? { album: t.album.slice(0, 300) } : {}),
          durationSec: Math.min(24 * 3600, t.dur),
          // (the colours are those of the song in this device's own player)
          ...(p.track?.trackKey !== t.key ? {} : { tint: { accent: hex(stageSafe(pal.accent, false, 0.37)), deep: hex(stageSafe(pal.deep, false, 0.37)) } }),
        }
      : null,
    playing: t?.playing ?? false,
    position: t?.pos ?? 0,
    at: roomNow(),
    rate: t?.rate ?? 1,
    upNext,
    sections: t && l.sections?.id === t.key ? l.sections.list : [],
    allowControl: sessionAllowsControl(),
    host: (l.room.getSnapshot().me.name || 'Host').slice(0, 40),
    sending: true,
    modes: lib?.modes() ?? { shuffle: p.queue.shuffle, repeat: p.queue.repeat },
    ...(t && l.cover?.id === t.key.slice(0, 200) ? { cn: l.cover.n } : {}),
    ...(t && state.lyrics?.n !== undefined && state.lyrics.id === t.key.slice(0, 200) ? { ln: state.lyrics.n } : {}),
  };
}

export function sendNow(l: HostLive, to?: string) {
  if (live !== l) return;
  const msg = buildNow(l);
  rememberNames(msg);
  l.lastSent = { id: msg.track?.id ?? null, playing: msg.playing, pos: msg.position, at: msg.at, rate: msg.rate, queue: queueMark(l), allow: msg.allowControl };
  if (l.room.getSnapshot().status.kind === 'in-room') safeSend(() => l.ch.now.send(msg, to));
  set({ now: msg });
}

function loadSections(l: HostLive, key: string) {
  l.sections = { id: key, list: [] };
  const take = (a: Parameters<typeof displaySections>[0] & { trackKey?: string }) => {
    if (l.sections?.id !== key) return;
    l.sections = { id: key, list: displaySections(a).slice(0, 64).map((s) => ({ label: s.label, name: sectionName(s).slice(0, 24), start: s.start, end: s.end })) };
    sendNow(l);
  };
  void libraryDb()
    .then((db) => getAnalysis(db, key))
    .then((a) => a && take(a))
    .catch(() => {});
  const off = analysisQueue().onResult((r) => {
    if (r.trackKey !== key) return;
    off();
    take(r);
  });
  // (a guest's song: its own device found them, library/songInfo.ts)
  const shared = () => {
    const a = !l.sections?.list.length && sharedInfo.get(key)?.a;
    if (a) take(a);
  };
  shared();
  l.offs.push(off, sharedInfo.subscribe(shared));
}

/** The playing cover as a small JPEG data URL (about 4-8 kB at 112 px), once per cover. */
function coverData(l: HostLive, coverId: string): Promise<string | null> {
  let p = l.coverCache.get(coverId);
  if (!p) {
    p = coverThumb(coverId, 112, 24_000);
    l.coverCache.set(coverId, p);
    // (no picture yet, e.g. its owner is still connecting: look again next time)
    void p.then((u) => u || l.coverCache.delete(coverId));
  }
  return p;
}

export async function sendCover(l: HostLive, to?: string) {
  const t = heardNow(l);
  if (!t) return;
  // (the song before this one must not lend it its picture while this one's is on its way)
  if (l.coverOf !== t.key) ((l.coverOf = t.key), (l.cover = null), state.cover && set({ cover: null }));
  const url = t.coverId ? await coverData(l, t.coverId) : null;
  if (live !== l || heardNow(l)?.key !== t.key) return;
  // A new picture (or none, the first time) gets a new number and goes to everyone; the same one only to who asked.
  const fresh = !l.cover || (url !== null && url !== l.cover.url);
  if (fresh) ((l.cover = { id: t.key.slice(0, 200), url, n: l.nextN() }), set({ cover: url }));
  else if (!to) return;
  const msg = l.cover!;
  if (l.room.getSnapshot().status.kind === 'in-room') safeSend(() => l.ch.cover.send(msg, fresh ? undefined : to));
}

/** Send the playing song's lyrics to every guest, once per song (again only when they change). */
async function sendLyrics(l: HostLive) {
  const h = heardNow(l);
  const t = h?.track;
  if (!h || !t) return; // (a song only another device has: that device is asked, library/songInfo.ts)
  const store = lyricsStore.get();
  // Skip the store's own ticks for other songs, and repeats once this song's lyrics are known.
  if (l.lyricsFor === t.trackKey && !(store.trackKey === t.trackKey && store.status === 'ready')) return;
  l.lyricsFor = t.trackKey;
  const r = await ownLyrics(t).catch((): ResolvedLyrics => ({ kind: 'none' }));
  if (live !== l || heardNow(l)?.key !== h.key) return;
  const words = shareLyrics(t.trackKey.slice(0, 200), r);
  const json = JSON.stringify(words);
  if (json === l.lyricsSent) return;
  l.lyricsSent = json;
  const msg = { ...words, n: l.nextN() };
  set({ lyrics: msg });
  if (l.room.getSnapshot().status.kind === 'in-room') safeSend(() => l.ch.lyrics.send(msg));
}

/* ---------------- M12 WP4 + WP5: host side ---------------- */

/** The session rule allows playback control (jb.now's `allowControl`, for guests from before M12). */
const sessionAllowsControl = () => hostRules.get().rule.powers.includes('P1');
/** A guest's powers: the session rule with its exception on top (D4). */
const guestPowers = hostRules.held;
const playbackPowers = (member: string) => effectivePowers(hostRules.get().rule, hostRules.get().exceptions[member]);
/** P1-P9 and the people powers this app has. */
const isHeld = (p: string): p is HeldPower => isPower(p) || (isPeoplePower(p) && peoplePowers().includes(p));

/** trackId / trackKey lookups over the library's shown songs (one copy per song), rebuilt when the list changes. */
let libMaps: { tracks: readonly Track[]; byId: Map<string, Track>; byKey: Map<string, Track> } | null = null;
function maps() {
  const tracks = libraryStore.get().tracks;
  if (libMaps?.tracks !== tracks) {
    const byId = new Map<string, Track>();
    const byKey = new Map<string, Track>();
    for (const t of tracks) {
      byId.set(trackId(t), t);
      if (!t.unplayable && !byKey.has(t.trackKey)) byKey.set(t.trackKey, t);
    }
    libMaps = { tracks, byId, byKey };
  }
  return libMaps;
}
function attachHostQueue(l: HostLive) {
  l.rulesSent = new Map();
  l.offs.push(hostRules.subscribe(() => syncRules(l)));
  l.offs.push(
    l.ch.ask.on((m, from) => {
      // M13 WP-H: P10 / P11 only while the session library is open here; the library holds them.
      if (isGuest(l, from.memberId) && isLibPower(m.power)) return askLibPower(l, m.power, m.what, m.id, from);
      if (!isGuest(l, from.memberId) || !isHeld(m.power)) return; // a power this host does not know: dropped
      const power = m.power;
      slog('power request', { power, minimised: hostRules.get().book.denied.includes(`${from.memberId}|${power}`) });
      // Already allowed (the rule changed on the way): answer at once.
      if (guestPowers(from.memberId).has(power)) return void safeSend(() => l.ch.answer.send({ id: m.id, power, ok: true }, from.memberId));
      hostRules.request({ member: from.memberId, name: from.name, power, what: m.what, at: Date.now(), id: m.id });
    }),
  );
  l.offs.push(
    l.room.onPeer((e) => {
      if (e.type === 'gone' && e.memberId && e.reason === 'left') hostRules.dropMember(e.memberId);
    }),
  );
}

/** M13 WP-H: a guest asks to add its songs (P10) or change the sound (P11): the same card, the library's exception. */
function askLibPower(l: HostLive, power: LibPower, what: string, id: number, from: { memberId: string; name: string }) {
  const lib = sessionLib.get();
  if (!lib) return;
  slog('power request', { power, minimised: hostRules.get().book.denied.includes(`${from.memberId}|${power}`) });
  if (lib.guestMay(from.memberId, power)) return void safeSend(() => l.ch.answer.send({ id, power, ok: true }, from.memberId));
  hostRules.request({ member: from.memberId, name: from.name, power, what, at: Date.now(), id });
}

const isGuest = (l: HostLive, member: string) => {
  const snap = l.room.getSnapshot();
  return member !== snap.me.memberId && !!snap.room?.members[member];
};

/** Each online guest's powers (jb.rules): when they changed for that guest, and the same copy again every RULES_REPEAT_MS. */
export function syncRules(l: HostLive) {
  if (!l.rulesSent || live !== l || l.room.getSnapshot().status.kind !== 'in-room') return;
  const snap = l.room.getSnapshot();
  const r = hostRules.get();
  for (const id of Object.keys(snap.room?.members ?? {})) {
    if (id === snap.me.memberId || !snap.online.has(id)) continue;
    const all = [...POWERS, ...peoplePowers()];
    const powers = guestPowers(id);
    const mine = r.book.open.filter((x) => x.member === id);
    const msg: RulesMessage = {
      v: 1,
      powers: all.filter((p) => powers.has(p)),
      preset: r.rule.preset,
      exception: hasException(r.exceptions[id]),
      cap: r.rule.cap,
      waiting: 0, // (the host's own list is private: guests have no songs waiting in it)
      asked: mine.map((x) => x.power),
      denied: all.filter((p) => r.book.denied.includes(`${id}|${p}`)),
    };
    const json = JSON.stringify(msg);
    const last = l.rulesSent.get(id);
    if (last?.json === json && Date.now() - last.at < RULES_REPEAT_MS) continue;
    const n = last?.json === json ? last.n : l.nextN();
    let ok = false;
    safeSend(() => (ok = l.ch.rules.send({ ...msg, n }, id)));
    if (ok) l.rulesSent.set(id, { json, n, at: Date.now() });
  }
}

/** Host UI: "Allow for this guest" on a power request (an exception, D4). */
export function allowPowerRequest(key: string) {
  const l = live;
  const card = hostRules.allow(key);
  if (!l || l.role !== 'host' || !card) return;
  slog('power allowed', { power: card.power });
  if (isLibPower(card.power)) sessionLib.get()?.setGuest(card.member, card.power, true);
  safeSend(() => l.ch.answer.send({ id: card.id, power: card.power, ok: true }, card.member));
}
/** Host UI: "Not now" (later identical requests from this guest arrive minimised, D3 note). */
export function denyPowerRequest(key: string) {
  const l = live;
  const card = hostRules.deny(key);
  if (!l || l.role !== 'host' || !card) return;
  slog('power not now', { power: card.power });
  safeSend(() => l.ch.answer.send({ id: card.id, power: card.power, ok: false }, card.member));
}
