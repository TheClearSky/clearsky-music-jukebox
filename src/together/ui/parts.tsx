import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { playerStore } from '@/player/player';
import { usePrefs } from '@/prefs/prefs';
import { HoverTip } from '@/proto/HoverTip';
import { I, toast } from '@/proto/kit';
import { avatarInk, clockText, guestsSummary, initialOf, lyricAt, type GuestsSummary, type GuestLink, type TogetherView } from '../model';
import {
  approveGuest, backToSession, bootTogether, clearError, debugLogText, endSession, guestMay, hostResumeAudio, reconnectNow, joinSession, parseInvite, prepareTogether, rejectGuest, sendControl, setGuestControl, setSessionVolume, setTogetherName, sharedPosition, startSession,
  removeGuest, unblockAudio, useThisTab, useTogether, wakeSessionSound, type TogetherState,
} from '../session';
import { keepSharing, useSessionNotes } from '../sessionNotes';
import { sessionLibraryOn } from '../bytes/flag';
import '../together.css';
import { PowerRequests, PowersPanel, RemoteOpenButton } from './PowersPanel';
import { guestNotices, useRemote } from '../remote';
import { ByTag } from './GuestTag';
import { byParts, type ByPart } from '../library/sessionRows';
import { sessionLib, useSessionLib, useSessionLibOpen } from '../sessionLib';
import { POWER_INFO } from '../powers';

/**
 * M10 Listen together: the pieces every m10r1 look is built from (the session underneath is one engine, session.ts).
 * Colours follow the app's rules: ink on paper, paper / gold / lilac on ink or night, every text pair >= 7:1 (measured
 * by a contrast script), no green (a direct connection is a word and a solid line, never a colour), cyan only
 * for focus rings, red only as rules and the wax dot. Nothing here moves with the music.
 */

/** Mount once in any board: picks up an invite link's code and a session to resume after a reload. */
export function TogetherEngine() {
  useEffect(() => bootTogether(), []);
  return null;
}

/** A Together surface is open: fetch the library chunk (this site only) so the privacy line can name the relays. */
export function usePrepared(on = true): TogetherState {
  const s = useTogether();
  useEffect(() => {
    if (on) void prepareTogether();
  }, [on]);
  return s;
}

/** Re-render every `ms` while `on` (the progress line). */
export function useTick(on: boolean, ms = 250): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setN((x) => x + 1), ms);
    return () => clearInterval(t);
  }, [on, ms]);
  return n;
}

export const TogetherIcon = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round">
    <circle cx="9" cy="12" r="5.5" />
    <circle cx="15" cy="12" r="5.5" />
    <path d="M12 9.6v4.8" />
  </svg>
);

export function Avatar({ id, name, size = 32, empty = false, className = '' }: { id: string; name: string; size?: number; empty?: boolean; className?: string }) {
  if (empty) return <span className={`tg-av is-empty ${className}`} style={{ width: size, height: size }} aria-hidden />;
  const ink = avatarInk(id || name);
  return (
    <span className={`tg-av ${className}`} style={{ width: size, height: size, background: ink.bg, color: ink.fg, fontSize: size * 0.46 }} aria-hidden>
      {initialOf(name)}
    </span>
  );
}

/** What is used, built from the library's own relay list (shown in the i-tip before the first Start / Join). */
export function PrivacyText() {
  const s = usePrepared();
  const hosts = s.relays.length ? s.relays : null;
  return (
    <>
      <span className="tg-tip-p">
        <b>How it connects.</b> The two devices find each other through the public Nostr relays {hosts ? hosts.join(', ') : '(loading the list…)'}. Messages through them are end-to-end encrypted; the audio goes straight from device to device; the other device sees your IP address. Nothing connects until you press Start or Join.
      </span>
      <span className="tg-tip-p">
        <b>Codes.</b> A readable code is easier to share; a long code is more private on public relays.
      </span>
    </>
  );
}

