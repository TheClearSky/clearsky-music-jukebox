/**
 * When each member last said something in the running session (the host's timeline every second, a guest's report every two). It
 * comes over the relay too, so it tells a device that is away from one that is only not connected directly: reconnecting to a
 * device that is away builds nothing and uses up the try (2026-12-30: in 2 of 3 logged drops, 12 s more silence).
 */
const last = new Map<string, number>();
export const heard = {
  from: (member: string, at = Date.now()) => void last.set(member, at),
  /** ms since the last of these was heard; null: none of them ever was. */
  silent(members: readonly string[], now = Date.now()): number | null {
    const at = Math.max(...members.map((m) => last.get(m) ?? -Infinity));
    return Number.isFinite(at) ? now - at : null;
  },
  clear: () => last.clear(),
};
