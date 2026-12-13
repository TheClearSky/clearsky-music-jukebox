import { describe, expect, it } from 'vitest';
import { cleanChannel, parseVideoTitle, splitArtistCredit, splitLoneAmpersand, uploaderNames } from '@/library/titleParse';

// Every input below is made up, shaped like the video titles real rips carry.
describe('parseVideoTitle', () => {
  it('splits "Artist - Title" and drops video noise', () => {
    expect(parseVideoTitle('Nova Reyes - LOST (Official Lyric Video)')).toMatchObject({ artist: 'Nova Reyes', title: 'LOST', featuring: [] });
    expect(parseVideoTitle('Rinoa - Don\'t Stop The Rain')).toMatchObject({ artist: 'Rinoa', title: "Don't Stop The Rain" });
    expect(parseVideoTitle('Pellow - Just The Way We Were (Official 4K Video)')).toMatchObject({ artist: 'Pellow', title: 'Just The Way We Were' });
    expect(parseVideoTitle('Ivy Calder - MOONFLOWER (Official Lyric Video)')).toMatchObject({ artist: 'Ivy Calder', title: 'MOONFLOWER' });
  });

  it('keeps an album hint from "(From …)"', () => {
    expect(parseVideoTitle('Ida Lune - Paper Crowns (From Neon Drive VI: The Album)')).toMatchObject({
      artist: 'Ida Lune',
      title: 'Paper Crowns',
      albumHint: 'Neon Drive VI: The Album',
    });
  });

  it('pulls featured artists from after the noise', () => {
    expect(parseVideoTitle('Hollow Vale - Pull Me To Shore (Official HD Music Video) ft. Theo Marsh')).toMatchObject({
      artist: 'Hollow Vale',
      title: 'Pull Me To Shore',
      featuring: ['Theo Marsh'],
    });
    expect(parseVideoTitle('Rhea Monroe - Let Me Wander (Official Video) ft. Fable')).toMatchObject({ title: 'Let Me Wander', featuring: ['Fable'] });
  });

  it('reads featured artists from a title with no artist', () => {
    expect(parseVideoTitle('Leaf In A Storm (feat. Glass Harbor, ZOA, Mila & The Moths)')).toMatchObject({
      artist: null,
      title: 'Leaf In A Storm',
      featuring: ['Glass Harbor', 'ZOA', 'Mila & The Moths'], // one band, not two
    });
  });

  it('handles Japanese 「title」 and title／artist forms', () => {
    expect(parseVideoTitle('星野ゆめ feat. Kirabell「Afterglow」MV（TVアニメ『星の庭』4th season OPテーマ）')).toMatchObject({
      artist: '星野ゆめ',
      featuring: ['Kirabell'],
      title: 'Afterglow',
    });
    expect(parseVideoTitle('夜明けのうた feat. みのりん（CV：青木はるか）／MoonWorks')).toMatchObject({
      title: '夜明けのうた',
      artist: 'MoonWorks',
      featuring: ['みのりん'],
    });
  });

  it('reads "“Title” by Artist", also between | separators', () => {
    expect(parseVideoTitle('Neon Drive: Nightrunners | “I Really Want to Stay Up All Night” by Wren Hollis | Music Video')).toMatchObject({
      title: 'I Really Want to Stay Up All Night',
      artist: 'Wren Hollis',
    });
    expect(parseVideoTitle('"I Wouldn\'t Wait" by We Were Here (Lyric Video)')).toMatchObject({ title: "I Wouldn't Wait", artist: 'We Were Here' });
    expect(parseVideoTitle('Ray D. Bloom - Stay by Me')).toMatchObject({ artist: 'Ray D. Bloom', title: 'Stay by Me' }); // unquoted "by" never splits
  });

  it('takes the artists from a fully bracketed right side', () => {
    expect(parseVideoTitle('Blue Jersey Remix SLOWED - (Kendro x Vxlkaii)')).toMatchObject({
      title: 'Blue Jersey Remix SLOWED',
      artist: 'Kendro',
      featuring: ['Vxlkaii'],
    });
  });

  it('unwraps quoted titles and drops 【…】 tags', () => {
    expect(parseVideoTitle("MIRAE - ‘별(STAR)’ M/V")).toMatchObject({ artist: 'MIRAE', title: '별(STAR)' });
    expect(parseVideoTitle('9LUX - "WHY TF?" (Official Audio)')).toMatchObject({ artist: '9LUX', title: 'WHY TF?' });
    expect(parseVideoTitle('「Caramel」')).toMatchObject({ title: 'Caramel' });
    expect(parseVideoTitle('【ダンエボ】Pin Pon Pan【外部出力録画】')).toMatchObject({ title: 'Pin Pon Pan' });
  });

  it("reads K-pop style Artist 'Title' but not prose with quotes", () => {
    expect(parseVideoTitle("lumina 루미나 'Night Shift'")).toMatchObject({ artist: 'lumina 루미나', title: 'Night Shift' });
    expect(parseVideoTitle('Velvet Static "TRANSMISSION" Official')).toMatchObject({ artist: 'Velvet Static', title: 'TRANSMISSION' });
    expect(parseVideoTitle('Marco Bellini canta "Sognolinensina" da "Formula tre" del 1975').artist).toBeNull();
  });

  it('does not split names that contain a plain slash', () => {
    expect(parseVideoTitle('AB/CD - Back In Blue (Official Video)')).toMatchObject({ artist: 'AB/CD', title: 'Back In Blue' });
  });

  it('leaves plain titles alone', () => {
    expect(parseVideoTitle('Who Called')).toMatchObject({ artist: null, title: 'Who Called', featuring: [] });
    expect(parseVideoTitle('MONTAGEM RAIO (SUPER SLOWED)')).toMatchObject({ title: 'MONTAGEM RAIO (SUPER SLOWED)' });
  });
});

