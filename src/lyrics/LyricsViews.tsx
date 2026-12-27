import { fade, fold } from '@/ui/motion';
import { useBack } from '@/lib/back';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { formatDuration } from '@/lib/format';
import { player, useTrack } from '@/player/player';
import { prefs, reducedMotion, usePrefs } from '@/prefs/prefs';
import { songTime, useActiveLine, useFrame } from './clock';
import { wordProgress, type LyricLine } from './lrc';
import { sourceLabel } from './sources';
import { lyricsStore, useLyrics, type LyricsState } from './store';
import { lyricsUi, requestNowPlaying, useLyricsOpen } from './ui';
import { useModelStatus } from '@/models/manager';
import { formatBytes } from '@/models/registry';
import { transcribe, useTranscriber, whisperSupport } from './whisper/client';
import { WHISPER } from './whisper/model';
import { useNowPalette } from '@/theme/nowPalette';
import { rgbCss } from '@/theme/palette';
import { stageSafe } from '@/stage/variants';
import { POPOVER_EVENT } from '@/proto/menuSkin';
import '@fontsource/cormorant-garamond/latin-600-italic.css';
import './lyrics.css';
import './skins.css';

/**
 * M4 WP2: lyrics views. Four designs (round m4r1), one data source (store.ts) and one set of states:
 *   loading · synced (word-timed or line-timed) · plain (scrolls, no fake timing) · instrumental · none (what to do)
 *   a  Stage lines   - in Now Playing over the stage: current line large, two next lines, one past; tap to jump
 *   b  Side sheet    - a sheet beside the app (phone: over it): every line, follows the song, "Back to now"
 *   c  Karaoke card  - in Now Playing: one line at a time on a gilt card, words fill gold as they are sung
 *   d  Bar line      - the current line in a strip on top of the player bar; tap it for the full sheet (b)
 * Colours: paper / gold-100 / lilac shades on near-black panels, every text >= 7:1. No green; cyan only as focus ring.
 */
export type LyricsLook = 'a' | 'b' | 'c' | 'd';
/** Looks that live inside Now Playing (the rest use the sheet beside the app). */
const IN_NP: Record<LyricsLook, boolean> = { a: true, b: false, c: true, d: false };

/**
 * M4-R2: the side sheet's STYLE (skin). Same behaviour in every skin (lists every line, follows the song, free scroll,
 * "Back to now", tap to seek, every state); only the look differs. 'classic' is m4r1's look b exactly (frozen). The
 * others live in skins.css:
 *   paper   Title-card page   - the sheet is paper; the sung line is an ink band (stepped wipe), a numeral fills with the song
 *   codex   Night codex       - the 45-degree night grid in a gilt frame; times in the margin; Cormorant lines written on
 *   line    Lit line          - every line a station on a path; the path lights gold up to the voice, a comet at its head
 *   cinema  Cover cinema      - letterboxed; the cover colour glows behind one huge centred line; the rest step down
 *   drum    Music-box drum    - lines engraved on a turning drum between brass rails; a brass name plate
 *   sky     Starlit sheet     - a painted night sky; past lines italic; a starlight thread draws under the sung line
 */
export type SheetSkin = 'classic' | 'paper' | 'codex' | 'line' | 'cinema' | 'drum' | 'sky';
/** Skins that hold the sung line in the middle of the sheet (the rest keep it a third of the way down). */
const MID: Record<SheetSkin, boolean> = { classic: false, paper: false, codex: false, line: false, cinema: true, drum: true, sky: true };
/** Skins that draw the sung line's progress (--ly-lp, 0..1 through the line) from the song clock. */
const LINE_PROGRESS: Record<SheetSkin, boolean> = { classic: false, paper: false, codex: false, line: true, cinema: false, drum: false, sky: true };

const NoteIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 6h10M4 10h10M4 14h6M17 18.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM17 18.5V7l3.5-1" />
  </svg>
);
const CloseIcon = () => (
  <svg width={20} height={20} viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round">
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);

/* ---------------- opening ---------------- */

