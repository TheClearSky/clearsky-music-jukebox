import { graphActs } from '@/player/graph/effects';
import { fold, pop } from '@/ui/motion';
import { useBack } from '@/lib/back';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readTrackFile } from '@/analysis/files';
import type { Track } from '@/library/model';
import { SESSION_FOLDER } from '@/player/sessionTrack';
import { sessionLib } from '@/together/sessionLib';
import { adderSound, sessionFile } from './sessionSong';
import { HIGHCUT, LOWCUT, PRESETS, fmtPitch, isNeutral, useSound, type Sound } from '@/player/sound';
import { downloadFileName, speedNote, type DownloadFormat } from './naming';
import { opusSupported, OPUS_BITRATE } from './opus';
import { renderPlan } from './plan';
import { renderWithEffects, type Phase } from './render';
import './download.css';

/**
 * "Download with effects" (M14 item 1; DL1: Opus/WebM by default, WAV as the lossless choice; DL2: "Include speed and
 * pitch", ticked). MP3 is left out: no permissively licensed browser MP3 encoder was found (M14 log, "Item 1").
 *
 *   setup  (format, speed + pitch, file name)  --Download-->  working (progress, Cancel)  -->  done (Save again, Close)
 *                                                                                        \->  error (Try again)
 */
type Fmt = { id: DownloadFormat; name: string; note: string };
const FORMATS: Fmt[] = [
  { id: 'opus', name: 'Opus', note: 'Small · WebM' },
  { id: 'wav16', name: 'WAV', note: 'Lossless · 16\u2011bit' },
  { id: 'wav24', name: 'WAV 24', note: 'Lossless · 24\u2011bit' },
];
/** DL1 recommended default (one switch). */
export const DEFAULT_FORMAT: DownloadFormat = 'opus';
/** DL2 default: the file sounds exactly as heard. */
export const DEFAULT_INCLUDE_SPEED_PITCH = true;

const PHASE_TEXT: Record<Phase | 'fetch', string> = { fetch: 'Getting the song', read: 'Reading the file', decode: 'Decoding', render: 'Applying the effects', encode: 'Encoding' };

let root: Root | null = null;
let host: HTMLElement | null = null;
let returnFocus: HTMLElement | null = null;

export function closeDownload() {
  root?.unmount();
  host?.remove();
  root = null;
  host = null;
  returnFocus?.focus?.({ preventScroll: true });
  returnFocus = null;
}

/** Mount the dialog in the app's root (so it gets the app's motion setting and scale), or in <body>. */
export function mountDownload(t: Track, near: Element | null) {
  closeDownload();
  returnFocus = near instanceof HTMLElement ? near : (document.activeElement as HTMLElement | null);
  const parent = near?.closest('.px-root') ?? document.querySelector('.px-root') ?? document.body;
  host = document.createElement('div');
  host.className = 'dl-host';
  parent.appendChild(host);
  root = createRoot(host);
  root.render(<DownloadDialog track={t} onClose={closeDownload} />);
}

