import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { reducedMotion } from '@/prefs/prefs';
import { I, useEscape } from '@/proto/kit';
import { POPOVER_EVENT } from '@/proto/menuSkin';
import { clockText } from '../model';
import { hostResumeAudio, reconnectNow, sendControl, sharedPosition, unblockAudio, useTogether, type TogetherState } from '../session';
import { Avatar, canReconnect, EndButton, GuestBody, HostBody, JoinForm, PrivacyInfo, RefusedToast, StartForm, TogetherIcon, useSharedLyric, useTick, usePrepared } from './parts';

/**
 * m10r1-c · "Seal on the title card" (my idea): the session lives IN the title card, where the eye already is.
 *  - A seal pill at the card's top-right: "Listen together" when idle; in a session it shows the PEOPLE (two avatars
 *    overlapping when live, your avatar beside a dashed empty seat while waiting, a wax dot when someone knocks).
 *  - While a session runs, an ink strip under the search carries it: the guest sees the host's song with a hairline
 *    progress and compact controls; the host sees who listens and how.
 *  - The seal opens a paper popover like Lyrics and Queue (the pick, amended: "open it normally not the title
 *    way") for Start / Join, the invite, knocks and the rest.
 */
let open = false;
const subs = new Set<() => void>();
const store = {
  get: () => open,
  set(v: boolean) {
    if (v === open) return;
    open = v;
    if (v) window.dispatchEvent(new CustomEvent(POPOVER_EVENT, { detail: { id: 'together' } }));
    subs.forEach((l) => l());
  },
  subscribe: (l: () => void) => (subs.add(l), () => subs.delete(l)),
};
const useOpen = () => useSyncExternalStore(store.subscribe, store.get);

const myName = (s: TogetherState) => s.name.trim() || (s.role === 'host' ? 'Host' : 'Guest');

export function TogetherSeal() {
  const s = useTogether();
  const o = useOpen();
  const v = s.view;
  const me = myName(s);
  let people: React.ReactNode;
  let word: string;
  if (s.role === 'none') {
    people = <TogetherIcon size={16} />;
    word = 'Listen together';
  } else if (v.requests.length) {
    people = (
      <>
        <Avatar id={`me:${me}`} name={me} size={22} />
        <Avatar id={v.requests[0].id} name={v.requests[0].name} size={22} className="is-knock" />
      </>
    );
    word = `${v.requests[0].name} knocks`;
  } else if (v.kind === 'live' || v.kind === 'reconnecting') {
    people = (
      <>
        <Avatar id={`me:${me}`} name={me} size={22} />
        <Avatar id={v.peer?.id ?? 'peer'} name={v.peer?.name ?? '?'} size={22} className={v.kind === 'reconnecting' ? 'is-away' : ''} />
      </>
    );
    word = v.kind === 'reconnecting' ? 'Reconnecting' : v.direct ? 'Together' : 'Together · no audio';
  } else if (v.kind === 'host-left' || v.kind === 'ended') {
    people = <Avatar id={`me:${me}`} name={me} size={22} />;
    word = 'Session over';
  } else {
    people = (
      <>
        <Avatar id={`me:${me}`} name={me} size={22} />
        <Avatar id="" name="" size={22} empty />
      </>
    );
    word = s.role === 'host' ? 'Waiting for a guest' : 'Joining';
  }
  return (
    <button type="button" className={`tg-seal ${v.requests.length ? 'has-knock' : ''}`} aria-expanded={o} aria-label={`Listen together: ${word}`} onClick={() => store.set(!o)}>
      <span className="tg-seal-people">{people}</span>
      <span className="tg-seal-w">{word}</span>
      {v.requests.length > 0 && <i className="tg-wax" aria-hidden />}
    </button>
  );
}

/** M12 WP1: the strip's own "Reconnect" while there is no direct path (the popover has the full row and the log). */
function StripReconnect({ s }: { s: TogetherState }) {
  return (
    <button type="button" className="tg-strip-btn is-main" disabled={s.reconnect.busy} onClick={() => void reconnectNow()}>
      {s.reconnect.busy ? 'Reconnecting…' : 'Reconnect'}
    </button>
  );
}

