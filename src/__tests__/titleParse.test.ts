import { describe, expect, it } from 'vitest';
import { cleanChannel, parseVideoTitle, splitArtistCredit, splitLoneAmpersand, uploaderNames } from '@/library/titleParse';

// Every input below is a real title from the test playlist (Downloads\Song playlist).
describe('parseVideoTitle', () => {
  it('splits "Artist - Title" and drops video noise', () => {
    expect(parseVideoTitle('Chris Grey - WRONG (Official Lyric Video)')).toMatchObject({ artist: 'Chris Grey', title: 'WRONG', featuring: [] });
    expect(parseVideoTitle('Rihanna - Don\'t Stop The Music')).toMatchObject({ artist: 'Rihanna', title: "Don't Stop The Music" });
    expect(parseVideoTitle('Milky - Just The Way You Are (Official 4K Video)')).toMatchObject({ artist: 'Milky', title: 'Just The Way You Are' });
    expect(parseVideoTitle('Billie Eilish - WILDFLOWER (Official Lyric Video)')).toMatchObject({ artist: 'Billie Eilish', title: 'WILDFLOWER' });
  });

  it('keeps an album hint from "(From …)"', () => {
    expect(parseVideoTitle('Tove Lo - Blood In Your Eyes (From Grand Theft Auto VI: The Album)')).toMatchObject({
      artist: 'Tove Lo',
      title: 'Blood In Your Eyes',
      albumHint: 'Grand Theft Auto VI: The Album',
    });
  });

  it('pulls featured artists from after the noise', () => {
    expect(parseVideoTitle('Evanescence - Bring Me To Life (Official HD Music Video) ft. Paul McCoy')).toMatchObject({
      artist: 'Evanescence',
      title: 'Bring Me To Life',
      featuring: ['Paul McCoy'],
    });
    expect(parseVideoTitle('Tamar Braxton - Let Me Know (Official Video) ft. Future')).toMatchObject({ title: 'Let Me Know', featuring: ['Future'] });
  });

  it('reads featured artists from a title with no artist', () => {
    expect(parseVideoTitle('Flower In A Hurricane (feat. Tame Impala, SZA, King Gizzard & The Lizard Wizard)')).toMatchObject({
      artist: null,
      title: 'Flower In A Hurricane',
      featuring: ['Tame Impala', 'SZA', 'King Gizzard & The Lizard Wizard'], // one band, not two
    });
  });

  it('handles Japanese 「title」 and title／artist forms', () => {
    expect(parseVideoTitle('鈴木このみ feat. Ashnikko「Recollect」MV（TVアニメ『Re:ゼロから始める異世界生活』4th season OPテーマ）')).toMatchObject({
      artist: '鈴木このみ',
      featuring: ['Ashnikko'],
      title: 'Recollect',
    });
    expect(parseVideoTitle('可愛くてごめん feat. ちゅーたん（CV：早見沙織）／HoneyWorks')).toMatchObject({
      title: '可愛くてごめん',
      artist: 'HoneyWorks',
      featuring: ['ちゅーたん'],
    });
  });

  it('reads "“Title” by Artist", also between | separators (real titles)', () => {
    expect(parseVideoTitle('Cyberpunk: Edgerunners | “I Really Want to Stay At Your House” by Rosa Walton | Music Video')).toMatchObject({
      title: 'I Really Want to Stay At Your House',
      artist: 'Rosa Walton',
    });
    expect(parseVideoTitle('"I Wouldn\'t Mind" by He Is We (Lyric Video)')).toMatchObject({ title: "I Wouldn't Mind", artist: 'He Is We' });
    expect(parseVideoTitle('Ben E. King - Stand by Me')).toMatchObject({ artist: 'Ben E. King', title: 'Stand by Me' }); // unquoted "by" never splits
  });

  it('takes the artists from a fully bracketed right side', () => {
    expect(parseVideoTitle('New Jeans Jersey Remix SLOWED - (Jiandro x Dxrkaii)')).toMatchObject({
      title: 'New Jeans Jersey Remix SLOWED',
      artist: 'Jiandro',
      featuring: ['Dxrkaii'],
    });
  });

  it('unwraps quoted titles and drops 【…】 tags (real titles)', () => {
    expect(parseVideoTitle("JISOO - ‘꽃(FLOWER)’ M/V")).toMatchObject({ artist: 'JISOO', title: '꽃(FLOWER)' });
    expect(parseVideoTitle('12VE - "HOW TF?" (Official Audio)')).toMatchObject({ artist: '12VE', title: 'HOW TF?' });
    expect(parseVideoTitle('「Chocolate」')).toMatchObject({ title: 'Chocolate' });
    expect(parseVideoTitle('【ダンエボ】Din Don Dan【外部出力録画】')).toMatchObject({ title: 'Din Don Dan' });
  });

  it("reads K-pop style Artist 'Title' but not prose with quotes (real titles)", () => {
    expect(parseVideoTitle("aespa 에스파 'Dirty Work'")).toMatchObject({ artist: 'aespa 에스파', title: 'Dirty Work' });
    expect(parseVideoTitle('Crystal Castles "TRANSGENDER" Official')).toMatchObject({ artist: 'Crystal Castles', title: 'TRANSGENDER' });
    expect(parseVideoTitle('Adriano Celentano canta "Prisencolinensinainciusol" da "Formula due" del 1973').artist).toBeNull();
  });

  it('does not split names that contain a plain slash', () => {
    expect(parseVideoTitle('AC/DC - Back In Black (Official Video)')).toMatchObject({ artist: 'AC/DC', title: 'Back In Black' });
  });

  it('leaves plain titles alone', () => {
    expect(parseVideoTitle('Who Wanted')).toMatchObject({ artist: null, title: 'Who Wanted', featuring: [] });
    expect(parseVideoTitle('MONTAGEM ELDER (SUPER SLOWED)')).toMatchObject({ title: 'MONTAGEM ELDER (SUPER SLOWED)' });
  });
});

