/**
 * Stable track identity. Stats, likes and playlists hang off `trackKey`, so it must survive moving or
 * renaming the file and small tag edits, yet keep different songs apart.
 *
 *   trackKey = norm(primary artist) | norm(title) | duration bucket (4 s)
 *
 * Album is left out on purpose: the same song on a single and an album is the same song to a listener,
 * and video downloads rarely carry an album. Two genuinely different recordings with the same artist,
 * title and length collide; that is rare, and the duplicate-fingerprint check (fileKey + size) keeps
 * both files playable.
 */
export function normKey(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '') // strip accents
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’ʼ`´]/g, '') // apostrophes join words: "don't" = "dont"
    .replace(/[^\p{L}\p{N}]+/gu, ' ') // punctuation and symbols to spaces
    .replace(/\b(the|a|an)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function trackKeyOf(artist: string, title: string, durationMs: number): string {
  const bucket = Math.round(durationMs / 4000);
  return `${normKey(artist)}|${normKey(title)}|${bucket}`;
}
