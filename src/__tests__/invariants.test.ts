import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { brokenRules, createWatch, SETTLE_MS, type DeviceFacts } from '@/together/invariants';

/** together/invariants.ts: the rules over every combination of the facts (2 x 3 x 2 x 2 x 2 = 48), and the watcher's
 *  "stayed broken" timing. */
const all: DeviceFacts[] = [];
for (const role of ['host', 'guest', 'none'] as const)
  for (const mix of [null, { mode: 'local' as const }, { mode: 'remote' as const }])
    for (const connected of [false, true])
      for (const side of ['local', 'remote'] as const) for (const sessionMode of [false, true]) all.push({ role, mix, deck: { connected, side }, player: { sessionMode } });

describe('the rules of one device', () => {
  it('a fact set keeps every rule exactly when the screens show what the device does', () => {
    expect(all).toHaveLength(72);
    for (const f of all) {
      const ok =
        f.role === 'none'
          ? !f.deck.connected && !f.player.sessionMode
          : !f.mix || (f.deck.connected && f.deck.side === f.mix.mode && (f.mix.mode === 'remote') === f.player.sessionMode);
      expect(brokenRules(f).length === 0, JSON.stringify(f)).toBe(ok);
    }
  });
  it('a rule broken for a moment (a change on its way) is not kept; one that stays broken is kept once', () => {
    let t = 0;
    let f: DeviceFacts = { role: 'host', mix: { mode: 'remote' }, deck: { connected: true, side: 'local' }, player: { sessionMode: true } };
    const w = createWatch(() => f, () => t);
    w.look();
    t += SETTLE_MS - 100;
    f = { ...f, deck: { connected: true, side: 'remote' } };
    w.look();
    expect([w.kept(), w.open()]).toEqual([[], []]);
    f = { ...f, player: { sessionMode: false } };
    w.look();
    t += SETTLE_MS + 1;
    w.look();
    w.look();
    expect(w.kept().map((k) => k.rule)).toEqual(['on Remote, but the own list is in the player']);
  });
});

/**
 * P6 (2026-12-22): one value per fact, one writer. These read the source, so a second writer cannot creep back in.
 */
describe('one writer per fact (P6)', () => {
  const src = (p: string) => readFileSync(`src/${p}`, 'utf8');
  it("the player's side: only setSide writes it, and sessionMode only with it", () => {
    const p = src('player/player.ts');
    expect(p.match(/^\s*side = /gm)).toHaveLength(1); // (inside setSide; comments about the stereo side signal aside)
    expect(p.match(/sessionMode: /g)).toHaveLength(3); // the type, the initial state, setSide
    expect(p).toMatch(/function setSide\(next: OwnSide[^]*?side = next;\s*set\(\{ \.\.\.patch, sessionMode: next\.kind === 'session' \}\);/);
    expect(p).not.toMatch(/let aside\b|asidePlayed/);
  });
  it('a live session is a host\'s or a guest\'s: each half takes its own type, the shared core neither', () => {
    const host = src('together/sessionHost.ts');
    const guest = src('together/sessionGuest.ts');
    expect(host).not.toMatch(/\(l: (Live|GuestLive)\b/);
    expect(guest).not.toMatch(/\(l: (Live|HostLive)\b/);
    expect(src('together/sessionCore.ts')).toMatch(/export type Live = HostLive \| GuestLive;/);
    // (no optional half-fields left on the shared part)
    expect(src('together/sessionCore.ts')).not.toMatch(/\n  (seq|lastSent|covers|lyricsById|ctlId|rulesSent)\?:/);
  });
  it('the deck store has one writer of its whole state (deckLink.tsx)', () => {
    const users = ['proto/kit.tsx', 'proto/bar.tsx', 'together/ui/session/RemoteQueue.tsx', 'proto/SoundPanel.tsx'].map(src);
    for (const u of users) expect(u).not.toMatch(/decks\.put\(/);
    expect(src('together/ui/deckLink.tsx')).toMatch(/decks\.put\(/);
  });
});
