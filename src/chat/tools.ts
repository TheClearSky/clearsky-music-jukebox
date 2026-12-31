import { graphActs } from '@/player/graph/effects';
import type { Track } from '@/library/model';
import { formatDuration } from '@/lib/format';
import { SECTION_NAME, sectionAt } from '@/sections/sections';
import type { ChatDeps, ScreenPanel } from './deps';
import { effectName, EFFECT_PRESETS, findPreset } from './effects';
import { fold, meansThis, resolveTarget, type TempList } from './resolve';
import { FLAT, type Sound } from '@/player/sound';
import { changes, knobValue, slides, tune, type Knob, type Tune } from './tune';
import { onWires, wire, wires, wireWords } from './wire';
import { changesPlayback, type ToolCall, type ToolName } from './schema';

/**
 * M8 WP2: one validated call -> a Plan. Read-only and data calls are answered at once ('reply'). Playback calls are
 * resolved FIRST (so the approval card can say exactly what will happen: "Queue 24 songs from Gym after this one?")
 * and come back as 'change' with an `apply` that does exactly that; the engine runs it only after approval.
 */
export type SongLite = { key: string; id: string; title: string; artist: string; ms: number };
export type FollowUp = { label: string; call: ToolCall };
export type Plan =
  | { kind: 'reply'; text: string; songs?: SongLite[]; follow?: FollowUp[]; temp?: TempList | null }
  /** `undo` (sound effects): how Undo puts it back; absent = the player snapshot taken before `apply`. `undone` = what the
   * card says after Undo. */
  | { kind: 'change'; tool: ToolName; summary: string; songs?: SongLite[]; apply: () => Promise<string>; undo?: () => void | Promise<void>; undone?: string }
  | { kind: 'error'; text: string };

/** `shown`: asked on the Advanced Effects page, where the effects are on screen also while they are off. */
export type ToolCtx = { temp: TempList | null; shown?: boolean };

export const lite = (deps: ChatDeps, t: Track): SongLite => ({ key: t.trackKey, id: deps.trackId(t), title: t.title, artist: t.artist, ms: t.durationMs });
const clock = (sec: number) => formatDuration(Math.max(0, sec) * 1000);
const partName = (label: string) => (SECTION_NAME[label as keyof typeof SECTION_NAME] ?? label).toLowerCase();
const quote = (s: string) => `“${s}”`;
const songs = (n: number) => (n === 1 ? '1 song' : `${n} songs`);
const SHOW = 8;
const CHOOSE = 'You are on Remote: choose what to do in the question on screen.';
const TO_MIX = 'You are on Remote: this goes to the remote mix.';
const OTHERS_SOUND = { kind: 'reply', text: 'This song plays with the sound of the person who added it, so I left yours alone. Ask again on a song you added, or on Local.' } as const;

function nameFor(args: { song?: string; artist?: string; playlist?: string; mood?: string; like?: string; query?: string }, label: string): string {
  const base = args.mood ?? args.artist ?? args.playlist ?? args.query ?? label;
  const t = base.trim().replace(/^\w/, (c) => c.toUpperCase());
  return /mix$/i.test(t) ? t : `${t} mix`;
}

