import { createSocket, type Socket } from 'node:dgram';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';

/**
 * A slow line between browsers of this machine: every WebRTC packet goes through here. Each page gets, in place of the
 * others' addresses, a port of this program; behind it stands the sender's uplink (rate, a queue in front of it like in a home
 * router, delay). Other ways (STUN, TCP) are taken out. Only for the tests.
 */
export type Uplink = { /** kB/s; 0: no limit */ kBps: number; /** ms of the rate that wait in front of the line before it drops */ queueMs?: number; /** one way, ms */ delay?: number };
type Up = Uplink & { q: { n: number; go: () => void }[]; bytes: number; at: number; most: number; lost: number; sent: number; };

export async function slowLine() {
  const ups = new Map<string, Up>(), owner = new Map<number, string>(), socks = new Map<number, Promise<Socket>>();
  let over = false;
  const pump = () => {
    const t = performance.now();
    for (const u of ups.values()) {
      while (u.q.length && u.at <= t) {
        const p = u.q.shift()!;
        u.bytes -= p.n;
        u.sent += p.n;
        u.at = Math.max(u.at, t - 20) + p.n / (u.kBps || 1e6);
        setTimeout(p.go, u.delay ?? 15);
      }
    }
  };
  const timer = setInterval(pump, 2);
  /** The port that stands for `port` in the other pages. */
  const standIn = (port: number): Promise<Socket> => {
    let s = socks.get(port);
    if (s) return s;
    s = new Promise<Socket>((ok) => {
      const sock = createSocket({ type: 'udp4', recvBufferSize: 4_000_000, sendBufferSize: 4_000_000 });
      sock.on('message', (msg, from) => {
        const u = ups.get(owner.get(from.port) ?? '');
        const go = () => void standIn(from.port).then((back) => over || back.send(msg, port, from.address, () => {}));
        if (!u) return go();
        if (u.kBps && u.bytes + msg.length > u.kBps * (u.queueMs ?? 400)) return void u.lost++;
        if (!u.q.length) u.at = Math.max(u.at, performance.now());
        u.q.push({ n: msg.length, go });
        u.most = Math.max(u.most, (u.bytes += msg.length));
        pump();
      });
      sock.on('error', () => {});
      sock.bind(0, '0.0.0.0', () => ok(sock));
    });
    socks.set(port, s);
    return s;
  };
  const http = createServer(async (req, res) => {
    const q = new URL(req.url ?? '/', 'http://x').searchParams, port = Number(q.get('port'));
    if (q.has('own')) owner.set(port, q.get('own')!);
    const body = q.has('own') ? 'ok' : String(((await standIn(port)).address() as AddressInfo).port);
    res.writeHead(200, { 'access-control-allow-origin': '*' }).end(body);
  });
  await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok));
  const at = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  return {
    /** Before the page loads the app. */
    async through(page: Page, name: string, up: Uplink) {
      ups.set(name, { ...up, q: [], bytes: 0, at: 0, most: 0, lost: 0, sent: 0 });
      await page.context().addInitScript(
        ([at, name]) => {
          const P = RTCPeerConnection.prototype, add = P.addIceCandidate, remote = P.setRemoteDescription;
          const one = async (c: string): Promise<string | null> => {
            const m = /^(.*candidate:\S+ \d+ )(udp)( \d+ )(\d+\.\d+\.\d+\.\d+) (\d+)( typ host.*)$/i.exec(c);
            return m && `${m[1]}${m[2]}${m[3]}${m[4]} ${await (await fetch(`${at}/?port=${m[5]}`)).text()}${m[6]}`;
          };
          P.addIceCandidate = async function (this: RTCPeerConnection, c?: RTCIceCandidateInit | null) {
            if (!c?.candidate) return add.call(this, c ?? undefined);
            const to = await one(c.candidate);
            if (to) await add.call(this, { candidate: to, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, usernameFragment: c.usernameFragment });
          } as typeof add;
          P.setRemoteDescription = async function (this: RTCPeerConnection, d: RTCSessionDescriptionInit) {
            const lines = await Promise.all((d.sdp ?? '').split('\r\n').map((l) => (l.startsWith('a=candidate:') ? one(l) : l)));
            return remote.call(this, { type: d.type, sdp: lines.filter((l) => l !== null).join('\r\n') });
          } as typeof remote;
          const Real = RTCPeerConnection;
          window.RTCPeerConnection = new Proxy(Real, {
            construct(T, a) {
              const pc = new T(...(a as [RTCConfiguration?]));
              pc.addEventListener('icecandidate', (e) => void (e.candidate?.port && fetch(`${at}/?port=${e.candidate.port}&own=${name}`)));
              return pc;
            },
          });
        },
        [at, name] as const,
      );
    },
    stats(name: string) {
      const u = ups.get(name)!;
      return { waiting: u.bytes, most: u.most, lost: u.lost, sent: u.sent };
    },
    async end() {
      over = true;
      clearInterval(timer);
      http.close();
      for (const s of socks.values()) (await s).close();
    },
  };
}
