import type { StreamSend } from '@theclearsky/easy-peer-room';
import type { Q } from './protocol';

/**
 * The voices on their way (M16 3.1). One send for each listener, so that each can be stopped alone; one stream for each
 * talker, the newest (a repaired connection brings a second one for a moment, and the voice would sound twice).
 *
 * The microphone of a running send is NEVER exchanged (`replaceTrack`): easy-peer-room 0.0.6 then no longer finds it, and
 * `stop()` leaves the new one on the air. Another microphone is another send.
 */
export const BITS = { full: 24_000, low: 12_000, none: 12_000 } as const;
/** Muted for so long, and nothing is sent at all (the track alone would go on sending silence). */
export const SHUT_MS = 300;
/** On a tight line a microphone that says nothing is closed after this. */
export const QUIET_MS = 1500;

type Dir = { /** The connections to this member (two while a path is being replaced). */ to(member: string): RTCPeerConnection[] };
export function createLink(d: Dir & { send(s: MediaStream, member: string): StreamSend; now?: () => number }) {
  const now = d.now ?? (() => performance.now());
  const sends = new Map<string, { s: StreamSend; track: MediaStreamTrack }>(), busy = new WeakSet<RTCRtpSender>();
  let shutAt: number | null = null;
  const tune = (track: MediaStreamTrack, member: string, active: boolean, maxBitrate: number) => {
    for (const pc of d.to(member))
      for (const s of pc.getSenders()) {
        if (s.track !== track || busy.has(s)) continue;
        const p = s.getParameters(), e = p.encodings?.[0];
        if (!e || (e.active === active && e.maxBitrate === maxBitrate)) continue; // (none: it is still being agreed; asked again in a moment)
        Object.assign(e, { active, maxBitrate, priority: 'high' });
        busy.add(s);
        s.setParameters(p).catch(() => {}).finally(() => busy.delete(s));
      }
  };
  const drop = (id: string) => (sends.get(id)?.s.stop(), sends.delete(id));

  const got = new Map<string, { stream: MediaStream; peer: string }>(), lost = new Map<string, MediaStream>();
  const heardAt = new Map<string, { stamp: number; at: number }>();
  return {
    /** `open`: it is to be heard now. `quiet`: for so long nothing was said (ms). `ready`: it opens again at any moment (push to
     *  talk), so where the line is good the way stays open, or the first word would be cut. */
    send(track: MediaStreamTrack | null, to: ReadonlyMap<string, Q>, open: boolean, quiet: number, ready = false) {
      for (const [id, x] of sends) if (x.track !== track || !to.has(id)) drop(id);
      if (!track) return void (shutAt = null);
      track.enabled = open;
      shutAt = open ? null : (shutAt ?? now());
      const on = shutAt === null || now() - shutAt < SHUT_MS;
      for (const [id, q] of to) {
        if (!sends.has(id)) sends.set(id, { track, s: d.send(new MediaStream([track]), id) });
        tune(track, id, (on || (ready && q === 'full')) && q !== 'none' && !(q === 'low' && quiet > QUIET_MS), BITS[q]);
      }
    },
    /** To how many it goes. */
    count: () => sends.size,

    /** A stream came. `member` is not always known at once. */
    came(stream: MediaStream, peer: string, member: string | undefined) {
      if (member) (lost.delete(peer), got.set(member, { stream, peer }));
      else lost.set(peer, stream);
    },
    /** Who it is from, once the room knows it. */
    settle(memberOf: (peer: string) => string | undefined) {
      for (const [peer, stream] of lost) {
        const m = memberOf(peer);
        if (m) (lost.delete(peer), got.set(m, { stream, peer }));
      }
      for (const [id, x] of got) if (x.stream.getTracks().every((t) => t.readyState === 'ended')) got.delete(id);
    },
    from: (member: string): MediaStream | null => got.get(member)?.stream ?? null,
    forget: (member: string) => void (got.delete(member), heardAt.delete(member)),
    /** How loud this member is now, 0 to 1, read from what arrives: no sound graph is needed for it. */
    level(member: string): number {
      const track = got.get(member)?.stream.getAudioTracks()[0];
      if (!track) return 0;
      for (const pc of d.to(member)) {
        const src = pc.getReceivers().find((r) => r.track === track)?.getSynchronizationSources?.()[0];
        if (!src) continue;
        // (the last value stays there when nothing comes any more)
        const was = heardAt.get(member);
        if (was?.stamp !== src.timestamp) heardAt.set(member, { stamp: src.timestamp, at: now() });
        else if (now() - was.at > 300) return 0;
        return src.audioLevel ?? 0;
      }
      return 0;
    },
    end() {
      for (const id of [...sends.keys()]) drop(id);
      got.clear();
      lost.clear();
    },
  };
}
export type VoiceLink = ReturnType<typeof createLink>;
