import { CHAT_MODEL, type ChatCandidate } from './model';
import { TOOLS_FOR_MODEL, type ChatTurn } from './prompt';
import type { LlmModelRef, LlmReply, LlmRequest } from './llm.worker';

/**
 * M8 WP4: the page side of the chat model worker. `generate` streams tokens and resolves with the whole answer and
 * its timing. The worker stays loaded while the chat is used (a few seconds to load from the cache otherwise) and is
 * released when Chat is turned off.
 */
export type LlmResult = { text: string; loadMs: number; firstTokenMs: number; totalMs: number; promptTokens: number; newTokens: number };

export const refOf = (c: ChatCandidate): LlmModelRef => ({ repo: c.repo!, revision: c.revision!, dtype: c.dtype, thinking: c.thinking });

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, (r: LlmReply) => void>();
function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./llm.worker.ts', import.meta.url), { type: 'module', name: 'chat-model' });
  worker.onmessage = (e: MessageEvent<LlmReply>) => waiting.get(e.data.id)?.(e.data);
  worker.onerror = (e) => {
    for (const [id, cb] of waiting) cb({ id, type: 'error', message: e.message || 'the chat model stopped (out of memory?)', blocked: [] });
    waiting.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

type NoId<T> = T extends unknown ? Omit<T, 'id'> : never;
function ask(req: NoId<LlmRequest>, onToken?: (t: string) => void): Promise<LlmReply> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, (r) => {
      if (r.type === 'token') return onToken?.(r.text);
      waiting.delete(id);
      if (r.type === 'error') reject(new Error(r.blocked.length ? `missing model files (${r.blocked.map((u) => u.split('/').pop()).join(', ')})` : r.message));
      else resolve(r);
    });
    getWorker().postMessage({ ...req, id } as LlmRequest);
  });
}

export async function loadModel(c: ChatCandidate = CHAT_MODEL): Promise<number> {
  const r = await ask({ type: 'load', model: refOf(c) });
  return r.type === 'loaded' ? r.loadMs : 0;
}

export async function generate(messages: ChatTurn[], onToken?: (t: string) => void, c: ChatCandidate = CHAT_MODEL, maxNewTokens = 160, tools: unknown[] = TOOLS_FOR_MODEL): Promise<LlmResult> {
  const r = await ask({ type: 'generate', model: refOf(c), messages, tools, maxNewTokens }, onToken);
  if (r.type !== 'done') throw new Error('unexpected reply from the chat model');
  return r;
}

/** Stop the answer being written (it ends early; what came so far is the answer). */
export const stopGenerating = () => worker?.postMessage({ id: 0, type: 'stop' } satisfies LlmRequest);

/** Free the GPU memory (Chat turned off, or the model deleted). */
export function releaseModel() {
  worker?.terminate();
  worker = null;
  for (const [id, cb] of waiting) cb({ id, type: 'error', message: 'stopped', blocked: [] });
  waiting.clear();
}

/* ---------------- where it may run ---------------- */

let gpu: boolean | null = null;
const gpuListeners = new Set<() => void>();
function probeGpu() {
  const nav = navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } };
  if (!nav.gpu) return void (gpu = false);
  void nav.gpu
    .requestAdapter()
    .then((a) => (gpu = Boolean(a)))
    .catch(() => (gpu = false))
    .finally(() => gpuListeners.forEach((l) => l()));
}
export const onGpuKnown = (l: () => void) => (gpuListeners.add(l), () => void gpuListeners.delete(l));
const isPhone = () => {
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  return nav.userAgentData?.mobile ?? /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
};
/** Can this device run the chat model? A reason when not. Typed commands work everywhere. */
export function chatModelSupport(): { ok: boolean; reason: string | null } {
  if (typeof navigator === 'undefined') return { ok: false, reason: 'not in this browser' };
  if (isPhone()) return { ok: false, reason: 'PC only for now (a phone does not have the memory); typed commands like /play and /next work here' };
  if (gpu === null) probeGpu();
  if (gpu === false) return { ok: false, reason: 'this browser does not offer WebGPU (the graphics chip), which the chat model needs' };
  return { ok: true, reason: null };
}
