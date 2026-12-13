import { describe, expect, it } from 'vitest';
import { formatDuration } from '@/lib/format';

describe('formatDuration', () => {
  it('formats a typical track as m:ss', () => {
    expect(formatDuration(187_400)).toBe('3:07');
    expect(formatDuration(59_999)).toBe('0:59');
  });
  it('formats an hour and over as h:mm:ss', () => {
    expect(formatDuration(3_725_000)).toBe('1:02:05');
  });
  it('formats a day and over as hours and minutes (listening totals)', () => {
    expect(formatDuration(52.5 * 3600 * 1000)).toBe('52 h 30 min');
    expect(formatDuration(48 * 3600 * 1000)).toBe('48 h');
  });
  it('reads bad input as zero', () => {
    expect(formatDuration(-5)).toBe('0:00');
    expect(formatDuration(Number.NaN)).toBe('0:00');
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('0:00');
  });
});
