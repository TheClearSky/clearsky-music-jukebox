import { describe, expect, it } from 'vitest';
import { AckSchema, AnswerSchema, AskSchema, M12_CHANNELS, RulesSchema } from '@/together/protocol';

/** (2026-12-22, PROTO 4: the host's own queue as a guest's "remote playlist" is gone with the stream-only session; what
 *  stays here is the guest-power messages.) */
describe('M12 guest powers: the messages', () => {
  it('only rules, ask and answer are left', () => {
    expect(Object.values(M12_CHANNELS).sort()).toEqual(['jb.answer', 'jb.ask', 'jb.rules']);
  });
  it('accepts every message', () => {
    expect(RulesSchema.safeParse({ v: 1, powers: ['P1', 'P3'], preset: 'custom', exception: false, cap: null, waiting: 0, asked: ['P5'], denied: [] }).success).toBe(true);
    expect(AskSchema.safeParse({ id: 1, power: 'P5', what: 'play “X” now' }).success).toBe(true);
    expect(AnswerSchema.safeParse({ id: 1, power: 'P5', ok: true }).success).toBe(true);
    expect(AckSchema.safeParse({ id: 1, ok: false, reason: 'not-allowed', need: 'P5' }).success).toBe(true);
    expect(AckSchema.safeParse({ id: 1, ok: true }).success).toBe(true);
  });
  it('drops bad or unknown messages', () => {
    expect(AskSchema.safeParse({ id: 1, power: 'root', what: 'x' }).success).toBe(false);
    expect(AskSchema.safeParse({ id: 1, power: 'P5', what: 'x'.repeat(201) }).success).toBe(false);
    expect(RulesSchema.safeParse({ v: 2, powers: [], preset: 'dj', exception: false, cap: null, waiting: 0, asked: [], denied: [] }).success).toBe(false);
    expect(AckSchema.safeParse({ id: 1, ok: false, reason: 'because' }).success).toBe(false);
    expect(AckSchema.safeParse({ id: 1, ok: false, reason: 'cap' }).success).toBe(false); // (a queue edit's answer: gone)
  });
});