/** The strip under the search while a session runs. */
export function SharedStrip() {
  const s = useTogether();
  const n = s.now;
  useTick(!!n?.playing && s.role === 'guest', 500);
  const lyric = useSharedLyric(s);
  if (s.role === 'none') return null;
  const v = s.view;
  if (s.role === 'host') {
    // After a reload the music waits for one tap: the strip carries that tap (the popover has the same button).
    const tap = !s.sending && s.resumed && !!n?.track && !v.requests.length;
    return (
      <div className={`tg-strip-ink${tap ? ' is-tap' : ''}`} role="status">
        <span className="tg-strip-k">
          {tap
            ? v.kind === 'live' || v.kind === 'reconnecting'
              ? `Page reloaded · ${v.peer?.name} waits for your music`
              : 'Page reloaded · your music is not being sent'
            : v.kind === 'live'
              ? `${v.peer?.name} is listening · ${v.direct ? 'direct' : 'no audio path'}`
              : v.kind === 'reconnecting'
                ? `${v.peer?.name} dropped · reconnecting`
                : 'Session open · waiting for a guest'}
        </span>
        {tap ? (
          <button type="button" className="tg-strip-btn is-main" onClick={hostResumeAudio}>
            Tap to resume
          </button>
        ) : !v.requests.length && (canReconnect(s) || s.reconnect.busy) ? (
          <StripReconnect s={s} />
        ) : (
          <button type="button" className="tg-strip-btn" onClick={() => store.set(true)}>
            {v.requests.length ? `Let ${v.requests[0].name} in?` : 'Session'}
          </button>
        )}
      </div>
    );
  }
  // The browser blocked the sound (autoplay rules, e.g. after a reload): the strip carries the tap.
  const tapToListen = s.stream.blocked && v.kind === 'live' ? (
    <button type="button" className="tg-strip-btn is-main" onClick={unblockAudio}>
      Tap to listen
    </button>
  ) : null;
  if (v.kind !== 'live' || !n?.track)
    return (
      <div className="tg-strip-ink" role="status">
        <span className="tg-strip-k">{v.kind === 'host-left' ? `${v.peer?.name ?? 'The host'} ended the session` : v.kind === 'reconnecting' ? `${v.peer?.name ?? 'The host'} is reconnecting · please wait` : v.kind === 'live' ? `With ${v.peer?.name} · nothing playing` : 'Joining…'}</span>
        {tapToListen ?? (canReconnect(s) || s.reconnect.busy ? <StripReconnect s={s} /> : (
          <button type="button" className="tg-strip-btn" onClick={() => store.set(true)}>
            Session
          </button>
        ))}
      </div>
    );
  const pos = sharedPosition();
  const dur = n.track.durationSec || 1;
  const can = n.allowControl;
  // M12: phones hide the strip's status words, so a lost audio path gets the second row (beside the Reconnect button).
  const alert = !v.direct ? (s.reconnect.busy ? 'Reconnecting the audio…' : 'No audio path right now') : n.sending === false ? (n.reloaded ? `${n.host} reloaded · waiting` : `Waiting for ${n.host}’s Play`) : null;
  return (
    <div className="tg-strip-ink is-song" role="group" aria-label={`Listening with ${n.host}`}>
      <span className="tg-strip-cover">{s.cover ? <img src={s.cover} alt="" width={40} height={40} /> : <I.songs size={18} />}</span>
      <span className="tg-strip-main">
        <span className="tg-strip-k">
          With {n.host} · {!v.direct ? (s.reconnect.busy ? 'reconnecting…' : 'no audio path') : alert ? (n.reloaded ? 'host reloaded · waiting for them' : 'waiting for their Play') : s.stream.blocked ? 'tap to hear it' : s.stream.live ? 'live' : 'audio arriving…'}
        </span>
        <span className="tg-strip-t">
          {n.track.title} <span>— {n.track.artist}</span>
        </span>
        {lyric && (
          <span className="tg-strip-ly" aria-label={`Lyrics: ${lyric.cur ?? 'instrumental break'}`}>
            {lyric.cur ?? '♪'}
          </span>
        )}
        <span className="tg-strip-line" aria-hidden>
          <i style={{ width: `${(100 * pos) / dur}%` }} />
        </span>
      </span>
      <span className="tg-strip-time">{clockText(pos)}</span>
      <button type="button" className="tg-strip-c" disabled={!can} aria-label={n.playing ? `Pause (asks ${n.host})` : `Play (asks ${n.host})`} onClick={() => sendControl(n.playing ? 'pause' : 'play')}>
        {n.playing ? <I.pause size={16} /> : <I.play size={16} />}
      </button>
      <button type="button" className="tg-strip-c" disabled={!can} aria-label={`Next (asks ${n.host})`} onClick={() => sendControl('next')}>
        <I.next size={16} />
      </button>
      {tapToListen ?? (!v.direct || s.reconnect.busy ? <StripReconnect s={s} /> : (
        <button type="button" className="tg-strip-btn" onClick={() => store.set(true)}>
          More
        </button>
      ))}
      {/* phones: the strip is too narrow for these beside the buttons, so they get a full-width second row */}
      {(alert || lyric) && (
        <span className={`tg-strip-row2${alert ? ' is-alert' : ''}`} aria-hidden>
          {alert ?? lyric?.cur ?? '♪'}
        </span>
      )}
    </div>
  );
}

