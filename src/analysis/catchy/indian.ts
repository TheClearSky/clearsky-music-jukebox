import router from './router.json';

/**
 * Is this an Indian song? From its title, artist and album alone: three-letter pieces, each with a weight. (Checked on
 * about 1,100 songs: it finds four of five, and is wrong about three in a hundred others.)
 */
const INDIC = /[\u0900-\u0DFF]/, OTHER = /[\u0370-\u05FF\u0E00-\u0EFF\u1100-\u11FF\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/;

/** MurmurHash3 of three letters (the numbering the weights were made with). */
function slot(g: string): number {
  let k = g.charCodeAt(0) | (g.charCodeAt(1) << 8) | (g.charCodeAt(2) << 16);
  k = Math.imul(k, 0xcc9e2d51);
  k = (k << 15) | (k >>> 17);
  let h = Math.imul(k, 0x1b873593) ^ 3;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return Math.abs((h ^ (h >>> 16)) | 0) % router.w.length;
}
const plain = (s: string) => s.normalize('NFKD').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/[^\x00-\x7F]/g, '').toLowerCase();

/** Above 0: Indian. */
export function indianness(title: string, artist: string, album: string): number {
  const n = new Map<number, number>();
  for (const w of `${plain(title)} | ${plain(artist)} | ${plain(album)}`.split(/\s+/).filter(Boolean)) {
    const p = ` ${w} `;
    for (let i = 0; i + 3 <= p.length; i++) n.set(slot(p.slice(i, i + 3)), (n.get(slot(p.slice(i, i + 3))) ?? 0) + 1);
  }
  let dot = 0, len = 0;
  for (const [k, v] of n) (dot += router.w[k] * v), (len += v * v);
  return router.bias + (len ? dot / Math.sqrt(len) : 0);
}
export function isIndian(t: { title: string; artist?: string | null; album?: string | null }): boolean {
  const artist = (t.artist ?? '').replace('Unknown artist', ''), album = t.album ?? '', all = t.title + artist + album;
  if (INDIC.test(all)) return true;
  return !OTHER.test(all) && indianness(t.title, artist, album) > 0;
}
