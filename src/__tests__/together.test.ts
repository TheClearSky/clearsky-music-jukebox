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

/* ---------------- M12: debug log redaction, ring buffer, reconnect guard ---------------- */
import { createLogBuffer } from '@theclearsky/easy-peer-room';
import { cleanData, createDebugLog, maskIps, redact } from '@/together/debugLog';
import { createReconnector } from '@/together/reconnect';

describe('together M12: debug log redaction', () => {
  it('masks IPv4 to its last part, also inside candidates and URLs; leaves times and versions alone', () => {
    expect(maskIps('host 203.0.113.84 port 5000')).toBe('host *.*.*.84 port 5000');
    expect(maskIps('candidate:1 1 udp 2122260223 192.168.1.23 54321 typ host')).toBe('candidate:1 1 udp 2122260223 *.*.*.23 54321 typ host');
    expect(maskIps('stun://10.0.0.7:3478')).toBe('stun://*.*.*.7:3478');
    expect(maskIps('at 10:00:00 build 0.0.2 ratio 1.2.3')).toBe('at 10:00:00 build 0.0.2 ratio 1.2.3');
    expect(maskIps('already *.*.*.84')).toBe('already *.*.*.84');
    expect(maskIps('Mozilla/5.0 Chrome/143.0.0.0 Safari/537.36')).toBe('Mozilla/5.0 Chrome/143.0.0.0 Safari/537.36');
    expect(maskIps('turn://198.51.100.20:3478')).toBe('turn://*.*.*.20:3478');
  });
  it('masks IPv6 (full and compressed) to its last group', () => {
    expect(maskIps('from 2001:db8:85a3:0:0:8a2e:370:7334 ok')).toBe('from *:7334 ok');
    expect(maskIps('peer fe80::1ff:fe23:4567:890a')).toBe('peer *:890a');
    expect(maskIps('[2001:db8::42]:443')).toBe('[*:42]:443');
    expect(maskIps('loopback ::1')).toBe('loopback *:1');
  });
  it('replaces every seen title / artist / album (any case, longest first) and ignores tiny strings', () => {
    const out = redact('now Moonlit Harbour by The Paper Kites Band; next moonlit harbour (live) 198.51.100.7', ['Moonlit Harbour', 'The Paper Kites Band', 'ab', '']);
    expect(out).toBe('now [song] by [song]; next [song] (live) *.*.*.7');
    expect(redact('a-b-c', ['a'])).toBe('a-b-c');
    expect(redact('price (1+1)*2', ['(1+1)*2'])).toBe('price [song]');
  });
  it('data: cover URLs and long strings are cut; errors become their message; IPs masked in data', () => {
    const d = cleanData({ url: 'data:image/jpeg;base64,AAAA', sdp: 'x'.repeat(500), err: new Error('ICE failed at 192.0.2.10'), n: 3 })!;
    expect(d).toContain('"url":"[data url]"');
    expect(d).toContain('…(+340)');
    expect(d).toContain('Error: ICE failed at *.*.*.10');
    expect(d).not.toContain('AAAA');
    expect(d).not.toContain('192.0.2.10');
    expect(cleanData(undefined)).toBeUndefined();
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(cleanData(loop)).toContain('[seen]');
    const shared = { kind: 'none' };
    expect(cleanData({ a: shared, b: shared })).toBe('{"a":{"kind":"none"},"b":{"kind":"none"}}'); // shared, not a cycle
  });
});

describe('together M12: debug log on the library buffer (easy-peer-room 0.0.3 createLogBuffer)', () => {
  it('nothing before the library loads; then the library header, our header, cleaned lines; keeps the last N', () => {
    const log = createDebugLog({ maxEntries: 3, title: 'Listen together debug log' });
    log.add('app', 'lost'); // before attach: dropped (a session needs the library anyway)
    expect(log.format({ role: 'guest' })).toMatch(/nothing yet/);
    let t = Date.UTC(2026, 11, 13, 9, 0, 0);
    log.attach((o) => createLogBuffer({ ...o, now: () => t }));
    for (let i = 0; i < 5; i++) ((t += 250), log.add('room', `event${i}`, { i }));
    expect(log.size()).toBe(3);
    const text = log.format({ role: 'guest', view: 'live no audio path' }, ['event4']);
    const lines = text.trim().split('\n');
    expect(lines[0]).toMatch(/^Listen together debug log: 2026-12-13T09:00:01\.250Z$/);
    expect(text).toMatch(/\nua: /);
    expect(text).toContain('entries: 3 (max 3)');
    expect(text).toContain('\nrole: guest\nview: live no audio path\n');
    expect(text).toMatch(/\n\s+0\.75s \[room\] event2 \{"i":2\}\n/);
    expect(text).toContain('[room] [song] {"i":4}');
    expect(text).not.toContain('lost');
  });
  it('a made-up session: titles from now-playing never reach the copied text, nor full IPs (v4 or v6), nor data URLs', () => {
    const log = createDebugLog();
    log.attach(createLogBuffer);
    log.logger('app', 'view', { kind: 'live', direct: false });
    log.logger('link', 'spray', { at: '*.*.*.84', local: '192.168.0.12', remote: '2001:db8::9', cover: 'data:image/jpeg;base64,QUJD' });
    log.add('app', 'oops', { note: 'Glass Lighthouse by Northbound Owls' }); // a bug that logged a title: still cleaned
    const text = log.format({ role: 'host' }, ['Glass Lighthouse', 'Northbound Owls']);
    expect(text).not.toMatch(/Glass Lighthouse|Northbound Owls|192\.168\.0\.12|2001:db8::9|QUJD/);
    expect(text).toContain('*.*.*.12');
    expect(text).toContain('*:9');
    expect(text).toContain('[data url]');
  });
});

