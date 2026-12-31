/** From watch-together (MIT, same author), src/connection/linkWay.ts; `Way` defined here (2026-12-22). */
/** Which way an open connection goes, read from the connection itself. */
/** Which way a connection goes: direct between the two networks, or through a relay (TURN) on one side. */
export type Way = 'linked' | 'direct' | 'my-relay' | 'their-relay';

type Stat = { id: string; type: string; [key: string]: unknown };

/** From one `getStats()` report: the pair of addresses in use, and whether either of them is a relay's. */
function wayOf(stats: Iterable<Stat>): Way {
  const byId = new Map([...stats].map((stat) => [stat.id, stat]));
  const all = [...byId.values()];
  const chosen = all.find(({ type, selectedCandidatePairId }) => type === 'transport' && selectedCandidatePairId)?.selectedCandidatePairId;
  // (Firefox marks the pair itself.)
  const pair = chosen ? byId.get(chosen as string) : all.find(({ type, selected }) => type === 'candidate-pair' && selected === true);
  const mine = pair && byId.get(pair.localCandidateId as string)?.candidateType;
  const theirs = pair && byId.get(pair.remoteCandidateId as string)?.candidateType;
  if (mine === 'relay') return 'my-relay';
  if (theirs === 'relay') return 'their-relay';
  return mine || theirs ? 'direct' : 'linked';
}

/** How the pair in use does: the round trip, the bytes so far and how a relay is reached (udp / tcp / tls). */
function speedOf(stats: Iterable<Stat>): { rttMs: number | null; out: number; in: number; relay: string | null } | null {
  const byId = new Map([...stats].map((stat) => [stat.id, stat]));
  const all = [...byId.values()];
  const chosen = all.find(({ type, selectedCandidatePairId }) => type === 'transport' && selectedCandidatePairId)?.selectedCandidatePairId;
  const pair = chosen ? byId.get(chosen as string) : all.find(({ type, selected }) => type === 'candidate-pair' && selected === true);
  if (!pair) return null;
  const n = (x: unknown) => (typeof x === 'number' ? x : null);
  const rtt = n(pair.currentRoundTripTime);
  return { rttMs: rtt === null ? null : Math.round(rtt * 1000), out: n(pair.bytesSent) ?? 0, in: n(pair.bytesReceived) ?? 0, relay: (byId.get(pair.localCandidateId as string)?.relayProtocol as string | undefined) ?? null };
}

export { speedOf, wayOf };
