import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useBack } from '@/lib/back';
import { askSpeaker, canAskSpeaker, canSink, canSinkMusic, devices, isHeadset, isPhone, onDevices, type Dev } from '@/mic/devices';
import { I } from '@/proto/kit';
import { Fold, useLeaving } from '@/ui/Fold';
import { fold } from '@/ui/motion';
import { hostRules } from '../hostRules';
import { mayPeople, remoteApi, useRemote } from '../remote';
import { Avatar } from '../ui/parts';
import { voicePrefs } from './prefs';
import { MOST, type Person, type Voice, type VoiceState } from './voice';

/** Voice on the screen: the paper card where the chat opens, and the keys in the strip (M16, decision 13). */
type Props = { v: Voice; s: VoiceState };

const Svg = ({ size = 18, children }: { size?: number; children: ReactNode }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
);
const MIC = <path d="M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0zM5.500 11a6.500 6.500 0 0 0 13 0M12 17.500V21" />;
const MicIcon = ({ off = false, size }: { off?: boolean; size?: number }) => <Svg size={size}>{MIC}{off && <path d="M4 3.500l16 17" />}</Svg>;
const EarIcon = ({ size }: { size?: number }) => <Svg size={size}><path d="M4 14v-2a8 8 0 0 1 16 0v2M4 14h3.500v6H5.500A1.500 1.500 0 0 1 4 18.500zM20 14h-3.500v6h2a1.500 1.500 0 0 0 1.500-1.500z" /></Svg>;

/** Press and hold: by finger, mouse, Space or Enter. Whatever ends the press ends the talking, also when the key itself is no
 *  longer there to hear of it (`gone`: its card closes; or it is another key now). So the end is listened for on the window. */
function useHold(v: Voice, gone = false) {
  // (only the key that is held may end it: a press on the one in the strip takes the focus from the one in the card)
  const end = useRef<(() => void) | null>(null);
  const begin = (type: 'pointer' | 'key', is: (e: Event) => boolean) => {
    if (end.current || gone) return;
    const up = (e: Event) => is(e) && end.current?.(), now = () => end.current?.(), hidden = () => document.hidden && now();
    const on = type === 'pointer' ? ['pointerup', 'pointercancel'] : ['keyup'];
    for (const n of on) window.addEventListener(n, up, true);
    window.addEventListener('blur', now);
    document.addEventListener('visibilitychange', hidden);
    end.current = () => {
      end.current = null;
      for (const n of on) window.removeEventListener(n, up, true);
      window.removeEventListener('blur', now);
      document.removeEventListener('visibilitychange', hidden);
      v.hold(false);
    };
    v.hold(true);
  };
  useEffect(() => () => end.current?.(), []);
  useEffect(() => {
    if (gone) end.current?.();
  }, [gone]);
  const key = (e: KeyboardEvent) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault(); // (Space is not play or pause here)
    const { code } = e.nativeEvent;
    if (!e.repeat) begin('key', (x) => (x as globalThis.KeyboardEvent).code === code);
  };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button) return;
      const { pointerId } = e;
      e.currentTarget.setPointerCapture(pointerId);
      begin('pointer', (x) => (x as PointerEvent).pointerId === pointerId);
    },
    onLostPointerCapture: () => end.current?.(), onBlur: () => end.current?.(),
    onKeyDown: key, onKeyUp: (e: KeyboardEvent) => void ((e.key === ' ' || e.key === 'Enter') && e.preventDefault()), onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  };
}
/** What my key says and does now. */
function useMain({ v, s }: Props, gone?: boolean) {
  const { ptt } = voicePrefs.use(), hold = useHold(v, gone);
  if (s.on === 'listen') return { icon: <EarIcon />, word: 'Listening', say: 'You are listening. Open voice', hold: null, press: null };
  if (s.lost) return { icon: <MicIcon off />, word: s.lost === 'lent' ? 'Waits' : 'No mic', say: s.lost === 'lent' ? 'Your microphone is used for singing now' : 'Your microphone is off. Open voice', hold: null, press: null };
  if (ptt) return { icon: <MicIcon off={!s.held} />, word: s.held ? 'Talking' : 'Hold', say: 'Hold to talk', hold, press: null };
  return { icon: <MicIcon off={s.muted} />, word: s.muted ? 'Muted' : 'Mute', say: s.muted ? 'You are muted. Talk again' : 'Mute', hold: null, press: () => v.mute() };
}