/** The "Lyrics" button in Now Playing's top bar (every width). a/c: shows lyrics over the stage; b/d: the sheet. */
export function LyricsNpButton({ look }: { look: LyricsLook }) {
  const open = useLyricsOpen();
  const inNp = IN_NP[look];
  return (
    <button
      type="button"
      className={`px-pill ly-npbtn bg-black/50 ${inNp && open ? 'is-on' : ''}`}
      aria-pressed={inNp ? open : undefined}
      onClick={() => {
        if (inNp) lyricsUi.toggle();
        else (requestNowPlaying(false), lyricsUi.set(true));
      }}
    >
      <NoteIcon size={16} /> Lyrics
    </button>
  );
}

/** PC widths only (the phone bar is full): a "Lyrics" button beside Sound, styled like it. */
export function LyricsBarButton({ look }: { look: LyricsLook }) {
  const open = useLyricsOpen();
  return (
    <button
      type="button"
      className={`pb-snd ly-barbtn ${open ? 'is-active' : ''}`}
      aria-pressed={open}
      aria-label="Lyrics (L)"
      title="Lyrics (L)"
      onClick={() => {
        if (IN_NP[look]) {
          lyricsUi.set(true);
          requestNowPlaying(true);
        } else lyricsUi.toggle();
      }}
    >
      <NoteIcon size={20} />
      <span>Lyrics</span>
    </button>
  );
}

/** L opens / closes lyrics (not while typing). */
export function useLyricsKey(look: LyricsLook) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'l' && e.key !== 'L') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      const v = !lyricsUi.get();
      lyricsUi.set(v);
      if (v && IN_NP[look]) requestNowPlaying(true);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [look]);
  return null;
}
export function LyricsKey({ look }: { look: LyricsLook }) {
  useLyricsKey(look);
  return null;
}

/* ---------------- shared states ---------------- */

function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="ly-skel" role="status" aria-label="Finding lyrics">
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} style={{ width: `${[72, 58, 80, 46, 66][i % 5]}%` }} />
      ))}
      <p>Finding lyrics…</p>
    </div>
  );
}

function isPhone(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  return nav.userAgentData?.mobile ?? /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
}

/** No lyrics: say so quietly, then what the user can do (each only when it applies). */
export function NoLyrics({ st, compact = false }: { st: LyricsState; compact?: boolean }) {
  const p = usePrefs();
  const t = useTrack();
  const tr = useTranscriber();
  const support = whisperSupport();
  const busy = tr.trackKey === t?.trackKey && tr.phase !== 'idle' && tr.phase !== 'done' && tr.phase !== 'error';
  const phone = isPhone();
  return (
    <div className={`ly-none ${compact ? 'is-compact' : ''}`}>
      <p className="ly-none-h">No lyrics for this song yet</p>
      <ul className="ly-none-list">
        {!p.lyricsOnline ? (
          <li>
            <button type="button" className="px-pill" onClick={() => prefs.set({ lyricsOnline: true })}>
              Look up lyrics online
            </button>
            <span>Sends the title, artist, album and length to lrclib.net. You can turn it off in Settings.</span>
          </li>
        ) : st.info.onlineError ? (
          <li>
            <button type="button" className="px-pill" onClick={() => void lyricsStore.lookAgain()}>
              Try again
            </button>
            <span>LRCLIB could not be reached ({st.info.onlineError}).</span>
          </li>
        ) : (
          <li>
            <button type="button" className="px-pill" onClick={() => void lyricsStore.lookAgain()}>
              Look again
            </button>
            <span>LRCLIB has none for it yet; new songs are added over time.</span>
          </li>
        )}
        {!phone &&
          t &&
          (p.lyricsModel && support.ok ? (
            <li>
              <button type="button" className="px-pill" disabled={busy} onClick={() => void transcribe(t)}>
                {busy ? transcribeLabel(tr.phase, tr.progress) : 'Transcribe this song'}
              </button>
              <TranscribeHint />
            </li>
          ) : p.lyricsModel && support.reason ? (
            <li>
              <span>Transcribing on this device: {support.reason}.</span>
            </li>
          ) : !p.lyricsModel ? (
            <li>
              <span>Or turn on “Make lyrics with an AI model” in Settings to transcribe a song on this PC.</span>
            </li>
          ) : null)}
        {!compact && (
          <li>
            <span>Or put a .lrc file with the same name next to the song file.</span>
          </li>
        )}
      </ul>
      {tr.phase === 'error' && tr.trackKey === t?.trackKey && <p ref={fold} className="ly-note">Transcribing stopped: {tr.message}</p>}
    </div>
  );
}

