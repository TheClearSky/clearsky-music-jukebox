import { fold, pop, useBoth } from '@/ui/motion';
import { useBack } from '@/lib/back';
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { prefs, usePrefs } from '@/prefs/prefs';
import { useModelStatus } from '@/models/manager';
import { formatDuration } from '@/lib/format';
import { I } from '@/proto/kit';
import type { Chat, ChatState, Msg } from '../engine';
import { ACTION_NAME } from '../gate';
import { chatModelSupport } from '../llm';
import { CHAT_MODEL } from '../model';
import { appChat, useChatVisible } from '../session';
import type { SongLite } from '../tools';
import type { Guide } from '../help';
import type { Suggestion, Suggestions } from '../commands';
import './chat.css';

/**
 * M8 WP3 "Ask the jukebox", three looks on the app as it is (picker round m8r1, ids FROZEN once shown):
 *   orb    a gold button over the bottom-right corner opens a floating chat card (a bottom sheet on phones)
 *   line   an "Ask the jukebox…" line inside the paper title card, under the search; answers drop down as a paper
 *          strip under the card (the latest exchange, "Earlier" opens the whole conversation)
 *   sheet  an "Ask" button in the player bar opens a full-height side sheet (from the bottom on phones)
 * Same conversation, approval cards, Undo and keyboard underneath (ChatThread, Composer). Shown only while Chat is on in
 * Settings (or on a picker board). Keyboard: A opens/focuses, Enter sends, ↑ recalls the last message, Esc closes.
 */
export type ChatLook = 'orb' | 'line' | 'sheet';

/* ---------------- which chat, open or not ---------------- */

const ChatCtx = createContext<Chat | null>(null);
export const ChatProvider = ({ chat, children }: { chat: Chat; children: ReactNode }) => <ChatCtx.Provider value={chat}>{children}</ChatCtx.Provider>;
const useChatInstance = () => useContext(ChatCtx) ?? appChat();
function useChatState(): [ChatState, Chat] {
  const c = useChatInstance();
  return [useSyncExternalStore(c.subscribe, c.get), c];
}

let open = false;
const openListeners = new Set<() => void>();
export const chatUi = {
  get: () => open,
  set(v: boolean) {
    open = v;
    openListeners.forEach((l) => l());
  },
  toggle: () => chatUi.set(!open),
  subscribe: (l: () => void) => (openListeners.add(l), () => void openListeners.delete(l)),
};
const useOpen = () => useSyncExternalStore(chatUi.subscribe, chatUi.get);
/** Focus requests for the composer (the A key while the chat is already open). */
const focusListeners = new Set<() => void>();
const requestFocus = () => focusListeners.forEach((l) => l());
/** Words put into the text box, to be finished there (a row of an answer: "play …"). */
const fillListeners = new Set<(text: string) => void>();
const fillBox = (text: string) => fillListeners.forEach((l) => l(text));

/** A (not while typing) opens the chat and puts the cursor in it. Only while the chat is shown. */
function useAskKey(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.key.toLowerCase() !== 'a') return;
      const typing = el && (el.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el.tagName) || (el.tagName === 'INPUT' && !/^(checkbox|radio|range|button|submit|reset|color|file)$/.test((el as HTMLInputElement).type)));
      if (typing) return;
      e.preventDefault();
      prefs.set({ headerFolded: false }); // (the ask line is in the title card)
      chatUi.set(true);
      requestAnimationFrame(requestFocus);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);
}

/* ---------------- icons ---------------- */

export const AskIcon = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 17.5V6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H8.5L4 19.5z" />
    <path d="M12 7l.9 2.1L15 10l-2.1.9L12 13l-.9-2.1L9 10l2.1-.9z" fill="currentColor" stroke="none" />
  </svg>
);
const SendIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden fill="currentColor">
    <path d="M4 11.5L20 4l-5.5 16-3-6.5z" />
  </svg>
);

/* ---------------- the conversation ---------------- */

const SUGGESTIONS = ['kuch chill bajao', 'play my liked songs next', 'skip to the chorus', 'what can you do?', 'what effects are there?'];

