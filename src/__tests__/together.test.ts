import { describe, expect, it } from 'vitest';
import { isRoomCode, parseRoomInput } from '@theclearsky/easy-peer-room';
import { parseLrc } from '@/lyrics/lrc';
import { chooseLyrics } from '@/lyrics/sources';
import { AVATAR_INKS, codeKind, contrastRatio, controlDecision, deriveView, estimateDelay, heardPosition, inviteLinkFor, lyricAt, median, relayHosts, resample, shareLyrics, startCode, statsDelay, type ViewInput } from '@/together/model';
import { AckSchema, ControlSchema, CoverSchema, EnvSchema, LYRICS_MAX_CHARS, LyricsSchema, NowSchema, type NowMessage } from '@/together/protocol';

const now = (patch: Partial<NowMessage> = {}): NowMessage => ({
  v: 1,
  seq: 1,
  track: { id: 'k1', title: 'Song', artist: 'Artist', durationSec: 200, tint: { accent: '#e9c46a', deep: '#1a1450' } },
  playing: true,
  position: 10,
  at: 1_000_000,
  rate: 1,
  upNext: [{ title: 'Next', artist: 'A' }],
  sections: [{ label: 'chorus', name: 'Chorus', start: 30, end: 60 }],
  allowControl: true,
  host: 'Ravi',
  ...patch,
});

describe('together: message schemas', () => {
  it('accepts a full now-playing message and nothing playing', () => {
    expect(NowSchema.safeParse(now()).success).toBe(true);
    expect(NowSchema.safeParse(now({ track: null, playing: false, upNext: [], sections: [] })).success).toBe(true);
  });
  it('rejects bad now-playing messages', () => {
    expect(NowSchema.safeParse({ ...now(), v: 2 }).success).toBe(false);
    expect(NowSchema.safeParse(now({ position: -1 })).success).toBe(false);
    expect(NowSchema.safeParse(now({ rate: 9 })).success).toBe(false);
    expect(NowSchema.safeParse(now({ upNext: Array.from({ length: 9 }, () => ({ title: 't', artist: 'a' })) })).success).toBe(false);
    expect(NowSchema.safeParse(now({ host: 'x'.repeat(41) })).success).toBe(false);
  });
  it('control requests: known actions only, seek seconds in range', () => {
    expect(ControlSchema.safeParse({ id: 1, action: 'seek', sec: 42 }).success).toBe(true);
    expect(ControlSchema.safeParse({ id: 1, action: 'next' }).success).toBe(true);
    expect(ControlSchema.safeParse({ id: 1, action: 'delete-library' }).success).toBe(false);
    expect(ControlSchema.safeParse({ id: 1, action: 'seek', sec: -3 }).success).toBe(false);
    expect(AckSchema.safeParse({ id: 1, ok: false, reason: 'not-allowed' }).success).toBe(true);
  });
  it('cover: only a small image data URL', () => {
    expect(CoverSchema.safeParse({ id: 'k', url: 'data:image/jpeg;base64,AAAA' }).success).toBe(true);
    expect(CoverSchema.safeParse({ id: 'k', url: null }).success).toBe(true);
    expect(CoverSchema.safeParse({ id: 'k', url: 'https://evil.example/x.png' }).success).toBe(false);
    expect(CoverSchema.safeParse({ id: 'k', url: 'data:image/svg+xml;base64,AAAA' }).success).toBe(false);
    expect(CoverSchema.safeParse({ id: 'k', url: 'data:image/jpeg;base64,' + 'A'.repeat(24_000) }).success).toBe(false);
  });
  it('envelope frames stay small', () => {
    expect(EnvSchema.safeParse({ t0: 1, step: 20, v: Array(100).fill(10) }).success).toBe(true);
    expect(EnvSchema.safeParse({ t0: 1, step: 20, v: Array(401).fill(10) }).success).toBe(false);
    expect(JSON.stringify({ t0: Date.now(), step: 20, v: Array(105).fill(255) }).length).toBeLessThan(1000);
  });
});

const input = (p: Partial<ViewInput>): ViewInput => ({
  role: 'host',
  status: { kind: 'in-room' },
  me: 'H',
  owner: 'H',
  members: [{ id: 'H', name: 'Ravi' }],
  online: new Set(['H']),
  requests: [],
  direct: new Set(),
  hostId: null,
  seenHost: false,
  hostLeft: false,
  guestsSeen: new Set(),
  ...p,
});