// Multi-artist credits (made-up names shaped like real credits).
describe('splitArtistCredit', () => {
  it('splits on x / X / × / vs, spaces required', () => {
    expect(splitArtistCredit('Lussö x Kaye x B Block Union', 'title')).toEqual(['Lussö', 'Kaye', 'B Block Union']);
    expect(splitArtistCredit('Max Verlan X UNTOLD X BLUELEE', 'title')).toEqual(['Max Verlan', 'UNTOLD', 'BLUELEE']);
    expect(splitArtistCredit('øverglow x kaidenshi', 'tag')).toEqual(['øverglow', 'kaidenshi']);
    expect(splitArtistCredit('Marzena Kowalczyk X Bellaroque', 'title')).toEqual(['Marzena Kowalczyk', 'Bellaroque']);
    expect(splitArtistCredit('DJ Kitsune vs Orrin', 'title')).toEqual(['DJ Kitsune', 'Orrin']);
    expect(splitArtistCredit('Vexa vs. Simmerin’ on 4 Burners', 'tag')).toEqual(['Vexa', 'Simmerin’ on 4 Burners']);
    expect(splitArtistCredit('A × B', 'tag')).toEqual(['A', 'B']);
    expect(splitArtistCredit('X Ambassadors', 'tag')).toEqual(['X Ambassadors']); // no space before the x
    expect(splitArtistCredit('Malcolm X', 'tag')).toEqual(['Malcolm X']);
  });

  it('splits feat./ft./featuring and "(with X)"', () => {
    expect(splitArtistCredit('Рассвет feat. Анна Белова', 'tag')).toEqual(['Рассвет', 'Анна Белова']);
    expect(splitArtistCredit('Marco Vetti feat Rio Blaze & Nina Starr', 'title')).toEqual(['Marco Vetti', 'Rio Blaze', 'Nina Starr']);
    expect(splitArtistCredit('A feat. B & C', 'tag')).toEqual(['A', 'B', 'C']);
    expect(splitArtistCredit('A (with B)', 'tag')).toEqual(['A', 'B']);
    expect(splitArtistCredit('A ft. Simon & Garfunkel', 'tag')).toEqual(['A', 'Simon & Garfunkel']);
  });

  it('commas separate people in a video title, but known acts and "Tyler, The Creator" stay whole', () => {
    expect(splitArtistCredit('Solara, Kloven, & Mirelle', 'title')).toEqual(['Solara', 'Kloven', 'Mirelle']);
    expect(splitArtistCredit('Julien Marchal, Mr Pixel & JulIAn', 'title')).toEqual(['Julien Marchal', 'Mr Pixel', 'JulIAn']);
    expect(splitArtistCredit('Glass Harbor, ZOA, Mila & The Moths', 'title')).toEqual(['Glass Harbor', 'ZOA', 'Mila & The Moths']);
    expect(splitArtistCredit('Earth, Wind & Fire', 'title')).toEqual(['Earth, Wind & Fire']);
    expect(splitArtistCredit('Crosby, Stills, Nash & Young', 'title')).toEqual(['Crosby, Stills, Nash & Young']);
    expect(splitArtistCredit('Tyler, The Creator', 'title')).toEqual(['Tyler, The Creator']);
    expect(splitArtistCredit('Tyler, The Creator, Lena Ortiz', 'title')).toEqual(['Tyler, The Creator', 'Lena Ortiz']);
    expect(splitArtistCredit('Darius Kane, Mumford & Sons', 'title')).toEqual(['Darius Kane', 'Mumford & Sons']);
    expect(splitArtistCredit('Florence + The Machine, Of Monsters and Men', 'title')).toEqual(['Florence + The Machine', 'Of Monsters and Men']);
  });

  it('keeps a lone "&" / "and" as one act (duo or band)', () => {
    for (const act of ['Sam & Dave', 'VXNTA & The Rogues', 'Nico & Vinz', 'Simon & Garfunkel', 'Florence + The Machine', 'Mumford & Sons',
      'Of Monsters and Men', 'Theo again..', 'Theo again.. & Baby Lune', 'Remy Vance & Neon Kid', 'Ravello & Muna', 'MATT AND KIM']) {
      expect(splitArtistCredit(act, 'title')).toEqual([act]);
      expect(splitArtistCredit(act, 'tag')).toEqual([act]);
    }
  });

  it('keeps commas in a tag ("Earth, Wind & Fire", "Tyler, The Creator", "Crosby, Stills, Nash & Young")', () => {
    expect(splitArtistCredit('Earth, Wind & Fire', 'tag')).toEqual(['Earth, Wind & Fire']);
    expect(splitArtistCredit('Tyler, The Creator', 'tag')).toEqual(['Tyler, The Creator']);
    expect(splitArtistCredit('Crosby, Stills, Nash & Young', 'tag')).toEqual(['Crosby, Stills, Nash & Young']);
  });

  it('splits a CJK 、 list', () => {
    expect(splitArtistCredit('山本光、田中星', 'tag')).toEqual(['山本光', '田中星']);
    expect(splitArtistCredit('KAZEYO、Rin、MiKA', 'title')).toEqual(['KAZEYO', 'Rin', 'MiKA']);
  });

  it('never leaves joiners or empty names, and de-duplicates case-insensitively', () => {
    expect(splitArtistCredit('A, B, and C', 'title')).toEqual(['A', 'B', 'C']);
    expect(splitArtistCredit('A, , B,', 'title')).toEqual(['A', 'B']);
    expect(splitArtistCredit('A x a feat. A, B', 'tag')).toEqual(['A', 'B']);
    expect(splitArtistCredit('Ky/Ra', 'tag')).toEqual(['Ky/Ra']); // a plain slash is part of a name
  });
});