/** The ⓘ (feedback on m10r1-c: "add the public network connection as a tooltip with an i"), on the app's hover popover. */
export function InfoTip({ label = 'How Listen together connects', children }: { label?: string; children: ReactNode }) {
  return (
    <span className="tg-info">
      <HoverTip
        label={label}
        align="end"
        className="tg-info-btn"
        trigger={
          <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden fill="none">
            <circle cx="10" cy="10" r="8.25" stroke="currentColor" strokeWidth="1.5" />
            <circle cx="10" cy="6.2" r="1.15" fill="currentColor" />
            <path d="M10 9v5.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        }
      >
        {children}
      </HoverTip>
    </span>
  );
}

/** The i-tip with what goes online (the old always-visible privacy line, moved in on a review note). */
export const PrivacyInfo = () => (
  <InfoTip>
    <PrivacyText />
  </InfoTip>
);

/** Kept for boards a and b: the same words as one visible line. */
export function PrivacyLine({ className = '' }: { className?: string }) {
  return (
    <p className={`tg-privacy ${className}`}>
      <PrivacyText />
    </p>
  );
}

export function NameField({ label = 'Your name' }: { label?: string }) {
  const s = useTogether();
  return (
    <label className="tg-field">
      <span>{label}</span>
      <input value={s.name} maxLength={40} onChange={(e) => setTogetherName(e.target.value)} placeholder="Shown to the other device" autoComplete="nickname" />
    </label>
  );
}

/** Start a session (host). A readable code by default (feedback on m10r1-c: "keep readable name rooms default"); a long
 *  random one is the opt-in. */
export function StartForm({ cta = 'Start a session' }: { cta?: string }) {
  const s = useTogether();
  const [long, setLong] = useState(false);
  return (
    <form
      className="tg-form"
      onSubmit={(e) => {
        e.preventDefault();
        void startSession({ long });
      }}
    >
      <NameField />
      <label className="tg-check">
        <input type="checkbox" checked={long} onChange={(e) => setLong(e.target.checked)} />
        <span>
          Use a long private code
          <small>{long ? 'A long random code in the link: more private on public relays, but not one to read out.' : 'Off: a readable code like amber-otter-4821, easy to read out or type.'}</small>
        </span>
      </label>
      <button type="submit" className="tg-btn is-main" disabled={s.busy}>
        {s.busy ? 'Starting…' : cta}
      </button>
    </form>
  );
}

/** Join from a link or a code (prefilled from an invite link). */
export function JoinForm({ cta = 'Join' }: { cta?: string }) {
  const s = useTogether();
  const [text, setText] = useState(s.pending ?? '');
  useEffect(() => {
    if (s.pending) setText(s.pending);
  }, [s.pending]);
  const parsed = s.ready ? parseInvite(text) : null;
  return (
    <form
      className="tg-form"
      onSubmit={(e) => {
        e.preventDefault();
        void joinSession(text);
      }}
    >
      <NameField />
      <label className="tg-field">
        <span>Link or code</span>
        <input value={text} onChange={(e) => (setText(e.target.value), s.error && clearError())} placeholder="Paste the link, or type the code" autoComplete="off" spellCheck={false} />
      </label>
      {s.error && <p className="tg-note is-err">{s.error}</p>}
      <button type="submit" className="tg-btn is-main" disabled={s.busy || !parsed}>
        {s.busy ? 'Joining…' : cta}
      </button>
    </form>
  );
}

/** A QR code for the link: uqr (MIT, no dependencies) loaded on demand, drawn in ink on paper. */
export function Qr({ text, size = 148 }: { text: string; size?: number }) {
  const [m, setM] = useState<boolean[][] | null>(null);
  useEffect(() => {
    let on = true;
    void import('uqr').then(({ encode }) => on && setM(encode(text, { ecc: 'M', border: 2 }).data));
    return () => void (on = false);
  }, [text]);
  const d = useMemo(() => (m ? m.flatMap((row, y) => row.map((b, x) => (b ? `M${x} ${y}h1v1h-1z` : ''))).join('') : ''), [m]);
  if (!m) return <span className="tg-qr is-wait" style={{ width: size, height: size }} aria-hidden />;
  return (
    <svg className="tg-qr" viewBox={`0 0 ${m.length} ${m.length}`} width={size} height={size} role="img" aria-label="QR code of the invite link" shapeRendering="crispEdges">
      <rect width={m.length} height={m.length} fill="#f4f1e8" />
      <path d={d} fill="#0b0a08" />
    </svg>
  );
}

const copy = async (text: string, what: string) => {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
  } catch {
    toast('Copy failed: select the text and copy it');
  }
};

/** The host's invite: link (copy, share), QR, and the short code when one is used. */
export function Invite({ qr = true, qrSize = 148, layout = 'row' }: { qr?: boolean; qrSize?: number; layout?: 'row' | 'stack' }) {
  const s = useTogether();
  const [showQr, setShowQr] = useState(qr);
  if (!s.link || !s.code) return <p className="tg-note">Making the link…</p>;
  const share = typeof navigator !== 'undefined' && 'share' in navigator;
  return (
    <div className={`tg-invite is-${layout}`}>
      <div className="tg-invite-text">
        <p className="tg-label">Invite link</p>
        <p className="tg-link" title={s.link}>
          {s.link}
        </p>
        <div className="tg-row">
          <button type="button" className="tg-btn is-main" onClick={() => void copy(s.link!, 'Link')}>
            Copy link
          </button>
          {share && (
            <button type="button" className="tg-btn" onClick={() => void navigator.share({ title: 'Listen together', url: s.link! }).catch(() => {})}>
              Share
            </button>
          )}
          {!qr && (
            <button type="button" className="tg-btn" aria-expanded={showQr} onClick={() => setShowQr((v) => !v)}>
              {showQr ? 'Hide QR' : 'QR code'}
            </button>
          )}
        </div>
        {s.short && (
          <p className="tg-code">
            Code <b>{s.code}</b>
          </p>
        )}
      </div>
      {showQr && <Qr text={s.link} size={qrSize} />}
    </div>
  );
}

/** People knocking (host): Let in / Not now. */
export function Knocks({ view }: { view: TogetherView }) {
  if (!view.requests.length) return null;
  return (
    <ul className="tg-knocks" aria-label="Waiting to join">
      {view.requests.map((r) => (
        <li key={r.id} className="tg-knock">
          <Avatar id={r.id} name={r.name} size={34} />
          <span className="tg-knock-t">
            <b>{r.name}</b> wants to listen
          </span>
          <button type="button" className="tg-btn is-main" onClick={() => approveGuest(r.id)}>
            Let in
          </button>
          <button type="button" className="tg-btn" onClick={() => rejectGuest(r.id)}>
            Not now
          </button>
        </li>
      ))}
    </ul>
  );
}