/** In the strip while in voice: mute (or hold to talk), and the way to the card. */
export function VoiceKeys({ v, s, open, onOpen }: Props & { open: boolean; onOpen: () => void }) {
  const m = useMain({ v, s });
  return (
    <span className={`vx-keys${s.talking ? ' is-talking' : ''}`}>
      <button type="button" className={`tk-key vx-strip${(s.on === 'talk' && !s.muted && !s.lost) || s.held ? ' is-open' : ''}`} aria-label={m.say} {...(m.hold ? { 'aria-pressed': s.held, ...m.hold } : { onClick: m.press ?? onOpen })}>
        {m.icon}
        <span>{m.word}</span>
      </button>
      <button type="button" className="tk-key vx-more" aria-label="Voice: people and settings" aria-expanded={open} onClick={onOpen}>
        <Svg size={14}><path d="M5 9l7 7 7-7" /></Svg>
      </button>
    </span>
  );
}

const IS: Record<Person['is'], string> = {
  talking: 'talking',
  open: 'in voice',
  muted: 'muted',
  listens: 'listening',
  out: 'not in voice',
  nolink: 'No direct link: you cannot hear each other. A relay server can help (Settings).',
  old: 'older version of the app: no voice there',
  refused: 'listening, may not talk',
};
function Row({ p, v, host, inVoice }: { p: Person; v: Voice; host: boolean; inVoice: boolean }) {
  const talks = p.is === 'talking' || p.is === 'open' || p.is === 'muted';
  return (
    <li className={`vx-p is-${p.is}`}>
      <Avatar id={p.id} name={p.name} size={34} className={p.is === 'talking' ? 'is-talking' : ''} />
      <span className="vx-pt">
        <b>{p.name}</b>
        <small>{IS[p.is]}{p.relay && talks ? ', through a relay' : ''}{p.off && talks ? ', muted for you' : ''}</small>
      </span>
      {host && (talks || p.is === 'refused') && (
        <button type="button" className="vx-small" onClick={() => hostRules.setGuestPower(p.id, 'P12', p.is === 'refused')}>
          {p.is === 'refused' ? 'Let them talk' : 'Stop their voice'}
        </button>
      )}
      {inVoice && talks && (
        <span ref={fold} className="vx-vol">
          <input type="range" min={0} max={100} value={p.off ? 0 : Math.round(p.vol * 100)} aria-label={`How loud ${p.name} is`} style={{ '--v': `${p.off ? 0 : p.vol * 100}%` } as React.CSSProperties} onChange={(e) => v.vol(p.id, { v: Number(e.target.value) / 100, off: false })} />
          <button type="button" className="vx-small" aria-pressed={p.off} onClick={() => v.vol(p.id, { off: !p.off })}>{p.off ? 'Hear again' : 'Mute for me'}</button>
        </span>
      )}
    </li>
  );
}

/** Says in a word what the needle shows. */
function Meter({ v }: { v: Voice }) {
  const bar = useRef<HTMLElement>(null), [word, setWord] = useState('Say something');
  useEffect(() => {
    let top = -100, at = 0;
    const t = setInterval(() => {
      const db = v.level(), now = performance.now();
      if (bar.current) bar.current.style.transform = `scaleX(${db === null ? 0 : Math.max(0, Math.min(1, (db + 60) / 60))})`;
      if (db === null) return setWord('Nobody hears you now');
      if (db > top || now - at > 1500) ((top = db), (at = now));
      setWord(top > -9 ? 'Too loud' : top > -42 ? 'Good' : 'Quiet');
    }, 80);
    return () => clearInterval(t);
  }, [v]);
  return (
    <div className="vx-meter" role="group" aria-label="Your microphone">
      <span aria-hidden><i ref={bar} /></span>
      <b>{word}</b>
    </div>
  );
}

function Two<T extends string>({ name, all, now, set }: { name: string; all: readonly (readonly [T, string])[]; now: T; set: (v: T) => void }) {
  return (
    <div className="vx-two" role="group" aria-label={name}>
      <span>{name}</span>
      <span>{all.map(([k, w]) => <button key={k} type="button" aria-pressed={now === k} onClick={() => set(k)}>{w}</button>)}</span>
    </div>
  );
}
const Hears = () => {
  const { headphones } = voicePrefs.use();
  return <Two name="How do you hear the music?" all={[['speaker', 'Speaker'], ['headphones', 'Headphones']]} now={headphones ? 'headphones' : 'speaker'} set={(x) => voicePrefs.set({ headphones: x === 'headphones' })} />;
};
const Check = ({ on, set, children }: { on: boolean; set: (v: boolean) => void; children: ReactNode }) => (
  <label className="vx-check"><input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} /><span>{children}</span></label>
);

/** The lists are asked for only while the card is open. */
function useDevices(again: unknown) {
  const [d, set] = useState<{ ins: Dev[]; outs: Dev[] }>({ ins: [], outs: [] });
  useEffect(() => {
    let here = true;
    const look = () => void devices().then((x) => here && set(x));
    look();
    const off = onDevices(look);
    return () => ((here = false), off());
  }, [again]);
  return d;
}