// Multi-artist credits. Real titles from Deepak's library unless marked otherwise.
describe('splitArtistCredit', () => {
  it('splits on x / X / × / vs, spaces required (real)', () => {
    expect(splitArtistCredit('Cassö x Raye x D Block Europe', 'title')).toEqual(['Cassö', 'Raye', 'D Block Europe']);
    expect(splitArtistCredit('Sam Tinnesz X UNSECRET X GREYLEE', 'title')).toEqual(['Sam Tinnesz', 'UNSECRET', 'GREYLEE']);
    expect(splitArtistCredit('øneheart x reidenshi', 'tag')).toEqual(['øneheart', 'reidenshi']);
    expect(splitArtistCredit('Karolina Stanisławczyk X Urbaniaque', 'title')).toEqual(['Karolina Stanisławczyk', 'Urbaniaque']);
    expect(splitArtistCredit('DM Ashura vs Enoch', 'title')).toEqual(['DM Ashura', 'Enoch']);
    expect(splitArtistCredit('Kungs vs. Cookin’ on 3 Burners', 'tag')).toEqual(['Kungs', 'Cookin’ on 3 Burners']);
    expect(splitArtistCredit('A × B', 'tag')).toEqual(['A', 'B']);
    expect(splitArtistCredit('X Ambassadors', 'tag')).toEqual(['X Ambassadors']); // no space before the x
    expect(splitArtistCredit('Malcolm X', 'tag')).toEqual(['Malcolm X']);
  });

  it('splits feat./ft./featuring and "(with X)"', () => {
    expect(splitArtistCredit('Винтаж feat. Ева Польна', 'tag')).toEqual(['Винтаж', 'Ева Польна']);
    expect(splitArtistCredit('David Guetta feat Flo Rida & Nicki Minaj', 'title')).toEqual(['David Guetta', 'Flo Rida', 'Nicki Minaj']);
    expect(splitArtistCredit('A feat. B & C', 'tag')).toEqual(['A', 'B', 'C']);
    expect(splitArtistCredit('A (with B)', 'tag')).toEqual(['A', 'B']);
    expect(splitArtistCredit('A ft. Simon & Garfunkel', 'tag')).toEqual(['A', 'Simon & Garfunkel']);
  });

  it('commas separate people in a video title, but known acts and "Tyler, The Creator" stay whole', () => {
    expect(splitArtistCredit('Prospa, Cloonee, & Sybil', 'title')).toEqual(['Prospa', 'Cloonee', 'Sybil']);
    expect(splitArtistCredit('Sebastien Tellier, Mr Oizo & SebastiAn', 'title')).toEqual(['Sebastien Tellier', 'Mr Oizo', 'SebastiAn']);
    expect(splitArtistCredit('Tame Impala, SZA, King Gizzard & The Lizard Wizard', 'title')).toEqual(['Tame Impala', 'SZA', 'King Gizzard & The Lizard Wizard']);
    expect(splitArtistCredit('Earth, Wind & Fire', 'title')).toEqual(['Earth, Wind & Fire']);
    expect(splitArtistCredit('Crosby, Stills, Nash & Young', 'title')).toEqual(['Crosby, Stills, Nash & Young']);
    expect(splitArtistCredit('Tyler, The Creator', 'title')).toEqual(['Tyler, The Creator']);
    expect(splitArtistCredit('Tyler, The Creator, Kali Uchis', 'title')).toEqual(['Tyler, The Creator', 'Kali Uchis']);
    expect(splitArtistCredit('Kendrick Lamar, Mumford & Sons', 'title')).toEqual(['Kendrick Lamar', 'Mumford & Sons']);
    expect(splitArtistCredit('Florence + The Machine, Of Monsters and Men', 'title')).toEqual(['Florence + The Machine', 'Of Monsters and Men']);
  });

  it('keeps a lone "&" / "and" as one act (duo or band)', () => {
    for (const act of ['Pete & Bas', 'NXCRE & The Villains', 'Ayo & Teo', 'Simon & Garfunkel', 'Florence + The Machine', 'Mumford & Sons',
      'Of Monsters and Men', 'Fred again..', 'Fred again.. & Baby Keem', 'Ollie Wride & Sunglasses Kid', 'Mcbaise & Muthi', 'TONES AND I']) {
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
    expect(splitArtistCredit('米津玄師、菅田将暉', 'tag')).toEqual(['米津玄師', '菅田将暉']);
    expect(splitArtistCredit('YOASOBI、Ado、LiSA', 'title')).toEqual(['YOASOBI', 'Ado', 'LiSA']);
  });

  it('never leaves joiners or empty names, and de-duplicates case-insensitively', () => {
    expect(splitArtistCredit('A, B, and C', 'title')).toEqual(['A', 'B', 'C']);
    expect(splitArtistCredit('A, , B,', 'title')).toEqual(['A', 'B']);
    expect(splitArtistCredit('A x a feat. A, B', 'tag')).toEqual(['A', 'B']);
    expect(splitArtistCredit('Au/Ra', 'tag')).toEqual(['Au/Ra']); // a plain slash is part of a name
  });
});

describe('splitLoneAmpersand', () => {
  it('returns both sides of a lone &/and, never for known acts, lists or "& The"', () => {
    expect(splitLoneAmpersand('Fred again.. & Baby Keem')).toEqual(['Fred again..', 'Baby Keem']);
    expect(splitLoneAmpersand('Mcbaise and Muthi')).toEqual(['Mcbaise', 'Muthi']);
    expect(splitLoneAmpersand('Simon & Garfunkel')).toBeNull();
    expect(splitLoneAmpersand('NXCRE & The Villains')).toBeNull();
    expect(splitLoneAmpersand('A, B & C')).toBeNull();
    expect(splitLoneAmpersand('Solo')).toBeNull();
  });
});

describe('parseVideoTitle with several artists (real titles)', () => {
  it('splits the artist part into main + featuring', () => {
    expect(parseVideoTitle('Cassö x Raye x D Block Europe - Prada (Official Video)')).toMatchObject({
      artist: 'Cassö', featuring: ['Raye', 'D Block Europe'], title: 'Prada', credit: 'Cassö x Raye x D Block Europe',
    });
    expect(parseVideoTitle('Sam Tinnesz X UNSECRET X GREYLEE - I\'m Coming For It [Official Audio]')).toMatchObject({
      artist: 'Sam Tinnesz', featuring: ['UNSECRET', 'GREYLEE'], title: "I'm Coming For It",
    });
    expect(parseVideoTitle('Alan Walker x VIZE - Space Melody (Lyrics) Edward Artemyev ft. Leony')).toMatchObject({
      artist: 'Alan Walker', featuring: ['VIZE', 'Leony'],
    });
    expect(parseVideoTitle('øneheart x reidenshi - snowfall')).toMatchObject({ artist: 'øneheart', featuring: ['reidenshi'], title: 'snowfall' });
    expect(parseVideoTitle('Karolina Stanisławczyk X Urbaniaque - Slow Motion (official music video)')).toMatchObject({
      artist: 'Karolina Stanisławczyk', featuring: ['Urbaniaque'], title: 'Slow Motion',
    });
    expect(parseVideoTitle('Prospa, Cloonee, & Sybil - Free Your Mind')).toMatchObject({ artist: 'Prospa', featuring: ['Cloonee', 'Sybil'] });
    expect(parseVideoTitle('Internet Money - Lemonade ft. Don Toliver, Gunna & Nav (Official Music Video)')).toMatchObject({
      artist: 'Internet Money', featuring: ['Don Toliver', 'Gunna', 'Nav'], title: 'Lemonade',
    });
    expect(parseVideoTitle('Alan Walker - Darkside (feat. Au/Ra and Tomine Harket)')).toMatchObject({ featuring: ['Au/Ra', 'Tomine Harket'] });
    expect(parseVideoTitle('RISE (ft. The Glitch Mob, Mako, and The Word Alive)')).toMatchObject({ featuring: ['The Glitch Mob', 'Mako', 'The Word Alive'] });
  });

  it('keeps duos and bands whole', () => {
    expect(parseVideoTitle('Pete & Bas - Sindhu Sesh')).toMatchObject({ artist: 'Pete & Bas', featuring: [] });
    expect(parseVideoTitle('NXCRE & The Villains - USURPER')).toMatchObject({ artist: 'NXCRE & The Villains', featuring: [] });
    expect(parseVideoTitle('Ayo & Teo - Rolex (Official Video)')).toMatchObject({ artist: 'Ayo & Teo', featuring: [] });
    expect(parseVideoTitle('Earth, Wind & Fire - Let\'s Groove (Official HD Video)')).toMatchObject({ artist: 'Earth, Wind & Fire', featuring: [] });
    expect(parseVideoTitle('MYTH & ROID「NOX LUX」MV（TVアニメ「Re:ゼロから始める異世界生活 3rd season」EDテーマ）')).toMatchObject({ artist: 'MYTH & ROID', title: 'NOX LUX' });
    expect(parseVideoTitle('Fred again.. & Baby Keem - leavemealone')).toMatchObject({ artist: 'Fred again.. & Baby Keem', featuring: [] }); // split only with channel evidence
  });

  it('reads a bracketed "(with X)" guest but not "(with lyrics)" or "(With You)"', () => {
    expect(parseVideoTitle("Elton John, Kiki Dee - Don't Go Breaking My Heart (with Kiki Dee)")).toMatchObject({
      artist: 'Elton John', featuring: ['Kiki Dee'], title: "Don't Go Breaking My Heart",
    });
    expect(parseVideoTitle('A Million Dreams (with lyrics)')).toMatchObject({ title: 'A Million Dreams', featuring: [] });
    expect(parseVideoTitle('Someone - Stay (With You)')).toMatchObject({ title: 'Stay (With You)', featuring: [] }); // invented
    expect(parseVideoTitle('Someone - Song (With Strings)')).toMatchObject({ title: 'Song (With Strings)', featuring: [] }); // invented
  });
});

describe('uploaderNames', () => {
  it('lists every uploader, cleaned, keeping known acts whole', () => {
    expect(uploaderNames('NewRetroWave, Ollie Wride')).toEqual(['NewRetroWave', 'Ollie Wride']);
    expect(uploaderNames('Atlantic Records, Tove Lo')).toEqual(['Tove Lo', 'Atlantic Records']);
    expect(uploaderNames('Earth, Wind & Fire - Topic')).toEqual(['Earth, Wind & Fire']);
  });
});

describe('cleanChannel', () => {
  it('turns uploader channels into artist names', () => {
    expect(cleanChannel('Atlantic Records, Tove Lo')).toBe('Tove Lo');
    expect(cleanChannel('HoneyWorks OFFICIAL')).toBe('HoneyWorks');
    expect(cleanChannel('Konomi Suzuki Official, 「Re:ゼロから始める異世界生活」チャンネル【公式】')).toBe('Konomi Suzuki');
    expect(cleanChannel('Tove Lo - Topic')).toBe('Tove Lo');
    expect(cleanChannel('TaylorSwiftVEVO')).toBe('TaylorSwift');
    expect(cleanChannel('Chris Grey')).toBe('Chris Grey');
    expect(cleanChannel('HYBE LABELS, BTS')).toBe('BTS');
    expect(cleanChannel('SMTOWN, aespa')).toBe('aespa');
    expect(cleanChannel('Earth, Wind & Fire')).toBe('Earth, Wind & Fire'); // a band, not two channels
    expect(cleanChannel('Tyler, The Creator')).toBe('Tyler, The Creator');
  });
});
