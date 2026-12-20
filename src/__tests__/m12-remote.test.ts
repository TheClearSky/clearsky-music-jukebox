import { describe, expect, it } from 'vitest';
import { addUpNext, emptyQueue, moveUpcoming, queueRows, type QueueState } from '@/player/queue';
import {
  AckSchema, AnswerSchema, AskSchema, EditSchema, FIND_MAX, FindSchema, FoundSchema, PAGE_ROWS, PageReqSchema, QueueHeadSchema, REMOTE_MAX_CHARS, RowsSchema, RulesSchema, type RemoteRow,
} from '@/together/protocol';
import { applyHead, applyPage, editWords, emptyCache, findRows, firstMissing, loadedRun, newInAdded, pageOf, partCounts, planUndo, remoteRows, rowIndexOfKey, sameQueue, waitingOf, type InfoOf } from '@/together/remoteQueue';

const info: InfoOf = (id) => (id.startsWith('gone') ? null : { key: `k:${id}`, title: `Title ${id}`, artist: `Artist ${id}`, dur: 200.4 });
const q = (patch: Partial<QueueState> = {}): QueueState => ({ ...emptyQueue(), source: ['a', 'b', 'c', 'd'], current: 'a', remaining: ['b', 'c', 'd'], upNext: ['x', 'y'], forward: ['r'], ...patch });
const rowOf = (i: number, long = 0): RemoteRow => ({ key: `k${i}`, title: `T${i}${'x'.repeat(long)}`, artist: `A${i}${'y'.repeat(long)}`, dur: 100, part: 'list' });
const json = (x: unknown) => JSON.stringify(x).length;

describe('M12 remote playlist: rows', () => {
  it('Now, the replays, Added, the List; each song once; missing songs left out', () => {
    const rows = remoteRows(q({ remaining: ['b', 'gone1', 'c'] }), info, (id) => (id === 'y' ? 'Pocket' : undefined));
    expect(rows.map((r) => `${r.part}:${r.key}`)).toEqual(['now:k:a', 'again:k:r', 'added:k:x', 'added:k:y', 'list:k:b', 'list:k:c']);
    expect(rows[3].by).toBe('Pocket');
    expect(rows[0].dur).toBe(200);
    expect(partCounts(rows)).toEqual({ now: 1, again: 1, added: 2, list: 2 });
  });
  it('an ended list has no Now row', () => {
    expect(remoteRows(q({ ended: true, remaining: [], upNext: [], forward: [] }), info)).toEqual([]);
  });
});

describe('M12 remote playlist: paging under the relays cap', () => {
  const rows = Array.from({ length: 1000 }, (_, i) => rowOf(i));
  it('a page is at most 40 rows from `from`', () => {
    const p = pageOf(rows, 120, 40);
    expect(p).toHaveLength(PAGE_ROWS);
    expect(p[0].key).toBe('k120');
    expect(pageOf(rows, 990, 40)).toHaveLength(10);
    expect(pageOf(rows, 2000, 40)).toEqual([]);
  });
  it('long rows: fewer per page, and the message always fits (< 24 000 chars, relays take 64 KiB)', () => {
    const long = Array.from({ length: 100 }, (_, i) => rowOf(i, 280));
    const p = pageOf(long, 0, 40);
    expect(p.length).toBeGreaterThan(0);
    expect(p.length).toBeLessThan(40);
    const msg = { id: 1, rev: 3, from: 0, total: 100, rows: p };
    expect(json(msg)).toBeLessThanOrEqual(REMOTE_MAX_CHARS);
    expect(RowsSchema.safeParse(msg).success).toBe(true);
    // A worst-case row (every field at its cap) still goes alone.
    const worst = { key: 'k'.repeat(200), title: 'é'.repeat(300), artist: '"'.repeat(300), dur: 1, part: 'list' as const, by: 'n'.repeat(40) };
    expect(pageOf([worst, worst, worst], 0).length).toBeGreaterThanOrEqual(1);
  });
  it('the guest cache: a head starts a revision, pages fill it, an old revision is dropped', () => {
    let c = applyHead(emptyCache(), 4, 100, rows.slice(0, 40));
    expect(firstMissing(c)).toBe(40);
    expect(loadedRun(c)).toHaveLength(40);
    c = applyPage(c, 4, 40, 100, rows.slice(40, 80));
    expect(firstMissing(c)).toBe(80);
    expect(applyPage(c, 3, 80, 100, rows.slice(80, 100))).toBe(c);
    c = applyPage(c, 4, 80, 100, rows.slice(80, 100));
    expect(firstMissing(c)).toBe(-1);
    expect(loadedRun(c)).toHaveLength(100);
    // A new revision starts over from its head (the rest is asked for again as the list scrolls).
    const c2 = applyHead(c, 5, 90, rows.slice(0, 40));
    expect(c2.rev).toBe(5);
    expect(firstMissing(c2)).toBe(40);
    // The same revision's head again keeps what was loaded.
    expect(firstMissing(applyHead(c, 4, 100, rows.slice(0, 40)))).toBe(-1);
  });
});

