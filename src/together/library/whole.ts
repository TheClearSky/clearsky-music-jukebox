import type { WholeState } from './protocol';

/**
 * M13 WP-C, the "Whole" search mode (Q10 B: "search should have 2 modes, added and whole, if you turn on whole, they
 * get a request they can deny"). Pure. Two halves:
 *
 *   WholeConsent  on the member being searched (M): who may search M's whole library. A request from asker A shows on
 *                 M's device (accept / deny); a deny is REMEMBERED for the session, so A asking again is answered
 *                 "denied" at once without bothering M. M can change its mind later (`answer(A, true)`).
 *   WholeGrants   on the host (host-authoritative, it routes every Whole search): the state per (asker, member) pair.
 *                 A remembered deny is answered by the host without forwarding; a search is forwarded only when 'on'.
 *
 *   A --wreq{member:M,on}--> host --wask{from:A}--> M   (M accepts / denies on its device)
 *   M --wans{from:A,ok}--> host --wstate{member:M,state}--> A
 *   A --find{mode:'whole',member:M,q}--> host --wfind{from:A,q}--> M --wfound--> host --found--> A
 */

export type ConsentState = 'asking' | 'on' | 'denied';

export class WholeConsent {
  private readonly m = new Map<string, ConsentState>();
  constructor(saved?: Record<string, ConsentState> | null) {
    if (saved) for (const [k, v] of Object.entries(saved)) if (v === 'on' || v === 'denied') this.m.set(k, v);
  }
  /** A request arrives from `from`: 'asking' (show it to the user) or the remembered answer. */
  ask(from: string): ConsentState {
    const s = this.m.get(from);
    if (s === 'on' || s === 'denied') return s;
    this.m.set(from, 'asking');
    return 'asking';
  }
  /** The user's answer (also later: changing its mind). */
  answer(from: string, ok: boolean) {
    this.m.set(from, ok ? 'on' : 'denied');
  }
  allows(from: string) {
    return this.m.get(from) === 'on';
  }
  state(from: string): ConsentState | null {
    return this.m.get(from) ?? null;
  }
  /** Requests waiting for the user. */
  pending(): string[] {
    return [...this.m].filter(([, v]) => v === 'asking').map(([k]) => k);
  }
  /** What survives a reload (answers only, not open requests). */
  toJSON(): Record<string, ConsentState> {
    return Object.fromEntries([...this.m].filter(([, v]) => v !== 'asking'));
  }
  clear() {
    this.m.clear();
  }
}

export type GrantStep = { state: WholeState; /** send the member a request (wask) */ forward: boolean };

export class WholeGrants {
  private readonly g = new Map<string, WholeState>();
  private static k(asker: string, member: string) {
    return `${asker}|${member}`;
  }
  state(asker: string, member: string): WholeState {
    return this.g.get(WholeGrants.k(asker, member)) ?? 'off';
  }
  /** The asker turns Whole on or off for `member`. */
  request(asker: string, member: string, on: boolean): GrantStep {
    const k = WholeGrants.k(asker, member);
    const s = this.g.get(k) ?? 'off';
    if (!on) {
      // Off keeps a remembered deny (the session remembers it); anything else just goes off.
      if (s !== 'denied') this.g.set(k, 'off');
      return { state: s === 'denied' ? 'denied' : 'off', forward: false };
    }
    if (s === 'denied' || s === 'on') return { state: s, forward: false };
    if (s === 'asking') return { state: 'asking', forward: false };
    this.g.set(k, 'asking');
    return { state: 'asking', forward: true };
  }
  /** The member answered (or changed its mind without being asked). */
  answer(asker: string, member: string, ok: boolean): WholeState {
    const st: WholeState = ok ? 'on' : 'denied';
    this.g.set(WholeGrants.k(asker, member), st);
    return st;
  }
  /** Grant without asking (the host's own whole library for a guest with an add power, M12 D1b). */
  grant(asker: string, member: string) {
    this.g.set(WholeGrants.k(asker, member), 'on');
  }
  /** A member left: every pair it is in goes. */
  dropMember(m: string) {
    for (const k of [...this.g.keys()]) {
      const [a, b] = k.split('|');
      if (a === m || b === m) this.g.delete(k);
    }
  }
  /** Askers whose Whole for `member` is in `state`. */
  askers(member: string, state: WholeState): string[] {
    return [...this.g].filter(([k, v]) => v === state && k.split('|')[1] === member).map(([k]) => k.split('|')[0]);
  }
  clear() {
    this.g.clear();
  }
}
