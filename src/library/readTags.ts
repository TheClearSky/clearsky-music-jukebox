import { parseBlob, type IAudioMetadata } from 'music-metadata';
import type { RawTags } from './tagsToTrack';

export type ReadResult = {
  tags: RawTags;
  picture: { mime: string; bytes: Uint8Array } | null;
  codec: string | null;
  bitrate: number | null;
  sampleRate: number | null;
};

/** Files bigger than this are skipped for tag reading (whole-file reads; Snae uses the same cap). */
export const MAX_TAG_READ_BYTES = 300 * 1024 * 1024;

/** The longest string value among native tags with this id (yt-dlp writes DESCRIPTION twice: text, and text;url). */
function nativeValue(meta: Pick<IAudioMetadata, 'native'>, id: string): string | null {
  let best: string | null = null;
  for (const tags of Object.values(meta.native)) {
    for (const t of tags) {
      if (t.id.toUpperCase() === id && typeof t.value === 'string' && t.value.length > (best?.length ?? 0)) best = t.value;
    }
  }
  return best;
}

/** What the file says about the song. Files from yt-dlp keep the video's description under DESCRIPTION or SYNOPSIS
 *  (Opus/Vorbis), or under ldes/desc (M4A, where the comment is only the page's address). */
export function commentOf(meta: Pick<IAudioMetadata, 'common' | 'native'>): string | null {
  const said = meta.common.comments?.map((x) => x.text).filter((t): t is string => Boolean(t)).join('\n') || nativeValue(meta, 'COMMENT');
  if (said && !/^\s*https?:\/\/\S+\s*$/.test(said)) return said;
  const told = ['LDES', 'DESC', 'DESCRIPTION', 'SYNOPSIS'].map((id) => nativeValue(meta, id)).find(Boolean);
  return [said, told].filter(Boolean).join('\n') || null;
}

/**
 * Read a file's tags. The whole file is read into memory first: many small reads through the
 * File System Access API are very slow on Android (research/product.md, Snae).
 */
export async function readTags(file: Blob): Promise<ReadResult> {
  const blob = new Blob([await file.arrayBuffer()], { type: file.type });
  const meta = await parseBlob(blob, {
    duration: true,
    skipPostHeaders: true,
    // Explicit limits (the library's own defaults). music-metadata 13 reads its defaults from a module
    // initialiser; in an esbuild bundle that initialiser had not run yet, so EVERY file failed with
    // "maxMemoryAllocation must be a positive safe integer" (found on the real library, 2026-12-10).
    maxMemoryAllocation: 64 * 1024 * 1024,
    maxMetadataEntries: 100_000,
    maxChapterCount: 1_000,
  });
  const c = meta.common;
  const pic = c.picture?.[0];
  const unsynced = c.lyrics?.map((l) => l.text).filter((t): t is string => Boolean(t)).join('\n\n') || null;
  return {
    tags: {
      title: c.title ?? null,
      artist: c.artist ?? null,
      artists: c.artists ?? [],
      album: c.album ?? null,
      albumArtist: c.albumArtist ?? null,
      trackNo: c.trackNumber ?? null,
      discNo: c.discNumber ?? null,
      year: c.year ?? null,
      date: c.date ?? nativeValue(meta, 'DATE'),
      genres: c.genres ?? [],
      lyrics: unsynced,
      comment: commentOf(meta),
      purl: nativeValue(meta, 'PURL'),
      durationMs: Math.round((meta.format.duration ?? 0) * 1000),
    },
    picture: pic ? { mime: pic.format, bytes: pic.data } : null,
    codec: meta.format.codec ?? null,
    bitrate: meta.format.bitrate ? Math.round(meta.format.bitrate) : null,
    sampleRate: meta.format.sampleRate ?? null,
  };
}
