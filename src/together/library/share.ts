import { blockCount, blockSizeFor, blockSpan, MAX_BLOCK, MAX_BLOCKS, MIN_BLOCK, sha256Hex, type Manifest } from '../bytes/blocks';
import { newSid } from '../bytes/protocol';
import { featOf, type ShareRow, type SndRef } from './protocol';
import { Sha256 } from './sha256';
import { manifestDigest } from './verify';

/**
 * M13 WP-C, the OWNER's side of sharing a song (pure apart from WebCrypto and Blob reads): one pass over the file reads
 * each WP-A block once, hashes it for the manifest (WebCrypto) and feeds the same bytes to the whole-file SHA-256
 * (`contentHash`, "same bytes" for sources, EDGE-CASES F1 / F9). Only the index row leaves the device: no path, no file
 * name, no bytes (C2 / C4); the sid is random.
 */

export type ShareInput = {
  blob: Blob;
  title: string;
  artist: string;
  featuring?: readonly string[];
  album?: string | null;
  /** Duration in ms (the trackKey's 4 s bucket comes from it). */
  ms: number;
  /** The file's name, for its format only (never sent). */
  name?: string;
  /** The library's codec tag when known (Track.codec). */
  codec?: string | null;
  /** WP-G: which library file this is (stays on this device): read again after a reload, checked for changes (F7). */
  ref?: { folderId: string; fileKey: string };
};
export type Prepared = { row: ShareRow; manifest: Manifest; hashMs: number };

const EXT_MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  opus: 'audio/ogg',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  webm: 'audio/webm',
  flac: 'audio/flac',
  wav: 'audio/wav',
};
const EXT_CONTAINER: Record<string, string> = { mp3: 'mpeg', m4a: 'mp4', aac: 'adts', opus: 'ogg', ogg: 'ogg', oga: 'ogg', webm: 'webm', flac: 'flac', wav: 'wav' };
const MIME_CONTAINER: Record<string, string> = { 'audio/mpeg': 'mpeg', 'audio/mp3': 'mpeg', 'audio/mp4': 'mp4', 'audio/x-m4a': 'mp4', 'audio/aac': 'adts', 'audio/ogg': 'ogg', 'audio/webm': 'webm', 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav' };
const EXT_CODEC: Record<string, string> = { mp3: 'mp3', opus: 'opus', flac: 'flac', wav: 'pcm', aac: 'aac' };

/** MIME, codec and container of a file (EDGE-CASES F2: members check `canPlayType` against these later). */
export function formatOf(name: string | undefined, type: string, codec?: string | null): { mime: string; codec?: string; container?: string } {
  const ext = (name ?? '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  const mime = (type || EXT_MIME[ext] || 'application/octet-stream').toLowerCase().slice(0, 80);
  const container = EXT_CONTAINER[ext] ?? MIME_CONTAINER[mime.split(';')[0]];
  const c = (codec ?? EXT_CODEC[ext] ?? '').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 24);
  return { mime, ...(c ? { codec: c } : {}), ...(container ? { container } : {}) };
}

/** The block size to use: a requested one (the `blockBytes` knob) only if the byte server would accept it (a power of
 *  two in [64 KiB, 64 MiB], at most MAX_BLOCKS blocks), as ByteServer.offer decides. */
export function blockFor(size: number, block?: number): number {
  const ok = block && block >= MIN_BLOCK && block <= MAX_BLOCK && (block & (block - 1)) === 0 && blockCount(size, block) <= MAX_BLOCKS;
  return ok ? block : blockSizeFor(size);
}

/** Files up to this size get their whole-file hash from ONE WebCrypto digest over the blocks gathered during the pass
 *  (~6x faster than the streaming JS hash; memory = the file size for a moment). Bigger files stream through the JS
 *  hash (constant memory, measured ~55 MB/s). Knob `wholeHashMemMax` (bytes; 0 = always stream). */
export const WHOLE_MEM_MAX = 64 * 1024 * 1024;

/** Manifest (block hashes) + whole-file SHA-256 in one read of the file. */
export async function hashForShare(blob: Blob, sid: string, mime: string, block = blockSizeFor(blob.size), memMax = WHOLE_MEM_MAX): Promise<{ manifest: Manifest; hash: string }> {
  const inMemory = blob.size <= memMax ? new Uint8Array(blob.size) : null;
  const stream = inMemory ? null : new Sha256();
  const hashes: string[] = [];
  const n = blockCount(blob.size, block);
  for (let i = 0; i < n; i++) {
    const [a, b] = blockSpan(i, blob.size, block);
    const bytes = new Uint8Array(await blob.slice(a, b).arrayBuffer());
    hashes.push(await sha256Hex(bytes));
    if (inMemory) inMemory.set(bytes, a);
    else stream!.update(bytes);
  }
  const hash = inMemory ? await sha256Hex(inMemory) : stream!.hex();
  return { manifest: { sid, size: blob.size, mime, block, hashes }, hash };
}

const clip = (s: string | null | undefined, n: number) => (s ?? '').trim().slice(0, n);

/** The index row and manifest for one song this device shares. */
export async function prepareShare(x: ShareInput, snd: SndRef, block?: number, sid = newSid(), memMax = WHOLE_MEM_MAX): Promise<Prepared> {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const f = formatOf(x.name, x.blob.type, x.codec);
  const { manifest, hash } = await hashForShare(x.blob, sid, f.mime, blockFor(x.blob.size, block), memMax);
  const album = clip(x.album, 300);
  const row: ShareRow = {
    sid,
    title: clip(x.title, 300),
    artist: clip(x.artist, 300),
    ...featOf(x.featuring),
    ...(album ? { album } : {}),
    ms: Math.max(0, Math.min(24 * 3600 * 1000, Math.round(x.ms))),
    size: Math.max(1, x.blob.size),
    mime: f.mime,
    ...(f.codec ? { codec: f.codec } : {}),
    ...(f.container ? { container: f.container } : {}),
    hash,
    mh: await manifestDigest(manifest.hashes),
    snd,
  };
  const hashMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
  return { row, manifest, hashMs };
}