function TranscribeHint() {
  const m = useModelStatus(WHISPER.id);
  const first = m.state !== 'ready';
  return (
    <span>
      Whisper writes the words on this PC{first ? ` (first time: a ${formatBytes(m.total)} download)` : ''}. Often wrong on sung words; marked “auto-transcribed”.
    </span>
  );
}

export function transcribeLabel(phase: string, progress: number): string {
  if (phase === 'downloading') return `Downloading the model ${Math.round(progress * 100)}%`;
  if (phase === 'loading-model') return progress > 0 ? `Downloading the model ${Math.round(progress * 100)}%` : 'Loading the model…';
  if (phase === 'decoding') return 'Reading the song…';
  if (phase === 'transcribing') return progress > 0 ? `Transcribing ${Math.round(progress * 100)}%` : 'Transcribing…';
  return 'Working…';
}

function Source({ st }: { st: LyricsState }) {
  const s = sourceLabel(st.lyrics);
  if (!s) return null;
  return <p className={`ly-source ${st.lyrics.kind === 'synced' && st.lyrics.auto ? 'is-auto' : ''}`}>{s}</p>;
}

function PlainText({ text }: { text: string }) {
  return (
    <div className="ly-plain" tabIndex={0} aria-label="Lyrics, not timed">
      {text.split(/\n{2,}/).map((para, i) => (
        <p key={i}>{para}</p>
      ))}
    </div>
  );
}

/** Everything but synced lines, which each look draws its own way. */
function Body({ st, synced, compact }: { st: LyricsState; synced: (lines: LyricLine[], hasWords: boolean) => ReactNode; compact?: boolean }) {
  if (st.status !== 'ready') return <Skeleton rows={compact ? 3 : 4} />;
  const l = st.lyrics;
  if (l.kind === 'synced') return <>{synced(l.lines, l.hasWords)}</>;
  if (l.kind === 'plain') return <PlainText text={l.text} />;
  if (l.kind === 'instrumental') return <p className="ly-instr">Instrumental: no words to sing along to.</p>;
  return <NoLyrics st={st} compact={compact} />;
}

