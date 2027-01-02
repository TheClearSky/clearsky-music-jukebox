import { toast } from '@/proto/kit';
import { hostRules } from '../hostRules';
import { createCounter, isNewer } from '../newest';
import { createNo } from '../noList';
import { safeSend } from '../sessionCore';
import { KEYS, voiceHub } from '../voice/hub';
import { VOICE_CHANNEL, VoiceMsgSchema, type St } from '../voice/protocol';
import { definePart, speaks } from './part';

/** Voice chat (M16): voice/protocol.ts. Here is only what everybody in the session has to do; the microphone and the
 *  sound are behind voice/voice.door.tsx. */
const SINCE = 17;
/** One that is silent for so long is not in voice any more. */
const OLD_MS = 15_000;
let stop: (() => void) | null = null;

export default definePart({
  name: 'voice',
  order: 'microphone',
  powers: ['P12'],
  channels: { [VOICE_CHANNEL]: VoiceMsgSchema },
  start(room, live, ch) {
    const c = ch[VOICE_CHANNEL], said = new Map<string, { st: St; n: number; at: number }>(), nextN = createCounter();
    const snap = () => room.getSnapshot(), me = () => snap().me.memberId, all = () => Object.keys(snap().room?.members ?? {}).filter((id) => id !== me());
    const isHost = () => live.role === 'host';
    const others = () => all().filter((id) => room.routeTo(id).length > 0 && speaks(live, id, SINCE) !== false);
    const no = createNo({ isHost, refused: () => all().filter((id) => !hostRules.held(id).has('P12')), others, nextN, send: (n, v, to) => safeSend(() => c.send({ t: 'no', n, v }, to)) });
    const of = (id: string) => {
      const x = said.get(id);
      return x && Date.now() - x.at < OLD_MS && snap().room?.members[id] ? x.st : null;
    };
    const s = { room, live, others, of, refused: no.has, send: (st: St, to: string) => c.send({ t: 'st', n: nextN(), ...st }, to) };
    let was: string | null = null;
    try {
      was = sessionStorage.getItem(KEYS.was);
    } catch {
      // no storage
    }
    const look = () => {
      no.say();
      if (!stop || !snap().room?.members[me()]) return; // (a guest that still knocks has nobody to talk to)
      const first = !voiceHub.get().s;
      voiceHub.set({ s: voiceHub.get().s ?? s, n: all().filter((id) => (of(id)?.on ?? 'off') !== 'off').length, ...(first ? { was } : {}) });
      // (nobody is put back on the air by a reload)
      if (first && was) toast('You were in voice', { label: was === 'talk' ? 'Join again and talk' : 'Join again', run: () => voiceHub.get().s === s && voiceHub.set({ open: true, join: true }) });
    };
    const offs = [
      c.on((m, { memberId: id }) => {
        if (m.t === 'no') return id === live.hostId && !isHost() ? no.heard(m.n, m.v) : undefined;
        const x = said.get(id);
        if (x && !isNewer(m.n, x.n)) return;
        const { on, mu, p, q } = m;
        said.set(id, { st: { on, mu, p, q }, n: m.n, at: Date.now() });
        look();
      }),
      room.subscribe(() => voiceHub.get().s || look()),
      ...(isHost() ? [hostRules.subscribe(no.say)] : []),
    ];
    const timer = setInterval(look, 1000);
    stop = () => (clearInterval(timer), offs.forEach((f) => f()));
    look();
  },
  end() {
    voiceHub.get().s?.run?.end(); // (the microphone, before anything else)
    stop?.();
    stop = null;
    // (also when nobody opened the card after a reload: the next session knows nothing of this one)
    try {
      for (const k of Object.values(KEYS)) sessionStorage.removeItem(k);
    } catch {
      // no storage
    }
    voiceHub.set({ s: null, open: false, n: 0, was: null, join: false, talking: new Set() });
  },
  awake: () => !!voiceHub.get().s?.run?.on(),
  logHead: (): Record<string, string> => (voiceHub.get().s?.run ? { voice: voiceHub.get().s!.run!.head() } : {}),
});
