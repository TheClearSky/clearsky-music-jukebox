// Reads the lyrics tags of one song file off the main thread (music-metadata stays out of the main bundle).
import { parseBlob } from 'music-metadata';
import { lyricsFromNative, type EmbeddedLyrics, type NativeTags } from './embedded';

export type EmbeddedRequest = { id: number; file: Blob };
export type EmbeddedReply = { id: number; ok: true; lyrics: EmbeddedLyrics } | { id: number; ok: false; error: string };

const post = (m: EmbeddedReply) => (self as unknown as { postMessage(message: EmbeddedReply): void }).postMessage(m);

self.onmessage = async (event: MessageEvent<EmbeddedRequest>) => {
  const { id, file } = event.data;
  try {
    // Same explicit limits as the scanner (src/library/readTags.ts explains why they must be passed).
    const meta = await parseBlob(file, { duration: false, skipCovers: true, skipPostHeaders: true, maxMemoryAllocation: 64 * 1024 * 1024, maxMetadataEntries: 100_000, maxChapterCount: 1_000 });
    post({ id, ok: true, lyrics: lyricsFromNative(meta.native as NativeTags) });
  } catch (e) {
    post({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