describe('splitLoneAmpersand', () => {
  it('returns both sides of a lone &/and, never for known acts, lists or "& The"', () => {
    expect(splitLoneAmpersand('Theo again.. & Baby Lune')).toEqual(['Theo again..', 'Baby Lune']);
    expect(splitLoneAmpersand('Ravello and Muna')).toEqual(['Ravello', 'Muna']);
    expect(splitLoneAmpersand('Simon & Garfunkel')).toBeNull();
    expect(splitLoneAmpersand('VXNTA & The Rogues')).toBeNull();
    expect(splitLoneAmpersand('A, B & C')).toBeNull();
    expect(splitLoneAmpersand('Solo')).toBeNull();
  });
});

describe('parseVideoTitle with several artists', () => {
  it('splits the artist part into main + featuring', () => {
    expect(parseVideoTitle('Lussö x Kaye x B Block Union - Velour (Official Video)')).toMatchObject({
      artist: 'Lussö', featuring: ['Kaye', 'B Block Union'], title: 'Velour', credit: 'Lussö x Kaye x B Block Union',
    });
    expect(parseVideoTitle('Max Verlan X UNTOLD X BLUELEE - I\'m Running For It [Official Audio]')).toMatchObject({
      artist: 'Max Verlan', featuring: ['UNTOLD', 'BLUELEE'], title: "I'm Running For It",
    });
    expect(parseVideoTitle('Arlo Wexler x ZIVE - Star Melody (Lyrics) Edvard Artamov ft. Lenna')).toMatchObject({
      artist: 'Arlo Wexler', featuring: ['ZIVE', 'Lenna'],
    });
    expect(parseVideoTitle('øverglow x kaidenshi - frostfall')).toMatchObject({ artist: 'øverglow', featuring: ['kaidenshi'], title: 'frostfall' });
    expect(parseVideoTitle('Marzena Kowalczyk X Bellaroque - Slow Dance (official music video)')).toMatchObject({
      artist: 'Marzena Kowalczyk', featuring: ['Bellaroque'], title: 'Slow Dance',
    });
    expect(parseVideoTitle('Solara, Kloven, & Mirelle - Free Your Heart')).toMatchObject({ artist: 'Solara', featuring: ['Kloven', 'Mirelle'] });
    expect(parseVideoTitle('Cloud Money - Limeade ft. Rex Valen, Brenna & Nev (Official Music Video)')).toMatchObject({
      artist: 'Cloud Money', featuring: ['Rex Valen', 'Brenna', 'Nev'], title: 'Limeade',
    });
    expect(parseVideoTitle('Arlo Wexler - Lightside (feat. Ky/Ra and Signe Holm)')).toMatchObject({ featuring: ['Ky/Ra', 'Signe Holm'] });
    expect(parseVideoTitle('ASCEND (ft. The Static Mob, Kalo, and The Word Awake)')).toMatchObject({ featuring: ['The Static Mob', 'Kalo', 'The Word Awake'] });
  });

  it('keeps duos and bands whole', () => {
    expect(parseVideoTitle('Sam & Dave - Late Shift')).toMatchObject({ artist: 'Sam & Dave', featuring: [] });
    expect(parseVideoTitle('VXNTA & The Rogues - CONQUEROR')).toMatchObject({ artist: 'VXNTA & The Rogues', featuring: [] });
    expect(parseVideoTitle('Nico & Vinz - Wristwatch (Official Video)')).toMatchObject({ artist: 'Nico & Vinz', featuring: [] });
    expect(parseVideoTitle('Earth, Wind & Fire - Let\'s Move (Official HD Video)')).toMatchObject({ artist: 'Earth, Wind & Fire', featuring: [] });
    expect(parseVideoTitle('MYTH & ROID「LUX NOX」MV（TVアニメ「星の庭 3rd season」EDテーマ）')).toMatchObject({ artist: 'MYTH & ROID', title: 'LUX NOX' });
    expect(parseVideoTitle('Theo again.. & Baby Lune - letmebealone')).toMatchObject({ artist: 'Theo again.. & Baby Lune', featuring: [] }); // split only with channel evidence
  });

  it('reads a bracketed "(with X)" guest but not "(with lyrics)" or "(With You)"', () => {
    expect(parseVideoTitle("Elliot Jones, Kiri Day - Don't Go Taking My Heart (with Kiri Day)")).toMatchObject({
      artist: 'Elliot Jones', featuring: ['Kiri Day'], title: "Don't Go Taking My Heart",
    });
    expect(parseVideoTitle('A Thousand Dreams (with lyrics)')).toMatchObject({ title: 'A Thousand Dreams', featuring: [] });
    expect(parseVideoTitle('Someone - Stay (With You)')).toMatchObject({ title: 'Stay (With You)', featuring: [] }); // invented
    expect(parseVideoTitle('Someone - Song (With Strings)')).toMatchObject({ title: 'Song (With Strings)', featuring: [] }); // invented
  });
});

