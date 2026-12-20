/**
 * M13 WP-G (EDGE-CASES M12): two tabs of one member. A browser profile is ONE member (its key lives in IndexedDB), so a
 * second tab of the same session would fetch and play everything twice. One tab holds a Web Lock named after the room; another tab does not
 * connect at all, says so, and offers "Use this tab": the active tab hands over what a reload would have kept, leaves without
 * a goodbye (the membership stays), and the new tab comes back exactly like a reload.
 *
 * Loaded only with the session-library flag. No Web Locks (an old browser, or not a secure page): every tab may connect, as before.
 */
export type Handoff = Record<string, string>;
/** What the active tab answers: the data at once, and when it has disconnected (the lock goes then). */
export type HandOffFn = () => Promise<{ data: Handoff; closed: Promise<unknown> } | null>;
type LockApi = { request(name: string, opts: { ifAvailable?: boolean; steal?: boolean }, cb: (l: unknown) => Promise<unknown>): Promise<unknown> };
type Chan = { postMessage(d: unknown): void; onmessage: ((e: { data: unknown }) => void) | null; close(): void };
export type TabDeps = { locks: LockApi | null; channel: (name: string) => Chan | null; sleep: (ms: number) => Promise<void> };
export type TabClaim = { release(): void };
type Msg = { t: 'who' | 'active' | 'take' | 'handoff'; id: string; data?: Handoff | null };

const defaults = (): TabDeps => ({
  locks: typeof navigator !== 'undefined' && navigator.locks ? (navigator.locks as unknown as LockApi) : null,
  channel: (name) => (typeof BroadcastChannel === 'undefined' ? null : (new BroadcastChannel(name) as unknown as Chan)),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
});
const nameOf = (code: string) => `clearsky-music-jukebox-session:${code}`;
const newId = () => Math.floor(Math.random() * 1e15).toString(36);

/** Hold the lock until `release()`; null when another tab has it. `onLost`: another tab took it by force. */
function hold(d: TabDeps, name: string, steal: boolean, onLost: () => void): Promise<(() => void) | null> {
  if (!d.locks) return Promise.resolve(() => {});
  return new Promise((res) => {
    let let_go: () => void = () => {};
    let got = false;
    let released = false;
    const done = new Promise<void>((r) => (let_go = () => ((released = true), r())));
    d.locks!
      .request(name, steal ? { steal: true } : { ifAvailable: true }, (l) => {
        if (!l) return (res(null), Promise.resolve());
        got = true;
        res(let_go);
        return done;
      })
      .catch(() => (got ? !released && onLost() : res(null)));
  });
}

function serve(d: TabDeps, name: string, letGo: () => void, handOff: HandOffFn): TabClaim {
  const ch = d.channel(name);
  let over = false;
  const release = () => {
    if (over) return;
    over = true;
    if (ch) ((ch.onmessage = null), ch.close());
    letGo();
  };
  if (ch)
    ch.onmessage = (e) => {
      const m = e.data as Msg | null;
      if (over || !m) return;
      if (m.t === 'who') ch.postMessage({ t: 'active', id: m.id } satisfies Msg);
      else if (m.t === 'take')
        void handOff()
          .catch(() => null)
          .then(async (h) => {
            ch.postMessage({ t: 'handoff', id: m.id, data: h?.data ?? null } satisfies Msg);
            await h?.closed.catch(() => {});
            release();
          });
    };
  return { release };
}

/** Ask the active tab something; null when nobody answers in time. */
async function ask(d: TabDeps, name: string, t: 'who' | 'take', ms: number): Promise<Msg | null> {
  const ch = d.channel(name);
  if (!ch) return null;
  const id = newId();
  const got = new Promise<Msg>((res) => (ch.onmessage = (e) => (e.data as Msg | null)?.id === id && res(e.data as Msg)));
  ch.postMessage({ t, id } satisfies Msg);
  const m = await Promise.race([got, d.sleep(ms).then(() => null)]);
  ch.close();
  return m;
}

/**
 * Become the active tab of `code`, or null when another tab is. A reload can look like a second tab for a moment (the old
 * page lets its lock go a little later), so a held lock nobody answers for is tried again for `waitMs`.
 */
export async function claimTab(code: string, handOff: HandOffFn, onLost: () => void, waitMs = 2000, deps: TabDeps = defaults()): Promise<TabClaim | null> {
  const name = nameOf(code);
  for (let waited = 0; ; waited += 400) {
    const letGo = await hold(deps, name, false, onLost);
    if (letGo) return serve(deps, name, letGo, handOff);
    if (waited >= waitMs || (await ask(deps, name, 'who', 400))) return null;
  }
}

/** "Use this tab": the active tab hands over and disconnects; a tab that does not answer (frozen) loses the lock. */
export async function takeTab(code: string, handOff: HandOffFn, onLost: () => void, waitMs = 3000, deps: TabDeps = defaults()): Promise<{ claim: TabClaim; handoff: Handoff | null } | null> {
  const name = nameOf(code);
  const free = await hold(deps, name, false, onLost); // the other tab is gone meanwhile
  if (free) return { claim: serve(deps, name, free, handOff), handoff: null };
  const a = await ask(deps, name, 'take', waitMs);
  // It answered: give it up to 5 s to disconnect. No answer: take the lock.
  const tries = a ? 50 : 1;
  for (let i = 1; i <= tries; i++) {
    const letGo = await hold(deps, name, i === tries, onLost);
    if (letGo) return { claim: serve(deps, name, letGo, handOff), handoff: a?.data ?? null };
    await deps.sleep(100);
  }
  return null;
}
