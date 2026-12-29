import type { Track } from '@/library/model';
import type { PlayRow } from '@/player/playLog';

/** A made-up listener for the tests of "Your year": 40 songs by 8 artists, two years of plays (the same every time). */
const ARTISTS = ['Paper Lanterns', 'Ida Lune', 'Northern Kiln', 'Vela Marsh', 'The Quiet Tide', 'Juno Pike', 'Osric Vale', 'Mira Holt'];
const WORDS = ['Amber', 'Quay', 'Harbour', 'Glass', 'Winter', 'Signal', 'Orchard', 'Meridian'];
const GENRES = ['Indie', 'Electronic', 'Folk', 'Pop'];
function random(seed: number) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
export const sampleTracks: Track[] = Array.from({ length: 40 }, (_, i) => {
  const artist = ARTISTS[i % 8], title = `${WORDS[(i * 3) % 8]} ${WORDS[(i * 5 + (i >> 3) + 1) % 8]} ${i + 1}`;
  return {
    fileKey: `${i}.mp3`, folderId: 'sample', trackKey: `${artist.toLowerCase()}|${title.toLowerCase()}|50`, title, artist, featuring: [], album: `${WORDS[i % 8]} Rooms`, albumArtist: artist, trackNo: null, discNo: null,
    year: 1978 + ((i * 7) % 47), uploadDate: null, genres: [GENRES[i % 4]], durationMs: 200_000, codec: 'mp3', bitrate: null, sampleRate: null, coverId: null, coverSource: null, plainLyrics: null, sourceUrl: null,
    raw: { title: null, artist: null, genre: null }, sizeBytes: 1, lastModified: 0, scannedAt: 0, metadataVersion: 1, unplayable: false,
  };
});
export const play = (at: Partial<PlayRow> & Pick<PlayRow, 't0' | 'trackKey'>): PlayRow => ({
  v: 1, tz: 0, d: 200_000, p0: 0, heard: 200_000, wall: 200_000, maxPos: 200_000, end: 'completed', skip: false, counted: true, seeks: 0, pauses: 0, src: 'songs', shuffle: false, repeat: 'off', vol: 80, rate: 100, device: 'desktop', installed: false, bg: 0, session: 1, ...at,
});
export function samplePlays(year: number, upTo = Infinity): PlayRow[] {
  const r = random(7), out: PlayRow[] = [];
  for (let d = Date.UTC(year - 1, 8, 1); d < Date.UTC(year + 1, 0, 1); d += 86_400_000) {
    if (r() < 0.22) continue;
    const month = new Date(d).getUTCMonth();
    let t = d + Math.floor((r() < 0.6 ? 19 + r() * 4 : 8 + r() * 8) * 3_600_000);
    for (let n = 2 + Math.floor(r() * r() * 26); n > 0; n--) {
      const i = Math.min(39, Math.floor(r() ** 2.2 * 40 + (month % 5)));
      const skip = r() < 0.14;
      if (t < upTo) out.push(play({ t0: t, trackKey: sampleTracks[i].trackKey, src: (['songs', 'playlist', 'artist', 'radio'] as const)[Math.floor(r() * 4)], shuffle: r() < 0.6, device: r() < 0.4 ? 'phone' : 'desktop', ...(skip ? { heard: 12_000, wall: 12_000, skip: true, counted: false, end: 'next' as const } : {}), ...(r() < 0.05 ? { inSession: true as const } : {}) }));
      t += skip ? 12_000 : 204_000;
    }
  }
  return out;
}
