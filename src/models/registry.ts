import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';

/**
 * M5 WP1: every downloadable model the app knows, in one place. Standing rule (DECISIONS Q3/Q4): no model downloads
 * until its switch is turned on, the switch shows the size first, and turning it off offers to delete the files.
 *
 * Generic on purpose: M4 (Whisper) and M8 (chat model) call `registerModel` with their own spec; the manager
 * (`manager.ts`) and the Settings switch (`ModelSwitch.tsx`) then work for them unchanged.
 */
export type ModelFile = {
  /** Absolute URL; also the key in Cache Storage (transformers.js looks files up by this exact URL). */
  url: string;
  /** Exact size in bytes (checked after the download; a short file is deleted). */
  bytes: number;
};

export type ModelSpec = {
  id: string;
  /** Short name for Settings ("Sound model (CLAP audio)"). */
  name: string;
  /** What it does for the user, one line. */
  purpose: string;
  licence: string;
  /** Anything a user or redistributor should know about the licence (shown in Settings and the README). */
  licenceNote?: string;
  /** Who serves the files ("huggingface.co", "this site"). */
  host: string;
  /** Model page for people who want to check it. */
  page?: string;
  /** Hugging Face repo + pinned revision, when the files come from there (transformers.js `from_pretrained`). */
  repo?: string;
  revision?: string;
  files: ModelFile[];
  /** Other registered components this one needs (e.g. the ONNX runtime); downloaded with it, deleted when unused. */
  needs?: string[];
  /** A shared component (runtime), not a model of its own: not listed as a switch. */
  component?: boolean;
};

/** The Cache Storage cache that holds every downloaded model file (keys = the files' absolute URLs). */
export const MODEL_CACHE = 'clearsky-music-jukebox-models';

const specs = new Map<string, ModelSpec>();

export function registerModel(spec: ModelSpec): ModelSpec {
  specs.set(spec.id, spec);
  return spec;
}
export const getModel = (id: string): ModelSpec | undefined => specs.get(id);
export const listModels = (): ModelSpec[] => [...specs.values()];

/** The spec plus everything it needs, each once. */
export function withNeeds(id: string, seen = new Set<string>()): ModelSpec[] {
  const s = specs.get(id);
  if (!s || seen.has(id)) return [];
  seen.add(id);
  return [...(s.needs ?? []).flatMap((n) => withNeeds(n, seen)), s];
}
/** Every file a model needs (its own + its components'), each URL once. */
export function filesOf(ids: readonly string[]): ModelFile[] {
  const seen = new Set<string>(), seenUrl = new Set<string>();
  const out: ModelFile[] = [];
  for (const id of ids) for (const s of withNeeds(id, seen)) for (const f of s.files) if (!seenUrl.has(f.url)) (seenUrl.add(f.url), out.push(f));
  return out;
}
export const bytesOf = (files: readonly ModelFile[]) => files.reduce((n, f) => n + f.bytes, 0);

/** "78 MB", "1.4 GB", "540 kB" (decimal units, as download sizes are usually given). */
export function formatBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} kB`;
  return `${n} B`;
}

/* ---------------- the models M5 registers ---------------- */

const abs = (u: string) => (typeof location !== 'undefined' ? new URL(u, location.href).href : new URL(u, 'http://localhost/').href);
const HF = 'https://huggingface.co';

/** onnxruntime-web's WebAssembly engine (MIT), served from this app (never a CDN). Shared by every ONNX model. */
export const ONNX_RUNTIME = registerModel({
  id: 'onnx-runtime',
  name: 'Model engine (ONNX Runtime Web)',
  purpose: 'Runs the AI models on this device',
  licence: 'MIT',
  host: 'this site',
  page: 'https://github.com/microsoft/onnxruntime',
  files: [{ url: abs(ortWasmUrl), bytes: 26_861_777 }],
  component: true,
});

export const CLAP_REPO = 'Xenova/larger_clap_music_and_speech';
export const CLAP_REVISION = 'e9fd5ac1dbf3280936a7fc3ec8a020453ff184db';
const clapFile = (path: string, bytes: number): ModelFile => ({ url: `${HF}/${CLAP_REPO}/resolve/${CLAP_REVISION}/${path}`, bytes });
const CLAP_NOTE =
  'Weights Apache-2.0 (LAION). Its training data (LAION-Audio-630K) includes some clips under non-commercial and research-only terms; the weights themselves carry the permissive licence.';

/** LAION CLAP audio tower, 8-bit (M5-1): one 512-number "how it sounds" vector per song. */
export const CLAP_AUDIO = registerModel({
  id: 'clap-audio',
  name: 'Sound model (CLAP audio, 8-bit)',
  purpose: 'Listens to each song once and finds songs that sound alike',
  licence: 'Apache-2.0',
  licenceNote: CLAP_NOTE,
  host: 'huggingface.co',
  page: `${HF}/laion/larger_clap_music_and_speech`,
  repo: CLAP_REPO,
  revision: CLAP_REVISION,
  files: [clapFile('config.json', 596), clapFile('preprocessor_config.json', 541), clapFile('onnx/audio_model_quantized.onnx', 78_155_433)],
  needs: [ONNX_RUNTIME.id],
});

/** LAION CLAP text tower, 8-bit: turns a description into the same kind of vector, to search songs by words. */
export const CLAP_TEXT = registerModel({
  id: 'clap-text',
  name: 'Words model (CLAP text, 8-bit)',
  purpose: 'Matches a description like “rainy night piano” to how songs sound',
  licence: 'Apache-2.0',
  licenceNote: CLAP_NOTE,
  host: 'huggingface.co',
  page: `${HF}/laion/larger_clap_music_and_speech`,
  repo: CLAP_REPO,
  revision: CLAP_REVISION,
  files: [clapFile('config.json', 596), clapFile('tokenizer.json', 2_108_774), clapFile('tokenizer_config.json', 1_392), clapFile('onnx/text_model_quantized.onnx', 126_603_262)],
  needs: [ONNX_RUNTIME.id],
});
