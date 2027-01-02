import { blockOf } from './blocks';
import { SessionCache } from './cache';
import type { ChannelLike } from './channel';
import { ByteFetcher, type FetcherOptions } from './fetcher';
import { Got } from './flow';
import { decodeFrame, FRAME_HEADER } from './frame';
import { encodeByteMessage, parseByteMessage, type ByteMessage } from './protocol';
import { ByteServer, type ServerOptions } from './server';

/**
 * M13 WP-A: one device's byte transport. Every direct pair gets its own byte channel (`addPeer`); messages on it go to
 * the server (requests for files this device owns) or the fetcher (answers and bytes for files it receives). Both
 * roles run on every device: any member can own a song.
 */
type PeerIn = { key: string; member: string; chan: ChannelLike; off: () => void; /** Nothing was heard on this link for some seconds; its channel is still open. */ quiet?: boolean };

export type HubOptions = ServerOptions & FetcherOptions & {
  cache: SessionCache;
  /** Preferred channel order for a member (the room's `routeTo`); the first open one is used. */
  order?: (member: string) => string[];
  /** Lighter copies (light/): a listener asks, its owner answers, the owner says what holds the bytes back. */
  onLight?: (member: string, m: Extract<ByteMessage, { t: 'lite' | 'lited' | 'pace' }>) => void;
};

export class ByteHub {
  readonly server: ByteServer;
  readonly fetcher: ByteFetcher;
  readonly cache: SessionCache;
  private readonly peers = new Map<string, PeerIn>();
  /** Messages dropped by the schemas / frame checks (malformed or foreign). */
  dropped = 0;

  constructor(private readonly opts: HubOptions) {
    this.cache = opts.cache;
    this.server = new ByteServer(opts);
    this.fetcher = new ByteFetcher(
      opts.cache,
      {
        send: (member, m) => {
          const p = this.channelOf(member);
          return p && this.sendOn(p.key, m) ? p.key : null;
        },
        sendOn: (key, m) => this.sendOn(key, m),
        isOpen: (member) => !!this.channelOf(member),
        keyOf: (member) => this.channelOf(member)?.key ?? null,
      },
      opts,
    );
  }

  private sendOn(key: string, m: ByteMessage): boolean {
    const p = this.peers.get(key);
    const s = encodeByteMessage(m);
    if (!p || !s || p.chan.readyState !== 'open') return false;
    try {
      p.chan.send(s);
      return true;
    } catch {
      return false;
    }
  }

  /** The open channel to use for `member`. */
  channelOf(member: string): PeerIn | null {
    const open = [...this.peers.values()].filter((p) => p.member === member && !p.quiet && p.chan.readyState === 'open');
    if (!open.length) return null;
    const order = this.opts.order?.(member) ?? [];
    for (const k of order) {
      const hit = open.find((p) => p.key === k);
      if (hit) return hit;
    }
    return open[open.length - 1];
  }

  /** To a member, over its own channel. False: there is none. */
  sendTo(member: string, m: ByteMessage): boolean {
    const p = this.channelOf(member);
    return !!p && this.sendOn(p.key, m);
  }

  hasPeer(key: string) {
    return this.peers.has(key);
  }

  /** M13 WP-E (tests / e2e): cap what this device SENDS to one member (bytes/s; null = no cap; undefined = shared). */
  private readonly memberBps = new Map<string, number | null>();
  setMemberLimit(member: string, bps: number | null | undefined) {
    if (bps === undefined) this.memberBps.delete(member);
    else this.memberBps.set(member, bps);
    for (const p of this.peers.values()) if (p.member === member) this.server.setPeerLimit(p.key, bps);
  }