export type StateCopy = { glyph: 'wait' | 'live' | 'half' | 'drop' | 'end'; title: string; line: string };
/** The host's line with two or more guests; null with one or none. */
export const manyGuests = (s: TogetherState): GuestsSummary | null => (s.role === 'host' && (s.view.kind === 'live' || s.view.kind === 'reconnecting') ? guestsSummary(s.guests) : null);
/** Every device plays the remote mix itself (the session library): nothing is sent as a stream. */
export const mixMode = () => {
  const lib = sessionLib.get();
  return lib && (lib.isHost || lib.head()) ? lib.mode() : null;
};
function manyCopy(s: TogetherState, m: GuestsSummary): StateCopy {
  const n = m.guests.length;
  if (m.trouble) return { glyph: m.glyph, title: m.direct ? `${m.direct} of ${n} guests connected` : `${n} guests, none connected`, line: `${cap(m.trouble)}. It keeps trying by itself.` };
  if (mixMode()) return { glyph: 'live', title: `${n} guests are listening`, line: 'All connected directly. Every device plays the remote mix, in step.' };
  if (s.sending) return { glyph: 'live', title: `${n} guests are listening`, line: 'All connected directly. They hear your music with your sound settings.' };
  return s.resumed
    ? { glyph: 'wait', title: `${n} guests are waiting for your music`, line: 'The page reloaded, and the browser needs one tap before it can send sound again.' }
    : { glyph: 'live', title: `${n} guests are listening`, line: 'All connected directly. Press Play to send your music.' };
}
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const LINK_COPY: Record<GuestLink, { glyph: StateCopy['glyph']; text: string }> = {
  direct: { glyph: 'live', text: 'Connected directly' },
  trying: { glyph: 'half', text: 'Looking for a path for the audio' },
  none: { glyph: 'half', text: 'Audio can’t reach them. Controls still work' },
  away: { glyph: 'drop', text: 'Offline. Comes back by itself' },
  off: { glyph: 'drop', text: 'Not here' },
};
/** One row per guest: the hover popover of the host's status (2026-12-20). */
export function GuestRows({ m }: { m: GuestsSummary }) {
  return (
    <span className="tg-guests" role="list">
      {m.guests.map((g) => (
        <span key={g.id} className="tg-guest" role="listitem">
          <Avatar id={g.id} name={g.name} size={28} className={g.link === 'away' ? 'is-away' : ''} />
          <span className="tg-guest-t">
            <b>{g.name}</b>
            <small>{LINK_COPY[g.link].text}</small>
          </span>
          <StateGlyph glyph={LINK_COPY[g.link].glyph} />
        </span>
      ))}
    </span>
  );
}

/** What each state says, in words (never a colour alone). */
export function stateCopy(s: TogetherState): StateCopy {
  const v = s.view;
  const many = manyGuests(s);
  if (many) return manyCopy(s, many);
  const name = v.peer?.name ?? '';
  const host = s.role === 'host';
  switch (v.kind) {
    case 'starting':
      return { glyph: 'wait', title: 'Opening the session…', line: 'Connecting to the relays.' };
    case 'waiting':
      return { glyph: 'wait', title: 'Waiting for your guest', line: s.sending ? 'Send them the link. They knock, you let them in.' : s.resumed ? 'The page reloaded. Send them the link, and tap Play below so your music can be sent again.' : 'Send them the link. Press Play once so your music can be sent.' };
    case 'joining':
      return { glyph: 'wait', title: 'Looking for the session…', line: v.unreachable ? 'Found the host’s device, but no direct path yet. Still trying.' : 'Finding the host through the relays.' };
    case 'asking':
      return { glyph: 'wait', title: 'Waiting to be let in', line: 'The host sees your name and decides.' };
    case 'live':
      if (v.direct) {
        const mix = mixMode();
        if (mix && !s.stream.blocked)
          return {
            glyph: 'live',
            title: host ? `${name} is listening` : `Listening with ${name}`,
            line: mix === 'local' ? 'Direct connection. You are on Local; the remote mix goes on without you.' : 'Direct connection. Each device plays the remote mix, in step.',
          };
        if (host)
          return s.sending
            ? { glyph: 'live', title: `${name} is listening`, line: 'Direct connection. They hear your music with your sound settings.' }
            : s.resumed
              ? { glyph: 'wait', title: `${name} is waiting for your music`, line: 'The page reloaded, and the browser needs one tap before it can send sound again.' }
              : { glyph: 'live', title: `${name} is listening`, line: 'Direct connection. Press Play to send your music.' };
        // The host's music is not being sent yet: after its reload (it has to tap once), or before its first Play.
        if (s.now?.sending === false)
          return s.now.reloaded
            ? { glyph: 'wait', title: `Waiting for ${name}`, line: `${name}’s page reloaded. The music comes back as soon as they tap Play.` }
            : { glyph: 'wait', title: `Waiting for ${name}`, line: `${name}’s music starts when they press Play.` };
        if (s.stream.blocked) return { glyph: 'wait', title: `Listening with ${name}`, line: 'Their music is here. The browser waits for one tap before it plays sound.' };
        return { glyph: 'live', title: `Listening with ${name}`, line: s.stream.live ? 'Direct connection. You hear their music with their sound settings.' : 'Direct connection. Waiting for their music to arrive…' };
      }
      // M12: the library may be trying a direct path right now (its rescue): say so; "Reconnect now" sits below.
      if (s.linkStatus?.state === 'trying')
        return { glyph: 'half', title: host ? `${name} is connected` : `Connected to ${name}`, line: 'Trying to find a path for the audio. Controls still work.' };
      return host
        ? { glyph: 'half', title: `${name} is connected`, line: `Audio can’t reach ${name}’s device right now. Controls still work.` }
        : { glyph: 'half', title: `Connected to ${name}`, line: 'Audio can’t reach this device right now. Controls still work.' };
    case 'reconnecting':
      return host
        ? { glyph: 'drop', title: `Reconnecting to ${name || 'your guest'}…`, line: 'Their connection dropped. It comes back by itself when they are online.' }
        : { glyph: 'drop', title: `Reconnecting to ${name || 'the host'}…`, line: 'The connection dropped. It comes back by itself; your own music is untouched.' };
    case 'host-left':
      return { glyph: 'end', title: `${name || 'The host'} ended the session`, line: 'Your own library and queue are just as you left them.' };
    case 'ended':
      return {
        glyph: 'end',
        title: v.reason === 'rejected' ? 'The host didn’t let you in' : v.reason === 'timeout' ? 'No one answered on this code' : v.reason === 'error' ? 'Something went wrong' : 'You were removed from this session',
        line: v.reason === 'timeout' ? 'Check the link, or ask the host to start again.' : v.reason === 'error' ? (v.message ?? 'Try again.') : 'Your own music is untouched.',
      };
    default:
      return { glyph: 'wait', title: 'Listen together', line: '' };
  }
}

