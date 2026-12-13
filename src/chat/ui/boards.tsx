import { useEffect, useLayoutEffect, type ReactNode } from 'react';
import { libraryStore } from '@/library/store';
import { collections } from '@/collections/collections';
import { playerStore } from '@/player/player';
import type { BarAddon } from '@/proto/bar';
import { ProtoA3 } from '@/proto/ProtoA3';
import { lyricsShellProps } from '@/lyrics/boards';
import type { LyricsLook, SheetSkin } from '@/lyrics/LyricsViews';
import { sectionsAddon } from '@/sections/loading';
import { demoStore, startDemo, stopDemo } from '@/sections/demo';
import { browserDeps } from '../browserDeps';
import { createChat, type Chat } from '../engine';
import { createPolicyStore } from '../gate';
import type { ToolCall } from '../schema';
import { chatBoard } from '../session';
import { ChatProvider, chatShellPieces, chatUi, type ChatLook } from './ChatViews';

/**
 * M8 WP3 picker round m8r1: the app exactly as App.tsx builds it (same ProtoA3 props, sections ribbon, lyrics look),
 * plus one chat look. Reviewable without a downloaded model: a scripted conversation runs through the REAL tool layer
 * (your library, your playlists, real approval cards). The board's chat always asks before changing playback (its own
 * policy, never your Settings) and never approves by itself: press Approve to see the change and its Undo.
 */
let board: Chat | null = null;
function boardChat(): Chat {
  return (board ??= createChat({ deps: browserDeps, policy: createPolicyStore(null, () => 'ask'), model: () => null }));
}

/** The App's ProtoA3 props with a chat look merged in (App.tsx uses this too). `sheet` (M4-R3): the lyrics sheet's skin
 * and whether it opens as a popover; absent = the m4r1 side sheet, as before. */
export function chatShellProps(chat: ChatLook | null, lyrics: LyricsLook, base: BarAddon, sheet?: { skin?: SheetSkin; pop?: boolean }) {
  const l = lyricsShellProps(lyrics, base, sheet?.skin, sheet?.pop);
  if (!chat) return l;
  const c = chatShellPieces(chat);
  return {
    ...l,
    barAddon: { ...l.barAddon, aside: <>{l.barAddon.aside}{c.barAside}</> } satisfies BarAddon,
    rootAddon: <>{l.rootAddon}{c.rootAddon}</>,
    cardAddon: c.cardAddon as ReactNode,
  };
}

function demoSteps(): { user: string; calls?: ToolCall[]; stream?: string }[] {
  const tracks = libraryStore.get().tracks;
  const count = new Map<string, number>();
  for (const t of tracks) count.set(t.artist, (count.get(t.artist) ?? 0) + 1);
  const artist = [...count.entries()].filter(([a]) => a && !/unknown/i.test(a)).sort((a, b) => b[1] - a[1])[0]?.[0];
  const lists = collections().get().playlists;
  return [
    { user: 'what’s playing?', calls: [{ name: 'nowPlaying', args: {} }] },
    ...(artist ? [{ user: `make a playlist of ${artist}`, calls: [{ name: 'makePlaylist', args: { artist } } as ToolCall] }] : []),
    { user: 'thanks!', stream: artist ? 'Any time. Say “play it”, or press Play it above, when you want to hear it.' : 'Any time. Tell me what you want to hear.' },
    lists.length
      ? { user: `play my ${lists[0].name} playlist next`, calls: [{ name: 'queueNext', args: { playlist: lists[0].name, at: 'next' } } as ToolCall] }
      : { user: 'kuch chill bajao', calls: [{ name: 'playNow', args: { mood: 'chill' } } as ToolCall] },
  ];
}

let ran = false;
/** Start (or with fresh, restart) the scripted demo conversation. */
export async function runDemo(fresh = false) {
  const c = boardChat();
  if (fresh) c.clear();
  else if (ran) return;
  ran = true;
  chatUi.set(true);
  await c.script(demoSteps());
}

export function ChatBoardShell({ look }: { look: ChatLook }) {
  useLayoutEffect(() => {
    chatBoard.set(true);
    chatUi.set(true);
    return () => (chatBoard.set(false), chatUi.set(false));
  }, [look]);
  useEffect(() => {
    // After the library and collections are loaded (a fresh page opens the board directly).
    let stop = false;
    const tryRun = () => {
      if (stop) return;
      if (libraryStore.get().ready && collections().get().ready) void runDemo();
      else setTimeout(tryRun, 300);
    };
    void collections().load();
    tryRun();
    return () => void (stop = true);
  }, []);
  return (
    <ChatProvider chat={boardChat()}>
      <ProtoA3 mode="tokens" sentence="paper" soundVariant="final" square stageVariant="j" {...chatShellProps(look, 'a', sectionsAddon('e'))} />
    </ChatProvider>
  );
}

/** Picker header for round m8r1: a silent demo song plays (so “what’s playing” has an answer); replay the demo. */
export function ChatDemoTools() {
  useEffect(() => {
    if (!playerStore.get().playing && !demoStore.get().id) void startDemo('demo-1', { at: 36 });
    return () => stopDemo();
  }, []);
  return (
    <span className="flex items-center gap-2 text-xs text-paper">
      <button type="button" onClick={() => void runDemo(true)} className="rounded-md border border-violet-300/40 px-2 py-1 hover:border-paper focus-visible:outline-2 focus-visible:outline-crystal">
        Replay the demo chat
      </button>
      <button type="button" onClick={() => (boardChat().clear(), chatUi.set(true))} className="rounded-md border border-violet-300/40 px-2 py-1 hover:border-paper focus-visible:outline-2 focus-visible:outline-crystal">
        Empty chat
      </button>
    </span>
  );
}
