import { describe, expect, it } from 'vitest';
import { createListeningSession, freshSession, sessionForPlay, SESSION_KEY, type ListeningSession, type SessionMode } from '@/player/session';
import { clearQueue, emptyQueue, next, playAgain, playAll, addUpNext, restOfQueue, queueView, type QueueState } from '@/player/queue';
import { queueSaveKeys, queueSaveName, saveQueueWith, sessionPlayed, type SaveQueueDeps } from '@/collections/saveQueue';
import { quickParse } from '@/chat/quick';
import { plan } from '@/chat/tools';
import type { ChatDeps } from '@/chat/deps';
import type { PlayRow } from '@/player/playLog';

/*
 * M11 WP1 + M11a: the listening session (persistent across reloads and gaps; the old gap rule behind
 * sessionRules.mode = 'gap'), Save queue as playlist (Rest of the queue / Everything this listening session; each song
 * once, first-played order), Clear queue / Start new session and their Undo. The player-level side (log rows carry the
 * stored session across a simulated reload) is in m11-wp1-player.test.ts.
 */
const MIN = 60_000;
const HOUR = 60 * MIN;

/** A storage that outlives a "reload" (a new store over the same map) and a clock the test moves. */
function world(mode: SessionMode = 'persistent') {
  const map = new Map<string, string>();
  const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
  const clock = { t: Date.UTC(2026, 11, 19, 20, 0) };
  const rules = { mode, gapMs: 10 * MIN, clearStartsNew: true };
  const load = () => createListeningSession(storage, () => clock.t, rules);
  return { map, storage, clock, rules, load };
}

describe('M11a: the listening session', () => {
  it('persists across a reload and any gap (persistent, the default)', () => {
    const w = world();
    let s = w.load();
    const a = s.forPlay();
    w.clock.t += 3 * MIN;
    s.ended();
    expect(s.forPlay()).toBe(a);
    // Reload (a new store over the same storage), then a 2-day gap.
    w.clock.t += 2 * 24 * HOUR;
    s = w.load();
    expect(s.get()?.id).toBe(a);
    expect(s.forPlay()).toBe(a);
    s.ended();
    w.clock.t += 45 * MIN;
    expect(s.forPlay()).toBe(a);
    expect(JSON.parse(w.map.get(SESSION_KEY)!).id).toBe(a);
  });

  it('the old rule behind the switch: a new session on every page load and after a 10-minute gap', () => {
    const w = world('gap');
    let s = w.load();
    const a = s.forPlay();
    s.ended();
    w.clock.t += 5 * MIN;
    expect(s.forPlay()).toBe(a); // under the gap
    s.ended();
    w.clock.t += 11 * MIN;
    const b = s.forPlay(); // over the gap
    expect(b).not.toBe(a);
    s.ended();
    w.clock.t += 1 * MIN;
    s = w.load(); // reload
    const c = s.forPlay();
    expect(c).not.toBe(b);
    expect(c).toBeGreaterThan(b);
  });

  it('starts only by Start new session (or Clear queue); Undo puts the one before back', () => {
    const w = world();
    const s = w.load();
    const a = s.forPlay();
    w.clock.t += 20 * MIN;
    const before = s.startNew();
    expect(before?.id).toBe(a);
    const b = s.get()!.id;
    expect(b).not.toBe(a);
    expect(s.get()!.startedAt).toBe(w.clock.t);
    expect(s.forPlay()).toBe(b);
    s.restore(before);
    expect(s.get()?.id).toBe(a);
    expect(w.load().get()?.id).toBe(a); // stored
  });

  it('ids always move on, even within the same millisecond; a broken record starts fresh', () => {
    const prev: ListeningSession = { v: 1, id: 1000, startedAt: 1000, lastEnd: 0 };
    expect(freshSession(1000, prev).id).toBe(1001);
    expect(sessionForPlay(null, 5, { mode: 'persistent', gapMs: 1, firstOnPage: true }).id).toBe(5);
    const w = world();
    w.map.set(SESSION_KEY, '{"id":"x"}');
    expect(w.load().get()).toBeNull();
  });
});

/* ---------------- the queue ---------------- */

const ids = (...n: string[]) => n.map((x) => `id-${x}`);
function playing(list: string[], at = 0): QueueState {
  let q = playAll(emptyQueue(), ids(...list), { shuffle: false, label: 'Mix' });
  for (let i = 0; i < at; i++) q = next(q, true);
  return q;
}

