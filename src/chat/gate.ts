import { prefs } from '@/prefs/prefs';
import type { ToolName } from './schema';

/**
 * M8 approval gate policy (Q4b: "Things that disrupt data like current song/live queue should ask for approval,
 * but can be set to always approve, no approval needed"). Two levels:
 *   Settings "Changes to what is playing": Ask me (default) | Always allow  (prefs.chatApproval)
 *   per action "Always" on an approval card: that action stops asking (kept in this browser; Settings can reset it)
 */
export type Policy = { mode: 'ask' | 'always'; always: ReadonlySet<ToolName> };
export type PolicyStore = { get(): Policy; allow(tool: ToolName): void; reset(): void; subscribe(l: () => void): () => void };

const KEY = 'clearsky-music-jukebox-chat-always-v1';

export function createPolicyStore(storage: Pick<Storage, 'getItem' | 'setItem'> | null, mode: () => 'ask' | 'always', onMode?: (l: () => void) => () => void): PolicyStore {
  const read = (): Set<ToolName> => {
    try {
      const v = JSON.parse(storage?.getItem(KEY) ?? '[]');
      return new Set(Array.isArray(v) ? v.filter((x): x is ToolName => typeof x === 'string') : []);
    } catch {
      return new Set();
    }
  };
  let always = read();
  let snap: Policy = { mode: mode(), always };
  const listeners = new Set<() => void>();
  const emit = () => {
    snap = { mode: mode(), always };
    listeners.forEach((l) => l());
  };
  onMode?.(emit);
  return {
    get: () => (snap.mode === mode() ? snap : (snap = { mode: mode(), always })),
    allow(tool) {
      always = new Set([...always, tool]);
      storage?.setItem(KEY, JSON.stringify([...always]));
      emit();
    },
    reset() {
      always = new Set();
      storage?.setItem(KEY, '[]');
      emit();
    },
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}

/** Must this playback change wait for the user? */
export const mustAsk = (p: Policy, tool: ToolName) => p.mode === 'ask' && !p.always.has(tool);

let shared: PolicyStore | null = null;
export function policy(): PolicyStore {
  return (shared ??= createPolicyStore(typeof localStorage === 'undefined' ? null : localStorage, () => prefs.get().chatApproval, (l) => prefs.subscribe(l)));
}

export const ACTION_NAME: Partial<Record<ToolName, string>> = {
  playNow: 'Play now', queueNext: 'Queue', replaceQueue: 'Replace the queue', seek: 'Seek', startRadio: 'Start a radio', control: 'Skip / back',
  setEffect: 'Sound', tuneSound: 'Sound', mute: 'Sound',
};
