import { describe, expect, it } from 'vitest';
import { pickCover } from '@/library/covers';
import { normKey, trackKeyOf } from '@/library/identity';
import { isAudioFile } from '@/library/model';
import { lyricsFromDescription, tagsToTrack, type RawTags } from '@/library/tagsToTrack';

const base: RawTags = {
  title: null, artist: null, artists: [], album: null, albumArtist: null, trackNo: null, discNo: null,
  year: null, date: null, genres: [], lyrics: null, comment: null, purl: null, durationMs: 0,
};

describe('identity', () => {
  it('ignores case, accents, punctuation and leading articles', () => {
    expect(normKey('The Lanterns')).toBe(normKey('lanterns'));
    expect(normKey('Chloé')).toBe('chloe');
    expect(normKey("Don't Stop The Rain")).toBe(normKey('Dont Stop the Rain!'));
  });
  it('buckets duration so a re-encode keeps the same key', () => {
    expect(trackKeyOf('Ida Lune', 'Paper Crowns', 161_260)).toBe(trackKeyOf('ida lune', 'paper crowns', 160_100));
    expect(trackKeyOf('Ida Lune', 'Paper Crowns', 161_260)).not.toBe(trackKeyOf('Ida Lune', 'Paper Crowns', 200_000));
  });
});

describe('pickCover', () => {
  const folder = [
    '001 - Ida Lune - Paper Crowns [Zz9yX8wV7u6].opus',
    '001 - Ida Lune - Paper Crowns [Zz9yX8wV7u6].jpg',
    '002 - Who Called [Qq1wE2rT3y4].opus',
    'cover.png',
  ];
  it('prefers the same-name sidecar image (what yt-dlp writes)', () => {
    expect(pickCover(folder[0], folder)).toEqual({ name: folder[1], source: 'sidecar' });
  });
  it('falls back to a folder-wide cover', () => {
    expect(pickCover(folder[2], folder)).toEqual({ name: 'cover.png', source: 'folder' });
  });
  it('returns null when the folder has no images', () => {
    expect(pickCover('a.mp3', ['a.mp3', 'notes.txt'])).toBeNull();
  });
});

describe('isAudioFile', () => {
  it('accepts the formats Chrome plays and skips hidden files', () => {
    expect(isAudioFile('song.OPUS')).toBe(true);
    expect(isAudioFile('song.m4a')).toBe(true);
    expect(isAudioFile('cover.jpg')).toBe(false);
    expect(isAudioFile('.song.mp3')).toBe(false);
  });
});

