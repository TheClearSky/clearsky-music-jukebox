// M8 WP4: the chat model in a worker (transformers.js on WebGPU). Loaded ONLY after the user turned Chat on and pressed
// Download (the size was shown first). Like the CLAP and Whisper workers, its fetch answers from M5's model cache
// only: a missing file is an error, never a surprise download. The request carries the repo, revision and dtype, so
// the benchmark can load any measured candidate through the same code.
// (No `/// <reference lib="webworker" />`: it clashes with the DOM lib the app compiles with.)
import type * as TF from '@huggingface/transformers';
import mjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { MODEL_CACHE } from '@/models/registry';

export type LlmModelRef = { repo: string; revision: string; dtype: 'q4f16' | 'q4'; thinking: boolean };
export type LlmTurn = { role: 'system' | 'user' | 'assistant'; content: string };
export type LlmRequest =
  | { id: number; type: 'load'; model: LlmModelRef }
  | { id: number; type: 'generate'; model: LlmModelRef; messages: LlmTurn[]; tools: unknown[]; maxNewTokens?: number }
  | { id: number; type: 'stop' }
  | { id: number; type: 'release' };
export type LlmReply =
  | { id: number; type: 'loaded'; loadMs: number }
  | { id: number; type: 'token'; text: string }
  | { id: number; type: 'done'; text: string; loadMs: number; firstTokenMs: number; totalMs: number; promptTokens: number; newTokens: number }
  | { id: number; type: 'released' }
  | { id: number; type: 'error'; message: string; blocked: string[] };

const post = (m: LlmReply) => (self as unknown as { postMessage(m: LlmReply): void }).postMessage(m);
const abs = (u: string) => new URL(u, self.location.href).href;
const blocked: string[] = [];
let current: LlmModelRef | null = null;

async function guardFetch(input: RequestInfo | URL): Promise<Response> {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  // transformers.js 4.3.2 probes some files (tokenizer_config.json) at revision "main" whatever revision was asked for
  // (M4/M5 finding): our pinned files answer for "main" of the same repo.
  let url = raw;
  if (current) {
    const main = `https://huggingface.co/${current.repo}/resolve/main/`;
    if (raw.startsWith(main)) url = `https://huggingface.co/${current.repo}/resolve/${current.revision}/` + raw.slice(main.length);
  }
  if (new URL(url, self.location.href).origin === self.location.origin) return fetch(url);
  const hit = await (await caches.open(MODEL_CACHE)).match(url);
  if (hit) return hit;
  blocked.push(url);
  return new Response(null, { status: 404, statusText: 'Not downloaded: turn the chat model on in Settings' });
}

let tf: typeof TF | null = null;
async function lib(): Promise<typeof TF> {
  if (tf) return tf;
  const t = await import('@huggingface/transformers');
  t.env.allowLocalModels = false;
  t.env.allowRemoteModels = true; // names resolve to huggingface.co URLs, but only the model cache answers them
  t.env.useBrowserCache = true;
  t.env.cacheKey = MODEL_CACHE;
  t.env.useWasmCache = true;
  t.env.fetch = guardFetch as typeof fetch;
  const wasm = t.env.backends.onnx.wasm;
  if (wasm) wasm.wasmPaths = { wasm: abs(wasmUrl), mjs: abs(mjsUrl) };
  // A laptop's discrete GPU, not the integrated one (the model is many times faster there).
  const webgpu = (t.env.backends.onnx as { webgpu?: { powerPreference?: string } }).webgpu;
  if (webgpu) webgpu.powerPreference = 'high-performance';
  return (tf = t);
}

type Tok = TF.PreTrainedTokenizer;
type Lm = TF.PreTrainedModel & { generate(o: Record<string, unknown>): Promise<unknown>; dispose(): Promise<unknown> };
let tok: Tok | null = null;
let lm: Lm | null = null;
let loadedKey = '';
let stopper: TF.InterruptableStoppingCriteria | null = null;

async function load(m: LlmModelRef): Promise<number> {
  const key = `${m.repo}@${m.revision}:${m.dtype}`;
  if (lm && loadedKey === key) return 0;
  await lm?.dispose().catch(() => {});
  lm = null;
  tok = null;
  prefix = null;
  current = m;
  const t0 = performance.now();
  const t = await lib();
  const opts = { revision: m.revision };
  const [tk, model] = await Promise.all([
    t.AutoTokenizer.from_pretrained(m.repo, opts),
    t.AutoModelForCausalLM.from_pretrained(m.repo, { ...opts, device: 'webgpu', dtype: m.dtype }),
  ]);
  tok = tk;
  lm = model as unknown as Lm;
  // transformers.js 4.3.2, Qwen3.5 (a text+vision model loaded text-only): with a cache (our prompt prefix) its
  // prepare_inputs sets pixel_values = null, and the forward pass then tries to run the vision encoder on null
  // (`pick` keeps null values). Drop the null so a cached prefill is plain text.
  const prep = (lm as unknown as { prepare_inputs_for_generation?: (...a: unknown[]) => Record<string, unknown> }).prepare_inputs_for_generation;
  if (prep)
    (lm as unknown as { prepare_inputs_for_generation: (...a: unknown[]) => Record<string, unknown> }).prepare_inputs_for_generation = function (this: unknown, ...a: unknown[]) {
      const r = prep.apply(this, a);
      if (r && r.pixel_values == null) delete r.pixel_values;
      return r;
    };
  loadedKey = key;
  return Math.round(performance.now() - t0);
}

