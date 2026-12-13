import { ONNX_RUNTIME, registerModel, type ModelFile } from '@/models/registry';

/**
 * M4 WP3: the Whisper model for "Transcribe this song", registered with M5's model manager (one cache, one download
 * path, sizes checked byte for byte). Choice measured 2026-12-12, see .claude/plans/M4-lyrics.md WP3:
 *   whisper-large-v3-turbo, encoder + merged decoder both q4f16, WebGPU only (PC). MIT (OpenAI); ONNX export by
 *   onnx-community. On the WASM backend it is far too slow, so there is no CPU fallback: no WebGPU = not offered.
 * Files and sizes from the Hugging Face API at the pinned revision (a later re-export can not change what we load).
 */
export const WHISPER_REPO = 'onnx-community/whisper-large-v3-turbo';
export const WHISPER_REVISION = '360ebcde2559d60bb474678be3c1de9ef347d01a';
export const WHISPER_DTYPE = { encoder_model: 'q4f16', decoder_model_merged: 'q4f16' } as const;

const file = (path: string, bytes: number): ModelFile => ({ url: `https://huggingface.co/${WHISPER_REPO}/resolve/${WHISPER_REVISION}/${path}`, bytes });

export const WHISPER = registerModel({
  id: 'whisper-turbo',
  name: 'Lyrics model (Whisper large-v3-turbo, 4-bit)',
  purpose: 'Writes down the words of a song that has no lyrics, on this PC (often wrong on sung words)',
  licence: 'MIT',
  licenceNote: 'Weights and code MIT (OpenAI Whisper); the ONNX export is published by onnx-community on Hugging Face.',
  host: 'huggingface.co',
  page: `https://huggingface.co/${WHISPER_REPO}`,
  repo: WHISPER_REPO,
  revision: WHISPER_REVISION,
  files: [
    file('config.json', 1_332),
    file('generation_config.json', 3_897),
    file('preprocessor_config.json', 340),
    file('tokenizer.json', 2_480_617),
    file('tokenizer_config.json', 282_843),
    file('onnx/encoder_model_q4f16.onnx', 369_974_078),
    file('onnx/decoder_model_merged_q4f16.onnx', 193_505_017),
  ],
  needs: [ONNX_RUNTIME.id],
});
