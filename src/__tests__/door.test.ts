import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/proto/kit', () => ({ toast: () => {} }));
const { door, DoorShut, fetchAll, fileOf, needs } = await import('@/lib/door');

const js = (code: string) => new Response(code, { headers: { 'content-type': 'text/javascript' } });
const A = 'http://x/assets/';

afterEach(() => void vi.useRealTimers());

describe('a door', () => {
  it('does not wait without end for a line that says nothing; one that is slow and still brings something is waited for', async () => {
    vi.useFakeTimers();
    let why = '';
    const shut = (e: unknown) => void (why = e instanceof DoorShut ? e.why : 'other');
    let signal: AbortSignal | undefined;
    void fetchAll(`${A}d-1.js`, new Set(), (_, s) => ((signal = s), new Promise(() => {}))).catch(shut);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(why).toBe('');
    await vi.advanceTimersByTimeAsync(2000);
    expect([why, signal!.aborted]).toEqual(['net', true]);
    // (it began to come, and then stopped)
    why = '';
    const body = (every: number, parts: string[], ends: boolean) => new ReadableStream({ async pull(c) { const x = parts.shift(); if (!x) return ends ? c.close() : new Promise<void>(() => {}); await new Promise((r) => setTimeout(r, every)); c.enqueue(new TextEncoder().encode(x)); } });
    const as = (b: ReadableStream) => async () => new Response(b, { headers: { 'content-type': 'text/javascript' } });
    void fetchAll(`${A}d-1.js`, new Set(), as(body(10, ['a'], false))).catch(shut);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(why).toBe('net');
    why = '';
    const slow = fetchAll(`${A}d-1.js`, new Set(), as(body(10_000, ['a', 'b', 'c', 'd'], true))).then(() => void (why = 'open'), shut);
    await vi.advanceTimersByTimeAsync(45_000);
    await slow;
    expect(why).toBe('open');
  });
  it('that hung is asked for again by the next press', async () => {
    vi.useFakeTimers();
    let asks = 0, why = '';
    const d = door(() => (++asks, asks === 1 ? new Promise<number>(() => {}) : Promise.resolve(7)));
    vi.stubGlobal('document', { querySelectorAll: () => [] });
    vi.stubGlobal('navigator', { onLine: true });
    d.get().catch((e: { why: string }) => (why = e.why));
    await vi.advanceTimersByTimeAsync(61_000);
    expect(why).toBe('net');
    expect(await d.get()).toBe(7);
    vi.unstubAllGlobals();
  });
  it('reads its file from what the build writes, and nothing from the dev server', () => {
    expect(fileOf('()=>me(()=>import("./recap.door-C0I0skqx.js"),__vite__mapDeps([47,1]))')).toBe('./recap.door-C0I0skqx.js');
    expect(fileOf('() => import("/src/recap/session/recap.door.tsx")')).toBeNull();
  });
  it('finds what a file loads at once, not what it loads later', () => {
    expect(needs('import{a as b}from"./index-1.js";import"./side-2.js";export{c}from"./x-3.js";const l=()=>import("./later-4.js")')).toEqual(['./index-1.js', './side-2.js', './x-3.js']);
  });
  it('fetches every file once before anything runs, without those the page has', async () => {
    const files: Record<string, string> = { 'd-1.js': 'import"./a-1.js";import"./page-1.js"', 'a-1.js': 'import"./b-1.js"', 'b-1.js': 'import"./a-1.js"' };
    const asked: string[] = [];
    await fetchAll(`${A}d-1.js`, new Set([`${A}page-1.js`]), async (u) => (asked.push(u.slice(A.length)), js(files[u.slice(A.length)])));
    expect(asked).toEqual(['d-1.js', 'a-1.js', 'b-1.js']);
  });
  it('says why it is shut: no line, or a file that is gone (also when a page comes in its place)', async () => {
    const why = (get: (u: string) => Promise<Response>) => fetchAll(`${A}d-1.js`, new Set(), get).then(() => 'open', (e) => (e instanceof DoorShut ? e.why : 'other'));
    expect(await why(async () => { throw new TypeError('Failed to fetch'); })).toBe('net');
    expect(await why(async () => new Response('', { status: 404 }))).toBe('gone');
    expect(await why(async () => new Response('<html>', { headers: { 'content-type': 'text/html' } }))).toBe('gone');
    expect(await why(async (u) => (/d-1/.test(u) ? js('import"./a-1.js"') : Promise.reject(new TypeError('x'))))).toBe('net');
  });
});
