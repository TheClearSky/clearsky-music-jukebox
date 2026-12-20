/**
 * M13 WP-B: HTTP Range math for the service-worker bridge. The service worker itself is a thin pipe; the page answers
 * the head (status + headers) with these functions, so the rules live in TypeScript under test.
 *
 * Media elements send `bytes=N-` (Chrome), `bytes=0-1` (Safari's first probe) and suffix ranges `bytes=-N` (some
 * demuxers reading the end). Multi-range requests are answered with their first range (no browser sends one for media).
 */
export type RangeAsk = { kind: 'full' } | { kind: 'partial'; start: number; end: number } | { kind: 'unsatisfiable' };

/** `end` is INCLUSIVE, as in HTTP. */
export function parseRange(header: string | null | undefined, size: number): RangeAsk {
  if (!header) return { kind: 'full' };
  const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*(?:,.*)?$/i.exec(header);
  if (!m || (m[1] === '' && m[2] === '')) return { kind: 'full' }; // malformed: ignore the header (RFC 9110 §14.2)
  if (size <= 0) return { kind: 'unsatisfiable' };
  if (m[1] === '') {
    const n = Number(m[2]);
    if (n === 0) return { kind: 'unsatisfiable' };
    return { kind: 'partial', start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  if (start >= size) return { kind: 'unsatisfiable' };
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (end < start) return { kind: 'full' }; // an invalid range is ignored
  return { kind: 'partial', start, end };
}

export type Head = { status: number; headers: Record<string, string>; start: number; end: number };

/** Status + headers for a range ask; [start, end] is what the body will carry (end inclusive; end < start = empty). */
export function headFor(ask: RangeAsk, size: number, mime: string): Head {
  const base: Record<string, string> = { 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'Content-Type': mime || 'application/octet-stream' };
  if (ask.kind === 'unsatisfiable') return { status: 416, headers: { ...base, 'Content-Range': `bytes */${size}`, 'Content-Length': '0' }, start: 0, end: -1 };
  if (ask.kind === 'full') return { status: 200, headers: { ...base, 'Content-Length': String(size) }, start: 0, end: size - 1 };
  return {
    status: 206,
    headers: { ...base, 'Content-Range': `bytes ${ask.start}-${ask.end}/${size}`, 'Content-Length': String(ask.end - ask.start + 1) },
    start: ask.start,
    end: ask.end,
  };
}
