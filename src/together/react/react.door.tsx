import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBack } from '@/lib/back';
import { lyricsUi } from '@/lyrics/ui';
import { reducedMotion } from '@/prefs/prefs';
import { I } from '@/proto/kit';
import { npMode } from '@/proto/slots/mode';
import { pop, useBoth } from '@/ui/motion';
import { guestNotices, mayPeople, remoteApi, useRemote } from '../remote';
import { useTogether } from '../sessionCore';
import { useHub, hub } from './hub';
import { createLayer, type Layer } from './layer';
import type { Seen } from './limits';
import { KINDS, WORDS, type Kind } from './protocol';
import { spoken } from './scene';
import { stampSvg } from './stamps';
import { reactions, reactPrefs } from './store';
import './react.css';

/** What reactions look like (M16): the layer they pass over and the tray they are pressed in. */
export function Reactions() {
  const h = useHub(), { show } = reactPrefs.use();
  return (
    <>
      {h.open && (h.spot ? createPortal(<Tray inNp />, h.spot) : <Tray />)}
      {show && <Passing spot={h.spot} up={h.open} />}
    </>
  );
}

/** A screen reader hears of them at most this often. */
const SAY_MS = 5000;

function Passing({ spot, up }: { spot: HTMLElement | null; up: boolean }) {
  const home = useRef<HTMLDivElement>(null), layer = useRef<Layer | null>(null);
  const [said, setSaid] = useState('');
  useEffect(() => {
    const l = (layer.current = createLayer({ still: reducedMotion, sides: () => lyricsUi.get() || npMode.get() !== 'none' }));
    l.into(hub.get().spot ?? home.current!, !hub.get().spot);
    let heap: Seen[] = [], last = -Infinity, timer: ReturnType<typeof setTimeout> | undefined;
    const say = () => ((timer = undefined), (last = Date.now()), setSaid(spoken(heap, (k) => WORDS[k])), (heap = []));
    const off = reactions.on((s) => {
      l.add(s);
      if (s.me) return;
      heap.push(s);
      timer ??= setTimeout(say, Math.max(900, last + SAY_MS - Date.now()));
    });
    return () => (off(), clearTimeout(timer), l.end());
  }, []);
  useEffect(() => {
    const l = layer.current, place = spot ?? home.current;
    if (!l || !place) return;
    l.into(place, !spot);
    if (!spot) return void l.box.style.removeProperty('bottom');
    // (above the keys of Now Playing, whose height follows the song's title)
    const deck = spot.closest('.px-np')?.querySelector<HTMLElement>('.px-np-deck');
    // (and on a narrow screen above the tray, which takes all its width)
    const tray = up && spot.clientWidth < 768 ? (spot.querySelector<HTMLElement>('.rx-tray')?.offsetHeight ?? 0) : 0;
    const fit = () => (l.box.style.bottom = `${(deck?.offsetHeight ?? 180) + 4 + tray}px`);
    fit();
    const o = deck && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
    o?.observe(deck!);
    return () => o?.disconnect();
  }, [spot, up]);
  return (
    <>
      <div ref={home} className={`rx-home${up ? ' is-up' : ''}`} />
      <p className="sr-only" role="status">{said}</p>
    </>
  );
}

const close = () => hub.set({ open: false });
/** Eight stamps to press. It stays open: reactions come in bursts. */
function Tray({ inNp = false }: { inNp?: boolean }) {
  const box = useRef<HTMLElement>(null);
  const r = useRemote(), t = useTogether(), { show } = reactPrefs.use();
  const may = mayPeople('P13', r), host = r.host || 'The host';
  const asked = !!r.rules?.asked.has('P13'), old = t.versions.filter((v) => v.reload === 'them').map((v) => v.name);
  const alone = t.view.kind !== 'live';
  const [deck, setDeck] = useState(0);
  const trayRef = useBoth(box, pop);
  useLayoutEffect(() => setDeck(box.current?.closest('.px-np')?.querySelector<HTMLElement>('.px-np-deck')?.offsetHeight ?? 0), []);
  // The focus goes in, and back to the key that opened it.
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null, el = box.current;
    el?.querySelector<HTMLElement>('.rx-k')?.focus({ preventScroll: true });
    return () => {
      const now = document.activeElement;
      if (now && now !== document.body && !el?.contains(now)) return;
      (from?.isConnected ? from : [...document.querySelectorAll<HTMLElement>('.rx-key')].at(-1))?.focus({ preventScroll: true });
    };
  }, []);
  useBack(true, close);
  useEffect(() => {
    // (before Now Playing hears it, which would close as well)
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('[aria-modal="true"]:not(.is-ghost *)') && (e.preventDefault(), e.stopImmediatePropagation(), close());
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);
  const ask = () => remoteApi().ask('P13', 'send reactions');
  const press = (k: Kind, key: HTMLElement) => {
    const did = reactions.tap(k);
    if (did === 'no') return may ? undefined : guestNotices.push(`${host} hasn’t allowed sending reactions`, { power: 'P13', what: 'send reactions' });
    key.getAnimations().forEach((a) => a.cancel());
    if (did === 'slow') return void key.animate(reducedMotion() ? [{ opacity: 0.4 }, { opacity: 1 }] : [{ translate: '0' }, { translate: '-4px' }, { translate: '4px' }, { translate: '-2px' }, { translate: '0' }], 240);
    if (!reducedMotion()) key.animate([{ scale: '.86' }, { scale: '1.06' }, { scale: '1' }], 200);
  };
  return (
    <section ref={trayRef} className={`rx-tray tg-paper pop-in${inNp ? ' is-np' : ''}`} style={inNp ? { bottom: deck + 6 } : undefined} role="dialog" aria-label="React">
      <div className="rx-keys">
        {KINDS.map((k) => (
          <button key={k} type="button" className={`rx-k${may ? '' : ' is-dim'}`} aria-label={may ? WORDS[k] : `${WORDS[k]}: ${host} hasn’t allowed it. Ask for it`} onClick={(e) => press(k, e.currentTarget)}>
            <span dangerouslySetInnerHTML={{ __html: stampSvg(k) }} />
            <b aria-hidden>{WORDS[k]}</b>
          </button>
        ))}
      </div>
      {!may && (
        <p className="rx-note">
          {asked ? `You asked ${host}. Waiting for an answer.` : `${host} hasn’t allowed sending reactions.`}
          {!asked && <button type="button" onClick={ask}>Ask</button>}
        </p>
      )}
      {may && alone && <p className="rx-note">Nobody else is here right now.</p>}
      {may && !alone && old.length > 0 && <p className="rx-note">{old.join(', ')}: an older version of the app, without reactions.</p>}
      <footer>
        <label>
          <input type="checkbox" checked={show} onChange={(e) => reactPrefs.set({ show: e.target.checked })} /> Show reactions here
        </label>
        <button type="button" className="px-ibtn" aria-label="Close reactions" onClick={close}>
          <I.close size={18} />
        </button>
      </footer>
    </section>
  );
}
