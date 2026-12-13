// M4 WP3 Whisper in a worker (transformers.js on WebGPU). Loaded ONLY after the user turned "Make lyrics with an AI
// model" on and asked to transcribe a song; the files come from M5's model cache (the manager downloaded them, after
// the size was shown). Like the CLAP worker, its fetch answers from that cache only: a missing file is an error,
// never a surprise download. Self-contained so it can move under the model manager later.
// (No `/// <reference lib="webworker" />`: it clashes with the DOM lib the app compiles with.)
import type * as TF from '@huggingface/transformers';
import mjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { MODEL_CACHE } from '@/models/registry';
import { WHISPER_DTYPE, WHISPER_REPO, WHISPER_REVISION } from './model';
import type { Segment } from './segments';

export type WhisperRequest = { id: number; type: 'transcribe'; audio: Float32Array; language?: string } | { id: number; type: 'release' };
export type WhisperReply =
  | { id: number; type: 'progress'; phase: 'loading-model' | 'transcribing'; progress: number }
  | { id: number; type: 'result'; text: string; segments: Segment[]; loadMs: number; runMs: number }
  | { id: number; type: 'released' }
  | { id: number; type: 'error'; message: string; blocked: string[] };

const post = (m: WhisperReply) => (self as unknown as { postMessage(m: WhisperReply): void }).postMessage(m);
const abs = (u: string) => new URL(u, self.location.href).href;
const blocked: string[] = [];

// transformers.js 4.3.2 probes `tokenizer_config.json` (get_tokenizer_files) at revision "main" whatever revision was
// asked for; without an answer it loads NO tokenizer. Our pinned files answer for "main" of this repo too.
const MAIN = `https://huggingface.co/${WHISPER_REPO}/resolve/main/`;
const PINNED = `https://huggingface.co/${WHISPER_REPO}/resolve/${WHISPER_REVISION}/`;

async function guardFetch(input: RequestInfo | URL): Promise<Response> {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const url = raw.startsWith(MAIN) ? PINNED + raw.slice(MAIN.length) : raw;
  // The app's own files (the ONNX runtime's .mjs loader next to its .wasm) are not downloads: same origin passes.
  if (new URL(url, self.location.href).origin === self.location.origin) return fetch(url);
  const hit = await (await caches.open(MODEL_CACHE)).match(url);
  if (hit) return hit;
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
  if (wasm) wasm.wasmPaths = { wasm: abs(wasmUrl), mjs: abs(mjsUrl) };
  return (tf = t);
}

type Asr = ((audio: Float32Array, opts: Record<string, unknown>) => Promise<{ text: string; chunks?: { timestamp: [number, number | null]; text: string }[] }>) & { dispose?: () => Promise<unknown> };
let asr: Asr | null = null;

async function load(): Promise<number> {
  if (asr) return 0;
  const t0 = performance.now();
  const t = await lib();
  // The parts are loaded one by one, not with pipeline(): pipeline() looks up the file list at revision "main" (a fetch
  // our pinned cache can not answer); every from_pretrained here gets the pinned revision.
  const opts = { revision: WHISPER_REVISION };
  const [tokenizer, processor, model] = await Promise.all([
    t.AutoTokenizer.from_pretrained(WHISPER_REPO, opts),
    t.AutoProcessor.from_pretrained(WHISPER_REPO, opts),
    t.WhisperForConditionalGeneration.from_pretrained(WHISPER_REPO, { ...opts, device: 'webgpu', dtype: WHISPER_DTYPE }),
  ]);
  asr = new t.AutomaticSpeechRecognitionPipeline({ task: 'automatic-speech-recognition', model, tokenizer, processor }) as unknown as Asr;
  return Math.round(performance.now() - t0);
}

self.onmessage = async (event: MessageEvent<WhisperRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'release') {
      await asr?.dispose?.();
      asr = null;
      post({ id: req.id, type: 'released' });
      return;
    }
    post({ id: req.id, type: 'progress', phase: 'loading-model', progress: 0 });
    const loadMs = await load();
    // 30 s windows with 5 s overlap on each side: the pipeline steps 20 s at a time. generate() calls streamer.end()
    // once per window, which is the progress signal.
    const sec = req.audio.length / 16000;
    const windows = 1 + Math.max(0, Math.ceil((sec - 30) / 20));
    let done = 0;
    const streamer = { put() {}, end() { post({ id: req.id, type: 'progress', phase: 'transcribing', progress: Math.min(0.99, ++done / windows) }); } };
    post({ id: req.id, type: 'progress', phase: 'transcribing', progress: 0 });
    const t0 = performance.now();
    const out = await asr!(req.audio, { chunk_length_s: 30, stride_length_s: 5, return_timestamps: true, task: 'transcribe', ...(req.language ? { language: req.language } : {}), streamer });
    post({ id: req.id, type: 'result', text: out.text, segments: (out.chunks ?? []).map((c) => ({ timestamp: c.timestamp, text: c.text })), loadMs, runMs: Math.round(performance.now() - t0) });
  } catch (e) {
    post({ id: req.id, type: 'error', message: e instanceof Error ? e.message : String(e), blocked: [...blocked] });
  }
};