describe('together: state reducer (deriveView)', () => {
  it('idle before anything', () => expect(deriveView(input({ role: 'none', status: { kind: 'idle' } })).kind).toBe('idle'));
  it('host: its own ended room is idle', () => expect(deriveView(input({ status: { kind: 'ended' } })).kind).toBe('idle'));
  it('host: starting, waiting, knock, live direct / no path, reconnecting, back to waiting when the guest leaves', () => {
    expect(deriveView(input({ status: { kind: 'connecting' } })).kind).toBe('starting');
    expect(deriveView(input({})).kind).toBe('waiting');
    const knock = deriveView(input({ requests: [{ memberId: 'G', name: 'Asha' }] }));
    expect(knock.kind).toBe('waiting');
    expect(knock.requests).toEqual([{ id: 'G', name: 'Asha' }]);
    const both = [{ id: 'H', name: 'Ravi' }, { id: 'G', name: 'Asha' }];
    const d = deriveView(input({ members: both, online: new Set(['H', 'G']), direct: new Set(['G']) }));
    expect([d.kind, d.direct, d.peer?.name]).toEqual(['live', true, 'Asha']);
    expect(deriveView(input({ members: both, online: new Set(['H', 'G']) })).direct).toBe(false);
    expect(deriveView(input({ members: both, guestsSeen: new Set(['G']) })).kind).toBe('reconnecting');
    expect(deriveView(input({ members: [both[0]], guestsSeen: new Set(['G']) })).kind).toBe('waiting');
  });
  it('guest: joining, asking, live, reconnecting, host left (ended by the host, or ownership moved), refused', () => {
    const g = (p: Partial<ViewInput>) => deriveView(input({ role: 'guest', me: 'G', owner: 'H', hostId: 'H', members: [{ id: 'H', name: 'Ravi' }, { id: 'G', name: 'Asha' }], ...p }));
    expect(g({ status: { kind: 'connecting' } }).kind).toBe('joining');
    expect(g({ status: { kind: 'waiting', heard: 0 } }).kind).toBe('joining');
    expect(g({ status: { kind: 'waiting', heard: 1 } }).kind).toBe('asking');
    const l = g({ online: new Set(['H', 'G']), direct: new Set(['H']) });
    expect([l.kind, l.direct, l.peer?.name]).toEqual(['live', true, 'Ravi']);
    expect(g({ online: new Set(['G']), seenHost: true }).kind).toBe('reconnecting');
    expect(g({ online: new Set(['G']), seenHost: false }).kind).toBe('joining');
    expect(g({ hostLeft: true, online: new Set(['H', 'G']) }).kind).toBe('host-left');
    expect(g({ owner: 'G', online: new Set(['G']) }).kind).toBe('host-left');
    // leave({ end: true }) from the host: the guest's status becomes 'ended'.
    const ended = g({ status: { kind: 'ended' } });
    expect([ended.kind, ended.peer?.name]).toEqual(['host-left', 'Ravi']);
    expect(g({ status: { kind: 'rejected', reason: 'timeout' } }).reason).toBe('timeout');
    expect(g({ status: { kind: 'rejected', reason: 'rejected' } }).reason).toBe('rejected');
    expect(g({ status: { kind: 'kicked' } }).reason).toBe('kicked');
    expect(g({ status: { kind: 'error', message: 'boom' } }).message).toBe('boom');
  });
});

describe('together: control permission', () => {
  const ctx = { allowControl: true, from: 'G', host: 'H', members: ['H', 'G'], hasTrack: true };
  it('an admitted guest may control while allowed', () => expect(controlDecision({ id: 1, action: 'toggle' }, ctx)).toEqual({ ok: true }));
  it('refused when the host turns guest control off', () => expect(controlDecision({ id: 1, action: 'next' }, { ...ctx, allowControl: false })).toEqual({ ok: false, reason: 'not-allowed' }));
  it('refused for someone who is not a member, or the host itself', () => {
    expect(controlDecision({ id: 1, action: 'play' }, { ...ctx, from: 'X' })).toEqual({ ok: false, reason: 'not-allowed' });
    expect(controlDecision({ id: 1, action: 'play' }, { ...ctx, from: 'H' })).toEqual({ ok: false, reason: 'not-allowed' });
  });
  it('seek needs a time; nothing loaded only allows next', () => {
    expect(controlDecision({ id: 1, action: 'seek' }, ctx)).toEqual({ ok: false, reason: 'bad-request' });
    expect(controlDecision({ id: 1, action: 'play' }, { ...ctx, hasTrack: false })).toEqual({ ok: false, reason: 'nothing-loaded' });
    expect(controlDecision({ id: 1, action: 'next' }, { ...ctx, hasTrack: false })).toEqual({ ok: true });
  });
});

