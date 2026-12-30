/**
 * A guest's request that is lost on the way is sent again (ANALYSIS.md X1 "drop": until 2026-12-22 a press lost on the
 * relay did nothing, and nothing said so).
 *
 *   guest: keeps each request until the host answers it, and sends the SAME copy again (same page id and number) every
 *          RESEND_MS, at most RESEND_TRIES times. The host's once.ts drops a copy it already applied, so a resend can
 *          never act twice. While the host is not heard at all a copy costs no try: a press made while the line is down
 *          is kept for `keepMs` and arrives when it is back. A newer press of its kind takes its place.
 *   host:  keeps the answers it sent lately; a repeat of a request it applied gets the same answer again (its answer may
 *          be what was lost). A repeat of a press that a newer one overtook gets nothing: the guest gives up after its
 *          tries, which is right (the newer press won).
 *
 * Used by both request paths: jb.ctl (sessionGuest.ts / sessionHost.ts) and the session library's `ctl` (library/sync.ts).
 */
export const RESEND_MS = 2000;
export const RESEND_TRIES = 3;
const OPEN_MAX = 100;
/** How long a press waits for a host that is away: Play and Pause a minute, the rest (a jump, the next song) 20 s. */
export const keepFor = (op: string): number => (op === 'play' || op === 'pause' ? 60_000 : 20_000);

type Schedule = (ms: number, run: () => void) => () => void;
const timer: Schedule = (ms, run) => {
  const t = setTimeout(run, ms);
  return () => clearTimeout(t);
};

/** Guest: requests not answered yet. `again` sends the same copy once more. */
export function createResend(schedule: Schedule = timer, away: () => boolean = () => false) {
  const open = new Map<number, { again: () => void; left: number; waits: number; kind?: string; lost?: () => void; cancel: () => void }>();
  const arm = (id: number) => {
    const o = open.get(id);
    if (!o) return;
    o.cancel = schedule(RESEND_MS, () => {
      const x = open.get(id);
      if (!x) return;
      const gone = away();
      if (gone ? x.waits <= 0 : x.left <= 0) {
        open.delete(id);
        return gone ? x.lost?.() : undefined;
      }
      x.waits--;
      if (!gone) x.left--;
      x.again();
      arm(id);
    });
  };
  return {
    /** A request went out (its first copy). */
    sent(id: number, again: () => void, how: { keepMs?: number; kind?: string; lost?: () => void } = {}) {
      open.get(id)?.cancel();
      if (how.kind) for (const [k, o] of open) if (o.kind === how.kind) (o.cancel(), open.delete(k));
      open.set(id, { again, left: RESEND_TRIES, waits: Math.floor((how.keepMs ?? 0) / RESEND_MS), kind: how.kind, lost: how.lost, cancel: () => {} });
      arm(id);
      if (open.size > OPEN_MAX) {
        const first = open.keys().next().value as number;
        open.get(first)?.cancel();
        open.delete(first);
      }
    },
    /** The host answered it (ok or not): no more copies. False: not waiting for it (a second copy of an answer, when
     *  the first was only slow; the caller says nothing twice). */
    answered(id: number): boolean {
      const o = open.get(id);
      o?.cancel();
      return open.delete(id);
    },
    end() {
      for (const o of open.values()) o.cancel();
      open.clear();
    },
    waiting: () => open.size,
  };
}

/** Host: the answers sent lately, by guest + page + number (`answerKey`). */
export function createAnswers<A>(cap = 200) {
  const m = new Map<string, A>();
  return {
    keep(key: string, a: A) {
      m.delete(key);
      m.set(key, a);
      if (m.size > cap) m.delete(m.keys().next().value as string);
    },
    get: (key: string): A | undefined => m.get(key),
  };
}
export const answerKey = (member: string, e: string | undefined, id: number) => `${member}|${e ?? ''}|${id}`;