const mb = (bytes: number) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(bytes >= 1e8 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`);

/** A rough size before rendering (Opus at its bitrate, WAV exact apart from the tail). */
function estimate(fmt: DownloadFormat, seconds: number, rate: number): number {
  if (fmt === 'opus') return (seconds * OPUS_BITRATE) / 8;
  return seconds * rate * 2 * (fmt === 'wav24' ? 3 : 2) + 44;
}

/** What the settings do to the song, in a few words. */
export function soundSummary(s: Sound, whose: string): string {
  if (!s.on) return 'Effects are off: the file will be the original sound.';
  if (isNeutral(s)) return 'Flat: no effects are set, so the file will sound like the original.';
  const preset = PRESETS.find((p) => p.id === s.preset);
  const wired = graphActs(s.graph) && (s.graph.name ?? 'wired effects');
  if (preset) return `With ${whose} sound: ${!wired ? preset.name : preset.id === 'flat' ? wired : `${preset.name} and ${wired}`}.`;
  const on = [
    s.eq.some((g) => g !== 0) && 'EQ',
    s.lowcut > LOWCUT.min && 'low cut',
    s.highcut < HIGHCUT.max && 'high cut',
    s.drive > 0 && 'drive',
    s.width !== 1 && 'width',
    s.pan !== 0 && 'pan',
    s.autoPan && 'auto pan',
    s.reverb > 0 && 'reverb',
    s.echo > 0 && 'echo',
    wired,
  ].filter(Boolean);
  return `With ${whose} sound: Custom${on.length ? ` (${on.join(', ')})` : ''}.`;
}
function speedSummary(s: Sound): string {
  if (!s.on) return 'Effects are off.';
  const parts: string[] = [];
  parts.push(s.speed === 1 ? 'normal speed' : `${speedNote(s.speed)} speed, ${s.keepPitch ? 'pitch kept' : 'pitch follows speed'}`);
  if (s.pitch !== 0) parts.push(fmtPitch(s.pitch).toLowerCase());
  return `Now: ${parts.join(', ')}.`;
}

type State =
  | { at: 'setup' }
  | { at: 'working'; overall: number; phase: Phase | 'fetch' }
  | { at: 'done'; url: string; name: string; size: number; seconds: number }
  | { at: 'error'; message: string };

export function DownloadDialog({ track, onClose }: { track: Track; onClose: () => void }) {
  const mine = useSound();
  // A song of the session: another device has the file, and whoever added it decides the effects everyone hears.
  const inSession = track.folderId === SESSION_FOLDER;
  const [theirs, setTheirs] = useState<{ sound: Sound; name: string } | null>(null);
  useEffect(() => {
    let on = true;
    if (inSession) void adderSound(sessionLib.get(), track.fileKey).then((s) => on && setTheirs(s));
    return () => void (on = false);
  }, [inSession, track.fileKey]);
  const live = theirs?.sound ?? mine;
  const [fmt, setFmt] = useState<DownloadFormat>(DEFAULT_FORMAT);
  const [withSpeed, setWithSpeed] = useState(DEFAULT_INCLUDE_SPEED_PITCH);
  const [opusOk, setOpusOk] = useState<boolean | null>(null);
  const [state, setState] = useState<State>({ at: 'setup' });
  const abort = useRef<AbortController | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const urlRef = useRef<string | null>(null);
  const titleId = useId();
  const nameId = useId();

  useEffect(() => {
    void opusSupported().then((ok) => {
      setOpusOk(ok);
      if (!ok) setFmt((f) => (f === 'opus' ? 'wav16' : f));
    });
  }, []);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('input:checked, button')?.focus({ preventScroll: true });
    return () => {
      abort.current?.abort();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, []);

  const outRate = fmt === 'opus' ? 48000 : (track.sampleRate ?? 48000);
  const plan = useMemo(() => renderPlan(live, { includeSpeedPitch: withSpeed, outRate }), [live, withSpeed, outRate]);
  const name = downloadFileName(track, plan.speed, fmt);
  const seconds = track.durationMs / 1000 / plan.speed + plan.tailSeconds;

  const close = () => {
    abort.current?.abort();
    onClose();
  };
  useBack(true, close);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  });

  const save = (url: string, fileName: string) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const start = async () => {
    const ctl = new AbortController();
    abort.current = ctl;
    const settings = live; // the snapshot: later changes on the Sound card do not reach this render
    const fileName = name;
    setState({ at: 'working', overall: 0, phase: 'read' });
    try {
      // Inside the click: the browser may ask for the folder permission here.
      const file = inSession
        ? await sessionFile(sessionLib.get(), track.fileKey, ctl.signal, (share) => setState({ at: 'working', overall: share, phase: 'fetch' }))
        : await readTrackFile(track, { prompt: true });
      if (ctl.signal.aborted) return;
      if (!file) throw new Error('This song’s folder is not open. Open the folder again, then try once more.');
      let last = 0;
      const blob = await renderWithEffects(file, settings, {
        format: fmt,
        includeSpeedPitch: withSpeed,
        sampleRate: outRate,
        signal: ctl.signal,
        onProgress: (overall, phase) => {
          // Re-render at most every 1 %: progress calls come fast while encoding.
          if (overall - last < 0.01 && overall < 1 && phase !== 'decode') return;
          last = overall;
          setState({ at: 'working', overall, phase });
        },
      });
      if (ctl.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = url;
      save(url, fileName);
      setState({ at: 'done', url, name: fileName, size: blob.size, seconds });
    } catch (e) {
      if (ctl.signal.aborted) return setState({ at: 'setup' });
      setState({ at: 'error', message: e instanceof Error ? e.message : String(e) });
    } finally {
      if (abort.current === ctl) abort.current = null;
    }
  };
  const cancel = () => {
    abort.current?.abort();
    setState({ at: 'setup' });
  };

  const busy = state.at === 'working';
  const pct = state.at === 'working' ? Math.round(state.overall * 100) : 0;

  return (
    <div ref={pop} className="dl-scrim scrim-in" role="presentation" onClick={() => !busy && close()}>
      <div ref={box} className="dl-box pop-in" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(e) => e.stopPropagation()}>
        <header className="dl-head">
          <p className="dl-kicker" id={titleId}>Download with effects</p>
          <p className="dl-song">
            <b>{track.title}</b>
            {track.artist && <span> · {track.artist}</span>}
          </p>
        </header>

        {state.at === 'setup' || state.at === 'error' ? (
          <>
            <fieldset className="dl-formats">
              <legend className="dl-label">Format</legend>
              <div className="dl-seg">
                {FORMATS.map((f) => {
                  const off = f.id === 'opus' && opusOk === false;
                  return (
                    <label key={f.id} className={`dl-opt ${fmt === f.id ? 'is-on' : ''} ${off ? 'is-off' : ''}`}>
                      <input type="radio" name="dl-format" value={f.id} checked={fmt === f.id} disabled={off} onChange={() => setFmt(f.id)} />
                      <span className="dl-opt-n">{f.name}</span>
                      <span className="dl-opt-d">{f.note}</span>
                    </label>
                  );
                })}
              </div>
              {opusOk === false && <p className="dl-note">This browser cannot make Opus files; WAV works everywhere.</p>}
            </fieldset>

            <label className="dl-check">
              <input type="checkbox" checked={withSpeed} onChange={(e) => setWithSpeed(e.target.checked)} />
              <span className="dl-box-mark" aria-hidden>
                <svg viewBox="0 0 16 16" width="14" height="14">
                  <path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              <span>
                <span className="dl-check-t">Include speed and pitch</span>
                <span className="dl-check-d">{withSpeed ? speedSummary(live) : 'Effects only: original speed and pitch.'}</span>
              </span>
            </label>

            <p className="dl-note">{soundSummary(live, theirs ? `${theirs.name}’s` : "this device's")}</p>

            <div className="dl-name">
              <span className="dl-label" id={nameId}>File</span>
              <p className="dl-file" aria-labelledby={nameId}>{name}</p>
              <p className="dl-note">
                About {mb(estimate(fmt, seconds, outRate))}
                {inSession && ' · the song is fetched from the session first'}
              </p>
            </div>

            {state.at === 'error' && (
              <p ref={fold} className="dl-error" role="alert">
                {state.message}
              </p>
            )}

            <div className="dl-actions">
              <button type="button" className="dl-btn" onClick={close}>
                Cancel
              </button>
              <button type="button" className="dl-btn is-main" onClick={() => void start()}>
                {state.at === 'error' ? 'Try again' : 'Download'}
              </button>
            </div>
          </>
        ) : state.at === 'working' ? (
          <div ref={fold} className="dl-work" aria-live="polite">
            <p className="dl-phase">
              {PHASE_TEXT[state.phase]}… <span className="dl-pct">{pct} %</span>
            </p>
            <div className="dl-bar" role="progressbar" aria-label="Making the file" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
              <i style={{ width: `${pct}%` }} />
            </div>
            <p className="dl-file">{name}</p>
            <p className="dl-note">You can keep listening while the file is made.</p>
            <div className="dl-actions">
              <button type="button" className="dl-btn" onClick={cancel}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div ref={fold} className="dl-work" aria-live="polite">
            <p className="dl-phase">Done</p>
            <div className="dl-bar is-full" aria-hidden>
              <i style={{ width: '100%' }} />
            </div>
            <p className="dl-file">{state.name}</p>
            <p className="dl-note">
              {mb(state.size)} · {Math.floor(state.seconds / 60)}:{String(Math.round(state.seconds % 60)).padStart(2, '0')} · saved to your downloads
            </p>
            <div className="dl-actions">
              <button type="button" className="dl-btn" onClick={() => save(state.url, state.name)}>
                Save again
              </button>
              <button type="button" className="dl-btn is-main" onClick={close}>
                Close
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
