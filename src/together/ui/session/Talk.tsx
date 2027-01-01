import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from 'react';
import { I, useEscape } from '@/proto/kit';
import { useLeaving } from '@/ui/Fold';
import { TEXT_MAX, type TalkLine } from '../../talk';
import { Avatar } from '../parts';
import './talk.css';

/** The chat on the screen: letters on paper, where Lyrics opens. */
export type TalkProps = { open: boolean; lines: readonly TalkLine[]; onOpen: () => void; onClose: () => void; onSay: (text: string) => boolean; /** Who is there, by name. */ who: readonly string[]; /** Who of them does not get the chat, said in full. */ note: string | null; /** None of them gets it. */ nobody: boolean };

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
/** How long a new line stays on the screen while the chat is closed. */
const STAY_MS = 7000;

export function TalkView(p: TalkProps) {
  const { shown, leaving } = useLeaving(p.open, 220);
  return (
    <>
      <Passing lines={p.lines} quiet={p.open} onOpen={p.onOpen} />
      {shown && <Panel {...p} leaving={leaving} />}
    </>
  );
}

/** Less height than this to see, and the card takes all of it. */
const LOW = 430;
/** Less than this (a phone held sideways, its keyboard open), and the field stays one line high. */
const LOWEST = 250;
/**
 * A phone's keyboard lies over the page or makes it lower, as the browser likes. Either way the card then stands in the part that
 * can be seen, so the field does too. The place is given in the card's own frame.
 */
function useRoom(box: RefObject<HTMLElement | null>): { top: number; height: number } | null {
  const [room, setRoom] = useState<{ top: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const v = window.visualViewport;
    if (!v) return;
    const fit = () => {
      const frame = box.current?.offsetParent?.getBoundingClientRect();
      const covered = v.scale < 1.05 && (window.innerHeight - v.height > 120 || v.height < LOW);
      const next = covered && frame ? { top: Math.round(v.offsetTop - frame.top + 6), height: Math.round(v.height - 12) } : null;
      setRoom((was) => (was?.top === next?.top && was?.height === next?.height ? was : next));
    };
    fit();
    v.addEventListener('resize', fit);
    v.addEventListener('scroll', fit);
    return () => (v.removeEventListener('resize', fit), v.removeEventListener('scroll', fit));
  }, [box]);
  return room;
}

