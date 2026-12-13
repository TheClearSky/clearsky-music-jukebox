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
  t('Where Did You Go', 'Rinoa', 4.1),
  t('Sapphires', 'Rinoa', 3.7, { genres: ['Pop'] }),
  t('Lantern', 'Siv', 3.6, { genres: ['Pop'] }),
  t('Cheap Tricks (Remix)', 'Siv', 3.4, { featuring: ['Sam Pell'] }),
  t('lofi beats to study to', 'Lofi Owl', 62),
  t('Love Letter', 'Tara Snow', 2.9),
  t('Hoshimi-sama Opening', 'Masaki Sora', 1.5, { raw: { title: 'Hoshimi-sama S3 OP Full', artist: null, genre: null } }),
];
const ctx: Ctx = { likes: new Set([songs[1].trackKey, songs[2].trackKey]), playlists: [{ id: 'p1', name: 'Road trip', createdAt: 0, updatedAt: 0, items: [songs[0].trackKey, songs[5].trackKey] }] };
const names = new Map(songs.flatMap((s) => [s.artist, ...s.featuring]).map((a) => [a.toLowerCase(), a]));
const opts = allOptions(songs, ctx, names);

describe('filters', () => {
  it('OR inside a kind, AND across kinds', () => {
    const f = toggle(toggle(NO_FILTERS, 'artist', 'rinoa'), 'artist', 'siv');
    expect(applyFilters(songs, f, ctx)).toHaveLength(4);
    expect(applyFilters(songs, toggle(f, 'duration', 'mid'), ctx).map((s) => s.title)).toEqual(['Where Did You Go', 'Sapphires', 'Lantern', 'Cheap Tricks (Remix)']);
    expect(applyFilters(songs, toggle(f, 'playlist', LIKED), ctx).map((s) => s.title)).toEqual(['Sapphires', 'Lantern']);
    expect(activeCount(toggle(f, 'playlist', LIKED))).toBe(3);
    expect(toggle(f, 'artist', 'siv').artist).toEqual(['rinoa']); // toggling again removes
  });
  it('featured artists count as the artist', () => {
    expect(applyFilters(songs, toggle(NO_FILTERS, 'artist', 'sam pell'), ctx).map((s) => s.title)).toEqual(['Cheap Tricks (Remix)']);
  });
  it('facet counts apply the other kinds only', () => {
    const c = facetCounts(songs, toggle(NO_FILTERS, 'artist', 'siv'), ctx);
    expect(c.artist.get('rinoa')).toBe(2); // adding Rinoa would show 2 more (artist ignores itself)
    expect(c.genre.get('pop')).toBe(1); // only Siv's Lantern is pop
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
    expect(suggestFilters('rinoa', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'artist', value: 'rinoa', total: 2, score: 100 });
    expect(suggestFilters('rin', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'artist', value: 'rinoa' });
    expect(suggestFilters('chill', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'vibe', value: 'chill' });
    expect(suggestFilters('short', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'duration', value: 'short' });
    expect(suggestFilters('favourites', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'playlist', value: LIKED });
    expect(suggestFilters('road', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'playlist', value: 'p1' });
    expect(suggestFilters('pop', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'genre', value: 'pop' });
    expect(suggestFilters('pell', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'artist', value: 'sam pell' });
  });
  it('scope prefixes narrow the kind; active filters and one-letter queries give nothing', () => {
    expect(suggestFilters('vibe:', opts, NO_FILTERS).every((s) => s.kind === 'vibe')).toBe(true);
    expect(suggestFilters('vibe:', opts, NO_FILTERS).length).toBeGreaterThanOrEqual(4);
    expect(suggestFilters('by: s', opts, NO_FILTERS).map((s) => s.value).sort()).toEqual(['masaki sora', 'sam pell', 'siv', 'tara snow']);
    expect(suggestFilters('rinoa', opts, toggle(NO_FILTERS, 'artist', 'rinoa'))).toEqual([]);
    expect(suggestFilters('r', opts, NO_FILTERS)).toEqual([]);
    expect(suggestFilters('zzzz', opts, NO_FILTERS)).toEqual([]);
  });
});