describe('together M12: reconnect guard', () => {
  const setup = (restart: () => Promise<boolean>) => {
    let t = 0;
    const events: string[] = [];
    const busy: (string | null)[] = [];
    const r = createReconnector({ restart, log: (e) => events.push(e), onBusy: (b, res) => busy.push(b ? 'busy' : res), now: () => t, minGapMs: 20_000, armMs: 15_000, holdMs: 0 });
    return { r, events, busy, at: (ms: number) => (t = ms) };
  };
  it('the button: one restart at a time, the same promise for a double press; ok / nothing / failed', async () => {
    let calls = 0;
    const { r, busy } = setup(() => (calls++, Promise.resolve(true)));
    const a = r.now(), b = r.now();
    expect(a).toBe(b);
    expect(await a).toBe('ok');
    expect(calls).toBe(1);
    expect(busy).toEqual(['busy', 'ok']);
    expect(await setup(() => Promise.resolve(false)).r.now()).toBe('nothing');
    expect(await setup(() => Promise.reject(new Error('transport restart failed'))).r.now()).toBe('failed');
  });
  it('automatic: only after the page came back, only while not direct, once per arm, never in a loop', async () => {
    let calls = 0;
    const { r, at } = setup(() => (calls++, Promise.resolve(true)));
    expect(r.check(true)).toBeNull(); // never armed: nothing
    at(100_000);
    r.arm();
    expect(r.check(false)).toBeNull(); // still direct: wait
    at(103_000);
    const p = r.check(true);
    expect(p).not.toBeNull();
    await p;
    for (let i = 0; i < 50; i++) (at(104_000 + i * 1000), expect(r.check(true)).toBeNull()); // the path stays dead: no more tries
    expect(calls).toBe(1);
    expect(r.autoTries).toBe(1);
  });
  it('automatic: the arm window runs out, and it waits the gap after any restart', async () => {
    let calls = 0;
    const { r, at } = setup(() => (calls++, Promise.resolve(true)));
    at(50_000);
    r.arm();
    at(66_000); // 16 s later: the window (15 s) has passed
    expect(r.check(true)).toBeNull();
    at(70_000);
    await r.now(); // a button press
    r.arm();
    at(80_000);
    expect(r.check(true)).toBeNull(); // 10 s after the press: too soon
    at(85_000);
    expect(r.check(true)).toBeNull(); // still inside the gap (15 s)
    at(90_500);
    expect(r.check(true)).toBeNull(); // the window (armed at 70 s) ended at 85 s
    r.arm();
    r.check(false);
    at(91_000);
    await r.check(true);
    expect(calls).toBe(2);
  });
  it('automatic: a path that heals by itself in a few seconds is never torn down (2026-12-19: "the disconnect was real")', async () => {
    let calls = 0, t = 0;
    const waits: { at: number; cb: () => void }[] = [];
    const r = createReconnector({ restart: () => (calls++, Promise.resolve(true)), log: () => {}, now: () => t, later: (cb, ms) => void waits.push({ at: t + ms, cb }) });
    const at = (ms: number) => ((t = ms), waits.filter((w) => w.at <= ms).forEach((w) => (waits.splice(waits.indexOf(w), 1), w.cb())));
    at(100_000);
    r.arm();
    r.check(true); // a frozen page wakes: "not direct" until the next heartbeat
    at(102_000);
    r.check(false); // healed
    at(110_000);
    expect(calls).toBe(0);
    r.check(true); // now it really is gone
    at(112_000);
    expect(calls).toBe(0);
    at(113_100);
    await Promise.resolve();
    expect(calls).toBe(1);
  });
});
