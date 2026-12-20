import { blockCount, sha256Hex, type Manifest } from '../bytes/blocks';
import { Sha256 } from './sha256';

/**
 * M13 WP-D: a listener checks a session song's bytes against its session-library row (WP-C open item 4a) before and
 * after it plays. Pure apart from WebCrypto / Blob reads.
 *
 *   before play   the byte manifest the owner sends must say what the row says: the same size and type, one hash per
 *                 block, and (rows from this build on) the same manifest digest `mh` = SHA-256 of the block-hash list.
 *                 Every block the player reads is then checked against that manifest (WP-A), so every byte that plays
 *                 is tied to the row.
 *   after         once the whole song is here (the fill fetches it), its whole-file SHA-256 must equal the row's `hash`.
 *
 * A mismatch makes the song unplayable on THIS device (reported to the host); other devices decide for themselves.
 */
export type RowRef = { sid: string; size: number; mime: string; mh?: string };
export type ManifestCheck = { ok: true } | { ok: false; why: 'size' | 'manifest' };

/** SHA-256 over the block hashes, one per line (hex, in block order). Same on every device. */
export function manifestDigest(hashes: readonly string[]): Promise<string> {
  return sha256Hex(new TextEncoder().encode(hashes.join('\n')));
}

/** Does this manifest belong to this row? (size first: the cheapest and the most telling) */
export async function checkManifest(m: Manifest, row: RowRef): Promise<ManifestCheck> {
  if (m.sid !== row.sid) return { ok: false, why: 'manifest' };
  if (m.size !== row.size) return { ok: false, why: 'size' };
  if (m.hashes.length !== blockCount(m.size, m.block)) return { ok: false, why: 'manifest' };
  if (m.mime.split(';')[0].trim().toLowerCase() !== row.mime.split(';')[0].trim().toLowerCase()) return { ok: false, why: 'manifest' };
  if (row.mh && (await manifestDigest(m.hashes)) !== row.mh) return { ok: false, why: 'manifest' };
  return { ok: true };
}

/** Whole-file SHA-256 of a Blob: one WebCrypto digest up to `memMax` bytes, else streamed (constant memory). */
export async function wholeHashOf(blob: Blob, memMax = 64 * 1024 * 1024, chunk = 4 * 1024 * 1024): Promise<string> {
  if (blob.size <= memMax) return sha256Hex(new Uint8Array(await blob.arrayBuffer()));
  const h = new Sha256();
  for (let at = 0; at < blob.size; at += chunk) h.update(new Uint8Array(await blob.slice(at, at + chunk).arrayBuffer()));
  return h.hex();
}

/** Can this browser decode the format? '' from canPlayType = no (F2). Unknown types (no audio/video MIME) say yes: the
 *  element decides by sniffing. */
export function canPlayHere(canPlayType: ((type: string) => string) | null, mime: string, codec?: string | null): boolean {
  if (!canPlayType) return true;
  const base = mime.split(';')[0].trim().toLowerCase();
  if (!/^(audio|video)\//.test(base)) return true;
  const c = (codec ?? '').toLowerCase();
  // Ogg / WebM say which codec they carry; others are told by their MIME type alone.
  const full = c && (base === 'audio/ogg' || base === 'audio/webm') ? `${base}; codecs="${c === 'vorbis' ? 'vorbis' : c}"` : base;
  return canPlayType(full) !== '';
}
