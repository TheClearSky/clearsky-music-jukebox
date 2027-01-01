import { afterEach, expect, it } from 'vitest';
import { SMALL_BLOCK } from '@/together/bytes/blocks';
import { SessionCache } from '@/together/bytes/cache';
import type { ChannelLike } from '@/together/bytes/channel';
import { ByteHub } from '@/together/bytes/hub';

/** 2027-01-02: the owner reloads. Its old channel looks open for a while, and what was asked on it is answered by nobody. */
class Line extends EventTarget implements ChannelLike {
  readyState: RTCDataChannelState = 'open';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType: BinaryType = 'arraybuffer';
  other: Line | null = null;
  sent = 0;
  send(data: ArrayBuffer | string) {
    this.sent++;
    setTimeout(() => this.other?.dispatchEvent(new MessageEvent('message', { data })), 1);
  }
}
const song = new Blob([new Uint8Array(4 * SMALL_BLOCK).fill(5)]);
const ends: (() => void)[] = [];
afterEach(() => ends.splice(0).forEach((f) => f()));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function guestOf(first: (owner: ByteHub, a: Line) => void) {
  const mk = () => new ByteHub({ cache: new SessionCache({}), haveEveryMs: 0, keepWaiting: true });
  const owner = mk(), guest = mk(), up = (key: string) => {
    const a = new Line(), b = new Line();
    [a.other, b.other] = [b, a];
    guest.addPeer(key, 'desk', b);
    return { a, b };
  };
  await owner.server.offer('song-a', song, 'audio/wav', SMALL_BLOCK);
  ends.push(() => (guest.fetcher.end(), owner.fetcher.end()));
  const old = up('old');
  first(owner, old.a);
  await guest.fetcher.open('song-a', 'desk');
  return { owner, guest, old, up };
}

it('a request that waits on a dead channel goes out again soon after the new one is there, not after the 10 s of a stall', async () => {
  const r = await guestOf((owner, a) => owner.addPeer('g', 'guest', a));
  r.owner.removePeer('g'); // (the page is gone: nobody hears the old channel)
  r.guest.fetcher.drop('song-a');
  void r.guest.fetcher.open('song-a', 'desk').catch(() => {});
  const m = r.owner.server.manifest('song-a')!;
  r.guest.fetcher.onMessage('desk', { t: 'manifest', v: 1, ...m }, 'old');
  expect(r.guest.fetcher.stats('song-a')?.running).not.toBeNull();
  await sleep(50);
  const { a } = r.up('new');
  r.owner.addPeer('g2', 'guest', a);
  await sleep(3600);
  expect(r.guest.cache.complete('song-a')).toBe(true);
});

it('one that is being answered on the old channel stays there', async () => {
  const r = await guestOf((owner, a) => (owner.addPeer('g', 'guest', a), owner.server.setPeerLimit('g', 90_000)));
  await sleep(50);
  const before = r.guest.fetcher.stats('song-a')!.runs, { a } = r.up('new');
  r.owner.addPeer('g2', 'guest', a);
  await sleep(2500);
  expect(r.guest.fetcher.stats('song-a')!.runs - before).toBe(0);
});
