import { describe, expect, it } from 'vitest';
import { LIKED, NO_FILTERS, activeCount, allOptions, applyFilters, facetCounts, suggestFilters, toggle, vibesOf, type Ctx } from '@/library/filters';
import type { Track } from '@/library/model';

let n = 0;
function t(title: string, artist: string, minutes: number, extra: Partial<Track> = {}): Track {
  n++;
  return {
    fileKey: `f${n}.opus`, folderId: 'x', trackKey: `k${n}`, title, artist, featuring: [], album: null, albumArtist: null, trackNo: null, discNo: null, year: null, uploadDate: null,
    genres: [], durationMs: minutes * 60_000, codec: null, bitrate: null, sampleRate: null, coverId: null, coverSource: null, plainLyrics: null, sourceUrl: null,
    raw: { title: null, artist: null, genre: null }, sizeBytes: 0, lastModified: 0, scannedAt: 0, metadataVersion: 4, unplayable: false, ...extra,
  };
}
const songs = [
  t('Where Have You Been', 'Rihanna', 4.1),
  t('Diamonds', 'Rihanna', 3.7, { genres: ['Pop'] }),
  t('Chandelier', 'Sia', 3.6, { genres: ['Pop'] }),
  t('Cheap Thrills (Remix)', 'Sia', 3.4, { featuring: ['Sean Paul'] }),
  t('lofi beats to study to', 'Lofi Girl', 62),
  t('Love Story', 'Taylor Swift', 2.9),
  t('Kaguya-sama Opening', 'Masayuki Suzuki', 1.5, { raw: { title: 'Kaguya-sama S3 OP Full', artist: null, genre: null } }),
];
const ctx: Ctx = { likes: new Set([songs[1].trackKey, songs[2].trackKey]), playlists: [{ id: 'p1', name: 'Road trip', createdAt: 0, updatedAt: 0, items: [songs[0].trackKey, songs[5].trackKey] }] };
const names = new Map(songs.flatMap((s) => [s.artist, ...s.featuring]).map((a) => [a.toLowerCase(), a]));
const opts = allOptions(songs, ctx, names);

describe('filters', () => {
  it('OR inside a kind, AND across kinds', () => {
    const f = toggle(toggle(NO_FILTERS, 'artist', 'rihanna'), 'artist', 'sia');
    expect(applyFilters(songs, f, ctx)).toHaveLength(4);
    expect(applyFilters(songs, toggle(f, 'duration', 'mid'), ctx).map((s) => s.title)).toEqual(['Where Have You Been', 'Diamonds', 'Chandelier', 'Cheap Thrills (Remix)']);
    expect(applyFilters(songs, toggle(f, 'playlist', LIKED), ctx).map((s) => s.title)).toEqual(['Diamonds', 'Chandelier']);
    expect(activeCount(toggle(f, 'playlist', LIKED))).toBe(3);
    expect(toggle(f, 'artist', 'sia').artist).toEqual(['rihanna']); // toggling again removes
  });
  it('featured artists count as the artist', () => {
    expect(applyFilters(songs, toggle(NO_FILTERS, 'artist', 'sean paul'), ctx).map((s) => s.title)).toEqual(['Cheap Thrills (Remix)']);
  });
  it('facet counts apply the other kinds only', () => {
    const c = facetCounts(songs, toggle(NO_FILTERS, 'artist', 'sia'), ctx);
    expect(c.artist.get('rihanna')).toBe(2); // adding Rihanna would show 2 more (artist ignores itself)
    expect(c.genre.get('pop')).toBe(1); // only Sia's Chandelier is pop
    expect(c.duration.get('epic')).toBeUndefined();
  });
  it('guesses vibes from words, honestly few', () => {
    expect(vibesOf(songs[3])).toContain('party');
    expect(vibesOf(songs[4])).toContain('chill');
    expect(vibesOf(songs[5])).toContain('love');
    expect(vibesOf(songs[6])).toContain('anime'); // from the original video title
    expect(vibesOf(songs[2])).toEqual([]);
  });
  it('suggests the filter the search text means', () => {
    expect(suggestFilters('rihanna', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'artist', value: 'rihanna', total: 2, score: 100 });
    expect(suggestFilters('rih', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'artist', value: 'rihanna' });
    expect(suggestFilters('chill', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'vibe', value: 'chill' });
    expect(suggestFilters('short', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'duration', value: 'short' });
    expect(suggestFilters('favourites', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'playlist', value: LIKED });
    expect(suggestFilters('road', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'playlist', value: 'p1' });
    expect(suggestFilters('pop', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'genre', value: 'pop' });
    expect(suggestFilters('paul', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'artist', value: 'sean paul' });
  });
  it('scope prefixes narrow the kind; active filters and one-letter queries give nothing', () => {
    expect(suggestFilters('vibe:', opts, NO_FILTERS).every((s) => s.kind === 'vibe')).toBe(true);
    expect(suggestFilters('vibe:', opts, NO_FILTERS).length).toBeGreaterThanOrEqual(4);
    expect(suggestFilters('by: s', opts, NO_FILTERS).map((s) => s.value).sort()).toEqual(['masayuki suzuki', 'sean paul', 'sia', 'taylor swift']);
    expect(suggestFilters('rihanna', opts, toggle(NO_FILTERS, 'artist', 'rihanna'))).toEqual([]);
    expect(suggestFilters('r', opts, NO_FILTERS)).toEqual([]);
    expect(suggestFilters('zzzz', opts, NO_FILTERS)).toEqual([]);
  });
});
