import { useBack } from '@/lib/back';
import { useDecks } from '@/proto/deck';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Fold } from '@/ui/Fold';
import { reducedMotion } from '@/prefs/prefs';
import { usePlayerSel } from '@/player/player';
import { I, useEscape } from '@/proto/kit';
import { POPOVER_EVENT } from '@/proto/menuSkin';
import { togetherLog } from '../debugLog';
import { clockText } from '../model';
import { TalkStripKey } from './session/TalkRoot';
import { ReactStripKey } from './session/ReactRoot';
import { VoiceStripKey } from './session/VoiceRoot';
import { useVoiceHub } from '../voice/hub';
import { guestMay, hostResumeAudio, reconnectNow, sendControl, sharedPosition, useThisTab, useTogether, type TogetherState } from '../session';
import { HoverTip } from '@/proto/HoverTip';
import { aloneWords, useSessionNotes } from '../sessionNotes';
import { versionLine } from '../wire';
import { useHostRules } from '../hostRules';
import { fullCards, POWER_INFO, powerInfo } from '../powers';
import { guestNotices, useRemote } from '../remote';
import { useSessionLib } from '../sessionLib';
import { mixMode, Avatar, canReconnect, EndButton, GuestBody, HostBody, GuestRows, JoinForm, LibraryStrip, manyGuests, OtherTabNote, PrivacyInfo, RefusedToast, StartForm, TogetherIcon, useSharedLyric, useTick, usePrepared } from './parts';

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
/** Opened by the app, not by a press: the debug log says why (it was seen open once with nobody there). */
const byItself = (why: string) => (togetherLog.add('app', 'card opened by itself', { why }), store.set(true));
const useOpen = () => useSyncExternalStore(store.subscribe, store.get);

const myName = (s: TogetherState) => s.name.trim() || (s.role === 'host' ? 'Host' : 'Guest');

