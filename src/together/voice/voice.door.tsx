import { Component, useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { borrow } from '@/mic/mic';
import { player } from '@/player/player';
import { toast } from '@/proto/kit';
import { recapFeed } from '../recap/feed';
import { mayPeople, remote } from '../remote';
import { sessionLib } from '../sessionLib';
import { slog, together } from '../sessionCore';
import { KEYS, useVoiceHub, voiceHub, type VoiceSession } from './hub';
import { createLink } from './link';
import { createOut } from './out';
import { voicePrefs } from './prefs';
import { talkKey } from './talkKey';
import { createVoice, type Voice } from './voice';
import { VoiceCard, VoiceKeys } from './VoiceCard';
import './voice.css';

/** Voice of the session that runs (M16), made when the card is opened for the first time. */
let now: { s: VoiceSession; v: Voice } | null = null;
const listeners = new Set<() => void>();
const changed = () => {
  const st = now?.v.get();
  // (the rings in the strip are drawn by others: they only hear when somebody begins or stops)
  const talking = new Set([...(st?.people.filter((p) => p.is === 'talking').map((p) => p.id) ?? []), ...(st?.talking ? ['me'] : [])]), was = voiceHub.get().talking;
  if (talking.size !== was.size || [...talking].some((id) => !was.has(id))) voiceHub.set({ talking });
  if (st) voiceHub.set({ Key: st.on === 'off' ? null : Keys, ...(st.on !== 'off' ? { was: null } : {}) });
  for (const l of [...listeners]) l();
};

function start(s: VoiceSession): Voice {
  const { room } = s, offs: (() => void)[] = [];
  const snap = () => room.getSnapshot(), me = () => snap().me.memberId;
  const pcs = (id: string) => {
    const all = room.mediaRoom?.getPeers() ?? {};
    return room.routeTo(id).map((p) => all[p]).filter((pc): pc is RTCPeerConnection => !!pc && pc.connectionState !== 'closed');
  };
  const link = createLink({ to: pcs, send: (stream, to) => room.sendStream(stream, { to, metadata: { jb: 'voice' } }) });
  let store: Storage | null = null;
  try {
    store = sessionStorage;
  } catch {
    // no storage
  }
  const v: Voice = createVoice({
    me,
    people() {
      const r = snap(), t = together.get();
      return Object.values(r.room?.members ?? {})
        .filter((m) => m.id !== me() && r.online.has(m.id))
        .map((m) => ({ id: m.id, name: m.name || 'Someone', direct: room.isDirect(m.id), relay: /relay/.test(t.ways[m.id] ?? ''), old: t.versions.some((x) => x.id === m.id && x.reload === 'them') && !s.others().includes(m.id) }));
    },
    others: s.others,
    of: s.of,
    refused: s.refused,
    mayI: () => mayPeople('P12'),
    host: () => remote.get().host || 'The host',
    say: s.send,
    borrow,
    link,
    out: createOut({ blocked: (b) => (v.blocked(b), b && toast('Your browser waits for a press before it plays the voices', { label: 'Hear them', run: v.hear })) }),
    memberOf: (p) => room.memberOfPeer(p),
    duck: player.duck,
    musicSink: player.setMusicSink,
    prefs: voicePrefs,
    songs: () => sessionLib.get()?.coming() ?? null,
    async rtt() {
      const all = await Promise.all(s.others().flatMap(pcs).map(async (pc) => [...((await pc.getStats()).values() as Iterable<{ type: string; nominated?: boolean; currentRoundTripTime?: number }>)].find((x) => x.type === 'candidate-pair' && x.nominated)?.currentRoundTripTime));
      const ms = all.filter((x): x is number => x !== undefined);
      // (the best of them: my own line slows all down, another person's only theirs)
      return ms.length ? Math.min(...ms) * 1000 : null;
    },
    note: (text) => toast(text),
    fact: (secs) => recapFeed.add({ kind: 'voice', secs }),
    store,
    keys: KEYS,
    changed: () => now?.v === v && changed(),
    log: slog,
  });
  const seen = () => !document.hidden && v.look();
  document.addEventListener('visibilitychange', seen);
  offs.push(
    room.onStream((stream, from) => (from.metadata as { jb?: string } | undefined)?.jb === 'voice' && link.came(stream, from.peerId, from.memberId)),
    talkKey({ on: () => v.get().on === 'talk' && voicePrefs.get().ptt, hold: v.hold }),
    () => document.removeEventListener('visibilitychange', seen),
  );
  now = { s, v };
  s.run = {
    on: () => v.get().on !== 'off',
    leave: v.leave,
    head: v.head,
    end() {
      v.end();
      offs.forEach((f) => f());
      if (now?.v === v) ((now = null), changed(), voiceHub.set({ Key: null }));
    },
  };
  return v;
}
/** An engine for this session, and only one. Not while React draws: it tells the strip. */
const engine = (s: VoiceSession): Voice => (now?.s === s ? now.v : start(s));

const useVoice = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => now?.v.get() ?? null);
const StripKeys = () => {
  const st = useVoice(), h = useVoiceHub();
  return st && now ? <VoiceKeys v={now.v} s={st} open={h.open} onOpen={() => voiceHub.set({ open: !h.open })} /> : null;
};

/** What crashes takes its keys with it: nobody stays on the air without them. */
class Guard extends Component<{ children: ReactNode }, { bad: boolean }> {
  override state = { bad: false };
  static getDerivedStateFromError = () => ({ bad: true });
  override componentDidCatch = (e: unknown) => {
    now?.v.leave();
    slog('voice: the screen failed', { error: e instanceof Error ? e.message : String(e) });
  };
  override render = () => (this.state.bad ? null : this.props.children);
}
const Keys = () => <Guard><StripKeys /></Guard>;

/** How many of these are on the page (React may take one down and put it up again at once). */
let views = 0;
function View() {
  const h = useVoiceHub(), st = useVoice(), s = h.s;
  // (the whole page can crash, and the engine does not live in React: without this it would go on sending)
  useEffect(() => {
    views++;
    return () => {
      views--;
      setTimeout(() => views || (now?.v.get().on !== 'off' && now?.v.leave()));
    };
  }, []);
  useEffect(() => {
    if (!s) return;
    const v = engine(s);
    if (!voiceHub.get().join) return changed();
    const was = voiceHub.get().was;
    voiceHub.set({ join: false });
    void (was === 'listen' ? v.listen() : v.talk(false, was === 'muted'));
  }, [s, h.join]);
  return st && now ? <VoiceCard open={h.open} v={now.v} s={st} was={h.was} host={now.s.live.role === 'host'} onClose={() => voiceHub.set({ open: false })} /> : null;
}
export const VoiceView = () => <Guard><View /></Guard>;