describe('uploaderNames', () => {
  it('lists every uploader, cleaned, keeping known acts whole', () => {
    expect(uploaderNames('RetroDrive, Remy Vance')).toEqual(['RetroDrive', 'Remy Vance']);
    expect(uploaderNames('Atlantic Records, Ida Lune')).toEqual(['Ida Lune', 'Atlantic Records']);
    expect(uploaderNames('Earth, Wind & Fire - Topic')).toEqual(['Earth, Wind & Fire']);
  });
});

describe('cleanChannel', () => {
  it('turns uploader channels into artist names', () => {
    expect(cleanChannel('Atlantic Records, Ida Lune')).toBe('Ida Lune');
    expect(cleanChannel('MoonWorks OFFICIAL')).toBe('MoonWorks');
    expect(cleanChannel('Yume Hoshino Official, 「星の庭」チャンネル【公式】')).toBe('Yume Hoshino');
    expect(cleanChannel('Ida Lune - Topic')).toBe('Ida Lune');
    expect(cleanChannel('JaneDoeVEVO')).toBe('JaneDoe');
    expect(cleanChannel('Nova Reyes')).toBe('Nova Reyes');
    expect(cleanChannel('HYBE LABELS, NOVA7')).toBe('NOVA7');
    expect(cleanChannel('SMTOWN, lumina')).toBe('lumina');
    expect(cleanChannel('Earth, Wind & Fire')).toBe('Earth, Wind & Fire'); // a band, not two channels
    expect(cleanChannel('Tyler, The Creator')).toBe('Tyler, The Creator');
  });
});
