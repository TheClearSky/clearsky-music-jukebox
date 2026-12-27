import { expect, it } from 'vitest';
import { NO_FILTERS, applyFilters, placesOf, type Ctx } from '@/library/filters';
import type { Track } from '@/library/model';
import { aboutSong } from '@/understand/about';
import type { SoundProfile } from '@/understand/profile';
import { dropTimes, smartTags, type SongFacts } from '@/understand/smart';

const t = { folderId: 'f', fileKey: 'a', trackKey: 'a', title: 'Paper Dance', artist: 'Kestrel Vane', featuring: ['Moth'], album: null, year: null, genres: ['Folk'], durationMs: 200_000, codec: 'Opus', bitrate: 128_000, sampleRate: 48_000, raw: { title: null, artist: null, genre: null } } as unknown as Track;
const facts: SongFacts = {
  trackKey: 'a', durationSec: 200, bpm: 124, bpmConf: 0.9,
  sections: [{ start: 0, end: 40, label: 'intro', group: 'A', loud: -14 }, { start: 40, end: 120, label: 'build', group: 'B', loud: -8 }, { start: 120, end: 200, label: 'drop', group: 'C', loud: 0 }],
  drops: [{ time: 120, conf: 0.9, buildStart: 100 }, { time: 60, conf: 0.4, buildStart: null }],
};
const prof = { trackKey: 'a', lufs: -7, onsetRate: 5, dense: 0.9, bright: -12, bass: -2, bpm: 124, bpmConf: 0.9, key: { tonic: 9, mode: 'minor', conf: 0.8 } } as unknown as SoundProfile;

it('every value offered as a filter really finds the song', () => {
  const tags = smartTags(facts, prof);
  const ctx: Ctx = { likes: new Set(['a']), playlists: [{ id: 'p1', name: 'Rain', items: ['a'] }] as unknown as Ctx['playlists'], smart: { tags: new Map([['a', tags]]) } };
  const picks = aboutSong(t, tags, prof, dropTimes(facts), placesOf(t, ctx)).flatMap((p) => p.rows.flatMap((r) => r.picks));
  expect(picks.map((p) => p.label)).toEqual(expect.arrayContaining(['Medium tempo', 'Long intro', 'With a drop', 'Party', 'Folk', 'Kestrel Vane', 'Moth', '3 to 5 min', 'Liked songs', 'Rain']));
  for (const p of picks) expect(applyFilters([t], { ...NO_FILTERS, [p.kind]: [p.value] }, ctx), p.label).toHaveLength(1);
});
it('the numbers behind the words; only the drop the filter goes by', () => {
  const rows = Object.fromEntries(aboutSong(t, smartTags(facts, prof), prof, dropTimes(facts))[0].rows.map((r) => [r.name, r.text]));
  expect(rows).toMatchObject({ Tempo: '124 BPM', Has: 'Drop at 2:00', Key: 'A minor', Loudness: '-7.0 LUFS' });
});
it('not measured yet: said on each row, and what the file says is still there', () => {
  const [heard, file] = aboutSong(t, undefined, null, []);
  expect(heard.rows.map((r) => [r.name, !!r.wait])).toEqual([['Tempo', true], ['Energy', true], ['Shape', true], ['Start', true], ['Has', true]]);
  expect(file.rows.find((r) => r.name === 'File')?.text).toBe('Opus · 128 kbps · 48 kHz');
});