/** Roving focus for a column of line buttons: one tab stop, arrows move, Enter jumps the song there. */
function lineKeys(e: ReactKeyboardEvent<HTMLElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const btns = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-line]')];
  const at = btns.indexOf(document.activeElement as HTMLButtonElement);
  const next = btns[Math.max(0, Math.min(btns.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
  if (next) (e.preventDefault(), next.focus());
}
const seekTo = (l: LyricLine) => player.seek(l.t);
const lineLabel = (l: LyricLine) => `${l.text || 'Instrumental break'}, at ${formatDuration(l.t * 1000)}. Play from here`;

/** Words that fill as they are sung (rAF writes --p on each word; no React render per frame). Reduced motion: whole
 * words switch on as they start, no sweep. */
function SungWords({ line, active }: { line: LyricLine; active: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const reduce = reducedMotion();
  useFrame(
    (t) => {
      const el = ref.current;
      if (!el || !line.words) return;
      const spans = el.children;
      for (let i = 0; i < line.words.length; i++) {
        const p = wordProgress(line.words[i], t);
        (spans[i] as HTMLElement).style.setProperty('--p', String(reduce ? (p > 0 ? 1 : 0) : p));
      }
    },
    active && Boolean(line.words),
  );
  if (!line.words) return <>{line.text}</>;
  return (
    <span ref={ref} className="ly-words">
      {line.words.map((w, i) => (
        <span key={i} className="ly-w" style={{ ['--p' as string]: active ? 0 : 1 }}>
          {w.text}
        </span>
      ))}
    </span>
  );
}

/* ---------------- a · Stage lines ---------------- */

function StageLines({ lines, hasWords }: { lines: LyricLine[]; hasWords: boolean }) {
  const i = useActiveLine(lines);
  // One past line, the current one, two coming (instrumental gaps show as a quiet note).
  const from = Math.max(0, i - 1);
  const shown = lines.slice(from, Math.max(i, 0) + 3).map((l, k) => ({ l, idx: from + k }));
  return (
    <div className="ly-a-lines" onKeyDown={lineKeys} role="group" aria-label="Lyrics">
      {i < 0 && <p className="ly-a-wait">♪ {formatDuration(Math.max(0, lines[0].t - songTime()) * 1000)} until the words start</p>}
      {shown.map(({ l, idx }) => {
        const state = idx === i ? 'now' : idx < i ? 'past' : 'next';
        return (
          <button key={idx} type="button" data-line className={`ly-a-line is-${state}`} tabIndex={state === 'now' || (i < 0 && idx === 0) ? 0 : -1} onClick={() => seekTo(l)} aria-label={lineLabel(l)} aria-current={state === 'now' ? 'true' : undefined}>
            {l.text ? hasWords && state === 'now' ? <SungWords line={l} active /> : l.text : <span className="ly-gap">♪</span>}
          </button>
        );
      })}
    </div>
  );
}

/** a + c live here: a layer inside Now Playing between the top bar and the title (only while lyrics are open). */
export function LyricsNpLayer({ look }: { look: 'a' | 'c' }) {
  const open = useLyricsOpen();
  if (!open) return null;
  return <NpLayerInner look={look} />;
}
function NpLayerInner({ look }: { look: 'a' | 'c' }) {
  const st = useLyrics();
  return (
    <section className={`ly-np ly-np-${look}`} aria-label="Lyrics">
      {look === 'a' ? (
        <div className="ly-np-panel">
          <Body st={st} synced={(lines, w) => <StageLines lines={lines} hasWords={w} />} />
          <Source st={st} />
        </div>
      ) : (
        <div className="ly-np-panel">
          {/* c: every state sits on the gilt card (plain text over the bright record would be unreadable) */}
          <div className="ly-c-card">
            <span className="ly-c-corner is-tl" aria-hidden />
            <span className="ly-c-corner is-br" aria-hidden />
            <Body st={st} synced={(lines, w) => <KaraokeCard lines={lines} hasWords={w} />} />
          </div>
          <Source st={st} />
        </div>
      )}
    </section>
  );
}

/* ---------------- c · Karaoke card ---------------- */

function KaraokeCard({ lines, hasWords }: { lines: LyricLine[]; hasWords: boolean }) {
  const i = useActiveLine(lines);
  const cur = i >= 0 ? lines[i] : null;
  let n = i + 1;
  while (lines[n] && !lines[n].text) n++;
  const next = lines[n] ?? null;
  return (
    <div className="ly-c-inner">
      <p className="ly-c-kicker">{hasWords ? 'Sing along' : 'Lyrics'}</p>
      <button key={i} type="button" className="ly-c-now" onClick={() => cur && seekTo(cur)} aria-label={cur ? lineLabel(cur) : 'Waiting for the words'} disabled={!cur}>
        {!cur ? <span className="ly-gap">♪ {formatDuration(Math.max(0, lines[0].t - songTime()) * 1000)}</span> : cur.text ? <SungWords line={cur} active={hasWords} /> : <span className="ly-gap">♪</span>}
      </button>
      {next && (
        <button type="button" className="ly-c-next" onClick={() => seekTo(next)} aria-label={`Next: ${lineLabel(next)}`}>
          {next.text}
        </button>
      )}
    </div>
  );
}

/* ---------------- b · Side sheet (and d's full view) ---------------- */

function ScrollLines({ lines, hasWords, skin = 'classic' }: { lines: LyricLine[]; hasWords: boolean; skin?: SheetSkin }) {
  const i = useActiveLine(lines);
  const box = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const userAt = useRef(0);
  const auto = useRef(false);
  const center = (smooth: boolean) => {
    const el = box.current?.querySelector<HTMLElement>(`[data-line="${Math.max(0, i)}"]`);
    const b = box.current;
    if (!el || !b) return;
    auto.current = true;
    const top = MID[skin] ? el.offsetTop - (b.clientHeight - el.offsetHeight) / 2 : el.offsetTop - b.clientHeight * 0.36;
    b.scrollTo({ top, behavior: smooth && !reducedMotion() ? 'smooth' : 'auto' });
    window.setTimeout(() => (auto.current = false), 700);
  };
  useLayoutEffect(() => {
    if (follow) center(true);
  }, [i, follow]); // eslint-disable-line react-hooks/exhaustive-deps
  // The user scrolling (wheel, touch, keys) pauses following; it comes back on its own after 5 s or with the pill.
  useEffect(() => {
    if (follow) return;
    const id = window.setInterval(() => Date.now() - userAt.current > 5000 && setFollow(true), 1000);
    return () => window.clearInterval(id);
  }, [follow]);
  // m4r2 skins: how far through the sung line the song is (--ly-lp on the list, 0..1). Reduced motion: quarter steps.
  const reduce = reducedMotion();
  useFrame(
    (t) => {
      const b = box.current;
      if (!b) return;
      const cur = lines[i];
      const end = lines[i + 1]?.t ?? (cur ? cur.t + 4 : 0);
      let p = cur ? Math.min(1, Math.max(0, (t - cur.t) / Math.max(0.1, end - cur.t))) : 0;
      if (reduce) p = Math.floor(p * 4) / 4;
      b.style.setProperty('--ly-lp', p.toFixed(4));
    },
    LINE_PROGRESS[skin],
  );
  const onUser = () => {
    if (auto.current) return;
    userAt.current = Date.now();
    setFollow(false);
  };
  return (
    <div className="ly-list-wrap">
      {skin === 'drum' && <span className="ly-comb" aria-hidden />}
      <div ref={box} className="ly-list" onWheel={onUser} onTouchMove={onUser} onKeyDown={(e) => (lineKeys(e), onUser())} role="group" aria-label="Lyrics">
        {lines.map((l, k) => {
          const state = k === i ? 'now' : k < i ? 'past' : 'next';
          return (
            <button key={k} type="button" data-line={k} className={`ly-row is-${state}`} tabIndex={k === Math.max(0, i) ? 0 : -1} onClick={() => (seekTo(l), setFollow(true))} aria-label={lineLabel(l)} aria-current={state === 'now' ? 'true' : undefined}>
              {skin === 'codex' && <span className="ly-row-time" aria-hidden>{formatDuration(l.t * 1000)}</span>}
              {skin === 'line' && <span className={`ly-st ${l.text ? '' : 'is-gap'}`} aria-hidden />}
              {skin === 'classic' ? (
                l.text ? hasWords && state === 'now' ? <SungWords line={l} active /> : l.text : <span className="ly-gap">♪</span>
              ) : (
                <span className="ly-row-text">{l.text ? hasWords && state === 'now' ? <SungWords line={l} active /> : l.text : <span className="ly-gap">♪</span>}</span>
              )}
            </button>
          );
        })}
      </div>
      {!follow && (
        <button ref={fade} type="button" className="px-pill ly-now-pill" onClick={() => setFollow(true)}>
          Back to now
        </button>
      )}
    </div>
  );
}

/** How much of the shell's bottom the player bar (and, on phone, the tabs under it) takes: the sheet stops above it. */
function useBarHeight(ref: { current: HTMLElement | null }): number | null {
  const [h, setH] = useState<number | null>(null);
  useLayoutEffect(() => {
    const root = ref.current?.closest('.px-root');
    const bar = root?.querySelector<HTMLElement>('.px-bar');
    if (!root || !bar) return;
    const measure = () => {
      const r = root.getBoundingClientRect();
      // The picker shows boards scaled down: convert screen pixels back to the shell's own CSS pixels.
      const scale = (root as HTMLElement).offsetHeight ? r.height / (root as HTMLElement).offsetHeight : 1;
      setH(Math.max(0, Math.round((r.bottom - bar.getBoundingClientRect().top) / (scale || 1))));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    ro.observe(bar);
    return () => ro.disconnect();
  }, [ref]);
  return h;
}

/** b + d: the sheet beside the app (PC: a right-hand column; phone: over the list, above the bar). `skin`: the m4r2 style
 * ('classic' = m4r1's look b, unchanged). */
export function LyricsSheet({ skin = 'classic' }: { skin?: SheetSkin } = {}) {
  const open = useLyricsOpen();
  if (!open) return null;
  return <SheetInner skin={skin} />;
}

/**
 * M4-R3 (feedback on m4r2-a, 2026-12-12: "best, add outline and make it open like normal popover"): the same lyrics view
 * as a popover like the Queue and Sound cards: it rises above the bar's right end (phone: over the list, above the
 * bar), a scrim behind it closes it, Esc closes it, and it sinks back on close. Opening it closes the Queue / Sound
 * card and theirs close it (the `jukebox:popover` event, ProtoA3). Behaviour is the sheet's (every state, follows the
 * song, free scroll, Back to now, tap to seek). The side sheet above stays as it was for the m4r1 / m4r2 cards.
 */
export function LyricsPopover({ skin = 'paper' }: { skin?: SheetSkin } = {}) {
  const open = useLyricsOpen();
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  useEffect(() => {
    if (open || !shown) return;
    if (reducedMotion()) return void setShown(false);
    const id = window.setTimeout(() => setShown(false), 220);
    return () => window.clearTimeout(id);
  }, [open, shown]);
  if (!shown) return null;
  return <SheetInner skin={skin} pop leaving={!open} />;
}

function SheetInner({ skin, pop = false, leaving = false }: { skin: SheetSkin; pop?: boolean; leaving?: boolean }) {
  const st = useLyrics();
  const t = useTrack();
  const sheet = useRef<HTMLElement>(null);
  const barH = useBarHeight(sheet);
  const pal = useNowPalette();
  useBack(!leaving, () => lyricsUi.set(false));
  useEffect(() => {
    sheet.current?.focus({ preventScroll: true });
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !document.documentElement.hasAttribute('data-np-open') && lyricsUi.set(false);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  // Popover only: say we opened (the Queue / Sound cards close), and close when one of them opens.
  useEffect(() => {
    if (!pop || leaving) return;
    window.dispatchEvent(new CustomEvent(POPOVER_EVENT, { detail: { id: 'lyrics' } }));
    const other = (e: Event) => (e as CustomEvent<{ id?: string }>).detail?.id !== 'lyrics' && lyricsUi.set(false);
    window.addEventListener(POPOVER_EVENT, other);
    return () => window.removeEventListener(POPOVER_EVENT, other);
  }, [pop, leaving]);
  const classic = skin === 'classic';
  const style: Record<string, string> = {};
  if (barH !== null) style['--ly-bar-h'] = `${barH}px`;
  if (skin === 'cinema') {
    // The cover's colours, kept off green AND off cyan (cyan is only for focus rings), chroma held low.
    style['--ly-tint'] = rgbCss(stageSafe(pal.accent, true, 0.12));
    style['--ly-deep'] = rgbCss(stageSafe(pal.deep, true, 0.08));
  }
  const synced = st.status === 'ready' && st.lyrics.kind === 'synced' ? st.lyrics.lines : null;
  const cls = `${classic ? 'ly-sheet' : `ly-sheet ly-skin ly-skin-${skin}`}${pop ? ` ly-pop${leaving ? ' is-leaving' : ''}` : ''}`;
  const body = (
    <section ref={sheet} tabIndex={-1} className={cls} role="dialog" aria-label="Lyrics" style={Object.keys(style).length ? style : undefined}>
      {!classic && <SkinDeco skin={skin} />}
      <header className="ly-sheet-h">
        <div className="min-w-0">
          <p className="px-cap ly-sheet-cap">Lyrics</p>
          {t && <p className="ly-sheet-title">{t.title}</p>}
          {!classic && t?.artist && <p className="ly-sheet-by">{t.artist}</p>}
        </div>
        {skin === 'paper' && synced && <LineNumeral lines={synced} />}
        <button type="button" aria-label="Close lyrics" onClick={() => lyricsUi.set(false)} className="px-ibtn">
          <CloseIcon />
        </button>
      </header>
      <div className="ly-sheet-body">
        {t ? <Body st={st} synced={(lines, w) => <ScrollLines lines={lines} hasWords={w} skin={skin} />} /> : <p className="ly-note">Play a song to see its lyrics.</p>}
      </div>
      <Source st={st} />
    </section>
  );
  if (!pop) return body;
  return (
    <>
      <div className={`pb-scrim ly-pop-scrim${leaving ? ' is-leaving' : ''}`} onClick={() => lyricsUi.set(false)} aria-hidden />
      {body}
    </>
  );
}

/** Decor layers behind a skin's content (frames, stars, the cover glow). Never text; never in the tab order. */
function SkinDeco({ skin }: { skin: SheetSkin }) {
  if (skin === 'codex')
    return (
      <span className="ly-deco" aria-hidden>
        <i className="ly-nib is-tl" />
        <i className="ly-nib is-tr" />
        <i className="ly-nib is-bl" />
        <i className="ly-nib is-br" />
      </span>
    );
  if (skin === 'cinema' || skin === 'sky')
    return (
      <span className="ly-deco" aria-hidden>
        <i className="ly-deco-a" />
        <i className="ly-deco-b" />
      </span>
    );
  return null;
}

/** paper: the title card's outlined numeral (the sung line's number), inked bottom-up as the song plays. */
function LineNumeral({ lines }: { lines: LyricLine[] }) {
  const i = useActiveLine(lines);
  const t = useTrack();
  const ref = useRef<HTMLSpanElement>(null);
  const reduce = reducedMotion();
  const dur = (t?.durationMs ?? 0) / 1000;
  useFrame((now) => {
    if (!ref.current || !dur) return;
    let p = Math.min(1, Math.max(0, now / dur));
    if (reduce) p = Math.round(p * 20) / 20;
    ref.current.style.setProperty('--ly-sp', `${(p * 100).toFixed(2)}%`);
  });
  const sung = lines.slice(0, Math.max(0, i) + 1).filter((l) => l.text).length;
  return (
    <span ref={ref} className="ly-numeral" aria-hidden title="Line of the song, inked as the song plays">
      {String(i < 0 ? 0 : sung).padStart(2, '0')}
    </span>
  );
}

/* ---------------- d · Bar line ---------------- */

/** A strip on top of the player bar with the line being sung (and the next one on wide screens). Tap = full sheet.
 * Shown only while a synced song plays; otherwise the bar is exactly as before. */
export function LyricsStrip() {
  const st = useLyrics();
  const lines = st.status === 'ready' && st.lyrics.kind === 'synced' ? st.lyrics.lines : null;
  const i = useActiveLine(lines);
  if (!lines) return null;
  const cur = i >= 0 ? lines[i] : null;
  let n = i + 1;
  while (lines[n] && !lines[n].text) n++;
  const next = lines[n];
  return (
    <button type="button" className="ly-strip" onClick={() => lyricsUi.toggle()} aria-label={`Lyrics: ${cur?.text || 'instrumental'}. Open all lyrics`}>
      <NoteIcon size={15} />
      <span key={i} className="ly-strip-now">{cur?.text || '♪'}</span>
      {next && <span className="ly-strip-next">{next.text}</span>}
    </button>
  );
}

/* ---------------- boards ---------------- */

export type LyricsBoard = { npLayer?: ReactNode; npTop?: ReactNode; rootAddon?: ReactNode; barAside?: ReactNode; barTop?: ReactNode; startNp?: boolean };
/** What each look adds to the shell (App.tsx and the m4r1 boards use the same table). `skin`: the sheet's m4r2 style.
 * `pop` (M4-R3): b / d open the lyrics as a popover like the Queue card instead of the side sheet. */
export function lyricsBoard(look: LyricsLook, skin: SheetSkin = 'classic', pop = false): LyricsBoard {
  const key = <LyricsKey look={look} />;
  const common = { npTop: <LyricsNpButton look={look} />, barAside: <LyricsBarButton look={look} /> };
  const sheet = pop ? <LyricsPopover skin={skin} /> : <LyricsSheet skin={skin} />;
  if (look === 'a' || look === 'c') return { ...common, npLayer: <LyricsNpLayer look={look} />, rootAddon: key };
  if (look === 'b') return { ...common, rootAddon: <>{key}{sheet}</> };
  return { ...common, barTop: <LyricsStrip />, rootAddon: <>{key}{sheet}</> };
}