describe('together: progress on the guest', () => {
  it('moves on by host time minus the stream delay, at the playback rate', () => {
    const n = now();
    expect(heardPosition(n, n.at + 5000, 0)).toBeCloseTo(15);
    expect(heardPosition(n, n.at + 5000, 250)).toBeCloseTo(14.75);
    expect(heardPosition({ ...n, rate: 0.85 }, n.at + 10_000, 0)).toBeCloseTo(18.5);
  });
  it('stands still when paused and stays inside the song', () => {
    expect(heardPosition({ ...now(), playing: false }, 1e12, 0)).toBe(10);
    expect(heardPosition(now(), now().at + 1e9, 0)).toBe(200);
    expect(heardPosition(now(), now().at - 60_000, 0)).toBe(0);
  });
});

describe('together: measured stream delay', () => {
  // A beat-like but irregular envelope, so only one lag lines up.
  const env = (t: number) => 120 + 80 * Math.sin(t / 97) * Math.sin(t / 333) + 40 * Math.sin(t / 41 + Math.sin(t / 700));
  const build = (delay: number, offset: number, jitter = 0) => {
    const hostSamples = Array.from({ length: 300 }, (_, i) => {
      const t = 10_000 + i * 25 + (jitter ? ((i * 7919) % 11) - 5 : 0);
      return { t, v: env(t) };
    });
    // The guest's clock runs `offset` ms behind the host's; it hears each sound `delay` ms later.
    const guest = Array.from({ length: 420 }, (_, i) => {
      const local = 10_000 - offset + i * 23;
      return { t: local, v: env(local + offset - delay) };
    });
    const frame = resample(hostSamples, 20)!;
    return { frames: [frame], guest, toLocal: (h: number) => h - offset };
  };
  it('finds the delay through a clock offset', () => {
    const { frames, guest, toLocal } = build(180, 3200);
    const e = estimateDelay(frames, guest, toLocal, { maxLag: 1200, lagStep: 5 });
    expect(e).not.toBeNull();
    expect(Math.abs(e!.delayMs - 180)).toBeLessThanOrEqual(10);
    expect(e!.corr).toBeGreaterThan(0.9);
  });
  it('works with jittery host timers', () => {
    const { frames, guest, toLocal } = build(95, -1500, 1);
    const e = estimateDelay(frames, guest, toLocal);
    expect(Math.abs(e!.delayMs - 95)).toBeLessThanOrEqual(10);
  });
  it('says nothing on silence or with too little audio', () => {
    const silent = [{ t0: 0, step: 20, v: Array(100).fill(0) }];
    const g = Array.from({ length: 200 }, (_, i) => ({ t: i * 25, v: 0 }));
    expect(estimateDelay(silent, g, (t) => t)).toBeNull();
    expect(estimateDelay(silent, g.slice(0, 4), (t) => t)).toBeNull();
  });
  it('from the connection stats: running jitter buffer + half the round trip', () => {
    const a = { jitterBufferDelay: 4800, jitterBufferEmittedCount: 96_000, jitterBufferMs: 50, roundTripTime: 0.04 };
    // No previous sample: the whole-call average.
    expect(statsDelay(a, null)).toEqual({ delayMs: 70, jitterMs: 50, netMs: 20 });
    // (seconds summed per sample: 96 000 samples x 50 ms = 4800 s.) 48 000 samples later the buffer held 80 ms on average: the running figure, not the call's average.
    const b = { jitterBufferDelay: 4800 + 3840, jitterBufferEmittedCount: 144_000, jitterBufferMs: 60, roundTripTime: 0.02 };
    const d = statsDelay(b, a)!;
    expect(d.jitterMs).toBeCloseTo(80, 6);
    expect(d.delayMs).toBeCloseTo(90, 6);
    // Nothing new left the buffer: the average again.
    expect(statsDelay({ ...b, jitterBufferEmittedCount: 96_000, jitterBufferDelay: 4800 }, a)?.jitterMs).toBe(60);
    // easy-peer-room #8: the library's own recent figure (asked with `since`) wins over the app's differencing.
    expect(statsDelay({ ...b, jitterBufferMsRecent: 40 }, a)).toEqual({ delayMs: 50, jitterMs: 40, netMs: 10 });
    expect(statsDelay({ ...b, jitterBufferMsRecent: null }, a)!.jitterMs).toBeCloseTo(80, 6);
    // Missing fields: no figure (the loudness envelope is the fallback).
    expect(statsDelay({ ...a, roundTripTime: null }, null)).toBeNull();
    expect(statsDelay({ jitterBufferDelay: null, jitterBufferEmittedCount: null, jitterBufferMs: null, roundTripTime: 0.03 }, null)).toBeNull();
  });
  it('median of estimates', () => {
    expect(median([300, 120, 130, 125, 900])).toBe(130);
    expect(median([])).toBeNull();
  });
});

