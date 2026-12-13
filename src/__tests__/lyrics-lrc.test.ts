import { describe, expect, it } from 'vitest';
import { isLrc, lineAt, lrcTime, parseLrc, toLrc, wordProgress } from '@/lyrics/lrc';
import { parseLyricsfile } from '@/lyrics/lyricsfile';
import { lyricsFromNative, syltToLrc } from '@/lyrics/embedded';

// Real-shaped samples (the shapes LRCLIB, lrcget, foobar2000 and Musixmatch-style exports write), original text.
const LRCLIB_STYLE = `[00:27.39]Lanterns on the water \n[00:30.18]Carry every name we know \n[00:32.87]\n[00:33.10]Hold the light a little longer `;
const HEADER_MULTI = `﻿[ti:Paper Boats]\r\n[ar:The Demo Choir]\r\n[al:Night Market]\r\n[length: 03:20]\r\n[offset:+500]\r\n[by:someone]\r\n\r\n[00:10.00][01:10.00]Fold it once, fold it twice\r\n[00:20.50]Send it down the river\r\n[01:00.00]Bridge line\r\n`;
const ENHANCED = `[00:12.40]<00:12.40>Fold <00:12.90>it <00:13.20>once<00:14.00>\n[00:14.50]<00:14.50>Send <00:15.00>it <00:15.40>down\n[00:17.00]plain line after`;
const ODD = `[1:02.5]one decimal\n[01:02:03.25]with hours\n[00:05:10]colon fraction\n[00:07]no fraction\nnot a timed line\n[00:08.123]three digits`;

describe('LRC parser', () => {
  it('detects LRC', () => {
    expect(isLrc(LRCLIB_STYLE)).toBe(true);
    expect(isLrc('just some words\nand more')).toBe(false);
    expect(isLrc('[Chorus]\nla la')).toBe(false); // a section label is not a timestamp
    expect(isLrc(null)).toBe(false);
  });

  it('reads LRCLIB-style synced lyrics, keeping empty pause lines', () => {
    const { lines, hasWords } = parseLrc(LRCLIB_STYLE);
    expect(hasWords).toBe(false);
    expect(lines.map((l) => l.text)).toEqual(['Lanterns on the water', 'Carry every name we know', '', 'Hold the light a little longer']);
    expect(lines[0].t).toBeCloseTo(27.39);
    expect(lines[0].end).toBeCloseTo(30.18);
    expect(lines[3].end).toBeNull();
  });

  it('header tags, BOM, CRLF, offset and multiple timestamps per line', () => {
    const { lines, meta } = parseLrc(HEADER_MULTI);
    expect(meta).toMatchObject({ ti: 'Paper Boats', ar: 'The Demo Choir', al: 'Night Market', offsetMs: 500 });
    // +500 ms offset: every line 0.5 s sooner; the repeated line appears at both times, sorted.
    expect(lines.map((l) => [l.t, l.text])).toEqual([
      [9.5, 'Fold it once, fold it twice'],
      [20, 'Send it down the river'],
      [59.5, 'Bridge line'],
      [69.5, 'Fold it once, fold it twice'],
    ]);
  });

  it('negative offset shifts later', () => {
    expect(parseLrc('[offset:-250]\n[00:01.00]a').lines[0].t).toBeCloseTo(1.25);
  });

  it('enhanced word tags, with a closing time and a plain line after', () => {
    const { lines, hasWords } = parseLrc(ENHANCED);
    expect(hasWords).toBe(true);
    expect(lines[0].text).toBe('Fold it once');
    expect(lines[0].words!.map((w) => [w.t, w.end, w.text.trim()])).toEqual([
      [12.4, 12.9, 'Fold'],
      [12.9, 13.2, 'it'],
      [13.2, 14, 'once'],
    ]);
    // no closing tag: the last word ends where the next line starts
    expect(lines[1].words!.at(-1)!.end).toBe(17);
    expect(lines[2].words).toBeNull();
    expect(wordProgress(lines[0].words![0], 12.65)).toBeCloseTo(0.5);
    expect(wordProgress(lines[0].words![0], 12)).toBe(0);
    expect(wordProgress(lines[0].words![0], 13)).toBe(1);
  });

  it('odd but real timestamp spellings; untimed lines dropped', () => {
    const { lines } = parseLrc(ODD);
    expect(lines.map((l) => [Number(l.t.toFixed(3)), l.text])).toEqual([
      [5.1, 'colon fraction'],
      [7, 'no fraction'],
      [8.123, 'three digits'],
      [62.5, 'one decimal'],
      [3723.25, 'with hours'],
    ]);
  });

  it('round-trips through toLrc (the cache format), words included', () => {
    const a = parseLrc(ENHANCED).lines;
    const b = parseLrc(toLrc(a)).lines;
    expect(b.map((l) => l.text)).toEqual(a.map((l) => l.text));
    expect(b[0].words!.map((w) => w.t)).toEqual(a[0].words!.map((w) => w.t));
    expect(lrcTime(83.456)).toBe('01:23.46');
  });

  it('lineAt finds the playing line', () => {
    const { lines } = parseLrc(LRCLIB_STYLE);
    expect(lineAt(lines, 0)).toBe(-1);
    expect(lineAt(lines, 27.39)).toBe(0);
    expect(lineAt(lines, 31)).toBe(1);
    expect(lineAt(lines, 999)).toBe(3);
  });
});