/**
 * The seal's popover (feedback on m10r1-c, 2026-12-13: "open it normally not the title way"): it opens like the Lyrics
 * popover and the Queue card, not hanging from the title card. Above the bar's right end (phone: over the list, above
 * the bar, inset 8 px), a dimming scrim that closes it, Esc closes it (an open i-tip first), the same rise in / sink
 * out (no view transition: one lifts the title card, `view-transition-name: sa-card`, over overlays), and the single
 * popover rule (`jukebox:popover`): opening it closes the Queue / Sound / Lyrics popovers, and theirs close it. The
 * look is the app's paper menus (m4r3-a's title-card paper: ink frame, double-ruled header).
 */
export function TogetherSealPopover() {
  const o = useOpen();
  const [shown, setShown] = useState(o);
  if (o && !shown) setShown(true);
  useEffect(() => {
    if (o || !shown) return;
    if (reducedMotion()) return void setShown(false);
    const id = window.setTimeout(() => setShown(false), 220);
    return () => window.clearTimeout(id);
  }, [o, shown]);
  const s = usePrepared(o);
  const [tab, setTab] = useState<'start' | 'join'>('start');
  useEffect(() => {
    if (s.pending) (setTab('join'), store.set(true));
  }, [s.pending]);
  useEffect(() => {
    const other = (e: Event) => (e as CustomEvent<{ id?: string }>).detail?.id !== 'together' && store.set(false);
    window.addEventListener(POPOVER_EVENT, other);
    return () => window.removeEventListener(POPOVER_EVENT, other);
  }, []);
  // A knock opens it for the host (the person is waiting at the door).
  const knocks = s.view.requests.length;
  useEffect(() => {
    if (knocks) store.set(true);
  }, [knocks]);
  return (
    <>
      <RefusedToast />
      {shown && <PopoverCard s={s} tab={tab} setTab={setTab} leaving={!o} />}
    </>
  );
}

function PopoverCard({ s, tab, setTab, leaving }: { s: TogetherState; tab: 'start' | 'join'; setTab: (t: 'start' | 'join') => void; leaving: boolean }) {
  const ref = useRef<HTMLElement>(null);
  // Focus moves in when the user opened it (from the seal or the strip; a knock opening it never takes the focus from
  // what you are typing) and goes back there on close.
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    if (!back || back === document.body || back.closest('.tg-seal, .tg-strip-ink')) ref.current?.focus({ preventScroll: true });
    return () => {
      if (back?.isConnected && (!document.activeElement || document.activeElement === document.body || ref.current?.contains(document.activeElement))) back.focus({ preventScroll: true });
    };
  }, []);
  useEscape(!leaving, () => store.set(false));
  return (
    <>
      <div className={`pb-scrim tg-pop-scrim${leaving ? ' is-leaving' : ''}`} onClick={() => store.set(false)} aria-hidden />
      <section ref={ref} tabIndex={-1} className={`tg-pop tg-paper${leaving ? ' is-leaving' : ''}`} role="dialog" aria-label="Listen together">
        <header className="tg-pop-h">
          <div className="min-w-0">
            <p className="tg-kick">{s.role === 'host' ? 'Your session' : s.role === 'guest' ? 'Listening together' : 'Two devices · no server'}</p>
            <h2 className="tg-h">Listen together</h2>
          </div>
          <button type="button" className="px-ibtn" aria-label="Close" onClick={() => store.set(false)}>
            <I.close size={20} />
          </button>
        </header>
        <div className="tg-pop-b">
          {s.role === 'none' ? (
            <>
              <div className="tg-seg-row">
                <div className="tg-seg" role="tablist" aria-label="Start or join">
                  <button type="button" role="tab" aria-selected={tab === 'start'} onClick={() => setTab('start')}>
                    Start
                  </button>
                  <button type="button" role="tab" aria-selected={tab === 'join'} onClick={() => setTab('join')}>
                    Join
                  </button>
                </div>
                <PrivacyInfo />
              </div>
              {tab === 'start' ? <StartForm /> : <JoinForm />}
            </>
          ) : s.role === 'host' ? (
            <>
              <HostBody s={s} qrSize={120} />
              <EndButton s={s} className="tg-wide" />
            </>
          ) : (
            <>
              <GuestBody s={s} upNext={3} />
              <EndButton s={s} className="tg-wide" />
            </>
          )}
        </div>
      </section>
    </>
  );
}