describe('M12 search: the host library, at most 30, each once', () => {
  it('caps at 30, says there is more, marks songs already queued', () => {
    const ids = Array.from({ length: 50 }, (_, i) => `s${i}`);
    const r = findRows([...ids, 's1'], info, new Set(['k:s2']));
    expect(r.songs).toHaveLength(FIND_MAX);
    expect(r.more).toBe(true);
    expect(r.songs[2].queued).toBe(true);
    expect(r.songs[1].queued).toBeUndefined();
    expect(new Set(r.songs.map((s) => s.key)).size).toBe(30);
    expect(json({ id: 1, q: 'x', songs: r.songs, more: r.more })).toBeLessThanOrEqual(REMOTE_MAX_CHARS);
    expect(findRows(['s1', 'gone2'], info, new Set())).toEqual({ songs: [expect.objectContaining({ key: 'k:s1', part: 'lib' })], more: false });
  });
});

describe('M12 queue edits (D6 C: one copy; the move rule)', () => {
  it('rowIndexOfKey finds the one row of a song', () => {
    const s = q();
    expect(rowIndexOfKey(s, (id) => `k:${id}`, 'k:y')).toBe(2);
    expect(rowIndexOfKey(s, (id) => `k:${id}`, 'k:nope')).toBe(-1);
  });
  it('moveUpcoming moves inside its own part, clamped', () => {
    const s = q();
    const rows = queueRows(s);
    const kc = rows.findIndex((r) => r.id === 'c');
    expect(moveUpcoming(s, kc, -1).remaining).toEqual(['c', 'b', 'd']);
    expect(moveUpcoming(s, kc, -9).remaining).toEqual(['c', 'b', 'd']);
    expect(moveUpcoming(s, kc, 5).remaining).toEqual(['b', 'd', 'c']);
    const ky = rows.findIndex((r) => r.id === 'y');
    expect(moveUpcoming(s, ky, -1).upNext).toEqual(['y', 'x']);
    expect(moveUpcoming(s, ky, 1)).toBe(s); // already last in Added: nothing moves into the List
  });
  it('a guest add of a song already waiting moves it; the cap counts only new ones in Added', () => {
    const s = q();
    expect(newInAdded(s, ['x'])).toBe(0); // already in Added: moves
    expect(newInAdded(s, ['c'])).toBe(1); // from the List into Added
    expect(newInAdded(s, ['z', 'z'])).toBe(1); // new
    expect(newInAdded(s, ['a'])).toBe(0); // playing now
    const moved = addUpNext(s, ['c'], true);
    expect(moved.upNext).toEqual(['c', 'x', 'y']);
    expect(moved.remaining).toEqual(['b', 'd']);
  });
  it("a guest's waiting songs = its tagged songs still in Added", () => {
    expect(waitingOf(q(), new Map([['x', 'g'], ['y', 'k'], ['b', 'g']]), 'g')).toBe(1);
  });
});

describe('M12 Undo of a guest change (D5)', () => {
  const before = q();
  it('nothing changed since: the queue as it was', () => {
    const after = addUpNext(before, ['z'], true);
    expect(planUndo('next', after, { ...after }, ['z'])).toEqual({ kind: 'restore-queue' });
    expect(planUndo('remove', after, after, [])).toEqual({ kind: 'restore-queue' });
  });
  it('the queue moved on: an add takes out only its own songs; others cannot', () => {
    const after = addUpNext(before, ['z'], true);
    const later = addUpNext(after, ['w'], false);
    expect(planUndo('next', after, later, ['z'])).toEqual({ kind: 'up-next', upNext: ['x', 'y', 'w'] });
    expect(planUndo('move', after, later, [])).toEqual({ kind: 'cannot' });
  });
  it('Play now: back to the song before while the guest song still plays', () => {
    const after = { ...before, current: 'z' };
    expect(planUndo('now', after, { ...after, upNext: [] }, ['z'])).toEqual({ kind: 'restore-play' });
    expect(planUndo('now', after, { ...after, current: 'b' }, ['z'])).toEqual({ kind: 'cannot' });
  });
  it('sameQueue looks at the songs, not the object', () => {
    expect(sameQueue(before, { ...before })).toBe(true);
    expect(sameQueue(before, { ...before, upNext: ['y', 'x'] })).toBe(false);
  });
  it('the toast words', () => {
    expect(editWords('next', [{ title: 'Lagoon' }], 0)).toBe('added “Lagoon” · Play next');
    expect(editWords('next', [{ title: 'Lagoon' }], 1)).toBe('moved “Lagoon” up · Play next');
    expect(editWords('many', [{ title: 'a' }, { title: 'b' }], 0)).toBe('added 2 songs');
  });
});

