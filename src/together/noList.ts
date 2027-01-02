import { isNewer } from './newest';

/** The host says who may not do something, to everybody, this often. */
export const NO_EVERY_MS = 10_000;

/**
 * What goes from person to person cannot be stopped on the way, so each device leaves those out whom the host refuses
 * (reactions, voice). The host sends the list at each change, to who is new, and again; `n` rises (newest.ts).
 */
export function createNo(d: { isHost: () => boolean; /** Only on the host: who may not. */ refused: () => string[]; others: () => string[]; nextN: () => number; send: (n: number, ids: string[], to: string) => void; now?: () => number }) {
  const now = d.now ?? Date.now, told = new Map<string, { json: string; n: number; at: number }>();
  let no = new Set<string>(), noN: number | undefined;
  return {
    has: (id: string) => (d.isHost() ? d.refused().includes(id) : no.has(id)),
    /** Once a second, and when the host changes a rule. */
    say() {
      if (!d.isHost()) return;
      const ids = d.refused().slice(0, 100), json = JSON.stringify(ids), here = d.others();
      for (const id of told.keys()) if (!here.includes(id)) told.delete(id);
      for (const id of here) {
        const was = told.get(id);
        if (was?.json === json && now() - was.at < NO_EVERY_MS) continue;
        const n = was?.json === json ? was.n : d.nextN();
        told.set(id, { json, n, at: now() });
        d.send(n, ids, id);
      }
    },
    /** Came from the host (the caller has checked that). */
    heard(n: number, ids: readonly string[]) {
      if (isNewer(n, noN)) (noN = n), (no = new Set(ids));
    },
  };
}