export async function plan(call: ToolCall, deps: ChatDeps, ctx: ToolCtx): Promise<Plan> {
  const p = deps.player();
  switch (call.name) {
    /* ---------------- read ---------------- */
    case 'nowPlaying': {
      if (!p.current) return { kind: 'reply', text: 'Nothing is playing right now.' };
      const next = p.upNext.slice(0, 3);
      return {
        kind: 'reply',
        text: `${p.playing ? 'Playing' : 'Paused on'} ${quote(p.current.title)} by ${p.current.artist}, ${clock(p.position)} of ${clock(p.duration || p.current.durationMs / 1000)}, from ${quote(p.listLabel)}.${
          next.length ? ` Next: ${next.map((t) => quote(t.title)).join(', ')}.` : ' Nothing is queued after it.'
        }`,
      };
    }
    case 'searchLibrary': {
      const hits = deps.search(call.args.query, 50);
      if (!hits.length) return { kind: 'reply', text: `No songs match ${quote(call.args.query)}.` };
      return { kind: 'reply', text: `${songs(hits.length)} for ${quote(call.args.query)}${hits.length > SHOW ? `, the first ${SHOW}` : ''}:`, songs: hits.slice(0, SHOW).map((t) => lite(deps, t)) };
    }
    case 'listPlaylists': {
      const lists = deps.playlists();
      const liked = deps.likes().size;
      const parts = [...lists.map((l) => `${l.name} (${l.items.length})`), `Liked songs (${liked})`, ...(ctx.temp ? [`${ctx.temp.name} (temporary, ${ctx.temp.keys.length})`] : [])];
      return { kind: 'reply', text: lists.length ? `Your playlists: ${parts.join(', ')}.` : `No playlists yet. Liked songs has ${songs(liked)}.${ctx.temp ? ` Temporary: ${ctx.temp.name}.` : ''}` };
    }
    case 'similarTo': {
      const r = await resolveTarget({ like: call.args.song ?? 'this' }, deps, ctx.temp);
      if (!r.ok) return { kind: 'error', text: r.error };
      return {
        kind: 'reply',
        text: `${r.r.label.replace(/^Like /, 'Songs like ')}:`,
        songs: r.r.songs.slice(0, SHOW).map((t) => lite(deps, t)),
        follow: [{ label: 'Play these', call: { name: 'playNow', args: { like: call.args.song ?? 'this' } } }],
      };
    }
    case 'openPlaylist': {
      const r = await resolveTarget({ playlist: call.args.playlist }, deps, ctx.temp);
      if (!r.ok || (r.r.kind !== 'playlist' && r.r.kind !== 'temp')) return { kind: 'error', text: `You have no playlist called ${quote(call.args.playlist)}.` };
      if (r.r.kind === 'temp')
        return { kind: 'reply', text: `${r.r.label} is a temporary playlist (${songs(r.r.songs.length)}):`, songs: r.r.songs.slice(0, SHOW).map((t) => lite(deps, t)) };
      deps.openPlaylist(r.r.playlistId!, r.r.label);
      deps.log('openPlaylist', r.r.label);
      return { kind: 'reply', text: `Opened ${r.r.label} (${songs(r.r.songs.length)}).` };
    }

    /* ---------------- data ---------------- */
    case 'makePlaylist': {
      const { name, ...target } = call.args;
      const r = await resolveTarget(target, deps, ctx.temp);
      if (!r.ok) return { kind: 'error', text: r.error };
      const list: TempList = { name: name ?? nameFor(target, r.r.label), keys: r.r.songs.map((t) => t.trackKey) };
      deps.log('makePlaylist', `${list.name} (${list.keys.length})`);
      return {
        kind: 'reply',
        temp: list,
        text: `Made a temporary playlist ${quote(list.name)} with ${songs(list.keys.length)}. It isn’t saved yet.`,
        songs: r.r.songs.slice(0, SHOW).map((t) => lite(deps, t)),
        follow: [
          { label: 'Play it', call: { name: 'playNow', args: { playlist: list.name } } },
          { label: 'Play next', call: { name: 'queueNext', args: { playlist: list.name, at: 'next' } } },
          { label: 'Save', call: { name: 'savePlaylist', args: {} } },
        ],
      };
    }
    case 'savePlaylist': {
      if (call.args.from) {
        // M11 WP1 "save this queue as <name>" / "save everything this session".
        if (!deps.saveQueue) return { kind: 'error', text: 'Saving the queue isn’t available here.' };
        const saved = await deps.saveQueue(call.args.from === 'session' ? 'session' : 'rest', call.args.name);
        if (!saved) return { kind: 'reply', text: 'Nothing is in the queue to save yet.' };
        deps.log('savePlaylist', `${saved.name} (${saved.count}, ${call.args.from})`);
        return {
          kind: 'reply',
          text: `Saved ${quote(saved.name)} to your playlists (${songs(saved.count)}, ${call.args.from === 'session' ? 'everything this listening session' : 'the rest of the queue'}).`,
          follow: [{ label: 'Open it', call: { name: 'openPlaylist', args: { playlist: saved.name } } }],
        };
      }
      if (!ctx.temp) return { kind: 'error', text: 'There is no temporary playlist to save yet. Ask me to make one first.' };
      const name = call.args.name ?? ctx.temp.name;
      const saved = await deps.savePlaylist(name, ctx.temp.keys);
      deps.log('savePlaylist', `${saved.name} (${ctx.temp.keys.length})`);
      return { kind: 'reply', temp: { ...ctx.temp, name: saved.name }, text: `Saved ${quote(saved.name)} to your playlists (${songs(ctx.temp.keys.length)}).` };
    }

    /* ---------------- playback (approval gate) ---------------- */
    case 'playNow':
    case 'queueNext':
    case 'replaceQueue': {
      const r = await resolveTarget(call.args, deps, ctx.temp);
      if (!r.ok) return { kind: 'error', text: r.error };
      const { songs: list, label, origin, kind, shuffle } = r.r;
      const ids = list.map((t) => deps.trackId(t));
      const what = kind === 'song' ? `${quote(list[0].title)} by ${list[0].artist}` : `${label} (${songs(list.length)})`;
      const shown = list.slice(0, SHOW).map((t) => lite(deps, t));
      if (call.name === 'playNow') {
        if (kind === 'song' && p.current && deps.trackId(p.current) === ids[0]) return { kind: 'reply', text: `${quote(list[0].title)} is already playing.` };
        return {
          kind: 'change', tool: 'playNow', songs: kind === 'song' ? undefined : shown,
          summary: `Play ${what} now?`,
          apply: async () => {
            const r = kind === 'song' && p.current ? await deps.playOne(ids[0]) : await deps.playList(ids, { label, origin, shuffle });
            deps.log('playNow', what);
            return r?.asked ? CHOOSE : r?.remote ? TO_MIX : `Playing ${what}.`;
          },
        };
      }
      if (call.name === 'queueNext') {
        const next = call.args.at !== 'end';
        if (!p.current) {
          return {
            kind: 'change', tool: 'queueNext', songs: shown, summary: `Nothing is playing: play ${what} now?`,
            apply: async () => {
              const r = await deps.playList(ids, { label, origin, shuffle });
              deps.log('queueNext', `${what} (played: nothing was playing)`);
              return r?.asked ? CHOOSE : r?.remote ? TO_MIX : `Playing ${what}.`;
            },
          };
        }
        return {
          kind: 'change', tool: 'queueNext', songs: kind === 'song' ? undefined : shown,
          summary: next ? `Queue ${what} after this song?` : `Add ${what} to the end of the queue?`,
          apply: async () => (deps.queue(shuffle && kind !== 'playlist' ? shuffled(ids, deps.now()) : ids, next), deps.log('queueNext', `${what}, ${next ? 'next' : 'end'}`), p.remote ? `You are on Remote: ${what} ${next ? 'plays next there' : 'goes to the end of the remote queue'}, if the session allows it.` : next ? `Queued ${what} after this song.` : `Added ${what} to the end of the queue.`),
        };
      }
      return {
        kind: 'change', tool: 'replaceQueue', songs: shown,
        summary: p.current && p.remote ? `Add ${what} to the end of the remote queue? What waits there stays.` : p.current ? `Replace everything coming up with ${what}? ${quote(p.current.title)} keeps playing.` : `Play ${what} now?`,
        apply: async () => {
          const r = p.current ? await deps.replaceUpcoming(shuffle ? shuffled(ids, deps.now()) : ids, { label, origin }) : await deps.playList(ids, { label, origin, shuffle });
          deps.log('replaceQueue', what);
          if (r?.asked) return CHOOSE;
          if (r?.remote) return p.current ? 'You are on Remote: these songs go to the end of the remote queue, and what waits there stays.' : TO_MIX;
          return p.current ? `Coming up now: ${what}.` : `Playing ${what}.`;
        },
      };
    }
    case 'seek': {
      if (!p.current) return { kind: 'error', text: 'Nothing is playing, so there is nothing to jump in.' };
      const dur = p.duration || p.current.durationMs / 1000;
      let to: number;
      let what: string;
      if (call.args.step) {
        // By section (M9): the same sections the seek bar shows (runs merged); a tap on one there jumps to its start too.
        const secs = await deps.sections(p.current.trackKey).catch(() => null);
        if (!secs || !secs.length) return { kind: 'error', text: `I don’t know this song’s parts yet (it is being analysed). Try a time instead, like “go to 1:30”.` };
        const cur = sectionAt(secs, p.position)!;
        const i = secs.indexOf(cur);
        const step = call.args.step;
        if (step === 'next') {
          const nx = secs[i + 1];
          if (!nx) return { kind: 'error', text: `This is the last part of the song (the ${partName(cur.label)}). Say “skip” for the next song.` };
          to = nx.start;
          what = `the next section, the ${partName(nx.label)} (${clock(to)})`;
        } else if (step === 'previous' && i > 0) {
          to = secs[i - 1].start;
          what = `the previous section, the ${partName(secs[i - 1].label)} (${clock(to)})`;
        } else {
          // "restart", or "previous" in the first section: the start of the one playing.
          to = cur.start;
          what = `the start of this ${partName(cur.label)} (${clock(to)})`;
        }
      } else if (call.args.section) {
        const secs = await deps.sections(p.current.trackKey).catch(() => null);
        if (!secs || !secs.length) return { kind: 'error', text: `I don’t know this song’s parts yet (it is being analysed). Try a time instead, like “go to 1:30”.` };
        const hook = call.args.section === 'hook' ? await deps.hook?.(p.current.trackKey).catch(() => null) : null;
        // (no hook it is sure of: the chorus, and it says so)
        const want = call.args.section === 'hook' ? 'chorus' : call.args.section;
        // The next one after where we are, else the first.
        const all = secs.filter((s) => s.label === want);
        const hit = typeof hook === 'number' ? { start: hook, label: 'hook' } : (all.find((s) => s.start > p.position + 1) ?? all[0]);
        if (!hit) return { kind: 'error', text: `This song has no ${partName(call.args.section)} that I can find.` };
        to = hit.start;
        what = `the ${partName(hit.label)} (${clock(to)})`;
      } else if (call.args.by !== undefined) {
        to = p.position + call.args.by;
        what = call.args.by >= 0 ? `${Math.round(call.args.by)} s ahead (${clock(Math.min(to, dur))})` : `${Math.round(-call.args.by)} s back (${clock(Math.max(0, to))})`;
      } else {
        to = call.args.seconds!;
        what = clock(to);
      }
      to = Math.max(0, Math.min(to, Math.max(0, dur - 1)));
      return { kind: 'change', tool: 'seek', summary: `Jump to ${what}?`, apply: async () => (deps.seek(to), deps.log('seek', clock(to)), `Jumped to ${what}.`) };
    }
    case 'startRadio': {
      const seed = call.args.song && !meansThis(call.args.song) ? (await resolveTarget({ song: call.args.song }, deps, ctx.temp)) : null;
      if (seed && !seed.ok) return { kind: 'error', text: seed.error };
      const t = seed && seed.ok ? seed.r.songs[0] : p.current;
      if (!t) return { kind: 'error', text: 'Nothing is playing. Tell me a song to start the radio from.' };
      return {
        kind: 'change', tool: 'startRadio', summary: `Start a radio from ${quote(t.title)}? It replaces what is coming up.`,
        apply: async () => {
          const r = await deps.radio(t.trackKey);
          deps.log('startRadio', t.title);
          if (r.asked) return CHOOSE;
          if (r.remote) return TO_MIX;
          return r.songs ? `${r.label}: ${songs(r.songs)} to start, more added as it plays.` : `${r.label} started; songs join as the library is measured.`;
        },
      };
    }
    case 'control': {
      const a = call.args.action;
      if (a === 'pause' || a === 'resume') {
        if (!p.current) return { kind: 'reply', text: 'Nothing is playing.' };
        if ((a === 'pause') === !p.playing) return { kind: 'reply', text: a === 'pause' ? 'It’s already paused.' : 'It’s already playing.' };
        await deps.control(a);
        deps.log('control', a);
        return { kind: 'reply', text: a === 'pause' ? 'Paused.' : `Playing ${quote(p.current.title)}.` };
      }
      if (!p.current) return { kind: 'error', text: 'Nothing is playing.' };
      const next = p.upNext[0];
      return {
        kind: 'change', tool: 'control',
        summary: a === 'next' ? (next ? `Skip to ${quote(next.title)}${p.remote ? ', for everyone' : ''}?` : 'Skip this song? Nothing is queued after it.') : 'Go back to the previous song?',
        apply: async () => (await deps.control(a), deps.log('control', a), a === 'next' ? 'Skipped.' : 'Went back.'),
      };
    }

    /* ---------------- mute (no approval, undoable like an effect) ---------------- */
    case 'mute': {
      const was = deps.muted();
      const want = call.args.muted;
      if (want === was) return { kind: 'reply', text: want ? 'It’s already muted. Say “unmute” to bring the sound back.' : deps.volume() > 0 ? 'The sound is already on.' : 'The sound isn’t muted, but the volume is at 0: turn it up with the volume slider.' };
      return {
        kind: 'change', tool: 'mute', summary: want ? 'Mute' : 'Unmute',
        undo: () => deps.setMuted(was),
        undone: was ? 'Undone: muted again.' : 'Undone: the sound is back on.',
        apply: async () => (deps.setMuted(want), deps.log('mute', want ? 'on' : 'off'), want ? 'Muted. Say “unmute” to bring the sound back.' : `Unmuted (volume ${Math.round(deps.volume() * 100)} %).`),
      };
    }

    /* ---------------- the screen (run at once, no approval) ---------------- */
    case 'applyFilters': {
      // M11 WP3 (2026-12-13: "save filters as a preset that i can just apply next time directly"): "apply my gym filters".
      if (!deps.filterPresets || !deps.applyPreset) return { kind: 'error', text: 'Saved filters aren’t available here.' };
      const list = deps.filterPresets();
      if (!list.length) return { kind: 'reply', text: 'You have no saved filters yet. Pick filters on Songs, then “Save these filters”.' };
      const names = list.map((x) => x.name).join(', ');
      if (!call.args.preset) return { kind: 'reply', text: `Your saved filters: ${names}.` };
      const hit = findPresetByName(list, call.args.preset);
      if (!hit) return { kind: 'error', text: `You have no saved filters called ${quote(call.args.preset)}. Yours: ${names}.` };
      deps.applyPreset(hit.id);
      deps.log('applyFilters', hit.name);
      return { kind: 'reply', text: `Showing your ${quote(hit.name)} filters on Songs.` };
    }
    case 'panel': {
      if (call.args.panel === 'all') {
        const open = CLOSABLE.filter((x) => deps.panelOpen(x));
        deps.closeAll();
        deps.log('panel', 'close all');
        return { kind: 'reply', text: open.length ? `Closed ${andList(open.map((x) => PANEL_TEXT[x]))}.` : 'Nothing was open.' };
      }
      const x = call.args.panel;
      const was = deps.panelOpen(x);
      const want = call.args.action === 'toggle' ? !was : call.args.action === 'open';
      deps.setPanel(x, want);
      deps.log('panel', `${x} ${want ? 'open' : 'close'}`);
      return { kind: 'reply', text: panelReply(x, want, was === want, deps, ctx) };
    }

    /* ---------------- sound effects (no approval, undoable) ---------------- */
    case 'tuneSound': {
      if (deps.soundIsOthers?.()) return OTHERS_SOUND;
      const cur = deps.effect();
      const before = deps.soundSnapshot();
      const from = deps.soundNow();
      const heard = from.on || ctx.shown ? from : FLAT;
      const args = toWires(call.args as Tune, heard);
      // (only wires: the sliders and the preset's name stay)
      const base = slides(args) ? tune(ctx.shown ? { ...from, on: true } : from, args) : { ...heard, on: true };
      const w = wires(args) ? wire(heard.graph, args) : null;
      const to = w ? { ...base, graph: w.graph } : base;
      const wired = w ? wireWords(heard.graph, w.graph, args) : [];
      if (w && (w.full || (!wired.length && !slides(args)))) return { kind: 'reply', text: w.full ? 'No more effects fit. Remove one first, on the Advanced Effects page.' : [...(args.add ?? []), ...(args.ease ?? [])].some((t) => heard.graph?.nodes.some((n) => n.t === t)) ? 'That effect is already as far as it goes.' : 'That effect isn’t wired, so there is nothing to change.' };
      const what = [...wired, ...changes(heard, to)];
      if (!what.length && (from.on || !call.args.feel?.length)) return { kind: 'reply', text: from.on ? 'The sound is already like that.' : 'Effects are off: this is the original sound.' };
      const feel = args.feel?.join(' + '), slid = what.slice(wired.length).join(', ');
      const text = `Sound: ${[...wired, ...(feel && slid ? [`${feel} (${slid})`] : slid ? [slid] : [])].join(', ')}.${wired.length && w?.graph ? ' Open Advanced Effects on the Sound card to change it.' : ''}`;
      const short = text.replace(/\.( Open .*)?$/, '');
      return {
        kind: 'change', tool: 'tuneSound', summary: short, undo: () => deps.restoreSound(before), undone: `Undone: back to ${cur.on ? soundName(deps) : 'effects off'}.`,
        apply: async () => (deps.tuneSound(to), deps.log('tuneSound', short.slice(7)), text),
      };
    }
    case 'setEffect': {
      if (deps.soundIsOthers?.()) return OTHERS_SOUND;
      const cur = deps.effect();
      const own = graphActs(deps.soundNow().graph);
      const nowName = soundName(deps);
      const before = deps.soundSnapshot();
      const undo = () => deps.restoreSound(before);
      const undone = `Undone: back to ${cur.on ? nowName : 'effects off'}.`;
      if (call.args.preset === undefined) {
        const on = call.args.on!;
        if (on === cur.on) return { kind: 'reply', text: on ? `Effects are already on (${nowName}).` : 'Effects are already off: this is the original sound.' };
        return {
          kind: 'change', tool: 'setEffect', summary: on ? 'Effects on' : 'Effects off', undo, undone,
          apply: async () => (deps.setEffect({ on }), deps.log('setEffect', on ? 'on' : 'off'), on ? `Effects on: ${nowName}.` : 'Effects off: the original sound.'),
        };
      }
      const p = findPreset(call.args.preset);
      if (!p) return { kind: 'error', text: `I don’t know an effect called ${quote(call.args.preset)}. The presets: ${EFFECT_PRESETS.map((e) => e.name).join(', ')}.` };
      if (cur.preset === p.id && cur.on && !own) return { kind: 'reply', text: p.id === 'flat' ? 'The sound is already Flat (no effects).' : `${p.name} is already on.` };
      return {
        kind: 'change', tool: 'setEffect', summary: `Effect: ${p.name}`, undo, undone,
        apply: async () => (deps.setEffect({ preset: p.id }), deps.log('setEffect', p.name), p.id === 'flat' ? 'Effect: Flat. The sound is back to the original.' : `Effect: ${p.name}.`),
      };
    }
  }
}