// The shape LRCLIB's lyricsfile has (measured 2026-12-12), original words.
const LYRICSFILE = `version: "1.0"
metadata:
  title: Paper Boats
  artist: The Demo Choir
  duration_ms: 200040
lines:
- text: "Fold it once "
  start_ms: 27395
  end_ms: 28960
  words:
  - text: "Fold "
    start_ms: 27395
    end_ms: 27549
  - text: it
    start_ms: 27549
    end_ms: 27740
  - text: " once "
    start_ms: 27740
    end_ms: 28960
- text: 'Don''t let go '
  start_ms: 30189
  end_ms: 32529
  words:
  - text: "Don't "
    start_ms: 30189
    end_ms: 30396
  - text: "let go \\u2014 "
    start_ms: 30396
    end_ms: 32529
`;

describe('LRCLIB lyricsfile', () => {
  it('reads lines and words', () => {
    const lines = parseLyricsfile(LYRICSFILE)!;
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ t: 27.395, end: 28.96, text: 'Fold it once' });
    expect(lines[0].words!.map((w) => w.text)).toEqual(['Fold ', 'it', ' once ']);
    expect(lines[1].text).toBe("Don't let go");
    expect(lines[1].words![1].text).toBe('let go — ');
    expect(parseLrc(toLrc(lines)).lines[1].words![0].t).toBeCloseTo(30.19, 2);
  });
  it('returns null for anything else', () => {
    expect(parseLyricsfile(null)).toBeNull();
    expect(parseLyricsfile('version: "1.0"\nmetadata:\n  title: x\n')).toBeNull();
  });
});

describe('embedded lyrics tags', () => {
  it('SYLT per line (ms) becomes LRC', () => {
    const native = { 'ID3v2.4': [{ id: 'SYLT', value: { timeStampFormat: 2, syncText: [{ text: 'First line', timestamp: 1000 }, { text: 'Second line', timestamp: 3500 }] } }] };
    const { synced } = lyricsFromNative(native);
    expect(parseLrc(synced!).lines.map((l) => [l.t, l.text])).toEqual([[1, 'First line'], [3.5, 'Second line']]);
  });
  it('SYLT per syllable (line breaks start lines) becomes word-timed LRC', () => {
    const lrc = syltToLrc([{ text: 'Fold ', timestamp: 1000 }, { text: 'it', timestamp: 1400 }, { text: '\nSend ', timestamp: 3000 }, { text: 'it', timestamp: 3300 }]);
    const { lines } = parseLrc(lrc);
    expect(lines.map((l) => l.text)).toEqual(['Fold it', 'Send it']);
    expect(lines[1].words!.map((w) => w.t)).toEqual([3, 3.3]);
  });
  it('Vorbis LYRICS holding LRC is synced; USLT text is plain; frame-number SYLT is ignored', () => {
    const native = {
      vorbis: [{ id: 'LYRICS', value: '[00:01.00]<00:01.00>a <00:01.50>b' }],
      'ID3v2.3': [
        { id: 'USLT', value: { text: 'plain words\nmore words' } },
        { id: 'SYLT', value: { timeStampFormat: 1, syncText: [{ text: 'x', timestamp: 44 }] } },
        { id: 'TIT2', value: 'title' },
      ],
    };
    const r = lyricsFromNative(native);
    expect(parseLrc(r.synced!).hasWords).toBe(true);
    expect(r.plain).toBe('plain words\nmore words');
  });
});
