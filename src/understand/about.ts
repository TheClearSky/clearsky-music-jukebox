import type { FacetKind } from '@/library/filters';
import { DURATIONS, VIBES, durationOf, vibesOf, smartVibesOf } from '@/library/filters';
import type { Track } from '@/library/model';
import { formatDuration } from '@/lib/format';
import { keyName, type SoundProfile } from './profile';
import { SMART_VALUES, type SmartKind, type SmartTags } from './smart';

/**
 * "About this song" (2026-12-27: "how do i know the attributes the system has extracted of the song ... that are used
 * in filters"): the same values the filters use, with the numbers behind them. Pure. A row's `picks` are filters to
 * jump to; a row without any is a plain fact.
 */
export type AboutPick = { kind: FacetKind; value: string; label: string };
export type AboutRow = { name: string; picks: AboutPick[]; text?: string; note?: string; wait?: boolean };
export type AboutPart = { title: string; rows: AboutRow[] };

const secs = (s: number) => (s < 60 ? `${Math.round(s)} s` : formatDuration(s * 1000));
const smart = (kind: SmartKind, ids: readonly (string | null)[]): AboutPick[] =>
  SMART_VALUES[kind].filter((v) => ids.includes(v.id)).map((v) => ({ kind, value: v.id, label: v.label }));

/** `drops`: seconds of the drops the "With a drop" filter goes by. `places`: the playlists and folders it is in. */
export function aboutSong(t: Track, tags: SmartTags | undefined, p: SoundProfile | null, drops: readonly number[], places: readonly AboutPick[] = []): AboutPart[] {
  const wait: Partial<AboutRow> = tags?.analysed ? {} : { wait: true };
  const heard: AboutRow[] = [
    { name: 'Tempo', picks: smart('tempo', [tags?.tempo ?? null]), text: tags?.felt ? `${Math.round(tags.felt)} BPM` : undefined, ...wait },
    { name: 'Energy', picks: smart('energy', [tags?.energy ?? null]), text: tags?.energyScore != null ? `${Math.round(tags.energyScore * 100)} of 100` : undefined, ...(tags?.profiled ? {} : { wait: true }) },
    { name: 'Shape', picks: smart('shape', [tags?.shape ?? null]), text: tags?.analysed && !tags.shape ? 'No clear shape' : undefined, ...wait },
    { name: 'Start', picks: smart('intro', [tags?.intro ?? null]), text: tags?.introSec != null ? (tags.introSec < 1 ? 'No intro' : `Intro of ${secs(tags.introSec)}`) : undefined, ...wait },
    {
      name: 'Has', picks: smart('moment', tags?.moments ?? []),
      text: tags?.analysed ? (tags.moments.length ? (tags.moments.includes('drop') && drops.length ? `Drop at ${drops.map((d) => formatDuration(d * 1000)).join(', ')}` : undefined) : 'No drop, no big chorus') : undefined, ...wait,
    },
  ];
  if (p?.key && p.key.conf >= 0.5) heard.push({ name: 'Key', picks: [], text: keyName(p.key), note: 'a guess, not a filter' });
  if (p) heard.push({ name: 'Loudness', picks: [], text: `${p.lufs.toFixed(1)} LUFS`, note: 'not a filter' });

  const vibes = smartVibesOf(t, tags), fromWords = vibesOf(t);
  const heardVibe = vibes.some((v) => !fromWords.includes(v));
  const dur = DURATIONS.find((d) => d.id === durationOf(t))!;
  const file: AboutRow[] = [
    { name: 'Vibe', picks: VIBES.filter((v) => vibes.includes(v.id)).map((v) => ({ kind: 'vibe', value: v.id, label: v.label })), text: vibes.length ? undefined : 'None found', note: vibes.length ? (heardVibe ? (fromWords.length ? 'from the sound, and words in the title, album or genre' : 'from the sound') : 'guessed from words in the title, album or genre') : undefined },
    { name: 'Genre', picks: t.genres.map((g) => ({ kind: 'genre', value: g.toLowerCase(), label: g })), text: t.genres.length ? undefined : 'Not in the file' },
    { name: 'Artist', picks: [t.artist, ...t.featuring].map((a) => ({ kind: 'artist', value: a.toLowerCase(), label: a })) },
    { name: 'Length', picks: [{ kind: 'duration', value: dur.id, label: dur.label }], text: formatDuration(t.durationMs) },
  ];
  if (t.album) file.push({ name: 'Album', picks: [], text: t.album });
  if (t.year) file.push({ name: 'Year', picks: [], text: String(t.year) });
  const audio = [t.codec, t.bitrate ? `${Math.round(t.bitrate / 1000)} kbps` : null, t.sampleRate ? `${+(t.sampleRate / 1000).toFixed(1)} kHz` : null].filter(Boolean).join(' · ');
  if (audio) file.push({ name: 'File', picks: [], text: audio });
  const where = ([['playlist', 'Playlists'], ['folder', 'Folders']] as const).flatMap(([kind, name]) => {
    const picks = places.filter((p) => p.kind === kind);
    return picks.length ? [{ name, picks }] : [];
  });
  return [{ title: 'Heard in the music', rows: heard }, { title: 'From the file and its name', rows: file }, ...(where.length ? [{ title: 'Where it is', rows: where }] : [])];
}
