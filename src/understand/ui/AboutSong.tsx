import { pop } from '@/ui/motion';
import { useEffect, useId, useMemo, useRef, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { tooLongToAnalyse } from '@/analysis/heavy';
import { useCollections } from '@/collections/collections';
import { useBack } from '@/lib/back';
import { sharedInfo } from '@/lib/sharedInfo';
import { folderCtx } from '@/library/copies';
import { placesOf } from '@/library/filters';
import type { Track } from '@/library/model';
import { useLibrary } from '@/library/store';
import { FILTER_EVENT } from '@/proto/menuSkin';
import { aboutSong, type AboutPick } from '../about';
import { requestProfile } from '../signalService';
import { dropTimes, factsOf, smartTags } from '../smart';
import { useSmartCtx } from '../smartIndex';
import { useSoundIndex } from '../soundIndex';
import '@/download/download.css';
import './about.css';

let root: Root | null = null;
let host: HTMLElement | null = null;
let back: HTMLElement | null = null;
export function closeAbout() {
  root?.unmount();
  host?.remove();
  root = host = null;
  back?.focus?.({ preventScroll: true });
  back = null;
}
export function mountAbout(t: Track, near: HTMLElement | null) {
  closeAbout();
  back = near;
  host = document.createElement('div');
  host.className = 'dl-host';
  (near?.closest('.px-root') ?? document.querySelector('.px-root') ?? document.body).appendChild(host);
  root = createRoot(host);
  root.render(<AboutSong track={t} onClose={closeAbout} />);
}

/** Everything the app found out about one song; a value that is a filter is a button to it. */
function AboutSong({ track, onClose }: { track: Track; onClose: () => void }) {
  const lib = useLibrary();
  const col = useCollections();
  const smart = useSmartCtx(true)!;
  const profiles = useSoundIndex().profiles;
  const box = useRef<HTMLDivElement>(null);
  const title = useId();
  // A song of a session: this library's own copy when there is one, else what its owner's device sent along.
  const own = useMemo(() => lib.tracks.find((x) => x.trackKey === track.trackKey) ?? null, [lib.tracks, track.trackKey]);
  const t = own ?? track;
  const theirs = useSyncExternalStore(sharedInfo.subscribe, () => sharedInfo.get(t.trackKey))?.a ?? null;
  const profile = profiles.get(t.trackKey) ?? null;
  const facts = smart.facts.get(t.trackKey) ?? (!own && theirs ? factsOf(theirs) : null);
  const tags = smart.tags.get(t.trackKey) ?? (facts ? smartTags(facts, profile) : undefined);
  const places = useMemo(
    () => (own ? placesOf(own, { likes: col.likes, playlists: col.playlists, folders: folderCtx(lib.copies, new Map(lib.folders.map((f) => [f.id, f.name]))) }) : []),
    [own, col.likes, col.playlists, lib.copies, lib.folders],
  );
  const parts = aboutSong(t, tags, profile, facts ? dropTimes(facts) : [], places);

  const { analysisOn, loaded } = smart.status;
  const can = !!own && !own.unplayable && !tooLongToAnalyse(own);
  const missing = !tags?.analysed || !tags.profiled;
  useEffect(() => {
    if (loaded && missing && can && analysisOn) requestProfile(t.trackKey); // (asked about: measured next)
  }, [loaded, missing, can, analysisOn, t.trackKey]);
  const why = !own ? 'not known here' : !can ? 'cannot be measured' : !analysisOn ? 'not measured' : loaded ? 'being measured…' : '…';
  const note = !missing || !loaded ? null
    : !own ? 'This song is on another device of the session. Its own library knows the rest.'
    : own.unplayable ? 'This browser cannot play the file, so it cannot measure it.'
    : !can ? 'Very long files are not measured.'
    : !analysisOn ? 'Sound analysis is off. Turn it on in Settings to fill these in.'
    : null;

  useBack(true, onClose);
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return e.preventDefault(), e.stopPropagation(), onClose();
      if (e.key !== 'Tab') return;
      const all = [...box.current!.querySelectorAll<HTMLElement>('button')];
      const at = document.activeElement;
      const out = !box.current!.contains(at) || at === box.current;
      if (e.shiftKey ? out || at === all[0] : at === all[all.length - 1] || (out && at !== box.current)) e.preventDefault(), all[e.shiftKey ? all.length - 1 : 0].focus();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose]);

  const show = (p: AboutPick) => {
    onClose();
    window.dispatchEvent(new CustomEvent('jukebox:now-playing', { detail: { open: false } }));
    window.dispatchEvent(new CustomEvent(FILTER_EVENT, { detail: p }));
  };
  return (
    <div ref={pop} className="dl-scrim scrim-in" role="presentation" onClick={onClose}>
      <div ref={box} tabIndex={-1} className="dl-box pop-in ab-box" role="dialog" aria-modal="true" aria-labelledby={title} onClick={(e) => e.stopPropagation()}>
        <header className="dl-head">
          <p className="dl-kicker" id={title}>About this song</p>
          <p className="dl-song">
            <b>{t.title}</b>
            {t.artist && <span> · {t.artist}</span>}
          </p>
        </header>
        {parts.map((part, i) => (
          <section key={part.title} className="ab-part">
            <h3 className="dl-label">{part.title}</h3>
            {i === 0 && note && <p className="dl-note ab-note">{note}</p>}
            <dl className="ab-rows">
              {part.rows.map((r) => (
                <div key={r.name} className="ab-row">
                  <dt>{r.name}</dt>
                  <dd>
                    {r.wait ? (
                      <span className="ab-wait">{why}</span>
                    ) : (
                      <>
                        {r.picks.map((p) =>
                          own ? (
                            <button key={p.value} type="button" className="ab-pick" title={`Show songs with: ${p.label}`} aria-label={`${r.name}: ${p.label}. Show these songs`} onClick={() => show(p)}>
                              {p.label}
                            </button>
                          ) : (
                            <span key={p.value} className="ab-plain">{p.label}</span>
                          ),
                        )}
                        {r.text && <span className="ab-text">{r.text}</span>}
                        {r.note && <small>{r.note}</small>}
                      </>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <div className="dl-actions ab-foot">
          {own && <p className="dl-note">Tap a framed value to see every song like it.</p>}
          <button type="button" className="dl-btn is-main" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