describe('tagsToTrack (tags shaped like a real playlist)', () => {
  it('maps a yt-dlp file: title parsed, label channel dropped, category is not a genre, upload date kept apart', () => {
    const t = tagsToTrack(
      { ...base, title: 'Ida Lune - Paper Crowns (From Neon Drive VI: The Album)', artist: 'Atlantic Records, Ida Lune',
        artists: ['Atlantic Records, Ida Lune'], date: '20261110', genres: ['Music'], purl: 'https://www.youtube.com/watch?v=Zz9yX8wV7u6', durationMs: 161_260 },
      '001 - Ida Lune - Paper Crowns (From Neon Drive VI： The Album) [Zz9yX8wV7u6].opus',
    );
    expect(t).toMatchObject({ title: 'Paper Crowns', artist: 'Ida Lune', album: 'Neon Drive VI: The Album', year: null, uploadDate: '2026-11-10', genres: [] });
  });
  it('uses the cleaned channel when the title names no artist', () => {
    const t = tagsToTrack({ ...base, title: 'Who Called', artist: 'Ombra - Topic', artists: ['Ombra - Topic'], date: '20250101', durationMs: 120_000 }, '003 - Who Called [Qq1wE2rT3y4].opus');
    expect(t).toMatchObject({ title: 'Who Called', artist: 'Ombra' });
  });
  it('keeps proper tags from a normal music file untouched', () => {
    const t = tagsToTrack({ ...base, title: 'Pull Me To Shore', artist: 'Hollow Vale', artists: ['Hollow Vale'], album: 'Driftwood', year: 2003, trackNo: 2, genres: ['Rock'], durationMs: 236_000 }, 'x.mp3');
    expect(t).toMatchObject({ title: 'Pull Me To Shore', artist: 'Hollow Vale', album: 'Driftwood', year: 2003, genres: ['Rock'], uploadDate: null });
  });
  it('swaps "Title - Artist" uploads when the channel is the right side (files 148, 342, 295)', () => {
    const v = { ...base, date: '20200101', genres: ['Music'], durationMs: 165_000 };
    expect(tagsToTrack({ ...v, title: 'VELVET - ZARA QUINN (**OFFICIAL VIDEO**)', artist: 'Zara Quinn', artists: ['Zara Quinn'] }, 'x.opus')).toMatchObject({ artist: 'Zara Quinn', title: 'VELVET' });
    expect(tagsToTrack({ ...v, title: 'Maple Court - Juniper Hale (Official Music Video)', artist: 'Juniper Hale', artists: ['Juniper Hale'] }, 'x.opus')).toMatchObject({ artist: 'Juniper Hale', title: 'Maple Court' });
    expect(tagsToTrack({ ...v, title: 'KUMO - Kai MV', artist: 'Kai', artists: ['Kai'] }, 'x.opus')).toMatchObject({ artist: 'Kai', title: 'KUMO' });
  });
  it('does not swap normal "Artist - Title" uploads', () => {
    expect(tagsToTrack({ ...base, title: 'Nova Reyes - LOST (Official Lyric Video)', artist: 'Nova Reyes', artists: ['Nova Reyes'], date: '20250725', durationMs: 177_734 }, 'x.opus')).toMatchObject({ artist: 'Nova Reyes', title: 'LOST' });
  });
  it('splits a comma artist list into main + featuring (file 100)', () => {
    expect(tagsToTrack({ ...base, title: 'Jenna Lopes, Bulldog - On The Roof (Official Music Video)', artist: 'Jenna Lopes', artists: ['Jenna Lopes'], date: '20110101', durationMs: 266_000 }, 'x.opus')).toMatchObject({
      artist: 'Jenna Lopes',
      featuring: ['Bulldog'],
      title: 'On The Roof',
    });
  });
  // Multi-artist credits: tags shaped like real ones (title + uploader channel), before -> after noted per case.
  describe('several artists', () => {
    const rip = { ...base, date: '20240101', durationMs: 200_000 };
    const ofTitle = (title: string, artist: string | null) => tagsToTrack({ ...rip, title, artist, artists: artist ? [artist] : [] }, 'x.opus');
    it('splits the examples into main + featuring', () => {
      // was Verity + [Glass Harbor, ZOA, Mila, The Moths]
      expect(ofTitle('Leaf In A Storm (feat. Glass Harbor, ZOA, Mila & The Moths)', 'Verity, Mila & The Moths, ZOA, Glass Harbor')).toMatchObject({
        artist: 'Verity', featuring: ['Glass Harbor', 'ZOA', 'Mila & The Moths'], title: 'Leaf In A Storm',
      });
      // was Solara + [Kloven, & Mirelle]
      expect(ofTitle('Solara, Kloven, & Mirelle - Free Your Heart', 'Moonlit Records, Solara, Kloven')).toMatchObject({ artist: 'Solara', featuring: ['Kloven', 'Mirelle'] });
      // the channel itself is a credit
      expect(ofTitle('Anna', 'Рассвет feat. Анна Белова')).toMatchObject({ artist: 'Рассвет', featuring: ['Анна Белова'], title: 'Anna' });
      expect(ofTitle('Lussö x Kaye x B Block Union - Velour (Official Video)', 'Lussö')).toMatchObject({ artist: 'Lussö', featuring: ['Kaye', 'B Block Union'] });
      expect(ofTitle("Max Verlan X UNTOLD X BLUELEE - I'm Running For It [Official Audio]", 'Max Verlan')).toMatchObject({ artist: 'Max Verlan', featuring: ['UNTOLD', 'BLUELEE'] });
      expect(ofTitle('Arlo Wexler x ZIVE - Star Melody (Lyrics) Edvard Artamov ft. Lenna', 'The Mood Guide')).toMatchObject({ artist: 'Arlo Wexler', featuring: ['ZIVE', 'Lenna'] });
      expect(ofTitle('øverglow x kaidenshi - frostfall', 'dreamhaven')).toMatchObject({ artist: 'øverglow', featuring: ['kaidenshi'] });
      expect(ofTitle('Marzena Kowalczyk X Bellaroque - Slow Dance (official music video)', 'nightowlrecords')).toMatchObject({ artist: 'Marzena Kowalczyk', featuring: ['Bellaroque'] });
    });
    it('splits a lone "&" only when the uploader channel is one side (channels)', () => {
      expect(ofTitle('Theo again.. & Baby Lune - letmebealone', 'Theo again . .')).toMatchObject({ artist: 'Theo again..', featuring: ['Baby Lune'], title: 'letmebealone' });
      expect(ofTitle('Remy Vance & Neon Kid - Distant Love', 'RetroDrive, Remy Vance')).toMatchObject({ artist: 'Remy Vance', featuring: ['Neon Kid'] });
      expect(ofTitle('Ravello & Muna - VIPER', 'velo music')).toMatchObject({ artist: 'Ravello & Muna', featuring: [] }); // no evidence: one act
      expect(ofTitle('Sam & Dave - Late Shift', 'Shift World')).toMatchObject({ artist: 'Sam & Dave', featuring: [] });
      expect(ofTitle('Nico & Vinz - Wristwatch (Official Video)', 'Nico & Vinz')).toMatchObject({ artist: 'Nico & Vinz', featuring: [] });
      expect(ofTitle('VXNTA & The Rogues - CONQUEROR', 'VXNTA')).toMatchObject({ artist: 'VXNTA & The Rogues', featuring: [] }); // "& The" stays
      expect(ofTitle("Earth, Wind & Fire - Let's Move (Official HD Video)", 'Earth Wind & Fire')).toMatchObject({ artist: 'Earth, Wind & Fire', featuring: [] });
    });
    it('swaps "Title x Title - Artist" uploads without splitting the title', () => {
      expect(ofTitle('Moth To A Lamp x Small Hours - The Wanderers', 'The Wanderers')).toMatchObject({ artist: 'The Wanderers', title: 'Moth To A Lamp x Small Hours', featuring: [] }); // invented
    });
    it('reads a multi-value ARTISTS tag as main + featuring (was "A, B" as one artist)', () => {
      const t = tagsToTrack({ ...base, title: 'Song', artist: 'Darius Kane & ZOA', artists: ['Darius Kane', 'ZOA'], durationMs: 200_000 }, 'x.flac');
      expect(t).toMatchObject({ artist: 'Darius Kane', featuring: ['ZOA'], title: 'Song' });
      expect(tagsToTrack({ ...base, title: 'Song', artists: ['A', 'B feat. C', 'a'], durationMs: 1 }, 'x.flac')).toMatchObject({ artist: 'A', featuring: ['B', 'C'] });
    });
    it('splits a credit in a normal artist tag, but keeps duos, bands and commas', () => {
      const tag = (artist: string) => tagsToTrack({ ...base, title: 'Song', artist, artists: [artist], durationMs: 1 }, 'x.mp3');
      expect(tag('Marshvale x Lomax Brothers')).toMatchObject({ artist: 'Marshvale', featuring: ['Lomax Brothers'] });
      expect(tag('A feat. B & C')).toMatchObject({ artist: 'A', featuring: ['B', 'C'] });
      expect(tag('山本光、田中星')).toMatchObject({ artist: '山本光', featuring: ['田中星'] });
      for (const act of ['Simon & Garfunkel', 'Earth, Wind & Fire', 'Tyler, The Creator', 'Crosby, Stills, Nash & Young', 'Mumford & Sons', 'Florence + The Machine', 'Theo again..', 'Of Monsters and Men']) {
        expect(tag(act)).toMatchObject({ artist: act, featuring: [] });
      }
    });
  });
  it('falls back to the filename when there are no tags', () => {
    const t = tagsToTrack({ ...base, durationMs: 90_000 }, '012 - Rinoa - Don\'t Stop The Rain [Ab3dEf6hIj0].mp3');
    expect(t).toMatchObject({ title: "Don't Stop The Rain", artist: 'Rinoa' });
  });
});

describe('lyricsFromDescription', () => {
  it('extracts a Lyrics: block and stops at credits and links', () => {
    const desc = 'Shot by A. Director\n\nLyrics:\nPaper lanterns on the water\nCounting every light\nHold the oar a little longer\nWe drift into the night\n\nFollow Nova Reyes\n→ https://x;https://www.youtube.com/watch?v=Pp0oI9uY8t7';
    expect(lyricsFromDescription(desc)).toBe('Paper lanterns on the water\nCounting every light\nHold the oar a little longer\nWe drift into the night');
  });
  it('returns null without a lyrics block', () => {
    expect(lyricsFromDescription('Stream now: https://x\n#music')).toBeNull();
  });
});
