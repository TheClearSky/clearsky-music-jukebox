/**
 * What must hold on one device about "which side am I on and what plays", across the places that keep a copy of it
 * (2026-12-21, bug-prevention plan P2/P6: "we are finding way too many bugs ... make bugs impossible systematically").
 *
 *   the mix player's mode (sync.ts: following = Remote)
 *     -> the own player sets its list aside (player.ts sessionMode)
 *       -> the bar's decks (proto/deck.tsx, filled by ui/deckLink.tsx)
 *         -> the screens (bar, Queue card)
 *
 * Each link follows the one before it a moment later, so a rule may be broken for an instant while a change travels;
 * one that STAYS broken (over SETTLE_MS) is a bug: the screen shows one thing while the device does another. The
 * watcher records those; every browser test fails on any (e2e/helpers.ts `rulesKept`).
 */
export type DeviceFacts = {
  /** 'none' when this device is in no session (or it ended for it). */
  role: 'host' | 'guest' | 'none';
  /** The session library is open here and in (null: not, or not yet). */
  mix: { mode: 'local' | 'remote' } | null;
  deck: { connected: boolean; side: 'local' | 'remote' };
  player: { sessionMode: boolean };
};
export type Broken = { rule: string; detail: Record<string, unknown> };

export const SETTLE_MS = 2500;

/** The rules (pure). */
export function brokenRules(f: DeviceFacts): Broken[] {
  const out: Broken[] = [];
  if (f.role === 'none') {
    if (f.deck.connected) out.push({ rule: 'no session, but the bar shows session sides', detail: { side: f.deck.side } });
    if (f.player.sessionMode) out.push({ rule: 'no session, but the own list is set aside', detail: {} });
    return out;
  }
  if (f.mix) {
    if (!f.deck.connected) out.push({ rule: 'in the mix, but the bar shows no sides', detail: { mode: f.mix.mode } });
    else if (f.deck.side !== f.mix.mode) out.push({ rule: 'the bar shows one side, the device is on the other', detail: { shown: f.deck.side, mode: f.mix.mode } });
    if ((f.mix.mode === 'remote') !== f.player.sessionMode)
      out.push({ rule: f.mix.mode === 'remote' ? 'on Remote, but the own list is in the player' : 'on Local, but the own list is still set aside', detail: { mode: f.mix.mode } });
  }
  return out;
}

/** Watches the facts; keeps every rule that stayed broken longer than SETTLE_MS (each once, with when it began). */
export function createWatch(read: () => DeviceFacts, now: () => number = Date.now) {
  const since = new Map<string, { at: number; b: Broken }>();
  const kept: (Broken & { at: number; forMs: number })[] = [];
  const noted = new Set<string>();
  function look() {
    const at = now();
    const b = brokenRules(read());
    const keys = new Set(b.map((x) => x.rule));
    for (const k of [...since.keys()]) if (!keys.has(k)) (since.delete(k), noted.delete(k));
    for (const x of b) {
      const s = since.get(x.rule) ?? { at, b: x };
      since.set(x.rule, s);
      if (at - s.at > SETTLE_MS && !noted.has(x.rule)) {
        noted.add(x.rule);
        kept.push({ ...x, at: s.at, forMs: at - s.at });
      }
    }
  }
  return { look, kept: () => [...kept], open: () => [...since.values()].map((s) => s.b) };
}
