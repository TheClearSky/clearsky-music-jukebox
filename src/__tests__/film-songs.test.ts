import { describe, expect, it } from 'vitest';
import { readCredits } from '@/library/credits';
import { commentOf } from '@/library/readTags';
import { tagsToTrack, type RawTags } from '@/library/tagsToTrack';

/* Film songs name the song first, then the film, the actors and the singers. Titles, films and most people are made up. */
const read = (title: string, comment: string | null, artist = 'T-Series') => {
  const t: RawTags = { title, artist, artists: [artist], album: null, albumArtist: null, trackNo: null, discNo: null, year: null, date: '20200101', genres: [], lyrics: null, comment, purl: 'https://www.youtube.com/watch?v=x', durationMs: 200_000 };
  const r = tagsToTrack(t, 'x.opus');
  return [r.title, r.artist, r.featuring.join(', '), r.album ?? ''];
};

describe('film songs', () => {
  it('the song is the title, the credited singers are the artists, the film is the album', () => {
    const desc = 'Listen now!\nSong - Paper Moon\nFilm - City Of Rain\nSinger - Mira Sandhu, Kabir Rao\nMusic Director - Dev Anan\nArtist - Asha Verma, Rohan Seth\nMusic On - T-Series';
    const want = ['Paper Moon', 'Mira Sandhu', 'Kabir Rao', 'City Of Rain'];
    expect(read('Paper Moon Full Video Song | City Of Rain | Asha Verma, Rohan Seth | Mira S, Kabir Rao', desc)).toEqual(want);
    expect(read('PAPER MOON Full Video Song | CITY OF RAIN | Asha Verma |T-Series', desc.toUpperCase())).toEqual(want);
    expect(read('Full Video: Paper Moon | City Of Rain | Rohan Seth', desc)).toEqual(want);
    expect(read('LYRICAL: Paper Moon Video Song | City Of Rain', desc)).toEqual(want);
    expect(read('Paper Moon [Full Song] City Of Rain', desc)).toEqual(want);
    expect(read('Paper Moon (Full Song) Film - City Of Rain', desc)).toEqual(want);
    expect(read('Paper Moon Full Video - City Of Rain|Asha,Rohan|Mira Sandhu', desc)).toEqual(want);
    expect(read('City Of Rain | Paper Moon | Asha Verma', desc)).toEqual(want);
    expect(read('"Paper Moon" (Full Song) City Of Rain | Asha Verma', desc)).toEqual(want);
  });

  it('without credits: a well-known singer in the title is found among the actors, in one spelling', () => {
    expect(read('Paper Moon | City Of Rain | Salman Khan | Shreya Ghosal', null)).toEqual(['Paper Moon', 'Shreya Ghoshal', '', '']);
    expect(read('Paper Moon - Arijit Singh | Hindi Song 2019', null)).toEqual(['Paper Moon', 'Arijit Singh', '', '']);
    expect(read('Tum Mere Paper Moon - CITY OF RAIN', null, 'someone77')).toEqual(['Tum Mere Paper Moon', 'someone77', '', 'City Of Rain']);
  });

  it('a description copied from another film does not beat the title', () => {
    const desc = 'Song: Paper Moon\nSinger: Mira Sandhu\nMovie: Another Story\nStarcast: Asha Verma, Rohan Seth';
    expect(read('Paper Moon Full Video Song | City Of Rain | Asha Verma, Rohan Seth | Mira', desc)).toEqual(['Paper Moon', 'Mira Sandhu', '', 'City Of Rain']);
    expect(read('Agar Tum Paper Moon - Rainfall (HD)', null, 'someone77')).toEqual(['Agar Tum Paper Moon', 'someone77', '', 'Rainfall']);
  });

  it('what tells versions apart stays', () => {
    expect(read('Paper Moon (Female) | City Of Rain | Alka Yagnik', null)[0]).toBe('Paper Moon (Female)');
    expect(read('Paper Moon - LoFi Revibed | Alka Yagnik', null)[0]).toBe('Paper Moon (LoFi Revibed)');
    expect(read('Paper Moon - Male Version - City Of Rain | Kumar Sanu', null)[0]).toBe('Paper Moon (Male Version)');
  });

  it('"Artist - Title" stays as it was', () => {
    expect(read('Nova Reyes - LOST (Official Lyric Video)', 'Singer: Someone Else\nMusic: Nova Reyes', 'Nova Reyes').slice(0, 2)).toEqual(['LOST', 'Nova Reyes']);
    expect(read('Hollow Vale - Pull Me (Official HD Music Video) ft. Theo Marsh', 'Vocals: Ida', 'Hollow Vale').slice(0, 3)).toEqual(['Pull Me', 'Hollow Vale', 'Theo Marsh']);
    expect(read('MoonWorks - Afterglow (feat. Kirabell)', 'Vocals: Kirabell', 'Uploads').slice(0, 3)).toEqual(['Afterglow', 'MoonWorks', 'Kirabell']);
    expect(read('Sanam - Paper Moon | Official Music Video', 'Song Name: Paper Moon\nSinger: Mira Sandhu', 'Universal Music India').slice(0, 3)).toEqual(['Paper Moon', 'Sanam', 'Mira Sandhu']);
  });

  it('properly tagged files are not touched', () => {
    const t: RawTags = { title: 'Paper Moon | City Of Rain | Alka Yagnik', artist: 'Mira', artists: ['Mira'], album: 'A', albumArtist: null, trackNo: 1, discNo: null, year: 2001, date: null, genres: [], lyrics: null, comment: null, purl: null, durationMs: 1000 };
    expect(tagsToTrack(t, 'x.flac')).toMatchObject({ title: t.title, artist: 'Mira', album: 'A' });
  });

  it('an M4A whose comment is only the page address: the description is read too', () => {
    const meta = { common: { comments: [{ text: 'https://example.com/v' }] }, native: { iTunes: [{ id: 'desc', value: 'Singer: Mira' }, { id: 'ldes', value: 'Singer: Mira Sandhu' }] } } as never;
    expect(commentOf(meta)).toBe('https://example.com/v\nSinger: Mira Sandhu');
    expect(commentOf({ common: { comments: [{ text: 'my own words' }] }, native: {} } as never)).toBe('my own words');
  });

  it('reads the credits of the first song only, and not who recorded it', () => {
    const c = readCredits('Song: Paper Moon\nVocals Recorded By: Some Engineer\nSingers: MIRA SANDHU & K.K\nSinger: Someone Older\nMusic Label: T-Series');
    expect(c).toMatchObject({ song: 'Paper Moon', singers: ['Mira Sandhu', 'KK'] });
    expect(readCredits('Provided to YouTube by X\n\nPaper Moon · Mira Sandhu\n\nCity').singers).toEqual(['Mira Sandhu']);
  });
});
