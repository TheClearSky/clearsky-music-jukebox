import { z } from 'zod';

/** Bumped when the scanner extracts new fields; tracks scanned with an older version are re-read. */
export const METADATA_VERSION = 6; // 6: film songs ("Song | Film | Actors | Singers", credits.ts) (2026-12-28); 2: quote unwrapping, "Title" by Artist, bracketed artists, 【】 tags; 3: K-pop Artist 'Title', label channels + 4: quoted title followed by noise (2026-12-10); 5: multi-artist credits (x / vs / 、 / comma lists / multi-value ARTISTS tag split into artist + featuring, known acts kept whole) (2026-12-12)

/** The folder of songs kept inside the app (keptSongs.ts), in the browser's private storage. */
export const KEPT_ID = 'kept-from-sessions';

export const AUDIO_EXTENSIONS = ['mp3', 'm4a', 'aac', 'opus', 'ogg', 'oga', 'webm', 'flac', 'wav'] as const;
export const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp'] as const;

export const TrackSchema = z.object({
  /** Folder-relative path with "/" separators, e.g. "My songs/001 - Ida Lune - … [Zz9yX8wV7u6].opus". Unique per linked folder. */
  fileKey: z.string(),
  folderId: z.string(),
  /** Stable identity that survives moves/renames; stats and likes hang off it. */
  trackKey: z.string(),
  title: z.string(),
  artist: z.string(),
  featuring: z.array(z.string()),
  album: z.string().nullable(),
  albumArtist: z.string().nullable(),
  trackNo: z.number().int().nullable(),
  discNo: z.number().int().nullable(),
  /** Release year when the tags carry one; null for upload dates (see uploadDate). */
  year: z.number().int().nullable(),
  /** "YYYY-MM-DD" when the date tag is a video upload date (yt-dlp style), else null. */
  uploadDate: z.string().nullable(),
  /** Real music genres only; video-site categories ("Music", "People & Blogs") are dropped. */
  genres: z.array(z.string()),
  durationMs: z.number().nonnegative(),
  codec: z.string().nullable(),
  bitrate: z.number().nullable(),
  sampleRate: z.number().nullable(),
  /** SHA-256 of the cover image bytes (content-addressed store), or null. */
  coverId: z.string().nullable(),
  coverSource: z.enum(['embedded', 'sidecar', 'folder']).nullable(),
  /** Plain lyrics found in the file (lyrics tag, or a "Lyrics:" block in a description). */
  plainLyrics: z.string().nullable(),
  /** Source page when the file came from a video site (yt-dlp `purl`). */
  sourceUrl: z.string().nullable(),
  /** The tags as found, so the UI can offer "show original". */
  raw: z.object({ title: z.string().nullable(), artist: z.string().nullable(), genre: z.string().nullable() }),
  sizeBytes: z.number().nonnegative(),
  lastModified: z.number(),
  scannedAt: z.number(),
  metadataVersion: z.number().int(),
  /** Set when this browser cannot decode the file (e.g. ALAC). */
  unplayable: z.boolean(),
});
export type Track = z.infer<typeof TrackSchema>;

export const LinkedFolderSchema = z.object({
  id: z.string(),
  name: z.string(),
  linkedAt: z.number(),
  lastScanAt: z.number().nullable(),
  trackCount: z.number().int(),
  /** The user stopped its scan: it is not taken up again by itself. */
  stopped: z.boolean().optional(),
});
export type LinkedFolder = z.infer<typeof LinkedFolderSchema>;

export type Cover = { id: string; mime: string; bytes: Blob; width: number | null; height: number | null };

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}
export function isAudioFile(name: string): boolean {
  return (AUDIO_EXTENSIONS as readonly string[]).includes(extensionOf(name)) && !name.startsWith('.');
}
export function isImageFile(name: string): boolean {
  return (IMAGE_EXTENSIONS as readonly string[]).includes(extensionOf(name));
}