describe('M12 protocol schemas', () => {
  const row = rowOf(1);
  it('accepts every new message', () => {
    expect(RulesSchema.safeParse({ v: 1, powers: ['P1', 'P3'], preset: 'custom', exception: false, cap: null, waiting: 0, asked: ['P5'], denied: [] }).success).toBe(true);
    expect(QueueHeadSchema.safeParse({ rev: 2, total: 1, label: 'All songs', counts: { now: 1, again: 0, added: 0, list: 0 }, head: [row] }).success).toBe(true);
    expect(PageReqSchema.safeParse({ id: 1, rev: 2, from: 40, count: 40 }).success).toBe(true);
    expect(FindSchema.safeParse({ id: 1, q: 'lagoon', mode: 'whole' }).success).toBe(true);
    expect(FoundSchema.safeParse({ id: 1, q: 'lagoon', songs: [{ ...row, part: 'lib', queued: true }], more: false }).success).toBe(true);
    expect(EditSchema.safeParse({ id: 1, op: 'move', keys: ['k1'], by: -1 }).success).toBe(true);
    expect(AskSchema.safeParse({ id: 1, power: 'P5', what: 'play “X” now', edit: { id: 0, op: 'now', keys: ['k1'] } }).success).toBe(true);
    expect(AnswerSchema.safeParse({ id: 1, power: 'P5', ok: true, applied: true }).success).toBe(true);
    expect(AckSchema.safeParse({ id: 1, ok: false, reason: 'cap' }).success).toBe(true);
    expect(AckSchema.safeParse({ id: 1, ok: false, reason: 'not-allowed', need: 'P5' }).success).toBe(true);
    expect(AckSchema.safeParse({ id: 1, ok: true, added: 1, moved: 0, playing: 0 }).success).toBe(true);
  });
  it('drops bad or unknown messages', () => {
    expect(EditSchema.safeParse({ id: 1, op: 'delete-library', keys: [] }).success).toBe(false);
    expect(EditSchema.safeParse({ id: 1, op: 'many', keys: Array.from({ length: 201 }, (_, i) => `k${i}`) }).success).toBe(false);
    expect(PageReqSchema.safeParse({ id: 1, rev: 0, from: 0, count: 41 }).success).toBe(false);
    expect(PageReqSchema.safeParse({ id: 1, rev: 0, from: -1, count: 10 }).success).toBe(false);
    expect(FindSchema.safeParse({ id: 1, q: '' }).success).toBe(false);
    expect(FindSchema.safeParse({ id: 1, q: 'x'.repeat(101) }).success).toBe(false);
    expect(FindSchema.safeParse({ id: 1, q: 'x', mode: 'everything' }).success).toBe(false);
    expect(FoundSchema.safeParse({ id: 1, q: 'x', songs: Array.from({ length: 31 }, (_, i) => rowOf(i)), more: true }).success).toBe(false);
    expect(RowsSchema.safeParse({ id: 1, rev: 0, from: 0, total: 1, rows: [{ ...row, part: 'elsewhere' }] }).success).toBe(false);
    expect(AskSchema.safeParse({ id: 1, power: 'root', what: 'x' }).success).toBe(false);
    expect(RulesSchema.safeParse({ v: 2, powers: [], preset: 'dj', exception: false, cap: null, waiting: 0, asked: [], denied: [] }).success).toBe(false);
    expect(AckSchema.safeParse({ id: 1, ok: false, reason: 'because' }).success).toBe(false);
  });
  it('a page over the size budget is refused by its schema', () => {
    const big = Array.from({ length: 40 }, (_, i) => rowOf(i, 290));
    expect(RowsSchema.safeParse({ id: 1, rev: 0, from: 0, total: 40, rows: big }).success).toBe(false);
  });
});