/**
 * Prompt prefix cache. The first system message and the tool list are the same for every request (prompt.ts puts
 * everything that changes in the user turn), so their keys/values are computed ONCE per loaded model and reused:
 * each request then only reads its own few dozen tokens instead of ~2,000 (measured in WP1). The cached tensors are
 * kept on the CPU: generate() disposes the GPU tensors it replaces, and a CPU tensor is never disposed, so the same
 * prefix serves every request.
 */
const PREFIX_CHUNK = 512;
let prefix: { key: string; ids: number[]; kv: Record<string, TF.Tensor> } | null = null;
async function prefixCache(t: typeof TF, prompt: string, ids: number[]): Promise<Record<string, TF.Tensor> | null> {
  // The fixed part is everything before the first user turn (tools + the first system message); found in the rendered
  // prompt itself, so it works with any chat template (Qwen3.5's refuses a prompt without a user turn).
  const cut = prompt.indexOf('<|im_start|>user');
  if (cut <= 0) return null;
  const ptext = prompt.slice(0, cut);
  const key = `${loadedKey}\u0000${ptext}`;
  if (prefix?.key !== key) {
    prefix = null;
    const pids = tok!.encode(ptext, { add_special_tokens: false }) as number[];
    // Read the prefix in chunks: one pass over ~2,300 tokens makes logits for every token (tokens x vocabulary, over
    // 1 GB with Qwen's 150-250k vocabulary), which ran a 4B model out of GPU memory on the 8 GB RTX 4070 (WP1).
    let kv: Record<string, TF.Tensor> | null = null;
    for (let end = Math.min(PREFIX_CHUNK, pids.length); ; end = Math.min(end + PREFIX_CHUNK, pids.length)) {
      const out = (await lm!.generate({
        input_ids: new t.Tensor('int64', BigInt64Array.from(pids.slice(0, end).map(BigInt)), [1, end]),
        attention_mask: new t.Tensor('int64', new BigInt64Array(end).fill(1n), [1, end]),
        ...(kv ? { past_key_values: new t.DynamicCache(kv) } : {}),
        max_new_tokens: 1,
        do_sample: false,
        return_dict_in_generate: true,
      })) as { past_key_values: Record<string, TF.Tensor> & { dispose(): Promise<void> } };
      const next: Record<string, TF.Tensor> = {};
      for (const [name, v] of Object.entries(out.past_key_values)) {
        if (!(v instanceof t.Tensor)) continue;
        const ort = (v as unknown as { ort_tensor: { getData(): Promise<ArrayLike<number>> } }).ort_tensor;
        const data = v.location === 'gpu-buffer' ? await ort.getData() : v.data;
        next[name] = new t.Tensor(v.type as 'float16', data as Uint16Array, [...v.dims]);
      }
      await out.past_key_values.dispose();
      kv = next;
      if (end >= pids.length) break;
    }
    prefix = { key, ids: pids, kv: kv! };
  }
  // Only when the request really starts with the cached tokens.
  const p = prefix.ids;
  if (ids.length <= p.length || p.some((x, i) => ids[i] !== x)) return null;
  return prefix.kv;
}

self.onmessage = async (event: MessageEvent<LlmRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'stop') return void stopper?.interrupt();
    if (req.type === 'release') {
      await lm?.dispose().catch(() => {});
      lm = null;
      tok = null;
      prefix = null;
      loadedKey = '';
      return post({ id: req.id, type: 'released' });
    }
    if (req.type === 'load') return post({ id: req.id, type: 'loaded', loadMs: await load(req.model) });
    const loadMs = await load(req.model);
    const t = await lib();
    const opts = { ...(req.tools.length ? { tools: req.tools } : {}), ...(req.model.thinking ? { enable_thinking: false } : {}) };
    const prompt = tok!.apply_chat_template(req.messages as TF.Message[], { ...opts, add_generation_prompt: true, tokenize: false }) as string;
    const ids = tok!.encode(prompt, { add_special_tokens: false }) as number[];
    // (a prompt without tools is a short one: read as it is, so the long one's prefix stays)
    const cache = req.tools.length ? await prefixCache(t, prompt, ids) : null;
    const n = ids.length;
    const inputs = {
      input_ids: new t.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, n]),
      attention_mask: new t.Tensor('int64', new BigInt64Array(n).fill(1n), [1, n]),
      ...(cache ? { past_key_values: new t.DynamicCache(cache) } : {}),
    };
    const promptTokens = inputs.input_ids.dims[1];
    const t0 = performance.now();
    let first = 0;
    let streamed = '';
    const streamer = new t.TextStreamer(tok!, {
      skip_prompt: true,
      skip_special_tokens: false,
      callback_function: (txt: string) => {
        if (!first) first = performance.now();
        streamed += txt;
        post({ id: req.id, type: 'token', text: txt });
      },
    });
    stopper = new t.InterruptableStoppingCriteria();
    const out = (await lm!.generate({ ...inputs, max_new_tokens: req.maxNewTokens ?? 160, do_sample: false, streamer, stopping_criteria: [stopper] })) as TF.Tensor;
    stopper = null;
    const newIds = out.slice(null, [promptTokens, out.dims[1]]);
    const text = tok!.batch_decode(newIds as TF.Tensor, { skip_special_tokens: false })[0] ?? streamed;
    post({
      id: req.id, type: 'done', text, loadMs, firstTokenMs: Math.round((first || performance.now()) - t0), totalMs: Math.round(performance.now() - t0),
      promptTokens, newTokens: newIds.dims[1] ?? 0,
    });
  } catch (e) {
    stopper = null;
    console.error('[chat model]', e instanceof Error ? e.stack : e);
    post({ id: req.id, type: 'error', message: e instanceof Error ? e.message : String(e), blocked: [...blocked] });
  }
};
