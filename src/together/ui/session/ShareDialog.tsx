import { useBack } from '@/lib/back';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { folderPlaylists } from '@/library/copies';
import type { Track } from '@/library/model';
import { searchTracks, trackId } from '@/library/search';
import { library, libraryStore, useLibrary } from '@/library/store';
import { sortByTitle } from '@/library/ui/groups';
import { VirtualList } from '@/library/ui/VirtualList';
import { runShare, SHARE_WHY, shareLine, type ShareRun } from '../../library/shareFlow';
import { remoteApi } from '../../remote';
import { useSessionLib } from '../../sessionLib';
import './session.css';

/**
 * M13 WP-H, sharing songs into the session (P10), in the look of the "Add to playlist" dialog (its classes, so every menu
 * skin applies): the first time what it means, then songs or a whole folder from this device's library, then progress, and
 * what was not taken with the reason. From a song's menu ("Add to remote mix") it starts at once.
 */
/** v2 (2026-12-20): the words now also say that a host's playlist goes into the mix by itself, so it is asked once more. */
export const CONSENT_KEY = 'clearsky-music-jukebox-session-share-ok-v3';
export const consented = () => {
  try {
    return localStorage.getItem(CONSENT_KEY) === '1';
  } catch {
    return false;
  }
};
const songsOf = (n: number) => (n === 1 ? '1 song' : `${n} songs`);

let root: Root | null = null;
let host: HTMLElement | null = null;
let back: HTMLElement | null = null;
function closeShare() {
  const r = root;
  root = null;
  queueMicrotask(() => r?.unmount());
  host?.remove();
  host = null;
  if (back?.isConnected) back.focus({ preventScroll: true });
  back = null;
}
/** Agreed to before, and no folder waits for its permission prompt: no dialog needed. */
export const canAddQuietly = (songs: readonly Track[]) => {
  const locked = new Set(libraryStore.get().folders.filter((f) => f.access === 'prompt').map((f) => f.id));
  return consented() && !songs.some((t) => locked.has(t.folderId));
};
export function mountShare(songs: readonly Track[] | null, from: HTMLElement | null, done?: () => void) {
  closeShare();
  back = from ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  host = document.createElement('div');
  (document.querySelector('.px-root') ?? document.body).appendChild(host);
  root = createRoot(host);
  root.render(<ShareDialog songs={songs} onClose={closeShare} done={done} />);
}

