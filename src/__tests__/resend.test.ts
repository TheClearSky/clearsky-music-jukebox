import { describe, expect, it } from 'vitest';
import { createOnce, kindOf } from '@/together/once';
import { answerKey, createAnswers, createResend, RESEND_MS, RESEND_TRIES } from '@/together/resend';

/**
 * ANALYSIS.md X1 "drop" (2026-12-22): a guest's press lost on the way did nothing. A model of both request paths: a guest
 * that resends the same copy until answered, a host with once.ts and the answers it sent, and a channel that loses the
 * messages we pick (by their send order, counting both directions).
 */
type Ctl = { id: number; op: string };
type Ack = { id: number; ok: boolean };
function run(presses: { at: number; op: string }[], drop: (n: number) => boolean, opts: { resend?: boolean } = {}) {
  let now = 0;
  const timers: { at: number; run: () => void; off?: boolean }[] = [];
  const schedule = (ms: number, f: () => void) => {
    const t = { at: now + ms, run: f };
    timers.push(t);
    return () => void ((t as { off?: boolean }).off = true);
  };
  let n = 0;
  const wire = (f: () => void) => !drop(n++) && schedule(60, f); // (60 ms on the way)
  // host
  const once = createOnce();
  const answers = createAnswers<Ack>();
  const applied: string[] = [];
  const toGuest = (a: Ack) => wire(() => onAck(a));
  const onCtl = (m: Ctl) => {
    const key = answerKey('g', 'p1', m.id);
    if (!once.take('g', 'p1', m.id, kindOf(m.op))) {
      const a = answers.get(key);
      return void (a && toGuest(a));
    }
    applied.push(m.op);
    const a = { id: m.id, ok: true };
    answers.keep(key, a);
    toGuest(a);
  };
  // guest
  const resend = createResend(schedule);
  const answered = new Set<number>();
  const onAck = (a: Ack) => (answered.add(a.id), resend.answered(a.id));
  let id = 0;
  for (const p of presses)
    schedule(p.at, () => {
      const m = { id: ++id, op: p.op };
      const out = () => wire(() => onCtl(m));
      out();
      if (opts.resend !== false) resend.sent(m.id, out);
    });
  for (let guard = 0; guard < 10_000; guard++) {
    timers.sort((a, b) => a.at - b.at);
    const t = timers.shift();
    if (!t) break;
    now = t.at;
    if (!t.off) t.run();
  }
  return { applied, answered, sent: n, open: resend.waiting(), endedAt: now };
}

describe('a lost request is sent again (resend.ts, ANALYSIS.md X1 drop)', () => {
  it('one press: whichever single message is lost (the press, an answer, a resend), it is applied once and answered', () => {
    for (let k = 0; k < 8; k++) {
      const r = run([{ at: 0, op: 'next' }], (n) => n === k);
      expect({ k, applied: r.applied, answered: [...r.answered], open: r.open }).toEqual({ k, applied: ['next'], answered: [1], open: 0 });
    }
  });
  it('the press and its first resend both lost: still applied once', () => {
    const r = run([{ at: 0, op: 'next' }], (n) => n === 0 || n === 1);
    expect(r.applied).toEqual(['next']);
    expect(r.answered.has(1)).toBe(true);
  });
  it('before the fix (no resend), a lost press did nothing', () => {
    expect(run([{ at: 0, op: 'next' }], (n) => n === 0, { resend: false }).applied).toEqual([]);
  });
  it('a press overtaken by a newer one of its kind stays out (pause lost, play arrives): the newer press wins', () => {
    const r = run([{ at: 0, op: 'pause' }, { at: 100, op: 'play' }], (n) => n === 0);
    expect(r.applied).toEqual(['play']);
    expect(r.open).toBe(0); // the guest gave up on the pause after its tries
    expect(r.endedAt).toBeLessThanOrEqual(100 + (RESEND_TRIES + 1) * RESEND_MS + 1000);
  });
  it('nothing lost: one copy each way, no resend at all', () => {
    const r = run([{ at: 0, op: 'next' }, { at: 500, op: 'prev' }], () => false);
    expect(r.applied).toEqual(['next', 'prev']);
    expect(r.sent).toBe(4);
  });
  it('a host that never answers: at most RESEND_TRIES more copies, then the guest stops', () => {
    const r = run([{ at: 0, op: 'next' }], () => true);
    expect(r.sent).toBe(1 + RESEND_TRIES);
    expect(r.open).toBe(0);
  });
});
