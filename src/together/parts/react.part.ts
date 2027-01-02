import { hostRules } from '../hostRules';
import { createCounter } from '../newest';
import { mayPeople } from '../remote';
import { hub } from '../react/hub';
import { reactFacts } from '../react/facts';
import { REACT_CHANNEL, ReactMsgSchema } from '../react/protocol';
import { createReactions, reactions, reactPrefs } from '../react/store';
import { safeSend, type Live } from '../sessionCore';
import { sessionLib } from '../sessionLib';
import { roomNow } from '../heard';
import { definePart, speaks } from './part';

/** Reactions (M16): react/protocol.ts. The drawing waits behind react/react.door.tsx until something is there to draw. */
const SINCE = 16;
let stop: (() => void) | null = null;
let now: ReturnType<typeof createReactions> | null = null;

export default definePart({
  name: 'react',
  order: 'other',
  powers: ['P13'],
  channels: { [REACT_CHANNEL]: ReactMsgSchema },
  start(room, live: Live, ch) {
    const snap = () => room.getSnapshot();
    const me = () => snap().me.memberId;
    const all = () => Object.keys(snap().room?.members ?? {});
    const host = () => (live.role === 'host' ? me() : live.hostId);
    const r = createReactions({
      me,
      host,
      others: () => all().filter((id) => id !== me() && room.routeTo(id).length > 0 && speaks(live, id, SINCE) !== false),
      isIn: (id) => !!snap().room?.members[id],
      mayI: () => mayPeople('P13'),
      refused: () => all().filter((id) => id !== me() && !hostRules.held(id).has('P13')),
      nextN: createCounter(),
      send: (m, to) => safeSend(() => ch[REACT_CHANNEL].send(m, to)),
      clock: () => (live.role === 'guest' && live.hostId ? room.clock(live.hostId).now() : null) ?? roomNow(),
      line() {
        const x = sessionLib.get()?.line(), sid = x?.row.src[0]?.sid;
        return x && sid ? { sid, pos: x.position, rate: x.rate, playing: x.playing } : null;
      },
      show(s) {
        reactions.show(s);
        if (reactPrefs.get().show && !document.hidden) hub.set({ came: true });
      },
      fact: reactFacts.tell,
    });
    now = r;
    reactions.use(r);
    // (a guest that still knocks has nobody to react to)
    // (the room tells the end to everybody in turn: this may be asked once more after `end`)
    const here = () => now === r && hub.set({ on: !!snap().room?.members[me()] });
    const look = () => (here(), r.tick());
    const timer = setInterval(look, 1000), offs = [ch[REACT_CHANNEL].on((m, from) => r.heard(m, from.memberId, from.name)), room.subscribe(here)];
    if (live.role === 'host') offs.push(hostRules.subscribe(() => r.tick()));
    stop = () => (clearInterval(timer), offs.forEach((f) => f()), r.end());
    look();
  },
  end() {
    stop?.();
    stop = now = null;
    reactions.use(null);
    hub.set({ on: false, open: false, came: false });
  },
  logHead: (): Record<string, string> => (now ? { reactions: `${now.counts.sent} sent, ${now.counts.shown} shown, ${now.counts.left} left out` } : {}),
});
