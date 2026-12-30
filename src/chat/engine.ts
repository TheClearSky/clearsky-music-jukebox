import type { ChatDeps } from './deps';
import { mustAsk, type PolicyStore } from './gate';
import { soundTopic, tuneIn } from './tune';
import { buildMessages, buildSoundMessages, parseAnswer, retryNote, type ChatTurn, type PromptContext } from './prompt';
import { findCommand, suggest } from './commands';
import { helpAbout, helpFor, overview, topicHints, type Guide } from './help';
import { isQuestion, parseCommand, quickParse, uiQuick } from './quick';
import type { TempList } from './resolve';
import { changesPlayback, type ToolCall, type ToolName } from './schema';
import { plan, type FollowUp, type SongLite } from './tools';

/**
 * M8 WP2: one chat session. A message goes: typed command -> questions about the chat itself (help.ts, never the model:
 * it would make options up) -> the screen / sound / mute / section-step rules (exact
 * matches only, quick.ts `uiQuick`; 2026-12-13: the model answered "close now playing" with its nowPlaying question
 * tool) -> the model (when on and ready) -> the plain-words rules (when the model is off). The calls then run through
 * ONE path:
 *   read / data      answered at once
 *   playback change  resolved first, then an approval card while the policy says "ask" (Approve / Always / No);
 *                    with "always" (or the action allowed always) it runs at once. NOTHING changes playback before.
 *   undo             a snapshot of the player is taken right before each change; Undo puts it back exactly for
 *                    10 s (only the latest change can be undone: an older snapshot would also wipe the newer one).
 *   sound effects    (setEffect) never ask, but are undoable the same way: the plan carries its own `undo` (the
 *                    previous sound settings) instead of the player snapshot.
 *   the screen       (panel) answered at once like a read: nothing in the music changes.
 * Invalid model output is retried once with a note saying what was wrong, then answered with a polite failure.
 */
export type ChatModel = { ready(): boolean; generate(messages: ChatTurn[], onToken: (t: string) => void, tools?: unknown[]): Promise<{ text: string }>; stop?(): void };
export type ActionStatus = 'pending' | 'running' | 'done' | 'denied' | 'undone' | 'failed';
export type Msg =
  | { id: number; role: 'user'; text: string }
  | { id: number; role: 'bot'; text: string; songs?: SongLite[]; follow?: FollowUp[]; streaming?: boolean; tone?: 'error' | 'help'; guide?: Guide }
  | { id: number; role: 'action'; tool: ToolName; summary: string; songs?: SongLite[]; status: ActionStatus; result?: string; undoUntil?: number; auto: boolean; undone?: string };
export type ChatState = { msgs: Msg[]; busy: boolean; temp: TempList | null };

export const POLITE_FAILURE = 'Sorry, I couldn’t work out what to do with that. Try saying it another way, or type / for commands.';
export const NO_MODEL =
  'I didn’t catch that. I understand requests like “play gym”, “skip”, “kuch chill bajao” or “make it dreamy”, and questions like “what effects are there?”. Type / for every command. The chat model (Settings, Ask the jukebox) understands freer sentences.';

/** The streamed answer as a person should see it: no tool-call JSON, no thinking. */
export function visibleText(raw: string): string {
  let s = raw.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, '');
  const cut = s.search(/<[a-z_|/]*$|<\|/);
  if (cut >= 0) s = s.slice(0, cut);
  s = s.replace(/<\|im_end\|>|<\|endoftext\|>/g, '');
  const t = s.trim().replace(/^\(no tool\)\s*/i, '');
  return t.startsWith('{') || /^[a-zA-Z]+\s*\{/.test(t) ? '' : t;
}

export type ChatOpts = { deps: ChatDeps; policy: PolicyStore; model?: () => ChatModel | null; undoMs?: number };