export function StateGlyph({ glyph }: { glyph: StateCopy['glyph'] }) {
  // Shapes, not colours: a filled seal (live), a half seal (no audio path), a dashed ring (waiting / dropped), a cross.
  return (
    <svg className={`tg-glyph is-${glyph}`} width="18" height="18" viewBox="0 0 18 18" aria-hidden>
      {glyph === 'live' && <circle cx="9" cy="9" r="6" fill="currentColor" />}
      {glyph === 'half' && (
        <>
          <circle cx="9" cy="9" r="6" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M9 3a6 6 0 0 0 0 12z" fill="currentColor" />
        </>
      )}
      {(glyph === 'wait' || glyph === 'drop') && <circle cx="9" cy="9" r="6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray={glyph === 'wait' ? '3 2.4' : '1.4 3'} />}
      {glyph === 'end' && <path d="M4.5 4.5l9 9M13.5 4.5l-9 9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />}
    </svg>
  );
}

export function StateLine({ s, className = '' }: { s: TogetherState; className?: string }) {
  const c = stateCopy(s);
  const many = manyGuests(s);
  return (
    <div className={`tg-state is-${c.glyph} ${className}`}>
      <StateGlyph glyph={c.glyph} />
      <div className="tg-state-main">
        <div role="status" aria-live="polite">
          {many ? (
            <HoverTip className="tg-state-more" label={`${c.title}. See each guest`} trigger={<span className="tg-state-t">{c.title}</span>}>
              <GuestRows m={many} />
            </HoverTip>
          ) : (
            <p className="tg-state-t">{c.title}</p>
          )}
          {c.line && <p className="tg-state-l">{c.line}</p>}
        </div>
        <ConnectionActions s={s} />
      </div>
    </div>
  );
}

/** M12: no direct path (live without one, or the connection dropped): "Reconnect now" can help. */
export const canReconnect = (s: TogetherState) => s.role !== 'none' && ((s.view.kind === 'live' && !s.view.direct) || s.view.kind === 'reconnecting');
/** M12: states where something went wrong: the debug log gets a full button there. */
const isTrouble = (s: TogetherState) => canReconnect(s) || (s.view.kind === 'ended' && (s.view.reason === 'error' || s.view.reason === 'timeout')) || (s.view.kind === 'joining' && s.view.unreachable > 0);

/**
 * M12 WP1 + WP2, under the state line in every look: "Reconnect now" (fresh connections, no leaving) when there is no
 * direct path, a plain line when it did not work, and "Copy debug log": a button when something went wrong, a small
 * text button otherwise (always there while a session exists).
 */
export function ConnectionActions({ s }: { s: TogetherState }) {
  // easy-peer-room 0.0.3 (ask #12): when the library's own direct-link try failed, it says when the next one is due.
  const next = canReconnect(s) && !s.reconnect.busy && s.linkStatus?.state === 'failed' ? s.linkStatus.nextTryAt : null;
  useTick(next !== null, 1000);
  if (s.role === 'none') return null;
  const trouble = isTrouble(s);
  const busy = s.reconnect.busy;
  const inS = next !== null ? Math.round((next - Date.now()) / 1000) : null;
  return (
    <div className={`tg-conn${trouble ? ' is-trouble' : ''}`}>
      {canReconnect(s) || busy ? (
        <div className="tg-row">
          <button type="button" className="tg-btn is-main" disabled={busy} onClick={() => void reconnectNow()}>
            {busy ? 'Reconnecting…' : 'Reconnect now'}
          </button>
          <CopyLogButton />
        </div>
      ) : trouble ? (
        <div className="tg-row">
          <CopyLogButton />
        </div>
      ) : null /* (all well: the log sits under Session settings) */}
      {inS !== null && !s.reconnect.result && (
        <p className="tg-note">{inS <= 0 ? 'It is trying again now…' : inS < 90 ? `It tries again by itself in ${inS} s.` : `It tries again by itself in about ${Math.round(inS / 60)} min.`}</p>
      )}
      {!busy && s.reconnect.result && (
        <p className="tg-note" role="status">
          {s.reconnect.result === 'nothing' ? 'Nothing to reconnect right now. It keeps trying by itself.' : s.reconnect.result === 'slow' ? 'No path for the audio yet. It keeps trying; you can press again.' : 'That did not work. Try again, or copy the debug log.'}
        </p>
      )}
    </div>
  );
}

/**
 * M12 WP2: copy the debug log (no song names, no full IP addresses). When the clipboard is not allowed, the text is
 * shown in a box, already selected, to copy by hand.
 */
export function CopyLogButton({ small = false }: { small?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (text !== null) box.current?.select();
  }, [text]);
  const go = async () => {
    const t = debugLogText();
    try {
      await navigator.clipboard.writeText(t);
      setText(null);
      toast('Debug log copied');
    } catch {
      setText(t);
      toast('Copy is blocked here: the log is selected below, copy it by hand');
    }
  };
  return (
    <>
      <button type="button" className={small ? 'tg-link-btn tg-log-link' : 'tg-btn'} onClick={() => void go()}>
        Copy debug log
      </button>
      {text !== null && (
        <span className="tg-log-box">
          <textarea ref={box} readOnly value={text} aria-label="Debug log" rows={6} spellCheck={false} onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className="tg-link-btn" onClick={() => setText(null)}>
            Hide the log
          </button>
        </span>
      )}
    </>
  );
}

/** Host switch: "Let guests control". */
export function GuestControlSwitch() {
  const p = usePrefs();
  return (
    <label className="tg-switch">
      <input type="checkbox" role="switch" checked={p.togetherGuestControl} onChange={(e) => setGuestControl(e.target.checked)} />
      <span className="tg-switch-ui" aria-hidden />
      <span>
        Let guests control
        <small>{p.togetherGuestControl ? 'They can play, pause, skip and seek your music.' : 'Only you control the music.'}</small>
      </span>
    </label>
  );
}

export function EndButton({ s, className = '' }: { s: TogetherState; className?: string }) {
  const label = s.view.kind === 'host-left' || s.view.kind === 'ended' ? 'Back to your music' : s.role === 'host' ? 'Stop the session' : 'Leave';
  return (
    <button type="button" className={`tg-btn ${s.view.kind === 'host-left' || s.view.kind === 'ended' ? 'is-main' : ''} ${className}`} onClick={() => void endSession()}>
      {label}
    </button>
  );
}

/** The measured delay, said plainly (guest). */
export function DelayNote({ s }: { s: TogetherState }) {
  if (s.role !== 'guest' || s.view.kind !== 'live' || !s.view.direct) return null;
  const d = s.delay.ms;
  return (
    <p className="tg-note">
      {d !== null ? `You hear it about ${Math.round(d)} ms after the host (measured)` : 'Measuring the delay…'}
      {s.delay.rttMs !== null ? ` · round trip ${Math.round(s.delay.rttMs)} ms` : ''}
    </p>
  );
}

/** Where the song everyone hears comes from: the remote mix (and by whom), or the host's own playlist. */
function whose(n: NonNullable<TogetherState['now']>, guest: boolean): { words: string; parts?: ByPart[] } {
  const lib = sessionLib.get();
  const song = playerStore.get().session;
  const inMix = !!lib && !!song;
  // (a host whose page waits for a tap says "not playing"; a song of the mix plays here all the same)
  const paused = n.playing || (inMix && playerStore.get().playing) ? '' : 'Paused · ';
  if (lib && song && song.trackKey.slice(0, 200) === n.track?.id) return { words: `${paused}Remote mix`, parts: byParts(song.owner, song.by ?? song.owner, { me: lib.me(), nameOf: lib.nameOf, host: lib.people().find((p) => p.host)?.id }) };
  return { words: guest ? `${paused}${n.playing ? `${n.host} is playing` : `${n.host}’s playlist`}` : `${paused}${n.playing ? 'You are playing' : 'Your playlist'}` };
}

/**
 * The shared song (guest; the host sees the same card for what it sends): cover, title, artist, progress with the
 * sections, controls that ask the host, up next. `size`: 'card' (popover / sheet) or 'stage' (the Together page).
 */
export function SharedSong({ s, size = 'card', upNext = 3, keys = true }: { /** false: cover, words and progress only (the player bar has the controls). */ keys?: boolean; s: TogetherState; size?: 'card' | 'stage' | 'line'; upNext?: number }) {
  const n = s.now;
  useTick(!!n?.playing);
  useRemote(); // M12: the guest's powers (guestMay) live in the remote store
  if (!n || !n.track || n.quiet) return <p className="tg-note tg-song-none">{s.role === 'host' ? 'Nothing is playing for everyone yet. Play a song, or pick one from the remote mix.' : `${n?.host ?? 'The host'} has nothing playing right now.`}</p>;
  const t = n.track;
  const pos = sharedPosition();
  const dur = t.durationSec;
  // M12 WP5 (D3): a power the guest lacks is DIMMED, not disabled: a tap offers to ask the host for it.
  const live = s.role !== 'guest' || s.view.kind === 'live';
  const canAsk = s.role === 'guest' ? guestMay('play') && live : true;
  const canSkip = s.role === 'guest' ? guestMay('next') && live : true;
  const offer = (a: Parameters<typeof sendControl>[0]) => {
    const p = a === 'next' || a === 'prev' ? 'P2' : 'P1';
    guestNotices.push(`${n.host} hasn’t allowed ${POWER_INFO[p].name.toLowerCase()}`, { power: p, what: POWER_INFO[p].name.toLowerCase() });
  };
  const ask = (a: Parameters<typeof sendControl>[0], sec?: number) => (s.role !== 'guest' || !live ? false : guestMay(a) ? sendControl(a, sec) : (offer(a), false));
  const section = n.sections.find((x) => pos >= x.start && pos < x.end) ?? null;
  const guest = s.role === 'guest';
  const from = whose(n, guest);
  return (
    <div className={`tg-song is-${size}`} style={{ ['--tg-tint' as string]: t.tint?.deep ?? '#1a1450' }}>
      <div className="tg-cover">
        {s.cover ? <img src={s.cover} alt="" width={112} height={112} /> : <span className="tg-cover-blank" aria-hidden><I.songs size={size === 'stage' ? 44 : 26} /></span>}
      </div>
      <div className="tg-song-main">
        <p className="tg-kicker">{from.words}{from.parts && <> <ByTag parts={from.parts} /></>}{section ? ` · ${section.name}` : ''}</p>
        <p className="tg-title" title={t.title}>
          {t.title}
        </p>
        <p className="tg-artist">{t.artist}</p>
        <div className="tg-progress">
          <span className="tg-time">{clockText(pos)}</span>
          <span className="tg-bar">
            {n.sections.map((x) => (
              <i key={`${x.start}`} className="tg-tick" style={{ left: `${(100 * x.start) / Math.max(1, dur)}%` }} aria-hidden />
            ))}
            <SharedSeek pos={pos} dur={dur} enabled={guest && canAsk} label={guest ? `Seek (asks ${n.host})` : 'Progress'} onSeek={(sec) => ask('seek', sec)} />
          </span>
          <span className="tg-time">{clockText(dur)}</span>
        </div>
        {guest && keys && (
          <div className="tg-controls">
            <button type="button" className={`tg-cbtn${canSkip ? '' : ' is-dim'}`} aria-label={canSkip ? `Previous (asks ${n.host})` : `Previous: ${n.host} hasn’t allowed it. Ask for it`} disabled={!live} onClick={() => ask('prev')}>
              <I.prev size={18} />
            </button>
            <button type="button" className={`tg-cbtn is-play${canAsk ? '' : ' is-dim'}`} aria-label={canAsk ? (n.playing ? `Pause (asks ${n.host})` : `Play (asks ${n.host})`) : `${n.playing ? 'Pause' : 'Play'}: ${n.host} hasn’t allowed it. Ask for it`} disabled={!live} onClick={() => ask(n.playing ? 'pause' : 'play')}>
              {n.playing ? <I.pause size={18} /> : <I.play size={18} />}
            </button>
            <button type="button" className={`tg-cbtn${canSkip ? '' : ' is-dim'}`} aria-label={canSkip ? `Next (asks ${n.host})` : `Next: ${n.host} hasn’t allowed it. Ask for it`} disabled={!live} onClick={() => ask('next')}>
              <I.next size={18} />
            </button>
            <label className="tg-vol">
              <span className="sr-only">Session volume (this device)</span>
              <input type="range" min={0} max={1} step={0.01} value={s.volume} onChange={(e) => setSessionVolume(Number(e.target.value))} aria-label="Session volume (this device)" style={{ ['--pct' as string]: `${s.volume * 100}%` }} className="tg-seek" />
            </label>
          </div>
        )}
        {guest && keys && !canAsk && !canSkip && <p className="tg-note">{n.host} keeps play and skip to themselves. The dimmed keys ask for them.</p>}
      </div>
      {upNext > 0 && n.upNext.length > 0 && (
        <div className="tg-next">
          <p className="tg-label">Up next</p>
          <ol>
            {n.upNext.slice(0, upNext).map((x, i) => (
              <li key={i}>
                <b>{x.title}</b> <span>{x.artist}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

/** The progress line. A guest's drag is sent once, on release (or after a key), not on every pixel. */
function SharedSeek({ pos, dur, enabled, label, onSeek }: { pos: number; dur: number; enabled: boolean; label: string; onSeek: (sec: number) => void }) {
  const [drag, setDrag] = useState<number | null>(null);
  const v = drag ?? Math.min(pos, dur);
  const commit = () => {
    if (drag === null) return;
    onSeek(drag);
    setDrag(null);
  };
  return (
    <input
      type="range"
      aria-label={label}
      min={0}
      max={Math.max(1, dur)}
      step={1}
      value={v}
      disabled={!enabled}
      onChange={(e) => setDrag(Number(e.target.value))}
      onPointerUp={commit}
      onKeyUp={commit}
      onBlur={commit}
      className="tg-seek"
      style={{ ['--pct' as string]: `${(100 * v) / Math.max(1, dur)}%` }}
    />
  );
}

/** Guest-only notes that need an action: sound blocked by the browser, own music playing over the session. */
export function GuestNotes({ s }: { s: TogetherState }) {
  const lib = useSessionLib();
  const own = useSessionNotes().sound; // M13 WP-G: the session library's own "Tap to listen" does both
  if (s.role !== 'guest') return null;
  const out: ReactNode[] = [];
  if (s.stream.blocked && !own)
    out.push(
      <button key="b" type="button" className="tg-btn is-main tg-wide" onClick={unblockAudio}>
        Tap to listen (the browser waits for a tap)
      </button>,
    );
  // (M13: a session song plays on this device's own player: that is the session, not "your own music".)
  if (lib ? lib.mode() === 'local' : s.ownMusic && !playerStore.get().sessionMode)
    out.push(
      <p key="o" className="tg-note">
        {lib ? 'You are on Local: the remote mix goes on without you.' : 'Your own music is playing, so the session is muted.'}{' '}
        <button type="button" className="tg-link-btn" onClick={backToSession}>
          {lib ? 'Back to Remote' : 'Pause yours and listen together'}
        </button>
      </p>,
    );
  return out.length ? <div className="tg-notes">{out}</div> : null;
}

/* ---------------- M13 WP-G: the session library's own notes (nothing with the flag off: the store stays empty) ---------------- */

/** What waits for one tap on this device: its sound after a reload, then the folder permission its shared songs need. */
export function LibraryNotes() {
  const n = useSessionNotes();
  if (!n.sound && !n.keep) return null;
  return (
    <div className="tg-notes">
      {n.sound && (
        <button type="button" className="tg-btn is-main tg-wide" onClick={wakeSessionSound}>
          Tap to listen (the browser waits for a tap)
        </button>
      )}
      {n.keep && (
        <>
          <button type="button" className={`tg-btn tg-wide ${n.sound ? '' : 'is-main'}`} disabled={n.keep.busy} onClick={keepSharing}>
            {n.keep.busy ? 'Waiting for the browser…' : 'Tap to keep sharing'}
          </button>
          <p className="tg-note">
            {n.keep.songs === 1 ? 'One song you shared waits' : `${n.keep.songs} songs you shared wait`}: after a reload the browser asks again before this page may read your folder.
          </p>
        </>
      )}
    </div>
  );
}

/** The same in one line: the strip under the search, and the remote playlist's card (which covers that strip). */
export function LibraryStrip() {
  const { sound, keep } = useSessionNotes();
  if (!sound && !keep) return null;
  return (
    <div className="tg-strip-ink is-tap" role="status">
      <span className="tg-strip-k">{sound ? 'Page reloaded · the session plays on' : `Page reloaded · ${keep!.songs === 1 ? 'a song' : `${keep!.songs} songs`} you shared can’t be read yet`}</span>
      <button type="button" className="tg-strip-btn is-main" disabled={!sound && keep!.busy} onClick={sound ? wakeSessionSound : keepSharing}>
        {sound ? 'Tap to listen' : keep!.busy ? 'Waiting…' : 'Tap to keep sharing'}
      </button>
    </div>
  );
}

/** M12: the session runs in another tab of this browser. */
export function OtherTabNote() {
  const o = useSessionNotes().otherTab;
  if (!o) return null;
  return (
    <div className="tg-notes" role="status">
      <p className="tg-note">This session is open in another tab, and it plays there. Only one tab at a time takes part.</p>
      <button type="button" className="tg-btn is-main tg-wide" disabled={o.busy} onClick={() => void useThisTab()}>
        {o.busy ? 'Moving it here…' : 'Use this tab'}
      </button>
      {o.failed && <p className="tg-note is-err">That did not work. Close the other tab and try again.</p>}
    </div>
  );
}

/** Host: remove a guest (asked twice: the second tap does it). Only with the session library. */
export function RemoveGuest({ id, name }: { id: string; name: string }) {
  const [sure, setSure] = useState(false);
  if (!sessionLibraryOn()) return null;
  if (!sure)
    return (
      <button type="button" className="tg-link-btn" onClick={() => setSure(true)}>
        Remove {name} from the session…
      </button>
    );
  return (
    <div className="tg-notes" role="group" aria-label={`Remove ${name}?`}>
      <p className="tg-note">
        {name} is out at once and can’t come back into this session. The songs {name} shared leave the list, and {name}’s device deletes what it received.
      </p>
      <div className="tg-row">
        <button type="button" className="tg-btn is-main" onClick={() => void removeGuest(id)}>
          Remove {name}
        </button>
        <button type="button" className="tg-btn" onClick={() => setSure(false)}>
          Keep
        </button>
      </div>
    </div>
  );
}

/** A refused request shows once as a toast. */
export function RefusedToast() {
  const s = useTogether();
  const n = s.refused?.n ?? 0;
  useEffect(() => {
    if (!n || !s.refused) return;
    toast(s.refused.reason === 'nothing-loaded' ? 'Nothing is loaded on the host yet' : `${s.now?.host ?? 'The host'} turned off guest controls`);
  }, [n]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/**
 * Host: the one tap that (re)starts sending. After a reload the session is back but browsers make no sound without a
 * tap, so this is the big button until the music flows; before a first Play it is the same Play.
 */
export function HostResume({ s, className = '' }: { s: TogetherState; className?: string }) {
  if (s.role !== 'host' || s.sending || !s.now?.track || s.view.kind === 'starting' || s.view.kind === 'ended') return null;
  const who = manyGuests(s) ? 'everyone' : s.view.kind === 'live' || s.view.kind === 'reconnecting' ? (s.view.peer?.name ?? 'everyone') : 'everyone';
  return (
    <button type="button" className={`tg-btn is-main tg-wide tg-resume ${className}`} onClick={hostResumeAudio}>
      <I.play size={16} />
      {s.resumed ? `Tap to keep ${who} listening` : 'Play and start sending'}
    </button>
  );
}

/** M13 WP-H: the session library's part of the popover, loaded only while one is open. */
const SessionSection = lazy(() => import('./session/SessionSection'));
const SessionFoot = lazy(() => import('./session/SessionSection').then((m) => ({ default: m.SessionFoot })));
function SessionPart({ foot = false }: { foot?: boolean }) {
  return useSessionLibOpen() ? (
    <Suspense fallback={null}>
      {foot ? <SessionFoot /> : <SessionSection />}
    </Suspense>
  ) : null;
}

/** The whole live session body for the host (popover / sheet): state, knocks, invite while waiting, the switch. */
export function HostBody({ s, qrSize = 132 }: { s: TogetherState; qrSize?: number }) {
  const waiting = s.view.kind === 'waiting' || s.view.kind === 'starting';
  return (
    <>
      <StateLine s={s} />
      <HostResume s={s} />
      <LibraryNotes />
      <Knocks view={s.view} />
      <PowerRequests />
      {!waiting && s.view.kind !== 'ended' && <SharedSong s={s} upNext={0} keys={false} />}
      {s.view.kind !== 'ended' && <SessionPart />}
      {waiting && <Invite qrSize={qrSize} />}
      {/* 2026-12-20: "There shouldnt be a lot of controls etc complex things in session modal": the rest is one fold. */}
      <details className="tg-more tg-all">
        <summary>Session settings</summary>
        <PowersPanel s={s} />
        {!waiting && (
          <details className="tg-more">
            <summary>Invite link</summary>
            <Invite qr={false} qrSize={qrSize} />
          </details>
        )}
        {s.view.kind !== 'ended' && <SessionPart foot />}
        <CopyLogButton small />
      </details>
    </>
  );
}

/** The host's sung line (guest), from the lyrics sent once per song, picked at the position the guest HEARS. */
export function useSharedLyric(s: TogetherState): { cur: string | null; next: string | null; waiting: boolean } | null {
  const ly = s.lyrics;
  const synced = !!ly && ly.kind === 'synced' && ly.lines.length > 0 && ly.id === s.now?.track?.id;
  useTick(synced && !!s.now?.playing, 200);
  if (!synced) return null;
  const { i, next } = lyricAt(ly.lines, sharedPosition() + 0.05); // a hair early reads as on time (the lyrics views do the same)
  return { cur: i >= 0 ? ly.lines[i].text || null : null, next: next >= 0 ? ly.lines[next].text : null, waiting: i < 0 };
}

/**
 * The host's lyrics on the guest (M10 open item 3): the sung line and the next one for timed lyrics, the words in a
 * fold for untimed ones, a quiet note for an instrumental. Nothing when the host has none. Static text: lines change
 * in place, nothing moves with the music.
 */
export function SharedLyrics({ s }: { s: TogetherState }) {
  const line = useSharedLyric(s);
  const ly = s.lyrics;
  if (s.role !== 'guest' || !ly || ly.id !== s.now?.track?.id || ly.kind === 'none') return null;
  if (ly.kind === 'instrumental') return <p className="tg-note tg-ly-note">Instrumental: no words in this one.</p>;
  if (ly.kind === 'plain')
    return (
      <details className="tg-more tg-ly-plain">
        <summary>Lyrics · not timed</summary>
        <p>{ly.plain}</p>
      </details>
    );
  if (!line) return null;
  return (
    <section className="tg-ly" aria-label="Lyrics">
      <p className="tg-label">{ly.auto ? 'Lyrics · auto-transcribed, may be wrong' : 'Lyrics'}</p>
      <p className="tg-ly-now" aria-live="off">
        {line.cur ?? '♪'}
      </p>
      {line.next && <p className="tg-ly-next">{line.next}</p>}
    </section>
  );
}

export function GuestBody({ s, upNext = 0 }: { s: TogetherState; upNext?: number }) {
  const over = s.view.kind === 'host-left' || s.view.kind === 'ended';
  const lib = useSessionLibOpen();
  return (
    <>
      <StateLine s={s} />
      <GuestNotes s={s} />
      {!over && <LibraryNotes />}
      {!over && (s.view.kind === 'live' || s.now) && <SharedSong s={s} upNext={upNext} keys={false} />}
      {!over && <SessionPart />}
      {!over && !lib && <RemoteOpenButton className="tg-btn tg-wide" />}
      <details className="tg-more tg-all">
        <summary>Session settings</summary>
        {!over && s.view.kind === 'live' && <SharedLyrics s={s} />}
        {!over && <SessionPart foot />}
        <DelayNote s={s} />
        <CopyLogButton small />
      </details>
    </>
  );
}