function SongRows({ songs, chat, busy, more }: { songs: SongLite[]; chat: Chat; busy: boolean; more?: number }) {
  return (
    <ul className="ck-songs">
      {songs.map((s) => (
        <li key={s.key} className="ck-song">
          <span className="ck-song-t">
            <b>{s.title}</b>
            <span>{s.artist}</span>
          </span>
          <span className="ck-song-d">{formatDuration(s.ms)}</span>
          <button type="button" className="ck-mini" disabled={busy} aria-label={`Play ${s.title} now`} title="Play now" onClick={() => void chat.run({ name: 'playNow', args: { song: s.key } })}>
            <I.play size={13} />
          </button>
          <button type="button" className="ck-mini" disabled={busy} aria-label={`Play ${s.title} next`} title="Play next" onClick={() => void chat.run({ name: 'queueNext', args: { song: s.key, at: 'next' } })}>
            <I.queue size={15} />
          </button>
        </li>
      ))}
      {more ? <li className="ck-more">and {more} more</li> : null}
    </ul>
  );
}

function UndoButton({ until, onUndo }: { until: number; onUndo: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  if (!left) return null;
  return (
    <button ref={fold} type="button" className="ck-undo" onClick={onUndo} style={{ ['--ck-left' as string]: `${((until - now) / 10_000) * 100}%` }}>
      Undo <span aria-hidden>· {left} s</span>
    </button>
  );
}

function ActionCard({ m, chat }: { m: Extract<Msg, { role: 'action' }>; chat: Chat }) {
  const name = ACTION_NAME[m.tool] ?? 'This';
  return (
    <div className={`ck-action is-${m.status}`} role={m.status === 'pending' ? 'group' : undefined} aria-label={m.status === 'pending' ? `Needs your OK: ${m.summary}` : undefined}>
      <p className="ck-action-cap">{m.status === 'pending' ? 'Needs your OK' : m.auto && m.status === 'done' ? 'Done (always allowed)' : name}</p>
      <p className="ck-action-q">{m.status === 'pending' || m.status === 'running' ? m.summary : m.status === 'denied' ? `Not done: ${m.summary.replace(/\?$/, '')}.` : m.status === 'undone' ? (m.undone ?? 'Undone: playback is back as it was.') : m.result}</p>
      {m.songs && m.songs.length > 0 && m.status === 'pending' && (
        <p ref={fold} className="ck-action-songs">
          {m.songs.slice(0, 4).map((s) => s.title).join(' · ')}
          {m.songs.length > 4 ? ' …' : ''}
        </p>
      )}
      {m.status === 'pending' && (
        <div ref={fold} className="ck-action-btns">
          <button type="button" className="ck-btn is-gold" onClick={() => void chat.approve(m.id)}>
            Approve
          </button>
          <button type="button" className="ck-btn" onClick={() => void chat.always(m.id)} title={`Approve, and stop asking for “${name}”`}>
            Always
          </button>
          <button type="button" className="ck-btn" onClick={() => chat.deny(m.id)}>
            No
          </button>
        </div>
      )}
      {m.status === 'running' && <p className="ck-action-run">Working…</p>}
      {m.status === 'done' && m.undoUntil && <UndoButton until={m.undoUntil} onUndo={() => void chat.undo(m.id)} />}
    </div>
  );
}

/** What the chat can do, or one part of it (help.ts): a row that can be tried is a button. */
function GuideView({ g, chat, busy }: { g: Guide; chat: Chat; busy: boolean }) {
  return (
    <div className="ck-guide">
      {g.sections.map((s) => (
        <section key={s.title} aria-label={s.title}>
          <h3 className="ck-guide-h">{s.title}</h3>
          {s.note && <p className="ck-guide-n">{s.note}</p>}
          <ul>
            {s.rows.map((r) => (
              <li key={r.name}>
                {r.say || r.fill ? (
                  <button type="button" className="ck-row" disabled={busy && !!r.say} onClick={() => (r.say ? void chat.send(r.say) : fillBox(r.fill!))}>
                    <b>{r.name}</b>
                    <span>{r.what}</span>
                  </button>
                ) : (
                  <div className="ck-row">
                    <b>{r.name}</b>
                    <span>{r.what}</span>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {g.more && g.more.length > 0 && (
        <div className="ck-follow">
          {g.more.map((x) => (
            <button key={x.say} type="button" className="ck-chip" disabled={busy} onClick={() => void chat.send(x.say)}>
              {x.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Bubble({ m, chat, busy }: { m: Msg; chat: Chat; busy: boolean }) {
  if (m.role === 'user') return <p className="ck-user">{m.text}</p>;
  if (m.role === 'action') return <ActionCard m={m} chat={chat} />;
  return (
    <div className={`ck-bot ${m.tone ? `is-${m.tone}` : ''}`}>
      {m.streaming && !m.text ? (
        <p className="ck-dots" aria-label="Thinking">
          <span />
          <span />
          <span />
        </p>
      ) : (
        <p className="ck-bot-t">
          {m.text}
          {m.streaming && <span className="ck-caret" aria-hidden />}
        </p>
      )}
      {m.guide && <GuideView g={m.guide} chat={chat} busy={busy} />}
      {m.songs && m.songs.length > 0 && <SongRows songs={m.songs} chat={chat} busy={busy} />}
      {m.follow && m.follow.length > 0 && (
        <div className="ck-follow">
          {m.follow.map((f) => (
            <button key={f.label} type="button" className="ck-btn" disabled={busy} onClick={() => void chat.run(f.call)}>
              {f.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The whole conversation (or only its last exchange), newest at the bottom; follows new messages. */
export function ChatThread({ last = false, className = '' }: { last?: boolean; className?: string }) {
  const [s, chat] = useChatState();
  const box = useRef<HTMLDivElement>(null);
  let msgs = s.msgs;
  if (last) {
    const i = msgs.map((m) => m.role).lastIndexOf('user');
    msgs = i >= 0 ? msgs.slice(i) : msgs;
  }
  // Scroll only the thread itself (scrollIntoView would also scroll the page behind it on phones).
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    // A long answer is read from its start: the question stays on top.
    const end = msgs[msgs.length - 1], asked = el.querySelectorAll('.ck-user');
    const q = asked[asked.length - 1];
    if (end?.role === 'bot' && end.guide && q) el.scrollTop += Math.min(0, q.getBoundingClientRect().top - el.getBoundingClientRect().top - 8);
  }, [msgs]);
  return (
    <div ref={box} className={`ck-thread ${className}`} role="log" aria-live="polite" aria-label="Conversation with the jukebox">
      {!s.msgs.length && (
        <div className="ck-empty">
          <p className="ck-empty-h">Ask for music in your words</p>
          <p className="ck-empty-p">English or Hinglish. Anything that changes what is playing asks you first.</p>
          <div className="ck-follow">
            {SUGGESTIONS.map((x) => (
              <button key={x} type="button" className="ck-chip" onClick={() => void chat.send(x)}>
                {x}
              </button>
            ))}
          </div>
        </div>
      )}
      {msgs.map((m) => (
        <Bubble key={m.id} m={m} chat={chat} busy={s.busy} />
      ))}
    </div>
  );
}

/** What understands the words right now: the model, or the rules and commands. */
function ModeNote() {
  const p = usePrefs();
  const st = useModelStatus(CHAT_MODEL.id);
  const sup = chatModelSupport();
  const text = p.chat && st.state === 'ready' && sup.ok ? `${CHAT_MODEL.name.replace(/^Chat model \(|\)$/g, '')} on this device` : 'Type / for commands (chat model off)';
  return (
    <p className="ck-mode" title={sup.reason ?? undefined}>
      {text} · {p.chatApproval === 'ask' ? 'asks before changing playback' : 'changes playback without asking'}
    </p>
  );
}

/** The list under a "/" (commands, then what can follow one). In the top layer: neither the title card nor a sheet cuts it off. */
function CommandMenu({ id, box, sug, at, paper, onPick }: { id: string; box: React.RefObject<HTMLInputElement | null>; sug: Suggestions; at: number; paper: boolean; onPick: (s: Suggestion) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const both = useBoth(ref, pop);
  useLayoutEffect(() => {
    const el = ref.current, input = box.current;
    if (!el || !input) return;
    if (!el.matches(':popover-open')) el.showPopover?.();
    const fit = () => {
      const r = input.getBoundingClientRect(), v = window.visualViewport;
      const top = v?.offsetTop ?? 0, bottom = top + (v?.height ?? window.innerHeight);
      const under = bottom - r.bottom - 12, over = r.top - top - 12;
      const down = under >= Math.min(300, over);
      el.style.left = `${Math.max(8, r.left)}px`;
      el.style.width = `${Math.min(Math.max(r.width, 300), window.innerWidth - Math.max(8, r.left) - 8)}px`;
      el.style.maxHeight = `${Math.max(120, Math.min(360, down ? under : over))}px`;
      el.style.top = down ? `${r.bottom + 6}px` : 'auto';
      el.style.bottom = down ? 'auto' : `${window.innerHeight - r.top + 6}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    window.addEventListener('scroll', fit, true);
    window.visualViewport?.addEventListener('resize', fit);
    return () => {
      window.removeEventListener('resize', fit);
      window.removeEventListener('scroll', fit, true);
      window.visualViewport?.removeEventListener('resize', fit);
    };
  }, [box]);
  useLayoutEffect(() => {
    const el = ref.current?.querySelector('.ck-opts');
    const row = at >= 0 ? el?.children[at] : null;
    if (!el) return;
    if (!row) return void (el.scrollTop = 0);
    const a = el.getBoundingClientRect(), b = row.getBoundingClientRect();
    if (b.top < a.top) el.scrollTop -= a.top - b.top;
    else if (b.bottom > a.bottom) el.scrollTop += b.bottom - a.bottom;
  }, [at, sug]);
  return (
    <div ref={both} popover="manual" className={`ck-menu ${paper ? 'is-paper' : ''}`} onMouseDown={(e) => e.preventDefault()}>
      <p className="ck-menu-h">{sug.head}</p>
      <div id={id} role="listbox" aria-label="Commands" className="ck-opts">
        {sug.items.map((x, i) => (
          <div key={x.id} id={`${id}-${i}`} role="option" aria-selected={i === at} className="ck-opt" onClick={() => onPick(x)}>
            <b>{x.label}</b>
            <span>{x.hint}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The input: "/" opens the commands (arrows, Tab, Enter, Esc), Enter sends, ↑ recalls the last message, Esc calls onEscape. */
export function Composer({ onEscape, autoFocus = false, placeholder = 'Ask the jukebox…', className = '', note = true, paper = false, onSent, onOpen }: { paper?: boolean; onEscape?: () => void; autoFocus?: boolean; placeholder?: string; className?: string; note?: boolean; onSent?: () => void; onOpen?: () => void }) {
  const [s, chat] = useChatState();
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const menuId = useId();
  const [focused, setFocused] = useState(false);
  /** The text the menu was closed at (Esc): it opens again when that changes. */
  const [shut, setShut] = useState<string | null>(null);
  const [sel, setSel] = useState<{ text: string; at: number } | null>(null);
  const sug = useMemo(() => (focused && text.startsWith('/') && shut !== text ? chat.suggest(text) : null), [chat, focused, shut, text]);
  const at = !sug ? -1 : sel?.text === text ? Math.min(sel.at, sug.items.length - 1) : sug.lead ? 0 : -1;
  useEffect(() => {
    const f = (t: string) => {
      setText(t);
      const el = input.current;
      el?.focus({ preventScroll: true });
      requestAnimationFrame(() => el?.setSelectionRange(t.length, t.length));
    };
    fillListeners.add(f);
    return () => void fillListeners.delete(f);
  }, []);
  useEffect(() => {
    const f = () => input.current?.focus({ preventScroll: true });
    focusListeners.add(f);
    if (autoFocus) requestAnimationFrame(f);
    return () => void focusListeners.delete(f);
  }, [autoFocus]);
  const streaming = s.msgs.some((m) => m.role === 'bot' && m.streaming);
  const send = (say = text) => {
    if (!say.trim() || s.busy) return;
    void chat.send(say);
    setText('');
    onSent?.();
  };
  const pick = (x: Suggestion) => (x.run ? send(x.text) : (setText(x.text), input.current?.focus({ preventScroll: true })));
  return (
    <div className={`ck-compose ${className}`}>
      <div className="ck-compose-row">
        <input
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => (setFocused(true), onOpen?.())}
          onBlur={() => setFocused(false)}
          onClick={onOpen}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (sug) {
              const n = sug.items.length;
              if (e.key === 'ArrowDown') return void (e.preventDefault(), setSel({ text, at: (at + 1) % n }));
              if (e.key === 'ArrowUp') return void (e.preventDefault(), setSel({ text, at: at <= 0 ? n - 1 : at - 1 }));
              if (e.key === 'Tab' && !e.shiftKey && sug.items[Math.max(0, at)].text !== text) return void (e.preventDefault(), setText(sug.items[Math.max(0, at)].text));
              if (e.key === 'Escape') return void (e.preventDefault(), e.stopPropagation(), setShut(text));
              if (e.key === 'Enter' && at >= 0) return void (e.preventDefault(), pick(sug.items[at]));
            }
            if (e.key === 'Enter') (e.preventDefault(), send());
            else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), onEscape?.());
            else if (e.key === 'ArrowUp' && !text) {
              const last = [...s.msgs].reverse().find((m) => m.role === 'user');
              if (last && last.role === 'user') (e.preventDefault(), setText(last.text));
            }
          }}
          placeholder={placeholder}
          aria-label="Ask the jukebox"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={!!sug}
          aria-controls={sug ? menuId : undefined}
          aria-activedescendant={sug && at >= 0 ? `${menuId}-${at}` : undefined}
          enterKeyHint="send"
          autoComplete="off"
        />
        {streaming ? (
          <button type="button" className="ck-send" onClick={() => chat.stop()} aria-label="Stop the answer" title="Stop">
            <span className="ck-stop" aria-hidden />
          </button>
        ) : (
          <button type="button" className="ck-send" onClick={() => send()} disabled={!text.trim() || s.busy} aria-label="Send">
            <SendIcon />
          </button>
        )}
      </div>
      {sug && <CommandMenu id={menuId} box={input} sug={sug} at={at} paper={paper} onPick={pick} />}
      {note && <ModeNote />}
    </div>
  );
}

function useEsc(active: boolean, fn: () => void) {
  useBack(active, fn);
  useEffect(() => {
    if (!active) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && (e.preventDefault(), fn());
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [active, fn]);
}

/* ---------------- look a: orb + floating card ---------------- */

export function ChatOrb() {
  const visible = useChatVisible();
  const isOpen = useOpen();
  useAskKey(visible);
  const close = () => chatUi.set(false);
  useEsc(visible && isOpen, close);
  if (!visible) return null;
  return (
    <>
      {!isOpen && (
        <button type="button" className="ck-orb" onClick={() => (chatUi.set(true), requestAnimationFrame(requestFocus))} aria-label="Ask the jukebox (A)" title="Ask the jukebox (A)">
          <AskIcon size={24} />
          <span className="ck-orb-label">Ask</span>
        </button>
      )}
      {isOpen && (
        <section ref={pop} className="ck-card" role="dialog" aria-label="Ask the jukebox">
          <header className="ck-head">
            <AskIcon size={20} />
            <h2 className="ck-title">Ask the jukebox</h2>
            <button type="button" className="px-ibtn ck-close" aria-label="Close the chat" onClick={close}>
              <I.close size={20} />
            </button>
          </header>
          <ChatThread className="ck-scroll" />
          <Composer autoFocus onEscape={close} />
        </section>
      )}
    </>
  );
}

/* ---------------- look b: a line in the title card + a paper strip ---------------- */

/** Goes in the title card under the search (ProtoA3 `cardAddon`). */
export function ChatAskLine() {
  const visible = useChatVisible();
  useAskKey(visible);
  if (!visible) return null;
  return (
    <div ref={fold} className="ck-line">
      <span className="ck-line-icon" aria-hidden>
        <AskIcon size={18} />
      </span>
      <Composer paper placeholder="Ask the jukebox, or type / … (A)" className="ck-line-compose" note={false} onEscape={() => chatUi.set(false)} onSent={() => chatUi.set(true)} onOpen={() => chatUi.set(true)} />
    </div>
  );
}

/** The answers, under the title card (ProtoA3 `rootAddon`). */
export function ChatStrip() {
  const visible = useChatVisible();
  const isOpen = useOpen();
  const [s] = useChatState();
  // The whole conversation by default ("set it to earlier by default not latest"); "Latest only" narrows it.
  const [all, setAll] = useState(true);
  const [top, setTop] = useState(160);
  const ref = useRef<HTMLElement>(null);
  const stripRef = useBoth(ref, pop);
  const close = () => (chatUi.set(false), setAll(true));
  useEsc(visible && isOpen, close);
  // Opens as soon as the ask line is clicked; with no messages yet it shows the suggestions.
  const shown = visible && isOpen;
  // Hang under the title card, wherever its bottom is (it grows with the filter sentence).
  useLayoutEffect(() => {
    if (!shown) return;
    const root = ref.current?.closest('.px-root');
    const card = root?.querySelector('.va-titlecard');
    if (!root || !card) return;
    // Screen px -> the shell's own px (the picker shows the shell scaled down; unscaled, the strip rode up over the ask
    // line: M8-R1 note "the popover covers the typing area, have it open a bit below"), then a clear gap under the card.
    const fit = () => {
      const r = root.getBoundingClientRect();
      const scale = (root as HTMLElement).offsetWidth ? r.width / (root as HTMLElement).offsetWidth : 1;
      setTop((card.getBoundingClientRect().bottom - r.top) / (scale || 1) + 14);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(card);
    return () => ro.disconnect();
  }, [shown]);
  if (!shown) return null;
  const earlier = s.msgs.map((m) => m.role).lastIndexOf('user') > 0;
  return (
    <section ref={stripRef} className={`ck-strip ${all ? 'is-all' : ''}`} style={{ top }} role="region" aria-label="The jukebox’s answers">
      <header className="ck-strip-h">
        <span className="ck-strip-cap">The jukebox</span>
        {earlier && (
          <button type="button" className="ck-link" onClick={() => setAll((v) => !v)} aria-expanded={all}>
            {all ? 'Latest only' : 'Earlier'}
          </button>
        )}
        <button type="button" className="ck-x" aria-label="Close the answers" onClick={close}>
          <I.close size={18} />
        </button>
      </header>
      <ChatThread last={!all} className="ck-scroll" />
      <ModeNote />
    </section>
  );
}

/* ---------------- look c: bar button + side sheet ---------------- */

export function ChatBarButton() {
  const visible = useChatVisible();
  const isOpen = useOpen();
  useAskKey(visible);
  if (!visible) return null;
  return (
    <button type="button" className={`pb-snd ck-barbtn ${isOpen ? 'is-active' : ''}`} aria-pressed={isOpen} aria-label="Ask the jukebox (A)" title="Ask the jukebox (A)" onClick={() => (chatUi.toggle(), requestAnimationFrame(requestFocus))}>
      <AskIcon size={20} />
      <span>Ask</span>
    </button>
  );
}

export function ChatSheet() {
  const visible = useChatVisible();
  const isOpen = useOpen();
  const close = () => chatUi.set(false);
  useEsc(visible && isOpen, close);
  if (!visible || !isOpen) return null;
  return (
    <section className="ck-sheet" role="dialog" aria-label="Ask the jukebox">
      <header className="ck-head">
        <AskIcon size={20} />
        <div className="min-w-0 flex-1">
          <p className="ck-sheet-cap">Chat</p>
          <h2 className="ck-title">Ask the jukebox</h2>
        </div>
        <button type="button" className="px-ibtn ck-close" aria-label="Close the chat" onClick={close}>
          <I.close size={20} />
        </button>
      </header>
      <ChatThread className="ck-scroll" />
      <Composer autoFocus onEscape={close} />
    </section>
  );
}
/** Phones: the bar has no room, so look c opens from a small tab on the right edge. */
export function ChatSheetTab() {
  const visible = useChatVisible();
  const isOpen = useOpen();
  if (!visible || isOpen) return null;
  return (
    <button type="button" className="ck-tab" onClick={() => (chatUi.set(true), requestAnimationFrame(requestFocus))} aria-label="Ask the jukebox">
      <AskIcon size={18} />
    </button>
  );
}

/* ---------------- shell wiring ---------------- */

export type ChatShellProps = { rootAddon?: ReactNode; cardAddon?: ReactNode; barAside?: ReactNode };
/** The pieces one look adds to ProtoA3. */
export function chatShellPieces(look: ChatLook): ChatShellProps {
  if (look === 'orb') return { rootAddon: <ChatOrb /> };
  if (look === 'line') return { cardAddon: <ChatAskLine />, rootAddon: <ChatStrip /> };
  return { barAside: <ChatBarButton />, rootAddon: (
      <>
        <ChatSheet />
        <ChatSheetTab />
      </>
    ) };
}