/** A saved filter preset by the words used: the exact name, then a name starting with them, then one holding them
 * ("gym" finds "Gym", "Gym evenings"; "my gym filters" was already trimmed to "gym" by the rules). */
export function findPresetByName<T extends { name: string }>(list: readonly T[], words: string): T | null {
  const w = fold(words).replace(/\b(my|the|saved|filters?|preset|presets)\b/g, ' ').replace(/\s+/g, ' ').trim() || fold(words);
  return list.find((p) => fold(p.name) === w) ?? list.find((p) => fold(p.name).startsWith(w)) ?? list.find((p) => w.length >= 3 && fold(p.name).includes(w)) ?? null;
}

/** What "close everything" checks (sections is a setting, and a tab is not a popover). */
const CLOSABLE: ScreenPanel[] = ['lyrics', 'queue', 'sound', 'nowPlaying'];
const PANEL_TEXT: Record<ScreenPanel, string> = { lyrics: 'the lyrics', queue: 'the queue', sound: 'Sound', nowPlaying: 'Now Playing', playlists: 'Playlists', sections: 'song sections' };
const andList = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** "Remove the echo" with the echo slider at 0: it is the wired echo that is meant. */
function toWires(a: Tune, heard: Sound): Tune {
  const out: Tune = { ...a };
  const wired = (k: Knob) => (knobValue(heard, k) === 0 ? onWires(heard.graph, k) : []);
  for (const k of ['reverb', 'echo', 'grit'] as const) {
    const at = wired(k);
    if (!at.length) continue;
    if (a[k] === 0) (delete out[k], (out.remove = [...(out.remove ?? []), ...at]));
    if (a.less?.includes(k)) ((out.less = out.less?.filter((x) => x !== k)), (out.ease = [...(out.ease ?? []), ...at]));
  }
  return out;
}