export function TogetherSeal() {
  const s = useTogether();
  const o = useOpen();
  const v = s.view;
  const me = myName(s);
  const many = manyGuests(s);
  const { talking } = useVoiceHub(), ring = (id: string) => (talking.has(id) ? ' is-talking' : '');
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
        <Avatar id={`me:${me}`} name={me} size={22} className={ring('me')} />
        {many ? (
          many.guests.slice(0, 3).map((g) => <Avatar key={g.id} id={g.id} name={g.name} size={22} className={g.link === 'away' ? 'is-away' : ring(g.id)} />)
        ) : (
          <Avatar id={v.peer?.id ?? 'peer'} name={v.peer?.name ?? '?'} size={22} className={v.kind === 'reconnecting' ? 'is-away' : ring(v.peer?.id ?? '')} />
        )}
      </>
    );
    word = many ? `${many.guests.length} guests${many.trouble ? ` · ${many.trouble}` : ''}` : v.kind === 'reconnecting' ? 'Reconnecting' : v.direct ? 'Together' : 'Together · no audio';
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
const STRIP_SONG = false;
/** It comes and goes with the header growing and shrinking. */
export function SharedStrip() {
  const strip = useStrip();
  return (
    <Fold open={!!strip}>
      {strip && (
        <div className="tk-strip">
          {strip}
          <TalkStripKey />
          <VoiceStripKey />
          <ReactStripKey />
        </div>
      )}
    </Fold>
  );
}
function useStrip(): ReactNode {
  const deck = useDecks().connected;
  const playsSilently = usePlayerSel((p) => p.silent > 0 && p.playing);
  const s = useTogether();
  const n = s.now;
  useTick(!!n?.playing && s.role === 'guest', 500);
  const lyric = useSharedLyric(s);
  useRemote(); // re-render when the guest's powers change (guestMay reads the remote store)
  // M12 WP5 (D3): a guest's power request waits for the host: the strip says so (the popover has the card).
  const ask = fullCards(useHostRules().book)[0] ?? null;
  // M13 WP-G (session library only: these notes are empty without it).
  const note = useSessionNotes();
  if (s.role === 'none')
    return note.otherTab ? (
      <div className="tg-strip-ink is-tap" role="status">
        <span className="tg-strip-k">This session is open in another tab</span>
        <button type="button" className="tg-strip-btn is-main" disabled={note.otherTab.busy} onClick={() => void useThisTab()}>
          {note.otherTab.busy ? 'Moving it here…' : 'Use this tab'}
        </button>
      </div>
    ) : null;
  const v = s.view;
  const mix = mixMode();
  // wire.ts: a member that speaks another version of the session's messages cannot work with this page: say who reloads.
  const old = versionLine(s.versions);
  if (old && !v.requests.length)
    return (
      <div className="tg-strip-ink is-tap" role="status">
        <span className="tg-strip-k">{old}</span>
        {s.versions.some((x) => x.reload === 'me') ? (
          <button type="button" className="tg-strip-btn is-main" onClick={() => location.reload()}>
            Reload
          </button>
        ) : (
          <button type="button" className="tg-strip-btn" onClick={() => store.set(true)}>
            Session
          </button>
        )}
      </div>
    );
  if ((note.sound || note.keep) && v.kind !== 'host-left' && v.kind !== 'ended' && !v.requests.length)
    return (
      <LibraryStrip />
    );
  if (s.role === 'host') {
    // After a reload this device's sound waits for one tap: the strip carries that tap.
    const silent = playsSilently && !v.requests.length; // (the guests hear it already, this device not yet)
    const tap = silent;
    const many = manyGuests(s);
    return (
      <div className={`tg-strip-ink${tap ? ' is-tap' : ''}`} role="status">
        {many && !tap ? (
          <HoverTip className="tg-strip-k is-more" label={`${many.guests.length} guests${many.trouble ? `, ${many.trouble}` : ', all connected directly'}. See each guest`} trigger={`${many.guests.length} guests · ${many.trouble || 'all direct'}`}>
            <GuestRows m={many} />
          </HoverTip>
        ) : (
        <span className="tg-strip-k">
          {silent
            ? `Page reloaded · ${many ? 'your guests hear' : `${v.kind === 'live' ? v.peer?.name : 'your guest'} hears`} the song, you don’t yet`
            : tap
            ? v.kind === 'live' || v.kind === 'reconnecting'
              ? `Page reloaded · ${many ? `${many.guests.length} guests wait` : `${v.peer?.name} waits`} for your music`
              : 'Page reloaded · your music is not being sent'
            : v.kind === 'live'
              ? `${v.peer?.name} is listening · ${v.direct ? (v.peer && (s.ways[v.peer.id] === 'my-relay' || s.ways[v.peer.id] === 'their-relay') ? 'through a relay' : 'direct') : 'no audio path'}`
              : v.kind === 'reconnecting'
                ? `${v.peer?.name} dropped · reconnecting`
                : 'Session open · waiting for a guest'}
        </span>
        )}
        {tap ? (
          <button type="button" className="tg-strip-btn is-main" onClick={hostResumeAudio}>
            {silent ? 'Tap to hear it' : 'Tap to resume'}
          </button>
        ) : !v.requests.length && (canReconnect(s) || s.reconnect.busy) ? (
          <StripReconnect s={s} />
        ) : (
          <button type="button" className="tg-strip-btn" onClick={() => store.set(true)}>
            {v.requests.length ? `Let ${v.requests[0].name} in?` : ask ? `${ask.name} asks: ${powerInfo(ask.power).name}` : 'Session'}
          </button>
        )}
      </div>
    );
  }
  // 2026-12-20: the player bar now shows the session's song with its controls, so the strip is one line like the host's
  // (STRIP_SONG: true = the song in the strip as well, as before). Anything that needs a word keeps the long strip.
  if (!STRIP_SONG && deck && v.kind === 'live' && n?.track && v.direct && !s.reconnect.busy)
    return (
      <div className="tg-strip-ink" role="status">
        <span className="tg-strip-k">{mix === 'local' ? `On Local · with ${n.host}` : `With ${n.host} · ${mix ? 'live' : 'opening the remote mix…'}`}</span>
        <button type="button" className="tg-strip-btn" onClick={() => store.set(true)}>
          Session
        </button>
      </div>
    );
  if (v.kind !== 'live' || !n?.track)
    return (
      <div className="tg-strip-ink" role="status">
        <span className="tg-strip-k">{v.kind === 'host-left' ? `${v.peer?.name ?? 'The host'} ended the session` : v.kind === 'reconnecting' ? `${v.peer?.name ?? 'The host'} is reconnecting · ${aloneWords(note.alone)}` : v.kind === 'live' ? (mix === 'local' ? `On Local · with ${v.peer?.name}` : `With ${v.peer?.name} · nothing playing`) : 'Joining…'}</span>
        {canReconnect(s) || s.reconnect.busy ? <StripReconnect s={s} /> : (
          <button type="button" className="tg-strip-btn" onClick={() => store.set(true)}>
            Session
          </button>
        )}
      </div>
    );
  const pos = sharedPosition();
  const dur = n.track.durationSec || 1;
  // M12 WP5 (D3): a missing power is DIMMED; a tap offers to ask the host for it (the toast's "Ask").
  const canPlay = guestMay('play');
  const canSkip = guestMay('next');
  const offer = (p: 'P1' | 'P2') => guestNotices.push(`${n.host} hasn’t allowed ${POWER_INFO[p].name.toLowerCase()}`, { power: p, what: POWER_INFO[p].name.toLowerCase() });
  // M12: phones hide the strip's status words, so a lost audio path gets the second row (beside the Reconnect button).
  const alert = !v.direct ? (s.reconnect.busy ? 'Reconnecting the audio…' : 'No audio path right now') : null;
  return (
    <div className="tg-strip-ink is-song" role="group" aria-label={`Listening with ${n.host}`}>
      <span className="tg-strip-cover">{s.cover ? <img src={s.cover} alt="" width={40} height={40} /> : <I.songs size={18} />}</span>
      <span className="tg-strip-main">
        <span className="tg-strip-k">
          With {n.host} · {!v.direct ? (s.reconnect.busy ? 'reconnecting…' : 'no audio path') : mix === 'local' ? 'on Local' : mix ? 'live' : 'opening the remote mix…'}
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
      <button type="button" className={`tg-strip-c${canPlay ? '' : ' is-dim'}`} aria-label={canPlay ? (n.playing ? `Pause (asks ${n.host})` : `Play (asks ${n.host})`) : `${n.playing ? 'Pause' : 'Play'}: ${n.host} hasn’t allowed it. Ask for it`} onClick={() => (canPlay ? sendControl(n.playing ? 'pause' : 'play') : offer('P1'))}>
        {n.playing ? <I.pause size={16} /> : <I.play size={16} />}
      </button>
      <button type="button" className={`tg-strip-c${canSkip ? '' : ' is-dim'}`} aria-label={canSkip ? `Next (asks ${n.host})` : `Next: ${n.host} hasn’t allowed it. Ask for it`} onClick={() => (canSkip ? sendControl('next') : offer('P2'))}>
        <I.next size={16} />
      </button>
      {!v.direct || s.reconnect.busy ? <StripReconnect s={s} /> : (
        <button type="button" className="tg-strip-btn" onClick={() => store.set(true)}>
          More
        </button>
      )}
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
  // A guest's power request (a full card, not a minimised repeat) opens it too (M12 D3).
  const book = useHostRules().book;
  const askKey = s.role === 'host' ? (fullCards(book).at(-1)?.key ?? null) : null;
  useEffect(() => {
    if (askKey) byItself('a guest asks for a power');
  }, [askKey]);
  // M13 WP-H: so does a member asking about this device's library (a Whole search, or one song of it).
  const lib = useSessionLib();
  const libAsk = lib ? [...lib.wholeRequests().map((x) => x.from), ...lib.addAsks().map((x) => `${x.from}:${x.key}`)].at(-1) ?? null : null;
  useEffect(() => {
    if (libAsk) byItself('a member asks for songs');
  }, [libAsk]);
  const knocks = s.view.requests.length;
  useEffect(() => {
    if (knocks) byItself('a knock');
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
  useBack(!leaving, () => store.set(false));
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
              <OtherTabNote />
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
              <GuestBody s={s} />
              <EndButton s={s} className="tg-wide" />
            </>
          )}
        </div>
      </section>
    </>
  );
}