export function createChat({ deps, policy, model = () => null, undoMs = 10_000 }: ChatOpts) {
  let state: ChatState = { msgs: [], busy: false, temp: null };
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  const set = (patch: Partial<ChatState>) => ((state = { ...state, ...patch }), emit());
  let nextId = 1;
  type NewMsg = Msg extends infer M ? (M extends Msg ? Omit<M, 'id'> : never) : never;
  const push = (m: NewMsg) => {
    const id = nextId++;
    set({ msgs: [...state.msgs, { ...m, id } as Msg] });
    return id;
  };
  const patch = (id: number, p: Partial<Msg>) => set({ msgs: state.msgs.map((m) => (m.id === id ? ({ ...m, ...p } as Msg) : m)) });
  const drop = (id: number) => set({ msgs: state.msgs.filter((m) => m.id !== id) });
  const pending = new Map<number, Apply>();
  let undoable: { id: number; back: () => Promise<void | boolean>; timer: ReturnType<typeof setTimeout> } | null = null;
  const history: ChatTurn[] = [];

  function promptContext(): PromptContext {
    const p = deps.player();
    return {
      now: p.current ? { title: p.current.title, artist: p.current.artist, position: p.position, duration: p.duration || p.current.durationMs / 1000 } : null,
      upNext: p.upNext.slice(0, 3).map((t) => t.title),
      playlists: deps.playlists().map((l) => l.name),
      temp: state.temp?.name ?? null,
    };
  }

  type Apply = { apply: () => Promise<string>; undo?: () => void | Promise<void> };
  async function applyChange(id: number, { apply, undo }: Apply) {
    patch(id, { status: 'running' });
    // Only the newest change can be undone.
    if (undoable) {
      clearTimeout(undoable.timer);
      patch(undoable.id, { undoUntil: undefined });
      undoable = null;
    }
    // Playback: the player's exact state before. Sound effects: the plan's own undo (the previous settings).
    const snap = undo ? null : deps.snapshot();
    const back = undo ? async () => void (await undo()) : snap ? () => deps.restore(snap) : null;
    try {
      const result = await apply();
      if (!back) return patch(id, { status: 'done', result });
      const until = deps.now() + undoMs;
      const timer = setTimeout(() => {
        if (undoable?.id === id) (undoable = null), patch(id, { undoUntil: undefined });
      }, undoMs);
      undoable = { id, back, timer };
      patch(id, { status: 'done', result, undoUntil: until });
    } catch (e) {
      patch(id, { status: 'failed', result: e instanceof Error ? e.message : String(e) });
    }
  }

  /** Run validated calls in order (the gate decides for each playback change). */
  async function runCalls(calls: ToolCall[], shown = false) {
    for (const c of calls) {
      let pl;
      try {
        pl = await plan(c, deps, { temp: state.temp, shown });
      } catch (e) {
        push({ role: 'bot', text: `That didn’t work: ${e instanceof Error ? e.message : String(e)}`, tone: 'error' });
        continue;
      }
      if (pl.kind === 'error') push({ role: 'bot', text: pl.text, tone: 'error' });
      else if (pl.kind === 'reply') {
        if (pl.temp !== undefined) set({ temp: pl.temp });
        push({ role: 'bot', text: pl.text, songs: pl.songs, follow: pl.follow });
      } else {
        // Only playback changes can ask; `auto` = a playback change that ran without asking (Always). Sound effects
        // never ask and are not "always allowed" either: they just run, with Undo.
        const pb = changesPlayback(c);
        const ask = pb && mustAsk(policy.get(), pl.tool);
        const id = push({ role: 'action', tool: pl.tool, summary: pl.summary, songs: pl.songs, status: ask ? 'pending' : 'running', auto: pb && !ask, undone: pl.undone });
        const a = { apply: pl.apply, undo: pl.undo };
        if (ask) pending.set(id, a);
        else await applyChange(id, a);
      }
    }
  }

  const summaryOf = (calls: ToolCall[]) => calls.map((c) => `${c.name} ${JSON.stringify(c.args)}`).join(' + ');

  async function viaModel(text: string, m: ChatModel): Promise<ToolCall[] | null> {
    const msgs = buildMessages(promptContext(), text, history);
    const bot = push({ role: 'bot', text: '', streaming: true });
    let raw = '';
    const onTok = (t: string) => {
      raw += t;
      const v = visibleText(raw);
      if (v !== (state.msgs.find((x) => x.id === bot) as { text?: string } | undefined)?.text) patch(bot, { text: v });
    };
    // How it should sound: the small question first; anything it does not answer goes the usual way.
    if (soundTopic(text)) {
      const calls = parseAnswer((await m.generate(buildSoundMessages(text), () => {}, [])).text).calls.filter((c) => c.name === 'tuneSound');
      if (calls.length) {
        drop(bot);
        history.push({ role: 'user', content: text }, { role: 'assistant', content: 'Changed the sound.' });
        return calls.slice(0, 1);
      }
    }
    let r = await m.generate(msgs, onTok);
    let p = parseAnswer(r.text);
    if (p.errors.length) {
      raw = '';
      r = await m.generate([...msgs, { role: 'assistant', content: r.text }, { role: 'user', content: retryNote(p.errors) }], onTok);
      p = parseAnswer(r.text);
    }
    history.push({ role: 'user', content: text });
    if (p.errors.length) {
      patch(bot, { text: POLITE_FAILURE, streaming: false, tone: 'error' });
      history.push({ role: 'assistant', content: '(could not answer)' });
      return null;
    }
    if (p.calls.length) {
      drop(bot);
      history.push({ role: 'assistant', content: summaryOf(p.calls) });
      return p.calls;
    }
    patch(bot, { text: p.text, streaming: false });
    history.push({ role: 'assistant', content: p.text });
    return null;
  }

  return {
    get: () => state,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    /** A message from the user. */
    async send(input: string) {
      const text = input.trim();
      if (!text || state.busy) return;
      push({ role: 'user', text });
      set({ busy: true });
      try {
        const cmd = parseCommand(text);
        if (cmd?.help) {
          const g = cmd.about === undefined ? null : helpAbout(cmd.about);
          if (g) return void push({ role: 'bot', text: g.text, guide: g });
          const known = findCommand(text.slice(1).split(/\s/)[0].toLowerCase());
          const all = cmd.about === undefined ? helpAbout('commands')! : overview();
          push({ role: 'bot', text: cmd.about === undefined ? (known ? `/${known.cmd} needs ${known.arg ?? 'a word after it'}. Type “/${known.cmd} ” to see what can follow. All commands:` : `There is no command ${text.split(/\s/)[0]}. These are all of them:`) : `I have nothing about “${cmd.about}”. This is what I can do:`, guide: all });
          return;
        }
        if (cmd?.own === 'clear') return this.clear();
        if (cmd?.own === 'undo') {
          const id = undoable?.id;
          if (id === undefined || !(await this.undo(id))) push({ role: 'bot', text: id === undefined ? 'Nothing to undo: a change can be taken back for 10 seconds.' : 'That can’t be undone here.' });
          return;
        }
        if (cmd) {
          if (cmd.calls.length) await runCalls(cmd.calls);
          else push({ role: 'bot', text: 'That command needs something after it, like “/play gym”. Type /help.', tone: 'error' });
          return;
        }
        const told = helpFor(text);
        if (told) {
          push({ role: 'bot', text: told.text, guide: told });
          history.push({ role: 'user', content: text }, { role: 'assistant', content: told.text });
          return;
        }
        const m = model();
        const sure = m?.ready() ? uiQuick(text) : null;
        if (sure?.calls.length) {
          // The model sees it in the history as if it had answered.
          history.push({ role: 'user', content: text }, { role: 'assistant', content: summaryOf(sure.calls) });
          return void (await runCalls(sure.calls));
        }
        if (m?.ready()) {
          try {
            const calls = await viaModel(text, m);
            if (calls) await runCalls(calls);
            return;
          } catch (e) {
            // The model failed (lost GPU, out of memory): fall back to the rules, and say so.
            const q = quickParse(text);
            if (q?.calls.length) return void (await runCalls(q.calls));
            return void push({ role: 'bot', text: `The chat model stopped (${e instanceof Error ? e.message : String(e)}). Commands still work: type /help.`, tone: 'error' });
          }
        }
        const q = quickParse(text);
        if (q?.calls.length) return void (await runCalls(q.calls));
        const near = helpFor(text, false);
        if (near) push({ role: 'bot', text: near.text, guide: near });
        else push({ role: 'bot', text: NO_MODEL, tone: 'help', guide: { text: '', sections: [], more: overview().more } });
      } finally {
        set({ busy: false });
      }
    },
    /**
     * The Advanced Effects page's "Describe a sound": only ever changes the sound. "Robot" is enough there, no "make it".
     * `id` = the change, for Undo; without it nothing changed and `text` says why.
     */
    async askSound(input: string): Promise<{ text: string; id?: number }> {
      const text = input.trim();
      if (!text) return { text: '' };
      if (isQuestion(text.toLowerCase())) return { text: 'Say what it should sound like: underwater, robot, cathedral, or “add a phaser”. Questions go to the chat.' };
      if (state.busy) return { text: 'One moment, the last request is still running.' };
      const only = (calls: readonly ToolCall[] | undefined, ...names: ToolCall['name'][]) => (calls?.length && calls.every((c) => names.includes(c.name)) ? [...calls] : null);
      set({ busy: true });
      try {
        // (the sliders' words first: "more bass" and "echo" turn them, the wired effects stay)
        const tuned = (words: string): ToolCall[] | null => {
          const args = tuneIn(words);
          return args && [{ name: 'tuneSound', args } as ToolCall];
        };
        let calls = tuned(text) ?? only(quickParse(text)?.calls, 'tuneSound') ?? only(quickParse(`make it sound ${text}`)?.calls, 'tuneSound') ?? tuned(`more ${text}`) ?? only(quickParse(`add ${text}`)?.calls, 'tuneSound') ?? only(quickParse(text)?.calls, 'setEffect');
        if (calls?.[0].name === 'setEffect' && calls[0].args.preset !== undefined && deps.soundNow().graph) return { text: 'That is one of the ready-made sounds on the Sound card. It would take your wired effects away, so choose it there if you want it.' };
        const m = model();
        if (!calls && m?.ready()) {
          try {
            calls = only(parseAnswer((await m.generate(buildSoundMessages(soundTopic(text) ? text : `make it sound ${text}`), () => {}, [])).text).calls.slice(0, 1), 'tuneSound');
          } catch {
            // (the model stopped: the answer below)
          }
        }
        if (!calls) return { text: `I don’t know that sound${m?.ready() ? '' : ' without the chat model (Settings)'}. Try underwater, robot, cathedral, old game, haunted, or “add a phaser”.` };
        push({ role: 'user', text });
        await runCalls(calls, true);
        const last = state.msgs[state.msgs.length - 1];
        return last?.role === 'action' && last.status === 'done' ? { text: last.result ?? last.summary, id: last.id } : { text: last?.role === 'bot' ? last.text : 'That didn’t work.' };
      } finally {
        set({ busy: false });
      }
    },
    /** The menu under a "/": commands, then what can follow one. */
    suggest: (text: string) =>
      suggest(text, {
        playlists: () => [...deps.playlists(), ...(deps.folders?.() ?? [])].map((p) => p.name),
        filters: () => (deps.filterPresets?.() ?? []).map((f) => f.name),
        songs: (q) => deps.search(q, 8),
        topics: topicHints,
      }),
    /** A button in a reply (Play these, Save, a song's play/queue button): the same gate. */
    async run(call: ToolCall) {
      if (state.busy) return;
      set({ busy: true });
      try {
        await runCalls([call]);
      } finally {
        set({ busy: false });
      }
    },
    async approve(id: number) {
      const apply = pending.get(id);
      if (!apply) return;
      pending.delete(id);
      await applyChange(id, apply);
    },
    /** Approve, and never ask again for this kind of action. */
    async always(id: number) {
      const m = state.msgs.find((x) => x.id === id);
      if (m?.role === 'action') policy.allow(m.tool);
      await this.approve(id);
    },
    deny(id: number) {
      if (!pending.delete(id)) return;
      patch(id, { status: 'denied' });
    },
    /** Undo the latest change (within 10 s): the player goes back exactly to the snapshot (an effect: the previous sound). */
    async undo(id: number) {
      if (!undoable || undoable.id !== id) return false;
      const { back, timer } = undoable;
      clearTimeout(timer);
      undoable = null;
      if ((await back()) === false) return patch(id, { undoUntil: undefined, result: 'This can’t be undone while you are on Remote.' }), false;
      const m = state.msgs.find((x) => x.id === id);
      deps.log('undo', m?.role === 'action' ? m.tool : '');
      patch(id, { status: 'undone', undoUntil: undefined });
      return true;
    },
    stop() {
      model()?.stop?.();
    },
    clear() {
      pending.clear();
      if (undoable) clearTimeout(undoable.timer);
      undoable = null;
      history.length = 0;
      set({ msgs: [], temp: state.temp });
    },
    /** Picker boards: show a scripted conversation through the real tool layer (no model needed). */
    async script(steps: { user: string; calls?: ToolCall[]; reply?: string; stream?: string; approve?: boolean }[], wait = (ms: number) => new Promise((r) => setTimeout(r, ms))) {
      for (const s of steps) {
        push({ role: 'user', text: s.user });
        if (s.reply) push({ role: 'bot', text: s.reply });
        if (s.stream) {
          // What a streamed model reply looks like (boards): words arrive a few at a time.
          const id = push({ role: 'bot', text: '', streaming: true });
          await wait(500);
          const words = s.stream.split(' ');
          for (let i = 1; i <= words.length; i++) {
            patch(id, { text: words.slice(0, i).join(' ') });
            await wait(45);
          }
          patch(id, { streaming: false });
        }
        if (s.calls) await runCalls(s.calls);
        if (s.approve) {
          const last = [...state.msgs].reverse().find((m) => m.role === 'action' && m.status === 'pending');
          if (last) await this.approve(last.id);
        }
      }
    },
  };
}
export type Chat = ReturnType<typeof createChat>;
