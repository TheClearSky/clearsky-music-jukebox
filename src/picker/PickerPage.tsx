import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react';
import { library, useLibrary } from '@/library/store';
import { LibraryPage } from '@/library/ui/LibraryPage';
import { NowPlayingStage } from '@/stage/NowPlayingStage';
import { PROTOS, PROTOS_R3B, PROTOS_R3C, PROTOS_R3D, PROTOS_R3S, PROTOS_R3V, PROTOS_R3W, PROTOS_R3X } from '@/proto/registry';
import { StageVariantBench } from '@/stage/StageVariantBench';
import { PROFILES } from '@/stage/variants';
import { Constellation, CrystalLine, Gallery, NightCodex, TitleCardDeck, type VariantProps } from './variants';

/**
 * The M3 picker (rules: memory pick-boards-must-be-a-usable-picker, bench-variants-must-differ).
 * Variant ids are FROZEN once shown: picks and notes live in localStorage by id.
 */
type Variant = { id: string; name: string; idea: string; render: ComponentType<VariantProps> };

type Round = { id: string; title: string; hint: string; variants: Variant[] };
const ROUNDS: Round[] = [
  {
    id: 'r1',
    title: 'M3-R1 library screen',
    hint: 'Designs only, live on your library.',
    variants: [
      { id: 'm3r1-today', name: 'Today', idea: 'The current functional screen (baseline)', render: () => <LibraryPage /> },
      { id: 'm3r1-a', name: 'A · Title Card Deck', idea: 'Paper title card, one red tab swash, artists dealt as thick cream cards', render: TitleCardDeck },
      { id: 'm3r1-b', name: 'B · Crystal Line', idea: 'The library as a lit path: artists are stations, songs hang off them', render: CrystalLine },
      { id: 'm3r1-c', name: 'C · Night Codex', idea: '45° night grid in a gilt frame; a ledger in Cinzel caps', render: NightCodex },
      { id: 'm3r1-d', name: 'D · Constellation', idea: 'Artists as stars; lines are real collaborations (feat.)', render: Constellation },
      { id: 'm3r1-e', name: 'E · Gallery', idea: 'Big covers in gold-foil frames on shelves', render: Gallery },
    ],
  },
  {
    id: 'r2',
    title: 'M3-R2 Now Playing stage',
    hint: 'Live 3D. Play a song in Today first; the stage reacts to it. Drag to look around.',
    variants: [
      { id: 'm3r2-a', name: 'A · Orrery', idea: 'Gold clockwork rings, one per frequency band; the sun swells with the bass', render: () => <NowPlayingStage stage="orrery" /> },
      { id: 'm3r2-c', name: 'C · Constellation', idea: 'Each song draws its own star figure as it plays; done at the last second', render: () => <NowPlayingStage stage="constellation" /> },
      { id: 'm3r2-e', name: 'E · Celestial turntable', idea: 'A gold record with the album art as its label; the tonearm rides the song', render: () => <NowPlayingStage stage="turntable" /> },
    ],
  },
  {
    id: 'r3',
    title: 'M3-R3 app prototypes',
    hint: 'Working apps on your library: songs, artists, search, queue, settings, now playing. Everything within 2 clicks.',
    variants: PROTOS.map((p) => ({ id: p.id, name: p.name, idea: p.idea, render: () => <p.render /> })),
  },
  {
    id: 'r3b',
    title: 'M3-R3b Deck Tabs refined',
    hint: 'Your R3 notes applied. Play a song: the bar takes the cover colour; the stage (Now playing) does too. Queue = the fanned covers in the bar.',
    variants: PROTOS_R3B.map((p) => ({ id: p.id, name: p.name, idea: p.idea, render: () => <p.render /> })),
  },
  {
    id: 'r3c',
    title: 'M3-R3c Filters and search',
    hint: 'Five ways to filter. Wheel or drag the artist bar; click artists to pick several. Type an artist, “chill”, “short” or a playlist name: search suggests a filter.',
    variants: PROTOS_R3C.map((p) => ({ id: p.id, name: p.name, idea: p.idea, render: () => <p.render /> })),
  },
  {
    id: 'r3d',
    title: 'M3-R3d Tokens + Sentence',
    hint: 'Your R3c picks merged. Press “+ Filter”: the sentence opens under the search; tokens, sentence and artist bar stay in sync. Press it again to fold it.',
    variants: PROTOS_R3D.map((p) => ({ id: p.id, name: p.name, idea: p.idea, render: () => <p.render /> })),
  },
  {
    id: 'r3s',
    title: 'M3-R3s Sound panel',
    hint: 'Five new Sound panel designs (and the R3b one to compare), all with pitch. Play a song and try them; same sound engine underneath.',
    variants: PROTOS_R3S.map((p) => ({ id: p.id, name: p.name, idea: p.idea, render: () => <p.render /> })),
  },
  {
    id: 'r3v',
    title: 'M3-R3v Sound panel merged',
    hint: 'Your R3s notes in one panel. Hover the EQ stars (each variant turns them into a different knob); hold an orbit or drag a row; flip the lock between pitch and speed.',
    variants: PROTOS_R3V.map((p) => ({ id: p.id, name: p.name, idea: p.idea, render: () => <p.render /> })),
  },
  {
    id: 'r3w',
    title: 'M3-R3w Sound panel refined',
    hint: 'R3v A with C’s straight effects: no low/high cut (the sky has them), ↺ on every effect, a smaller padlock, squarer corners. Three preset designs and three effect densities.',
    variants: PROTOS_R3W.map((p) => ({ id: p.id, name: p.name, idea: p.idea, render: () => <p.render /> })),
  },
  {
    id: 'r3x',
    title: 'M3-R3x Sound panel final touches',
    hint: 'R3w a’s effects and padlock with b’s square presets: no record, bigger squares, names on one line.',
    variants: PROTOS_R3X.map((p) => ({ id: p.id, name: p.name, idea: p.idea, render: () => <p.render /> })),
  },
  {
    id: 'r3t',
    title: 'M3-R3t Stage colour and motion',
    hint: 'Play a song (a colourful cover shows it best), then flip Turntable / Orrery / Constellation above the stage. Motion follows the instruments, not the singer.',
    variants: (['a', 'b', 'c', 'd', 'e'] as const).map((v) => ({ id: `m3r3t-${v}`, name: PROFILES[v].name, idea: PROFILES[v].idea, render: () => <StageVariantBench variant={v} /> })),
  },
  {
    id: 'r3u',
    title: 'M3-R3u Stage: vinyl + nebula',
    hint: 'B’s pressed vinyl and smoke under C’s cover nebula, in all three scenes. Play songs with different kinds of beat (deep bass, a punchy kick, snare, guitar, a ballad): the particles follow kick, snare and hats separately.',
    variants: (['f', 'g', 'h'] as const).map((v, i) => ({ id: `m3r3u-${'abc'[i]}`, name: PROFILES[v].name, idea: PROFILES[v].idea, render: () => <StageVariantBench variant={v} /> })),
  },
  {
    id: 'r3u2',
    title: 'M3-R3u2 Stage: B, reacting to the music',
    hint: 'R3t B exactly (Pressed Vinyl, same particles), with B’s Constellation smoke all round every scene. Only the response differs: play songs with different beats (deep bass, a punchy mid kick, snare, guitar, a ballad) and compare how the same particles move.',
    variants: (['i', 'j', 'k'] as const).map((v, i) => ({ id: `m3r3u2-${'abc'[i]}`, name: PROFILES[v].name, idea: PROFILES[v].idea, render: () => <StageVariantBench variant={v} /> })),
  },
];