describe('together: codes, links, people', () => {
  const uuid = '3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c';
  it('a readable code by default, a long random one only when asked', () => {
    expect(startCode(false)).toBeUndefined(); // create() with no argument: the library's adjective-noun-NNNN
    const long = startCode(true, () => uuid);
    expect(long).toBe(uuid);
    expect(isRoomCode(long!)).toBe(true);
    expect(isRoomCode(startCode(true)!)).toBe(true); // crypto.randomUUID()
    expect(codeKind('lunar-otter-4821')).toBe('short');
    expect(codeKind(uuid)).toBe('long');
  });
  it('the library reads our links, readable codes and long codes (what Join and the invite route accept)', () => {
    expect(parseRoomInput(`https://x.github.io/clearsky-music-jukebox/#/listen/${uuid}`)).toBe(uuid);
    expect(parseRoomInput('https://x.github.io/clearsky-music-jukebox/#/listen/lunar-otter-4821')).toBe('lunar-otter-4821');
    expect(parseRoomInput('  Lunar Otter 4821 ')).toBe('lunar-otter-4821');
    expect(parseRoomInput('http://localhost/#/room/lunar-otter-4821')).toBe('lunar-otter-4821');
    expect(parseRoomInput(uuid)).toBe(uuid);
    expect(parseRoomInput('hello')).toBeNull();
    expect(parseRoomInput('%E0%A4%A')).toBeNull();
  });
  it('builds a hash-route invite link that reads back', () => {
    const link = inviteLinkFor(uuid, 'https://theclearsky.github.io/clearsky-music-jukebox/');
    expect(link).toBe(`https://theclearsky.github.io/clearsky-music-jukebox/#/listen/${uuid}`);
    expect(parseRoomInput(link)).toBe(uuid);
    expect(parseRoomInput(inviteLinkFor('amber-otter-0042', 'http://127.0.0.1:5196/clearsky-music-jukebox/'))).toBe('amber-otter-0042');
  });
  it('relay hosts for the privacy line', () => expect(relayHosts(['wss://nos.lol', 'wss://yabu.me/v2'])).toEqual(['nos.lol', 'yabu.me']));
  it('every avatar ink pair is >= 7:1 and none is green', () => {
    for (const a of AVATAR_INKS) {
      expect(contrastRatio(a.bg, a.fg)).toBeGreaterThanOrEqual(7);
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(a.bg.slice(i, i + 2), 16));
      expect(g > r + 20 && g > b + 20).toBe(false);
    }
  });
});

