import { useSyncExternalStore } from 'react';
import { models } from '@/models/manager';
import { prefs } from '@/prefs/prefs';
import { browserDeps } from './browserDeps';
import { createChat, type Chat, type ChatModel } from './engine';
import { policy } from './gate';
import { chatModelSupport, generate, releaseModel, stopGenerating } from './llm';
import { CHAT_MODEL } from './model';

/**
 * M8: the app's one chat session (the conversation survives closing and reopening the panel) and the model behind it.
 * The model is used only when Chat is on in Settings, its files are downloaded (after the size was shown), and this
 * device has WebGPU; otherwise the chat runs on typed commands and the plain-words rules.
 */
const appModel: ChatModel = {
  ready: () => prefs.get().chat && models().isReady(CHAT_MODEL.id) && chatModelSupport().ok,
  generate: (messages, onToken, tools) => generate(messages, onToken, undefined, undefined, tools),
  stop: stopGenerating,
};

let chat: Chat | null = null;
export function appChat(): Chat {
  return (chat ??= createChat({ deps: browserDeps, policy: policy(), model: () => appModel }));
}
export function useChat() {
  const c = appChat();
  return useSyncExternalStore(c.subscribe, c.get);
}

/* ---------------- who sees the chat ---------------- */

/** Picker boards show the chat without turning the Settings switch on (nothing downloads either way). */
let board = false;
const boardListeners = new Set<() => void>();
export const chatBoard = {
  set(v: boolean) {
    board = v;
    boardListeners.forEach((l) => l());
  },
  get: () => board,
  subscribe: (l: () => void) => (boardListeners.add(l), () => void boardListeners.delete(l)),
};
/** Is the chat shown? Only while Chat is on in Settings (or on a picker board). */
export function useChatVisible(): boolean {
  const on = useSyncExternalStore(prefs.subscribe, () => prefs.get().chat);
  const b = useSyncExternalStore(chatBoard.subscribe, chatBoard.get);
  return on || b;
}

// Turning Chat off frees the GPU memory the model holds.
if (typeof window !== 'undefined') {
  let was = prefs.get().chat;
  prefs.subscribe(() => {
    const on = prefs.get().chat;
    if (was && !on) releaseModel();
    was = on;
  });
}