function Panel({ lines, onClose, onSay, who, note, nobody, leaving }: TalkProps & { leaving: boolean }) {
  const box = useRef<HTMLElement>(null), list = useRef<HTMLDivElement>(null), field = useRef<HTMLTextAreaElement>(null), low = useRef(true), size = useRef('');
  /** The list as it is now. True: it was another size when this was last asked. */
  const resized = (el: HTMLElement) => size.current !== (size.current = `${el.clientHeight} ${el.scrollHeight}`);
  const room = useRoom(box);
  const [text, setText] = useState('');
  useEscape(!leaving, onClose);
  // The focus comes in, and goes back to what opened it. (A finger opens it to read: no field, or the keyboard covers half the phone.)
  const from = useRef<Element | null>(null);
  useEffect(() => {
    if (!box.current?.contains(document.activeElement)) from.current = document.activeElement;
    (matchMedia('(pointer: fine)').matches ? field.current : box.current)?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!leaving || !box.current?.contains(document.activeElement)) return;
    const was = from.current, key = document.querySelector<HTMLElement>('.tk-key');
    (was instanceof HTMLElement && was !== document.body && was.isConnected ? was : key)?.focus({ preventScroll: true });
  }, [leaving]);
  // New lines keep the end in sight, unless somebody has scrolled up to read.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && (low.current || lines.at(-1)?.me)) el.scrollTop = el.scrollHeight;
    if (el) resized(el);
  }, [lines, room]);
  // ...also when the card gets lower (a phone's keyboard, a field of several lines).
  useEffect(() => {
    const el = list.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const o = new ResizeObserver(() => (resized(el), low.current && (el.scrollTop = el.scrollHeight)));
    o.observe(el);
    return () => o.disconnect();
  }, []);
  // The field grows with what is written in it (up to its max-height).
  useLayoutEffect(() => {
    const el = field.current;
    if (el) (el.style.height = 'auto'), (el.style.height = `${el.scrollHeight}px`);
  }, [text]);
  const keys = (e: KeyboardEvent) => {
    // (an input method is at work: its Enter takes the word and its Escape drops it; neither is for the chat. 229: Safari)
    if (e.nativeEvent.isComposing || e.keyCode === 229) return e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey) send(e);
  };
  const send = (e: FormEvent | KeyboardEvent) => {
    e.preventDefault();
    if (onSay(text)) setText('');
    field.current?.focus({ preventScroll: true });
  };
  return (
    <section ref={box} className={`tk tk-a tg-paper${leaving ? ' is-leaving' : ''}${room ? ' is-low' : ''}${room && room.height < LOWEST ? ' is-lowest' : ''}`} style={room ? { top: room.top, height: room.height } : undefined} role="dialog" aria-label="Chat" tabIndex={-1}>
      <header className="tk-h">
        <div className="min-w-0">
          <p className="tg-kick">{who.length ? who.join(' · ') : 'Nobody else is here yet'}</p>
          <h2 className="tg-h">Chat</h2>
        </div>
        <button type="button" className="px-ibtn" aria-label="Close chat" onClick={onClose}>
          <I.close size={20} />
        </button>
      </header>
      <div ref={list} className="tk-list" role="log" aria-live="polite" aria-label="Lines" tabIndex={0} onScroll={({ currentTarget: el }) => resized(el) || (low.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40) /* (another size: the browser moved it, not the reader) */}>
        {!lines.length && <p className="tk-none">Write something. Everyone in the session can read it, and it is gone when the session ends.</p>}
        {lines.map((l, i) => {
          const before = lines[i - 1], same = before?.who === l.who && l.at - before.at < 180_000;
          return (
            <div key={l.key} className={`tk-l${l.me ? ' is-me' : ''}${same ? ' is-same' : ''}`}>
              {!same && !l.me && <Avatar id={l.who} name={l.name || '?'} size={28} />}
              {!same && (
                <p className="tk-n">
                  <b>{l.me ? 'You' : l.name || 'Someone'}</b> <time>{clock(l.at)}</time>
                </p>
              )}
              <p className="tk-x" dir="auto">{l.text}</p>
              {l.waits && <p className="tk-w">{!who.length ? 'Waits until somebody is here' : nobody ? 'Not delivered' : 'On its way'}</p>}
            </div>
          );
        })}
      </div>
      <p className="tk-note" role="status" hidden={!note}>
        {note}
      </p>
      <form className="tk-f" onSubmit={send}>
        <textarea ref={field} rows={1} value={text} onKeyDown={keys} onChange={(e) => setText(e.target.value)} maxLength={TEXT_MAX} placeholder="Write to everyone…" aria-label="Write to everyone" autoComplete="off" enterKeyHint="send" />
        <button type="submit" disabled={!text.trim()} onMouseDown={(e) => e.preventDefault() /* (the field keeps the focus, and a phone its keyboard) */}>
          Send
        </button>
      </form>
    </section>
  );
}

/** A line that comes while the chat is closed passes by, just above the player. */
function Passing({ lines, quiet, onOpen }: { lines: readonly TalkLine[]; quiet: boolean; onOpen: () => void }) {
  const known = useRef<Set<string> | null>(null);
  const [now, setNow] = useState<(TalkLine & { till: number })[]>([]);
  useEffect(() => {
    const was = known.current;
    known.current = new Set(lines.map((l) => l.key));
    if (!was || quiet) return setNow([]); // (what was there before, and what is read anyway, does not pass by)
    const fresh = lines.filter((l) => !l.me && !was.has(l.key)).map((l) => ({ ...l, till: Date.now() + STAY_MS }));
    if (fresh.length) setNow((n) => [...n, ...fresh].slice(-1));
  }, [lines, quiet]);
  useEffect(() => {
    if (!now.length) return;
    const t = setTimeout(() => setNow((n) => n.filter((l) => l.till > Date.now())), Math.max(50, now[0].till - Date.now()));
    return () => clearTimeout(t);
  }, [now]);
  // (always there: a screen reader only hears changes of a place it knows)
  return (
    <div className="tk-pass tk-pass-a" role="status">
      {now.map((l) => (
        <button key={l.key} type="button" onClick={onOpen}>
          <b>{l.name || 'Someone'}</b> <span>{l.text}</span>
        </button>
      ))}
    </div>
  );
}

export const TalkIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden>
    <path d="M4 5h16v11H11l-4.5 3.6V16H4z" />
    <path d="M8 9h8M8 12h5" strokeLinecap="round" />
  </svg>
);
/** Opens the chat; the number is what has not been read. */
export function TalkKey({ unread, open, onClick }: { unread: number; open: boolean; onClick: () => void }) {
  return (
    <button type="button" className="tk-key" aria-expanded={open} aria-label={`Chat${unread ? `, ${unread} new` : ''}`} onClick={onClick}>
      <TalkIcon />
      <span>Chat</span>
      {unread > 0 && <i aria-hidden>{unread > 99 ? '99+' : unread}</i>}
    </button>
  );
}
