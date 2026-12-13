import { ONNX_RUNTIME, registerModel, type ModelFile, type ModelSpec } from '@/models/registry';

/**
 * M8 "Ask the jukebox": the chat model, registered with M5's model manager (one cache, one download path, sizes checked
 * byte for byte, a guarded fetch in the worker). Standing rule (DECISIONS Q3/Q4): nothing downloads until the user
 * turns Chat on and presses Download after seeing the size; turning it off offers to delete the files.
 *
 * Q8 (which model) was decided by measurement: the M8 WP1 benchmark (.claude/plans/M8-ask-the-jukebox.md, table).
 * The default is ONE constant (`CHAT_MODEL_ID`) so it is easy to overrule; every candidate that was measured stays
 * here with its pinned revision and exact file sizes (Hugging Face API, 2026-12-12). All Apache-2.0 (Qwen).
 */
export type ChatCandidate = ModelSpec & {
  /** transformers.js dtype for the ONNX graph. */
  dtype: 'q4f16' | 'q4';
  /** The chat template takes `enable_thinking` (Qwen3): we always pass false (short, direct answers). */
  thinking: boolean;
};

const hf = (repo: string, rev: string) => (path: string, bytes: number): ModelFile => ({ url: `https://huggingface.co/${repo}/resolve/${rev}/${path}`, bytes });

type Sizes = { config: number; gen: number; tok: number; tokCfg: number };
function candidate(id: string, name: string, repo: string, revision: string, sizes: Sizes, graph: [string, number][], thinking: boolean, extra: [string, number][] = []): ChatCandidate {
  const f = hf(repo, revision);
  return {
    id,
    name,
    purpose: 'Understands what you ask for in words and picks the player action (on this PC’s graphics chip)',
    licence: 'Apache-2.0',
    licenceNote: 'Weights Apache-2.0 (Qwen team, Alibaba Cloud); the ONNX export is published by onnx-community on Hugging Face.',
    host: 'huggingface.co',
    page: `https://huggingface.co/${repo}`,
    repo,
    revision,
    files: [
      f('config.json', sizes.config),
      f('generation_config.json', sizes.gen),
      f('tokenizer.json', sizes.tok),
      f('tokenizer_config.json', sizes.tokCfg),
      ...extra.map(([p, b]) => f(p, b)),
      ...graph.map(([p, b]) => f(p, b)),
    ],
    // The same ONNX Runtime engine file as CLAP and Whisper (its asyncify build carries the WebGPU backend).
    needs: [ONNX_RUNTIME.id],
    dtype: 'q4f16',
    thinking,
  };
}

/**
 * WP1 finding: a graph stored as ONE file of 1.2 GB or more cannot be opened in the browser (ONNX Runtime copies it
 * into its 4 GB WebAssembly memory: Qwen2.5-1.5B failed with "null function", Qwen3-1.7B with std::bad_alloc). Bigger
 * models must come with their weights in external data files (`.onnx_data`), which go straight to the GPU: the
 * Qwen3.5 exports ("-OPT") do. Qwen3.5 small models are text+vision; AutoModelForCausalLM loads only the text parts
 * (embed_tokens + decoder_model_merged), so the vision encoder is never downloaded.
 */