export function ShareDialog({ songs, onClose, done }: { songs: readonly Track[] | null; onClose: () => void; /** After a run that put something in. */ done?: () => void }) {
  const lib = useSessionLib();
  const st = useLibrary();
  const [agreed, setAgreed] = useState(consented);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [q, setQ] = useState('');
  const dq = useDeferredValue(q);
  const [run, setRun] = useState<ShareRun | null>(null);
  const stop = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const shared = lib?.shared() ?? new Map<string, string>();
  const folders = useMemo(() => folderPlaylists(st.folders, st.copies), [st.folders, st.copies]);
  const byKey = useMemo(() => {
    const m = new Map<string, Track>();
    for (const t of st.tracks) if (!t.unplayable && !m.has(t.trackKey)) m.set(t.trackKey, t);
    return m;
  }, [st.tracks]);
  const list = useMemo(() => {
    const all = [...byKey.values()];
    if (!dq.trim() || !st.index) return sortByTitle(all);
    const byId = new Map(all.map((t) => [trackId(t), t]));
    return searchTracks(st.index, dq, 200).map((r) => byId.get(String(r.id))).filter((t): t is Track => !!t);
  }, [byKey, dq, st.index]);
  const busy = !!run && !run.end;

  const close = useRef(onClose);
  close.current = () => ((stop.current = true), onClose());
  useBack(true, () => close.current());
  useEffect(() => {
    if (!lib) onClose(); // the session ended
  }, [lib]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), close.current());
      else if (e.key === 'Tab' && box.current) {
        const all = [...box.current.querySelectorAll<HTMLElement>('button, input, [tabindex]:not([tabindex="-1"])')].filter((el) => !el.hasAttribute('disabled'));
        const first = all[0], last = all[all.length - 1], at = document.activeElement;
        if (!all.length) return;
        if (e.shiftKey && (at === first || at === box.current)) (e.preventDefault(), last.focus());
        else if (!e.shiftKey && at === last) (e.preventDefault(), first.focus());
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);

  const start = async (tracks: readonly Track[]) => {
    if (!lib || busy || !tracks.length) return;
    stop.current = false;
    setRun({ done: 0, total: tracks.length, took: 0, refused: [], already: 0, end: null });
    // Inside the tap: a linked folder that waits for its permission asks now (the browser shows the prompt only then).
    const locked = new Set(st.folders.filter((f) => f.access === 'prompt').map((f) => f.id));
    for (const id of new Set(tracks.map((t) => t.folderId))) if (locked.has(id)) await library.reconnect(id).catch(() => false);
    const r = await runShare(lib, tracks, { onChange: setRun, cancelled: () => stop.current });
    if (r.end !== 'no-power') setPicked(new Set());
    if (r.took) done?.();
  };
  const agree = () => {
    try {
      localStorage.setItem(CONSENT_KEY, '1');
    } catch {
      // private mode: asked again next time
    }
    setAgreed(true);
    if (songs) void start(songs);
  };
  // "Add to remote mix" in a song's menu, after the first time: no more questions.
  const went = useRef(false);
  useEffect(() => {
    if (songs && agreed && !went.current) ((went.current = true), void start(songs));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const flip = (k: string) => {
    const s = new Set(picked);
    if (!s.delete(k)) s.add(k);
    setPicked(s);
  };
  const tracksOf = (keys: Iterable<string>) => [...keys].map((k) => byKey.get(k)).filter((t): t is Track => !!t && !shared.has(t.trackKey));
  const hostName = lib?.people().find((p) => p.host)?.name || 'The host';

  return (
    <div className="cv-add-scrim fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={() => !busy && close.current()} role="presentation">
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Add songs to the remote mix" onClick={(e) => e.stopPropagation()} className="cv-add ss-share relative flex w-full max-w-sm flex-col rounded-xl border border-gold-500/40 bg-night-900 p-5 shadow-2xl outline-none">
        <button type="button" aria-label="Close" title="Close (Esc)" onClick={() => close.current()} className="cv-add-x px-ibtn absolute top-[11px] right-[14px]">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
        <p className="cv-add-h pr-10 font-title text-sm tracking-[0.2em] text-gold-100 uppercase">Add to remote mix</p>
        {run ? (
          <div className="mt-3 text-sm text-paper" aria-live="polite">
            {busy ? (
              <>
                <p>
                  Getting them ready · {run.done} of {songsOf(run.total)}
                </p>
                <progress className="ss-bar" value={run.done} max={Math.max(1, run.total)} aria-label="Songs ready" />
                <p className="text-lilac">Each file is checked so every device gets exactly your copy. Nothing is sent until a song is about to play.</p>
                <div className="mt-3 flex justify-end">
                  <button type="button" className="cv-add-go rounded-md bg-gold-500 px-3 py-1.5 text-sm font-semibold text-black hover:bg-gold-200" onClick={() => (stop.current = true)}>
                    Stop
                  </button>
                </div>
              </>
            ) : (
              <>
                <p>{run.end === 'no-power' ? `${hostName} hasn’t allowed adding songs from your device.` : `${shareLine(run)}${run.end === 'cancelled' ? ' · stopped' : ''}`}</p>
                {run.end !== 'no-power' && run.refused.length > 0 && (
                  <ul className="mt-2 grid max-h-40 gap-1 overflow-y-auto text-lilac">
                    {run.refused.slice(0, 60).map((x, i) => (
                      <li key={i}>
                        <span className="text-paper">{x.title}</span>: {SHARE_WHY[x.why]}
                      </li>
                    ))}
                    {run.refused.length > 60 && <li>and {run.refused.length - 60} more</li>}
                  </ul>
                )}
                <div className="mt-3 flex justify-end gap-2">
                  {run.end === 'no-power' ? (
                    <button type="button" className="px-pill" onClick={() => (void remoteApi().ask('P10', 'add songs from their device'), close.current())}>
                      Ask {hostName}
                    </button>
                  ) : (
                    !songs && (
                      <button type="button" className="px-pill" onClick={() => setRun(null)}>
                        Share more
                      </button>
                    )
                  )}
                  <button type="button" autoFocus className="cv-add-go rounded-md bg-gold-500 px-3 py-1.5 text-sm font-semibold text-black hover:bg-gold-200" onClick={() => close.current()}>
                    Done
                  </button>
                </div>
              </>
            )}
          </div>
        ) : !agreed ? (
          <div className="mt-3 grid gap-2 text-sm text-paper">
            <p>The songs you pick play on everyone’s device in this session. Each device fetches a song from yours when it is about to play.</p>
            <p className="text-lilac">They see its title, artist, album and length, never your folders or file names.</p>
            <p className="text-lilac">Anyone here can keep a copy of a song you add. After you leave, what already reached the host can still be played there until the session ends.</p>
            {lib?.isHost && <p className="text-lilac">You started the session, so from now on the playlist you are playing (up to 100 songs) goes into the mix by itself.</p>}
            <div className="mt-2 flex justify-end gap-2">
              <button type="button" className="px-pill" onClick={() => close.current()}>
                Not now
              </button>
              <button type="button" className="cv-add-go rounded-md bg-gold-500 px-3 py-1.5 text-sm font-semibold text-black hover:bg-gold-200" onClick={agree}>
                {songs ? (songs.length === 1 ? 'Add this song' : `Add ${songsOf(songs.length)}`) : 'Choose songs'}
              </button>
            </div>
          </div>
        ) : st.tracks.length === 0 ? (
          <p className="mt-3 text-sm text-lilac">There is no music on this device yet. Add a folder in Songs first, then share from here.</p>
        ) : (
          <>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find songs in your library" aria-label="Find songs in your library" className="cv-add-in mt-3 rounded-md border border-violet-300/30 bg-night-950 px-3 py-1.5 text-sm" />
            {!dq.trim() && folders.length > 0 && (
              <div className="mt-2 grid max-h-32 shrink-0 gap-1 overflow-y-auto" role="group" aria-label="Folders">
                {folders.map((f) => {
                  const left = tracksOf(f.items);
                  return (
                    <button key={f.id} type="button" disabled={!left.length} onClick={() => void start(left)} className="cv-add-row rounded-md px-3 py-2 text-left text-sm text-paper hover:bg-gold-500/10">
                      Folder “{f.name}” <span className="text-xs text-lilac">· {left.length ? `add ${left.length === f.items.length ? `all ${songsOf(left.length)}` : `the other ${songsOf(left.length)}`}` : 'all in the mix'}</span>
                    </button>
                  );
                })}
              </div>
            )}
            <div className="ss-pick mt-2" role="group" aria-label="Songs">
              {list.length ? (
                <VirtualList
                  items={list}
                  rowHeight={44}
                  className="h-full"
                  itemKey={(t) => t.trackKey}
                  render={(t) => {
                    const there = shared.has(t.trackKey);
                    return (
                      <button type="button" role="checkbox" aria-checked={there || picked.has(t.trackKey)} disabled={there} onClick={() => flip(t.trackKey)} className="cv-add-row ss-pick-row rounded-md px-3 text-left text-sm text-paper hover:bg-gold-500/10">
                        <span className="ss-tick" aria-hidden>
                          {there || picked.has(t.trackKey) ? '✓' : ''}
                        </span>
                        <span className="min-w-0 truncate">
                          {t.title} <span className="text-xs text-lilac">· {there ? 'in the mix' : t.artist}</span>
                        </span>
                      </button>
                    );
                  }}
                />
              ) : (
                <p className="px-3 py-2 text-xs text-lilac">Nothing in your library matches.</p>
              )}
            </div>
            <div className="mt-3 flex items-center justify-between gap-2">
              <span className="text-sm text-lilac">{picked.size ? `${songsOf(picked.size)} chosen` : 'Tap songs to choose them'}</span>
              <button type="button" disabled={!picked.size} onClick={() => void start(tracksOf(picked))} className="cv-add-go rounded-md bg-gold-500 px-3 py-1.5 text-sm font-semibold text-black hover:bg-gold-200">
                Add {picked.size ? songsOf(picked.size) : ''}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