const KEY = 'clearsky-music-jukebox-picks-v1';
type Picks = Record<string, { picked: boolean; note: string }>;
const loadPicks = (): Picks => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Picks;
  } catch {
    return {};
  }
};

const DEVICES = { pc: { w: 1366, h: 820, label: 'PC 1366 × 820' }, phone: { w: 390, h: 844, label: 'Phone 390 × 844' } } as const;

export function PickerPage() {
  const lib = useLibrary();
  const [roundId, setRoundId] = useState(() => new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('round') ?? localStorage.getItem(`${KEY}:round`) ?? ROUNDS[0].id);
  const round = ROUNDS.find((r) => r.id === roundId) ?? ROUNDS[0];
  const VARIANTS = round.variants;
  const ROUND = round.title;
  const [active, setActive] = useState(() => localStorage.getItem(`${KEY}:active`) ?? ROUNDS[0].variants[1].id);
  useEffect(() => localStorage.setItem(`${KEY}:round`, roundId), [roundId]);
  // Keep the active design inside the current round.
  useEffect(() => {
    if (!round.variants.some((x) => x.id === active)) setActive(round.variants[round.variants.length > 1 ? 1 : 0].id);
  }, [round, active]);
  const [device, setDevice] = useState<keyof typeof DEVICES>('pc');
  const [picks, setPicks] = useState<Picks>(loadPicks);
  const [copied, setCopied] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useEffect(() => void library.load(), []);
  useEffect(() => localStorage.setItem(KEY, JSON.stringify(picks)), [picks]);
  useEffect(() => localStorage.setItem(`${KEY}:active`, active), [active]);

  const d = DEVICES[device];
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const fit = () => setScale(Math.min(1, (el.clientWidth - 32) / d.w, (el.clientHeight - 32) / d.h));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [d.w, d.h]);

  const v = VARIANTS.find((x) => x.id === active) ?? VARIANTS[0];
  const p = picks[v.id] ?? { picked: false, note: '' };
  const set = (id: string, patch: Partial<{ picked: boolean; note: string }>) =>
    setPicks((prev) => ({ ...prev, [id]: { ...(prev[id] ?? { picked: false, note: '' }), ...patch } }));

  const copy = async () => {
    const picked = VARIANTS.filter((x) => picks[x.id]?.picked).map((x) => `${x.id} (${x.name.replace(/^. · /, '')})`);
    const notes = VARIANTS.filter((x) => picks[x.id]?.note.trim()).map((x) => `${x.id}: "${picks[x.id].note.trim()}"`);
    const line = `${ROUND} | picked: ${picked.join(', ') || 'none'}${notes.length ? ` | notes: ${notes.join('; ')}` : ''}`;
    await navigator.clipboard.writeText(line);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const Body = v.render;
  return (
    <div className="flex h-full flex-col bg-black font-ui text-paper">
      <header className="flex flex-wrap items-center gap-3 border-b border-gold-500/25 px-4 py-2.5">
        <p className="font-title text-sm font-semibold tracking-[0.2em] text-gold-100 uppercase">Picker · {ROUND}</p>
        <span className="text-xs text-lilac">{lib.tracks.length} songs · {round.hint}</span>
        <div className="ml-auto flex items-center gap-2">
          {ROUNDS.map((r) => (
            <button key={r.id} type="button" onClick={() => setRoundId(r.id)} className={`rounded-md px-3 py-1 text-xs ${r.id === round.id ? 'bg-crystal/20 text-crystal' : 'text-lilac hover:text-paper'}`}>
              {r.id.toUpperCase()}
            </button>
          ))}
          <span className="mx-1 h-4 w-px bg-violet-300/30" aria-hidden />
          {(Object.keys(DEVICES) as (keyof typeof DEVICES)[]).map((k) => (
            <button key={k} type="button" onClick={() => setDevice(k)} className={`rounded-md px-3 py-1 text-xs ${device === k ? 'bg-gold-500/20 text-gold-100' : 'text-lilac hover:text-paper'}`}>
              {DEVICES[k].label}
            </button>
          ))}
          <button type="button" onClick={() => void copy()} className="rounded-full bg-gold-500 px-4 py-1.5 text-xs font-semibold text-black hover:bg-gold-200">
            {copied ? 'Copied ✓' : 'Copy picks'}
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <nav className="flex shrink-0 gap-2 overflow-x-auto border-b border-gold-500/15 p-3 lg:w-72 lg:flex-col lg:overflow-y-auto lg:border-r lg:border-b-0" aria-label="Designs">
          {VARIANTS.map((x) => {
            const xp = picks[x.id];
            return (
              <button
                key={x.id}
                type="button"
                onClick={() => setActive(x.id)}
                aria-current={x.id === active}
                className={`min-w-52 rounded-lg border p-3 text-left transition-colors lg:min-w-0 ${x.id === active ? 'border-gold-500/70 bg-gold-500/10' : 'border-violet-300/20 hover:border-violet-300/50'}`}
              >
                <p className="flex items-center justify-between text-sm text-paper">
                  {x.name}
                  {xp?.picked && <span className="rounded-full bg-crystal/20 px-2 py-0.5 text-[10px] tracking-wider text-crystal uppercase">picked</span>}
                </p>
                <p className="mt-1 text-xs leading-snug text-lilac">{x.idea}</p>
                <p className="mt-1 font-mono text-[10px] text-lilac/60">{x.id}</p>
              </button>
            );
          })}
          {lib.ready && lib.tracks.length === 0 && (
            <p className="rounded-lg border border-crystal/30 p-3 text-xs text-crystal">No library yet: open “Today” and link or open your music folder first, then come back.</p>
          )}
        </nav>

        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-3 border-b border-gold-500/15 px-4 py-2">
            <button
              type="button"
              onClick={() => set(v.id, { picked: !p.picked })}
              className={`rounded-full px-4 py-1.5 text-sm ${p.picked ? 'bg-crystal text-black' : 'border border-crystal/60 text-crystal hover:bg-crystal/10'}`}
            >
              {p.picked ? 'Picked ✓' : 'Pick this design'}
            </button>
            <input
              value={p.note}
              onChange={(e) => set(v.id, { note: e.target.value })}
              placeholder={`Note on ${v.name.replace(/^. · /, '')} (what to keep, what to change)…`}
              className="min-w-0 flex-1 rounded-md border border-violet-300/25 bg-night-950 px-3 py-1.5 text-sm placeholder:text-lilac/60 focus:border-gold-500/60 focus:outline-none"
            />
          </div>
          <div ref={stage} className="relative min-h-0 flex-1 overflow-hidden bg-[radial-gradient(ellipse_at_center,#0d0b22,#000)]">
            <div
              key={`${v.id}-${device}`}
              className="absolute left-1/2 top-1/2 overflow-hidden rounded-xl border border-gold-500/30 shadow-[0_30px_80px_rgb(0_0_0/0.7)]"
              style={{ width: d.w, height: d.h, transform: `translate(-50%, -50%) scale(${scale})`, transformOrigin: 'center' }}
            >
              <Body tracks={lib.tracks} />
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
