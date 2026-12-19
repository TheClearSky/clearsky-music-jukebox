import { describe, expect, it } from 'vitest';
import { formatDuration, formatLibraryLength } from '@/lib/format';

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

// M14 (2026-12-19): the title card's kicker said "1 hours" and, under an hour, "0 hours".
describe('formatLibraryLength', () => {
  it('says minutes under an hour', () => {
    expect(formatLibraryLength(45 * 60_000)).toBe('45 min');
    expect(formatLibraryLength(29_000)).toBe('0 min');
    expect(formatLibraryLength(31_000)).toBe('1 min');
  });
  it('says "1 hour" for one, "N hours" from two', () => {
    expect(formatLibraryLength(59.6 * 60_000)).toBe('1 hour');
    expect(formatLibraryLength(4000 * 1000)).toBe('1 hour');
    expect(formatLibraryLength(89 * 60_000)).toBe('1 hour');
    expect(formatLibraryLength(90 * 60_000)).toBe('2 hours');
    expect(formatLibraryLength(700 * 3_600_000)).toBe('700 hours');
  });
  it('reads bad input as 0 min', () => {
    expect(formatLibraryLength(-5)).toBe('0 min');
    expect(formatLibraryLength(Number.NaN)).toBe('0 min');
  });
});