  /** A byte channel to `member` (key = the room's peer id). Safe to call again for the same key. */
  addPeer(key: string, member: string, chan: ChannelLike) {
    const old = this.peers.get(key);
    if (old?.chan === chan) {
      if (old.quiet) ((old.quiet = false), this.fetcher.onLinkUp(member));
      return;
    }
    if (old) this.removePeer(key);
    chan.binaryType = 'arraybuffer';
    const got = new Got((n) => void this.sendOn(key, { t: 'got', v: 1, n }));
    const onMessage = (e: Event) => {
      const data = (e as MessageEvent).data as unknown;
      if (typeof data === 'string') {
        const m = parseByteMessage(data);
        if (!m) return void this.dropped++;
        if (m.t === 'meta' || m.t === 'get' || m.t === 'prio' || m.t === 'cancel' || m.t === 'got') this.server.handle(key, m);
        else if (m.t === 'lite' || m.t === 'lited' || m.t === 'pace') this.opts.onLight?.(member, m);
        else this.fetcher.onMessage(member, m, key);
        return;
      }
      const f = data instanceof ArrayBuffer ? decodeFrame(data) : null;
      if (!f) return void this.dropped++;
      got.add((data as ArrayBuffer).byteLength - FRAME_HEADER);
      this.fetcher.onFrame(f, key);
    };
    const onOpen = () => {
      if (this.memberBps.has(member)) this.server.setPeerLimit(key, this.memberBps.get(member));
      for (const p of [...this.peers.values()]) if (p.quiet && p.member === member) this.removePeer(p.key); // (this one took its place)
      this.server.attach(key, chan);
      this.fetcher.onLinkUp(member);
    };
    const onClose = () => this.removePeer(key);
    chan.addEventListener('message', onMessage);
    chan.addEventListener('open', onOpen);
    chan.addEventListener('close', onClose);
    const off = () => {
      got.end();
      chan.removeEventListener('message', onMessage);
      chan.removeEventListener('open', onOpen);
      chan.removeEventListener('close', onClose);
    };
    this.peers.set(key, { key, member, chan, off });
    if (chan.readyState === 'open') onOpen();
  }

  /**
   * The link went quiet. Its channel may come back with everything that is on its way in it, so the requests on both
   * sides stay as they are (forgotten on one side only, the owner went on sending a song nobody waited for). Nothing new is
   * asked on it until `addPeer` says it is alive, or until the channel closes.
   */
  quietPeer(key: string) {
    const p = this.peers.get(key);
    if (p?.chan.readyState === 'open') p.quiet = true;
    else this.removePeer(key);
  }

  removePeer(key: string) {
    const p = this.peers.get(key);
    if (!p) return;
    p.off();
    this.peers.delete(key);
    this.server.detach(key);
    this.fetcher.onLinkDown(key);
  }

  /**
   * Serve a song this device received under another id (`wire`): its owner lost it. The blocks are read from the session
   * cache when they are asked for (nothing is copied). False: not every block is here (any more); with `part` the blocks
   * that are here are served all the same.
   */
  keep(sid: string, wire: string, part = false): boolean {
    const m = this.fetcher.manifest(sid);
    const whole = !!m && this.cache.complete(sid);
    if (!m || (!whole && (!part || !this.cache.has(sid, 0)))) return (this.server.withdraw(wire), false);
    if (this.server.manifest(wire) && this.server.isPart(wire) === !whole) return true;
    const slice = (from = 0) => ({
      arrayBuffer: async () => {
        const b = await this.cache.get(sid, blockOf(from, m.block));
        if (!b) throw new Error('the block is not here any more');
        return b;
      },
    });
    // (the server reads whole blocks, one at a time)
    this.server.offerWith({ size: m.size, type: m.mime, slice } as unknown as Blob, { ...m, sid: wire }, !whole, this.fetcher.index(sid));
    return true;
  }

  peerList() {
    return [...this.peers.values()].map((p) => ({ key: p.key, member: p.member, state: p.chan.readyState, buffered: p.chan.bufferedAmount }));
  }

  /** Session over: stop everything and delete every received byte. */
  /** (what was received is wiped by its owner, bytes/attach.ts) */
  end() {
    for (const k of [...this.peers.keys()]) this.removePeer(k);
    this.fetcher.end();
  }
}
