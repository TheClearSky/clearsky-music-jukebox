// M5 CLAP in a worker (transformers.js, ONNX Runtime WASM). Loaded ONLY after the user turned a CLAP switch on and
// the model manager downloaded the files: this worker never downloads a model file. Its `fetch` answers from the
// model cache and refuses everything else, so a missing file is an error, never a surprise download.
// (No `/// <reference lib="webworker" />`: it clashes with the DOM lib the app compiles with.)
import type * as TF from '@huggingface/transformers';
import mjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { CLAP_REPO, CLAP_REVISION, MODEL_CACHE } from '@/models/registry';

export type ClapRequest =
  | { id: number; type: 'audio'; windows: Float32Array[] }
  | { id: number; type: 'text'; texts: string[] }
  | { id: number; type: 'release'; which: 'audio' | 'text' };
export type ClapReply =
  | { id: number; type: 'vecs'; vecs: Float32Array[]; ms: number; loadMs: number }
  | { id: number; type: 'released' }
  | { id: number; type: 'error'; message: string; blocked: string[] };

const post = (m: ClapReply, transfer: Transferable[] = []) => (self as unknown as { postMessage(m: ClapReply, t: Transferable[]): void }).postMessage(m, transfer);
const abs = (u: string) => new URL(u, self.location.href).href;
const blocked: string[] = [];

async function guardFetch(input: RequestInfo | URL): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  // This site's own files (the bundled ONNX runtime) are not "online": fetch them as usual.
  if (new URL(url, self.location.href).origin === self.location.origin) return fetch(url);
  const cache = await caches.open(MODEL_CACHE);
  const hit = await cache.match(url);
  if (hit) return hit;
  // transformers.js 4.3 asks for tokenizer_config.json at "main" even with a revision: answer with the pinned copy.
  const main = `/${CLAP_REPO}/resolve/main/`;
  if (url.includes(main)) {
    const pinned = await cache.match(url.replace(main, `/${CLAP_REPO}/resolve/${CLAP_REVISION}/`));
    if (pinned) return pinned;
  }
  console.warn('[clap] not downloaded, blocked:', url);
  blocked.push(url);
  return new Response(null, { status: 404, statusText: 'Not downloaded: turn the model on in Settings' });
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
  if (wasm) {
    wasm.wasmPaths = { wasm: abs(wasmUrl), mjs: abs(mjsUrl) };
    wasm.numThreads = (self as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  }
  return (tf = t);
}

const opts = { revision: CLAP_REVISION };
type Callable = ((...a: unknown[]) => Promise<Record<string, { data: Float32Array; dims: number[] }>>) & { dispose?: () => Promise<unknown> };
let audio: { fx: (w: Float32Array) => Promise<Record<string, unknown>>; model: Callable } | null = null;
let text: { tok: (t: string[], o: object) => Record<string, unknown>; model: Callable } | null = null;

async function audioModel(): Promise<number> {
  if (audio) return 0;
  const t0 = performance.now();
  const t = await lib();
  const fx = await t.AutoFeatureExtractor.from_pretrained(CLAP_REPO, opts);
  const model = await t.ClapAudioModelWithProjection.from_pretrained(CLAP_REPO, { ...opts, dtype: 'q8', device: 'wasm' });
  audio = { fx: fx as unknown as (w: Float32Array) => Promise<Record<string, unknown>>, model: model as unknown as Callable };
  return Math.round(performance.now() - t0);
}
async function textModel(): Promise<number> {
  if (text) return 0;
  const t0 = performance.now();
  const t = await lib();
  const tok = await t.AutoTokenizer.from_pretrained(CLAP_REPO, opts);
  const model = await t.ClapTextModelWithProjection.from_pretrained(CLAP_REPO, { ...opts, dtype: 'q8', device: 'wasm' });
  text = { tok: tok as unknown as (t: string[], o: object) => Record<string, unknown>, model: model as unknown as Callable };
  return Math.round(performance.now() - t0);
}

const rows = (data: Float32Array, dims: number[]): Float32Array[] => {
  const [n, d] = dims.length === 2 ? dims : [1, data.length];
  return Array.from({ length: n }, (_, i) => data.slice(i * d, (i + 1) * d));
};

self.onmessage = async (event: MessageEvent<ClapRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'release') {
      const m = req.which === 'audio' ? audio : text;
      await m?.model.dispose?.();
      if (req.which === 'audio') audio = null;
      else text = null;
      return post({ id: req.id, type: 'released' });
    }
    if (req.type === 'audio') {
      const loadMs = await audioModel();
      const t0 = performance.now();
      const vecs: Float32Array[] = [];
      for (const w of req.windows) {
        const inputs = await audio!.fx(w);
        const out = await audio!.model(inputs);
        vecs.push(...rows(out.audio_embeds.data, out.audio_embeds.dims));
      }
      return post({ id: req.id, type: 'vecs', vecs, ms: Math.round(performance.now() - t0), loadMs }, vecs.map((v) => v.buffer));
    }
    const loadMs = await textModel();
    const t0 = performance.now();
    const inputs = text!.tok(req.texts, { padding: true, truncation: true });
    const out = await text!.model(inputs);
    const vecs = rows(out.text_embeds.data, out.text_embeds.dims);
    post({ id: req.id, type: 'vecs', vecs, ms: Math.round(performance.now() - t0), loadMs }, vecs.map((v) => v.buffer));
  } catch (error) {
    post({ id: req.id, type: 'error', message: error instanceof Error ? error.message : String(error), blocked: blocked.splice(0) });
  }
};