function Settings({ s, d }: { s: VoiceState; d: { ins: Dev[]; outs: Dev[] } }) {
  const p = voicePrefs.use(), [named, setNamed] = useState<Dev | null>(null);
  const outs = named && !d.outs.some((o) => o.id === named.id) ? [...d.outs, named] : d.outs, choose = canSink() && (outs.length > 1 || !!named);
  const unplugged = !!p.speaker && d.outs.length > 0 && !outs.some((o) => o.id === p.speaker);
  useEffect(() => {
    if (unplugged) voicePrefs.set({ speaker: '', musicToo: false });
  }, [unplugged]);
  return (
    <div className="vx-set">
      {s.on !== 'off' && <Hears />}
      {d.ins.length > 0 && (
        <label className="vx-pick">
          <span>Microphone</span>
          <select aria-label="Microphone" value={d.ins.some((x) => x.id === p.mic) ? p.mic : ''} onChange={(e) => voicePrefs.set({ mic: e.target.value })}>
            <option value="">System default</option>
            {d.ins.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </label>
      )}
      {choose ? (
        <>
          <label className="vx-pick">
            <span>Voices play on</span>
            <select aria-label="Voices play on" value={p.speaker} onChange={(e) => voicePrefs.set({ speaker: e.target.value })}>
              <option value="">System default</option>
              {outs.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </label>
          {canSinkMusic() ? <Check on={p.musicToo} set={(musicToo) => voicePrefs.set({ musicToo })}>Music plays there too</Check> : <p className="vx-note">Music plays where the system says.</p>}
        </>
      ) : canSink() && canAskSpeaker() ? (
        <button type="button" className="vx-small" onClick={() => void askSpeaker().then((x) => x && (setNamed(x), voicePrefs.set({ speaker: x.id })))}>Choose the speaker for the voices</button>
      ) : (
        <p className="vx-note">{isPhone() ? 'Choose the speaker in your phone’s sound settings.' : 'Voices play on the system’s speaker.'}</p>
      )}
      <Check on={p.ptt} set={(ptt) => voicePrefs.set({ ptt })}>Push to talk{isPhone() ? '' : ' (hold the key T)'}. Until you hold the key, only silence is sent</Check>
      <Two name="Music gets quieter while somebody talks" all={[['off', 'Off'], ['little', 'A little'], ['lot', 'A lot']]} now={p.duck} set={(duck) => voicePrefs.set({ duck })} />
      <Check on={p.keep} set={(keep) => voicePrefs.set({ keep })}>Keep the voices on when the line is slow (the music may stop for a moment)</Check>
    </div>
  );
}

export function VoiceCard(p: Props & { open: boolean; was: string | null; host: boolean; onClose: () => void }) {
  const { shown, leaving } = useLeaving(p.open, 220);
  return shown ? <Card {...p} leaving={leaving} /> : null;
}
function Card({ v, s, was, host, onClose, leaving }: Props & { was: string | null; host: boolean; onClose: () => void; leaving: boolean }) {
  const box = useRef<HTMLElement>(null), [more, setMore] = useState(false);
  const r = useRemote(), { headphones, ptt } = voicePrefs.use(), may = mayPeople('P12', r), desk = r.host || 'The host', asked = !!r.rules?.asked.has('P12');
  const d = useDevices(`${s.on} ${s.mic}`), m = useMain({ v, s }, leaving), inVoice = s.on !== 'off';
  const n = s.people.filter((x) => x.is !== 'out' && x.is !== 'old').length + (inVoice ? 1 : 0), full = s.people.filter((x) => x.is === 'talking' || x.is === 'open' || x.is === 'muted').length >= MOST;
  const other = s.on === 'talk' && isHeadset(s.mic) ? d.ins.find((x) => !isHeadset(x.name)) : undefined;
  useBack(!leaving, onClose);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (leaving) return;
    // (before the page hears it, which would close its list instead)
    const k = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && !document.querySelector('[aria-modal="true"]:not(.is-ghost *)') && (e.preventDefault(), e.stopImmediatePropagation(), close.current());
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [leaving]);
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null, el = box.current;
    el?.focus({ preventScroll: true });
    return () => {
      const now = document.activeElement;
      if (now && now !== document.body && !el?.contains(now)) return;
      (from?.isConnected && from !== document.body ? from : document.querySelector<HTMLElement>('.vx-more, .vx-strip'))?.focus({ preventScroll: true });
    };
  }, []);
  const join = (
    <button type="button" className="vx-big is-main" disabled={!may || full || s.asking} onClick={() => void v.talk(false, was === 'muted')}>
      <MicIcon size={22} />
      <span>{s.asking ? 'Your browser asks for the microphone' : s.on === 'listen' ? 'Talk too' : was === 'talk' ? 'Join again and talk' : was === 'muted' ? 'Join again, muted' : 'Join and talk'}<small>{s.asking ? 'Say yes there to talk' : full ? 'Six people talk already' : 'Your browser will ask for the microphone'}</small></span>
    </button>
  );
  return (
    <section ref={box} className={`tk tk-a vx tg-paper${leaving ? ' is-leaving' : ''}`} role="dialog" aria-label="Voice" tabIndex={-1}>
      <header className="tk-h">
        <div className="min-w-0">
          <p className="tg-kick">{n ? `${n} in voice` : 'Nobody is in voice'}</p>
          <h2 className="tg-h">Voice</h2>
        </div>
        <button type="button" className="px-ibtn" aria-label="Close voice" onClick={onClose}><I.close size={20} /></button>
      </header>
      <div className="vx-b">
        {!inVoice && was && <p className="vx-note is-box">You were in voice before this page was reloaded. Nobody hears you now.</p>}
        {!inVoice && <Hears />}
        {s.why && may && <p ref={fold} className="vx-note is-box" role="status">{s.why}</p>}
        {s.blocked && <button ref={fold} type="button" className="vx-big is-main" onClick={v.hear}><EarIcon size={22} /><span>Tap to hear the voices</span></button>}
        {s.on === 'talk' ? (
          <>
            <div className="vx-row">
              {s.lost === 'gone' || s.lost === 'phone' ? (
                <button type="button" className="vx-big is-main" onClick={() => void v.talk(true)}><MicIcon size={22} /><span>Microphone on again</span></button>
              ) : (
                <button type="button" className={`vx-big${s.held || (!ptt && !s.muted) ? '' : ' is-main'}`} disabled={s.lost === 'lent' || s.asking} aria-pressed={ptt ? s.held : s.muted} {...(m.hold ?? { onClick: m.press ?? undefined })}>
                  {m.icon}<span>{s.lost === 'lent' ? 'Waits for the singing' : ptt ? (s.held ? 'You are heard' : 'Hold to talk') : s.muted ? 'Muted: talk again' : 'Mute'}</span>
                </button>
              )}
              <button type="button" className="vx-big" onClick={v.leave}><span>Leave</span></button>
            </div>
            <Meter v={v} />
            <button type="button" className="vx-small" onClick={v.listen}>Close my microphone and just listen</button>
          </>
        ) : (
          <>
            {join}
            {s.on === 'off' ? (
              <button type="button" className="vx-big" onClick={v.listen}><EarIcon size={22} /><span>{was === 'listen' ? 'Listen again' : 'Just listen'}<small>No microphone. The music keeps its full sound</small></span></button>
            ) : (
              <button type="button" className="vx-big" onClick={v.leave}><span>Leave</span></button>
            )}
            {isPhone() && !headphones && may && <p className="vx-note">On some phones the music sounds like a call while your microphone is on. Just listen keeps it as it is.</p>}
            {!may && (
              <p className="vx-note is-box">
                {asked ? `You asked ${desk}. Waiting for an answer.` : `${desk} hasn’t allowed talking. `}
                {!asked && <button type="button" className="vx-small" onClick={() => remoteApi().ask('P12', 'talk in voice')}>Ask</button>}
              </p>
            )}
          </>
        )}
        {s.on === 'talk' && isHeadset(s.mic) && (
          <p ref={fold} className="vx-note is-box">
            This headset’s microphone makes the music sound like a phone call.{other ? ' Use the one in this device?' : ''}
            {other && <button type="button" className="vx-small" onClick={() => voicePrefs.set({ mic: other.id })}>Use the other one</button>}
          </p>
        )}
        {inVoice && s.q === 'none' && <p ref={fold} className="vx-note is-box" role="status">Your line is slow: the voices wait for the music. <button type="button" className="vx-small" onClick={() => voicePrefs.set({ keep: true })}>Keep the voices on</button></p>}
        {s.people.length ? (
          <ul className="vx-list" aria-label="People">{s.people.map((x) => <Row key={x.id} p={x} v={v} host={host} inVoice={inVoice} />)}</ul>
        ) : (
          <p className="vx-note">Nobody else is here right now.</p>
        )}
        <button type="button" className="vx-fold" aria-expanded={more} onClick={() => setMore(!more)}>
          <span>Microphone and speaker</span>
          <Svg size={16}><path d={more ? 'M5 15l7-7 7 7' : 'M5 9l7 7 7-7'} /></Svg>
        </button>
        <Fold open={more}><Settings s={s} d={d} /></Fold>
      </div>
    </section>
  );
}