describe('M11a: Clear queue', () => {
  it('keeps Now and Played, clears Added by you, the replays and the List; then the queue ends after Now', () => {
    let q = playing(['A', 'B', 'C', 'D'], 1); // Now B, played A, Left C D
    q = addUpNext(q, ids('E'), true);
    const c = clearQueue(q);
    expect(c.current).toBe('id-B');
    expect(c.items.map((x) => x.id)).toEqual(['id-B']);
    expect(restOfQueue(c)).toEqual(['id-B']);
    expect(queueView(c).end.kind).toBe('stops');
    expect(c.origin).toBe('other');
    expect(c.label).toBe('Mix');
    const after = next(c, true);
    expect(after.ended).toBe(true);
    expect(after.current).toBe('id-B');
    // Play after the end plays Now again (not nothing).
    const again = playAgain(after);
    expect(again).not.toBe(after);
    expect(again.current).toBe('id-B');
    expect(again.ended).toBe(false);
  });

  it('Repeat all does not bring a cleared List back: the one song that is left repeats', () => {
    const q = { ...playing(['A', 'B', 'C']), repeat: 'all' as const };
    const n = next(clearQueue(q), true);
    expect([n.ended, n.current, n.items.length]).toEqual([false, 'id-A', 1]);
  });

  it('nothing to clear: the same state (the toast says so)', () => {
    const q = clearQueue(playing(['A', 'B']));
    expect(clearQueue(q)).toBe(q);
  });
});

describe('M11 WP1: Save queue as playlist', () => {
  // Queue ids -> songs. id-B2 is another copy (another folder) of song B.
  const keyOf = (id: string) => ({ 'id-A': 'a', 'id-B': 'b', 'id-B2': 'b', 'id-C': 'c', 'id-D': 'd', 'id-E': 'e' })[id];
  const S: ListeningSession = { v: 1, id: 500, startedAt: 100, lastEnd: 0 };
  const row = (trackKey: string, t0: number, session = 500) => ({ trackKey, t0, session });

  it('rest of the queue: Now and everything after it, in queue order, each song once', () => {
    let q = playing(['A', 'B', 'C', 'D'], 1); // Now B
    q = addUpNext(q, ids('E', 'B2'), true); // Added by you: E, B2 (B2 = song B again)
    expect(restOfQueue(q)).toEqual(['id-B', 'id-E', 'id-B2', 'id-C', 'id-D']);
    expect(queueSaveKeys('rest', { queue: q, keyOf })).toEqual(['b', 'e', 'c', 'd']);
  });

  it('everything this session: played first (first-played order, each once), then the rest', () => {
    const q = playing(['A', 'B', 'C', 'D'], 2); // Now C, Left D
    const rows = [row('a', 300), row('x', 200, 499) /* another session */, row('e', 150), row('a', 400), row('b', 350), row('c', 50) /* before this session began */];
    const played = sessionPlayed(rows, S);
    expect(played).toEqual(['e', 'a', 'b']);
    expect(queueSaveKeys('session', { queue: q, keyOf, played })).toEqual(['e', 'a', 'b', 'c', 'd']);
    // A played song no longer in the library is left out.
    expect(queueSaveKeys('session', { queue: q, keyOf, played, known: new Set(['a', 'b', 'c', 'd']) })).toEqual(['a', 'b', 'c', 'd']);
    expect(sessionPlayed(rows, null)).toEqual([]);
  });

  it('the name: "Queue, 19 Dec" in the browser’s date style, (2) when taken', () => {
    const d = new Date(2026, 11, 19, 21, 4);
    expect(queueSaveName(d, new Set(), 'en-GB')).toBe('Queue, 19 Dec');
    expect(queueSaveName(d, new Set(), 'en-US')).toBe('Queue, Dec 19');
    expect(queueSaveName(d, new Set(['Queue, 19 Dec', 'Queue, 19 Dec (2)']), 'en-GB')).toBe('Queue, 19 Dec (3)');
  });

  function deps(q: QueueState, rows: Pick<PlayRow, 'trackKey' | 't0' | 'session'>[], names: string[] = []) {
    const made: { name: string; keys: string[] }[] = [];
    const tracks = ['A', 'B', 'C', 'D', 'E'].map((n) => ({ trackKey: n.toLowerCase(), folderId: 'f', fileKey: n }));
    const d: SaveQueueDeps = {
      queue: () => q,
      // trackId = folderId \0 fileKey; the queue here uses ids "id-X", so map them through a library of the same ids.
      tracks: () => tracks,
      session: () => S,
      rows: async () => rows as PlayRow[],
      playlistNames: () => names,
      createPlaylist: async (name, keys) => (made.push({ name, keys }), { id: `p${made.length}`, name }),
      now: () => new Date(2026, 11, 19, 21, 4),
    };
    return { d, made };
  }
  const lib = (...n: string[]) => n.map((x) => `f\u0000${x}`);

  it('saves at once under the default name, each song once; null when there is nothing', async () => {
    const q = playAll(emptyQueue(), lib('B', 'C', 'D'), { shuffle: false, label: 'Mix' }); // Now B, Left C D
    const { d, made } = deps(q, [row('a', 200), row('b', 250), row('a', 300)]);
    const rest = await saveQueueWith(d, 'rest');
    expect(made[0].keys).toEqual(['b', 'c', 'd']);
    expect(rest?.count).toBe(3);
    expect(rest?.name).toMatch(/^Queue, /);
    const all = await saveQueueWith(d, 'session', '  Late set  ');
    expect(made[1]).toEqual({ name: 'Late set', keys: ['a', 'b', 'c', 'd'] });
    expect(all?.count).toBe(4);
    // A second press makes no copy of the same songs; a name of one's own does.
    d.playlists = () => made.map((m, i) => ({ id: `p${i + 1}`, name: m.name, items: m.keys }));
    expect(await saveQueueWith(d, 'rest')).toEqual({ id: 'p1', name: made[0].name, count: 3, already: true });
    expect(made).toHaveLength(2);
    expect((await saveQueueWith(d, 'rest', 'Mine'))?.already).toBeUndefined();
    expect(made).toHaveLength(3);
    const empty = deps(emptyQueue(), []);
    expect(await saveQueueWith(empty.d, 'session')).toBeNull();
    expect(empty.made).toEqual([]);
  });
});

