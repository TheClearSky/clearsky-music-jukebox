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
    expect(normKey('The Smiths')).toBe(normKey('smiths'));
    expect(normKey('Beyoncé')).toBe('beyonce');
    expect(normKey("Don't Stop The Music")).toBe(normKey('Dont Stop the Music!'));
  });
  it('buckets duration so a re-encode keeps the same key', () => {
    expect(trackKeyOf('Tove Lo', 'Blood In Your Eyes', 161_260)).toBe(trackKeyOf('tove lo', 'blood in your eyes', 160_100));
    expect(trackKeyOf('Tove Lo', 'Blood In Your Eyes', 161_260)).not.toBe(trackKeyOf('Tove Lo', 'Blood In Your Eyes', 200_000));
  });
});

describe('pickCover', () => {
  const folder = [
    '001 - Tove Lo - Blood In Your Eyes [UqdOZmMQfSk].opus',
    '001 - Tove Lo - Blood In Your Eyes [UqdOZmMQfSk].jpg',
    '002 - Who Wanted [IHeegWng7so].opus',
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

describe('tagsToTrack (real tags from the test playlist)', () => {
  it('maps a yt-dlp file: title parsed, label channel dropped, category is not a genre, upload date kept apart', () => {
    const t = tagsToTrack(
      { ...base, title: 'Tove Lo - Blood In Your Eyes (From Grand Theft Auto VI: The Album)', artist: 'Atlantic Records, Tove Lo',
        artists: ['Atlantic Records, Tove Lo'], date: '20261110', genres: ['Music'], purl: 'https://www.youtube.com/watch?v=UqdOZmMQfSk', durationMs: 161_260 },
      '001 - Tove Lo - Blood In Your Eyes (From Grand Theft Auto VI： The Album) [UqdOZmMQfSk].opus',
    );
    expect(t).toMatchObject({ title: 'Blood In Your Eyes', artist: 'Tove Lo', album: 'Grand Theft Auto VI: The Album', year: null, uploadDate: '2026-11-10', genres: [] });
  });
  it('uses the cleaned channel when the title names no artist', () => {
    const t = tagsToTrack({ ...base, title: 'Who Wanted', artist: 'Sombr - Topic', artists: ['Sombr - Topic'], date: '20250101', durationMs: 120_000 }, '003 - Who Wanted [IHeegWng7so].opus');
    expect(t).toMatchObject({ title: 'Who Wanted', artist: 'Sombr' });
  });
  it('keeps proper tags from a normal music file untouched', () => {
    const t = tagsToTrack({ ...base, title: 'Bring Me To Life', artist: 'Evanescence', artists: ['Evanescence'], album: 'Fallen', year: 2003, trackNo: 2, genres: ['Rock'], durationMs: 236_000 }, 'x.mp3');
    expect(t).toMatchObject({ title: 'Bring Me To Life', artist: 'Evanescence', album: 'Fallen', year: 2003, genres: ['Rock'], uploadDate: null });
  });
  it('swaps "Title - Artist" uploads when the channel is the right side (real files 148, 342, 295)', () => {
    const v = { ...base, date: '20200101', genres: ['Music'], durationMs: 165_000 };
    expect(tagsToTrack({ ...v, title: 'LUXURY - AZEALIA BANKS (**OFFICIAL VIDEO**)', artist: 'Azealia Banks', artists: ['Azealia Banks'] }, 'x.opus')).toMatchObject({ artist: 'Azealia Banks', title: 'LUXURY' });
    expect(tagsToTrack({ ...v, title: 'Highland Park - Willow Stephens (Official Music Video)', artist: 'Willow Stephens', artists: ['Willow Stephens'] }, 'x.opus')).toMatchObject({ artist: 'Willow Stephens', title: 'Highland Park' });
    expect(tagsToTrack({ ...v, title: 'YOKU - Eve MV', artist: 'Eve', artists: ['Eve'] }, 'x.opus')).toMatchObject({ artist: 'Eve', title: 'YOKU' });
  });
  it('does not swap normal "Artist - Title" uploads', () => {
    expect(tagsToTrack({ ...base, title: 'Chris Grey - WRONG (Official Lyric Video)', artist: 'Chris Grey', artists: ['Chris Grey'], date: '20250725', durationMs: 177_734 }, 'x.opus')).toMatchObject({ artist: 'Chris Grey', title: 'WRONG' });
  });
  it('splits a comma artist list into main + featuring (real file 100)', () => {
    expect(tagsToTrack({ ...base, title: 'Jennifer Lopez, Pitbull - On The Floor (Official Music Video)', artist: 'Jennifer Lopez', artists: ['Jennifer Lopez'], date: '20110101', durationMs: 266_000 }, 'x.opus')).toMatchObject({
      artist: 'Jennifer Lopez',
      featuring: ['Pitbull'],
      title: 'On The Floor',
    });
  });
  // Multi-artist credits: real tags (title + uploader channel) from Deepak's library, before -> after noted per case.
  describe('several artists', () => {
    const rip = { ...base, date: '20240101', durationMs: 200_000 };
    const ofTitle = (title: string, artist: string | null) => tagsToTrack({ ...rip, title, artist, artists: artist ? [artist] : [] }, 'x.opus');
    it('splits the real examples into main + featuring', () => {
      // was Justice + [Tame Impala, SZA, King Gizzard, The Lizard Wizard]
      expect(ofTitle('Flower In A Hurricane (feat. Tame Impala, SZA, King Gizzard & The Lizard Wizard)', 'Justice, King Gizzard & The Lizard Wizard, SZA, Tame Impala')).toMatchObject({
        artist: 'Justice', featuring: ['Tame Impala', 'SZA', 'King Gizzard & The Lizard Wizard'], title: 'Flower In A Hurricane',
      });
      // was Prospa + [Cloonee, & Sybil]
      expect(ofTitle('Prospa, Cloonee, & Sybil - Free Your Mind', 'CircoLoco Records, Prospa, Cloonee')).toMatchObject({ artist: 'Prospa', featuring: ['Cloonee', 'Sybil'] });
      // the channel itself is a credit
      expect(ofTitle('Eva', 'Винтаж feat. Ева Польна')).toMatchObject({ artist: 'Винтаж', featuring: ['Ева Польна'], title: 'Eva' });
      expect(ofTitle('Cassö x Raye x D Block Europe - Prada (Official Video)', 'Cassö')).toMatchObject({ artist: 'Cassö', featuring: ['Raye', 'D Block Europe'] });
      expect(ofTitle("Sam Tinnesz X UNSECRET X GREYLEE - I'm Coming For It [Official Audio]", 'Sam Tinnesz')).toMatchObject({ artist: 'Sam Tinnesz', featuring: ['UNSECRET', 'GREYLEE'] });
      expect(ofTitle('Alan Walker x VIZE - Space Melody (Lyrics) Edward Artemyev ft. Leony', 'The Vibe Guide')).toMatchObject({ artist: 'Alan Walker', featuring: ['VIZE', 'Leony'] });
      expect(ofTitle('øneheart x reidenshi - snowfall', 'dreamscape')).toMatchObject({ artist: 'øneheart', featuring: ['reidenshi'] });
      expect(ofTitle('Karolina Stanisławczyk X Urbaniaque - Slow Motion (official music video)', 'hypsteriarecords')).toMatchObject({ artist: 'Karolina Stanisławczyk', featuring: ['Urbaniaque'] });
    });
    it('splits a lone "&" only when the uploader channel is one side (real channels)', () => {
      expect(ofTitle('Fred again.. & Baby Keem - leavemealone', 'Fred again . .')).toMatchObject({ artist: 'Fred again..', featuring: ['Baby Keem'], title: 'leavemealone' });
      expect(ofTitle('Ollie Wride & Sunglasses Kid - Stranger Love', 'NewRetroWave, Ollie Wride')).toMatchObject({ artist: 'Ollie Wride', featuring: ['Sunglasses Kid'] });
      expect(ofTitle('Mcbaise & Muthi - COBRA', 'mc bess')).toMatchObject({ artist: 'Mcbaise & Muthi', featuring: [] }); // no evidence: one act
      expect(ofTitle('Pete & Bas - Sindhu Sesh', 'Sindhu World')).toMatchObject({ artist: 'Pete & Bas', featuring: [] });
      expect(ofTitle('Ayo & Teo - Rolex (Official Video)', 'Ayo & Teo')).toMatchObject({ artist: 'Ayo & Teo', featuring: [] });
      expect(ofTitle('NXCRE & The Villains - USURPER', 'NXCRE')).toMatchObject({ artist: 'NXCRE & The Villains', featuring: [] }); // "& The" stays
      expect(ofTitle("Earth, Wind & Fire - Let's Groove (Official HD Video)", 'Earth Wind & Fire')).toMatchObject({ artist: 'Earth, Wind & Fire', featuring: [] });
    });
    it('swaps "Title x Title - Artist" uploads without splitting the title', () => {
      expect(ofTitle('Moth To A Flame x After Hours - The Weeknd', 'The Weeknd')).toMatchObject({ artist: 'The Weeknd', title: 'Moth To A Flame x After Hours', featuring: [] }); // invented
    });
    it('reads a multi-value ARTISTS tag as main + featuring (was "A, B" as one artist)', () => {
      const t = tagsToTrack({ ...base, title: 'Song', artist: 'Kendrick Lamar & SZA', artists: ['Kendrick Lamar', 'SZA'], durationMs: 200_000 }, 'x.flac');
      expect(t).toMatchObject({ artist: 'Kendrick Lamar', featuring: ['SZA'], title: 'Song' });
      expect(tagsToTrack({ ...base, title: 'Song', artists: ['A', 'B feat. C', 'a'], durationMs: 1 }, 'x.flac')).toMatchObject({ artist: 'A', featuring: ['B', 'C'] });
    });
    it('splits a credit in a normal artist tag, but keeps duos, bands and commas', () => {
      const tag = (artist: string) => tagsToTrack({ ...base, title: 'Song', artist, artists: [artist], durationMs: 1 }, 'x.mp3');
      expect(tag('Marshmello x Jonas Brothers')).toMatchObject({ artist: 'Marshmello', featuring: ['Jonas Brothers'] });
      expect(tag('A feat. B & C')).toMatchObject({ artist: 'A', featuring: ['B', 'C'] });
      expect(tag('米津玄師、菅田将暉')).toMatchObject({ artist: '米津玄師', featuring: ['菅田将暉'] });
      for (const act of ['Simon & Garfunkel', 'Earth, Wind & Fire', 'Tyler, The Creator', 'Crosby, Stills, Nash & Young', 'Mumford & Sons', 'Florence + The Machine', 'Fred again..', 'Of Monsters and Men']) {
        expect(tag(act)).toMatchObject({ artist: act, featuring: [] });
      }
    });
  });
  it('falls back to the filename when there are no tags', () => {
    const t = tagsToTrack({ ...base, durationMs: 90_000 }, '012 - Rihanna - Don\'t Stop The Music [yd8jh9QYfEs].mp3');
    expect(t).toMatchObject({ title: "Don't Stop The Music", artist: 'Rihanna' });
  });
});

describe('lyricsFromDescription', () => {
  it('extracts a Lyrics: block and stops at credits and links', () => {
    const desc = 'Shot by Tommy Kelly\n\nLyrics:\nBaby tell me lies\nWhisper them on to my body\nMake me feel alive\nIntertwining til I forget\n\nFollow Chris Grey\n→ https://x;https://www.youtube.com/watch?v=IT6svoR9M-0';
    expect(lyricsFromDescription(desc)).toBe('Baby tell me lies\nWhisper them on to my body\nMake me feel alive\nIntertwining til I forget');
  });
  it('returns null without a lyrics block', () => {
    expect(lyricsFromDescription('Stream now: https://x\n#music')).toBeNull();
  });
});