describe('together: lyrics to the guest (open item 3)', () => {
  // Made-up words; enhanced LRC (word timings) and a repeated pause, as the M4 cache stores them.
  const LRC = ['[00:05.00]<00:05.00>Paper <00:05.50>moon', '[00:09.123]over the harbour', '[00:12.00]', '[00:13.00]', '[00:15.00]lanterns in the rain', '[00:20.00]'].join('\n');
  const synced = chooseLyrics([{ source: 'sidecar', synced: LRC, plain: null }]);

  it('timed lyrics: lines with centisecond times, no word timings, repeated pauses collapsed; valid on the channel', () => {
    const m = shareLyrics('k1', synced);
    expect(m.kind).toBe('synced');
    expect(m.lines).toEqual([
      { t: 5, text: 'Paper moon' },
      { t: 9.12, text: 'over the harbour' },
      { t: 12, text: '' },
      { t: 15, text: 'lanterns in the rain' },
      { t: 20, text: '' },
    ]);
    expect(LyricsSchema.safeParse(m).success).toBe(true);
    expect(m.auto).toBeUndefined();
  });
  it('auto-transcribed lyrics say so; plain, instrumental and none are small messages', () => {
    expect(shareLyrics('k1', chooseLyrics([{ source: 'whisper', synced: LRC, plain: null }])).auto).toBe(true);
    const plain = shareLyrics('k2', { kind: 'plain', source: 'embedded', text: 'Line one\nLine two' });
    expect(plain).toEqual({ id: 'k2', kind: 'plain', lines: [], plain: 'Line one\nLine two' });
    expect(shareLyrics('k3', { kind: 'instrumental', source: 'lrclib' })).toEqual({ id: 'k3', kind: 'instrumental', lines: [] });
    expect(shareLyrics('k4', { kind: 'none' })).toEqual({ id: 'k4', kind: 'none', lines: [] });
    for (const m of [plain, shareLyrics('k4', { kind: 'none' })]) expect(LyricsSchema.safeParse(m).success).toBe(true);
  });
  it('a very long song stays under the relay-safe cap (cut at the end) and still parses', () => {
    const lines = Array.from({ length: 900 }, (_, i) => `[${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.00]${'la "quoted" '.repeat(20)}${i}`).join('\n');
    const m = shareLyrics('long', chooseLyrics([{ source: 'lrclib', synced: lines, plain: null }]));
    expect(JSON.stringify(m).length).toBeLessThanOrEqual(LYRICS_MAX_CHARS);
    expect(m.lines.length).toBeGreaterThan(50);
    expect(m.lines.every((l) => l.text.length <= 160)).toBe(true);
    expect(m.lines[0].t).toBe(0);
    expect(LyricsSchema.safeParse(m).success).toBe(true);
    const p = shareLyrics('p', { kind: 'plain', source: 'embedded', text: '"x"\n'.repeat(20_000) });
    expect(JSON.stringify(p).length).toBeLessThanOrEqual(LYRICS_MAX_CHARS);
    expect(LyricsSchema.safeParse(p).success).toBe(true);
  });
  it('the schema refuses oversized or malformed lyrics', () => {
    const big = { id: 'k', kind: 'synced', lines: Array.from({ length: 300 }, (_, i) => ({ t: i, text: 'x'.repeat(150) })) };
    expect(LyricsSchema.safeParse(big).success).toBe(false); // ~48k characters: over the cap
    expect(LyricsSchema.safeParse({ id: 'k', kind: 'synced', lines: [{ t: -1, text: 'a' }] }).success).toBe(false);
    expect(LyricsSchema.safeParse({ id: 'k', kind: 'synced', lines: [{ t: 1, text: 'x'.repeat(161) }] }).success).toBe(false);
    expect(LyricsSchema.safeParse({ id: 'k', kind: 'karaoke', lines: [] }).success).toBe(false);
  });
  it('lyricAt: the sung line at the heard position, and the next line with words', () => {
    const { lines } = shareLyrics('k1', synced);
    expect(lyricAt(lines, 0)).toEqual({ i: -1, next: 0 });
    expect(lyricAt(lines, 5)).toEqual({ i: 0, next: 1 });
    expect(lyricAt(lines, 10)).toEqual({ i: 1, next: 3 }); // the pause at 12 s is skipped as "next"
    expect(lyricAt(lines, 13)).toEqual({ i: 2, next: 3 });
    expect(lyricAt(lines, 99)).toEqual({ i: 4, next: -1 });
    expect(lyricAt([], 3)).toEqual({ i: -1, next: -1 });
    // the same times the app's own parser gives (one source of truth for timing)
    expect(parseLrc(LRC).lines[1].t).toBeCloseTo(9.123, 3);
  });
  it('now-playing says when the host is not sending audio (after its reload); old hosts without the fields still parse', () => {
    expect(NowSchema.safeParse(now({ sending: false, reloaded: true })).success).toBe(true);
    expect(NowSchema.safeParse(now()).success).toBe(true);
    expect(NowSchema.safeParse({ ...now(), sending: 'no' }).success).toBe(false);
  });
});