/** What is on: the preset, the wired effects, or both. */
function soundName(deps: ChatDeps): string {
  const { preset } = deps.effect(), g = deps.soundNow().graph;
  const wired = graphActs(g) ? (g.name ?? 'your wired effects') : null;
  return !wired ? effectName(preset) : preset === 'flat' ? wired : `${effectName(preset)} and ${wired}`;
}

function panelReply(x: ScreenPanel, open: boolean, already: boolean, deps: ChatDeps, ctx: ToolCtx): string {
  if (x === 'sections') return open ? (already ? 'Song sections are already on the seek bar.' : 'Song sections are on the seek bar.') : already ? 'Song sections are already hidden.' : 'Song sections hidden.';
  if (x === 'playlists') {
    if (!open) return 'Back to Songs.';
    const lists = deps.playlists();
    const names = [...lists.map((l) => `${l.name} (${l.items.length})`), `Liked songs (${deps.likes().size})`, ...(ctx.temp ? [`${ctx.temp.name} (temporary)`] : [])];
    return `Opened Playlists: ${names.join(', ')}.`;
  }
  const name = PANEL_TEXT[x];
  const cap = name[0].toUpperCase() + name.slice(1);
  if (!open) return already ? `${cap} ${x === 'lyrics' ? 'aren’t' : 'isn’t'} open.` : `Closed ${name}.`;
  let extra = '';
  if (x === 'queue') {
    const next = deps.player().upNext.slice(0, 3);
    extra = next.length ? ` Next: ${next.map((t) => quote(t.title)).join(', ')}.` : ' Nothing is queued after this song.';
  } else if (x === 'sound') {
    const e = deps.effect();
    extra = e.on ? ` Effect: ${soundName(deps)}.` : ' Effects are off.';
  } else if (x === 'lyrics' && !deps.player().current) extra = ' Play a song to see its lyrics.';
  return `${already ? `${cap} ${x === 'lyrics' ? 'are' : 'is'} already open.` : `Opened ${name}.`}${extra}`;
}

/** A stable shuffle for mood/artist lists queued (seeded by the clock: Undo restores the queue, not the order). */
function shuffled(ids: string[], seed: number): string[] {
  const out = [...ids];
  let a = seed >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    a = (a * 1664525 + 1013904223) >>> 0;
    const j = a % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export { changesPlayback, fold };
