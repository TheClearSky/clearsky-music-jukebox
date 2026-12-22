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

export { wayOf };