describe('M11 WP1: the chat', () => {
  const ui = (text: string) => quickParse(text)?.calls.map((c) => `${c.name} ${JSON.stringify(c.args)}`).join(' + ') ?? null;
  it('"save this queue as <name>" and friends', () => {
    expect(ui('save this queue as Late Night')).toBe('savePlaylist {"name":"Late Night","from":"queue"}');
    expect(ui('save the queue')).toBe('savePlaylist {"from":"queue"}');
    expect(ui('save the queue as a playlist')).toBe('savePlaylist {"from":"queue"}');
    expect(ui('save everything this session as a playlist called Night Drive')).toBe('savePlaylist {"name":"Night Drive","from":"session"}');
    expect(ui('save this listening session')).toBe('savePlaylist {"from":"session"}');
    // The temporary-playlist save is unchanged.
    expect(ui('save that playlist as Late Night')).toBe('savePlaylist {"name":"Late Night"}');
    expect(ui('show the queue')).toBe('panel {"panel":"queue","action":"open"}');
  });

  it('the tool saves through deps.saveQueue and offers Open it', async () => {
    const got: string[] = [];
    const d = {
      player: () => ({ current: null, position: 0, duration: 0, playing: false, upNext: [], listLabel: '', shuffle: false }),
      log: () => {},
      saveQueue: async (scope: 'rest' | 'session', name?: string) => (got.push(`${scope} ${name ?? '-'}`), { id: 'p9', name: name ?? 'Queue, 19 Dec', count: 7 }),
    } as unknown as ChatDeps;
    const r = await plan({ name: 'savePlaylist', args: { from: 'session' } }, d, { temp: null });
    expect(got).toEqual(['session -']);
    expect(r.kind).toBe('reply');
    if (r.kind === 'reply') {
      expect(r.text).toContain('“Queue, 19 Dec”');
      expect(r.text).toContain('7 songs');
      expect(r.follow?.[0].call).toEqual({ name: 'openPlaylist', args: { playlist: 'Queue, 19 Dec' } });
    }
    const none = await plan({ name: 'savePlaylist', args: { from: 'queue' } }, { ...d, saveQueue: async () => null } as ChatDeps, { temp: null });
    expect(none).toEqual({ kind: 'reply', text: 'Nothing is in the queue to save yet.' });
    const off = await plan({ name: 'savePlaylist', args: { from: 'queue' } }, { ...d, saveQueue: undefined } as ChatDeps, { temp: null });
    expect(off.kind).toBe('error');
  });
});