const Q35_TEXT: Sizes = { config: 0, gen: 248, tok: 19_226_111, tokCfg: 10_069 };
export const CHAT_CANDIDATES = {
  'chat-qwen3-0.6b': candidate('chat-qwen3-0.6b', 'Chat model (Qwen3 0.6B, 4-bit)', 'onnx-community/Qwen3-0.6B-ONNX', '79346d370dfae34801d26993fda9ae2372900fd0', { config: 912, gen: 219, tok: 9_117_040, tokCfg: 10_369 }, [['onnx/model_q4f16.onnx', 569_789_750]], true),
  'chat-qwen2.5-1.5b': candidate('chat-qwen2.5-1.5b', 'Chat model (Qwen2.5 1.5B Instruct, 4-bit)', 'onnx-community/Qwen2.5-1.5B-Instruct', 'd54957e3af1be04546436e874a60fe386041b244', { config: 809, gen: 242, tok: 7_031_673, tokCfg: 7_849 }, [['onnx/model_q4f16.onnx', 1_221_878_940]], false),
  'chat-qwen3-1.7b': candidate('chat-qwen3-1.7b', 'Chat model (Qwen3 1.7B, 4-bit)', 'onnx-community/Qwen3-1.7B-ONNX', '3231b522c6e703b2f9b3cd8ea27426a1289a02f2', { config: 943, gen: 219, tok: 9_117_040, tokCfg: 10_369 }, [['onnx/model_q4f16.onnx', 1_426_069_098]], true),
  'chat-qwen3.5-0.8b': candidate('chat-qwen3.5-0.8b', 'Chat model (Qwen3.5 0.8B, 4-bit)', 'onnx-community/Qwen3.5-0.8B-ONNX-OPT', '9a4c21d8f724176b0a7edaaed36303044451886e', { ...Q35_TEXT, config: 2_849 }, [
    ['onnx/embed_tokens_q4f16.onnx', 1_064], ['onnx/embed_tokens_q4f16.onnx_data', 147_005_440],
    ['onnx/decoder_model_merged_q4f16.onnx', 697_833], ['onnx/decoder_model_merged_q4f16.onnx_data', 435_777_536],
  ], true, [['chat_template.jinja', 7_755]]),
  'chat-qwen3.5-2b': candidate('chat-qwen3.5-2b', 'Chat model (Qwen3.5 2B, 4-bit)', 'onnx-community/Qwen3.5-2B-ONNX-OPT', 'ed446636739bf426e73c5a00714fd8e010d36c21', { ...Q35_TEXT, config: 2_993 }, [
    ['onnx/embed_tokens_q4f16.onnx', 1_064], ['onnx/embed_tokens_q4f16.onnx_data', 294_010_880],
    ['onnx/decoder_model_merged_q4f16.onnx', 707_377], ['onnx/decoder_model_merged_q4f16.onnx_data', 1_088_892_928],
  ], true, [['chat_template.jinja', 7_755]]),
  // Qwen3 4B Instruct (2507: no thinking mode), weights in two external data files.
  'chat-qwen3-4b': candidate('chat-qwen3-4b', 'Chat model (Qwen3 4B Instruct, 4-bit)', 'onnx-community/Qwen3-4B-Instruct-2507-ONNX', '2bdfea4417ee390519508a6bc7dfbc36f3572981', { config: 1_834, gen: 247, tok: 9_117_040, tokCfg: 4_047 }, [
    ['onnx/model_q4f16.onnx', 437_655], ['onnx/model_q4f16.onnx_data', 2_094_347_264], ['onnx/model_q4f16.onnx_data_1', 794_787_840],
  ], false, [['chat_template.jinja', 2_630]]),
} as const satisfies Record<string, ChatCandidate>;
export type ChatModelId = keyof typeof CHAT_CANDIDATES;

/** Q8: the default chat model. ONE constant: change it to overrule the benchmark's pick. */
export const CHAT_MODEL_ID: ChatModelId = 'chat-qwen3.5-2b';

export const chatCandidate = (id: string): ChatCandidate | undefined => (CHAT_CANDIDATES as Record<string, ChatCandidate>)[id];

/** Registered with the manager: only the default (the benchmark registers the others for itself, dev only). */
export const CHAT_MODEL: ChatCandidate = CHAT_CANDIDATES[CHAT_MODEL_ID];
registerModel(CHAT_MODEL);

/** Register another candidate (the benchmark; or a future "choose model" setting). */
export function registerCandidate(id: ChatModelId): ChatCandidate {
  const c = CHAT_CANDIDATES[id];
  registerModel(c);
  return c;
}
