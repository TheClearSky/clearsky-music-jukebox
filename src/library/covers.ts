import { extensionOf, isImageFile } from './model';

const FOLDER_COVER_NAMES = ['cover', 'folder', 'front', 'album', 'albumart'];

function stem(name: string): string {
  const dot = name.lastIndexOf('.');
  return (dot < 0 ? name : name.slice(0, dot)).normalize('NFC');
}

/**
 * Pick the cover image for an audio file from the names in its folder, without reading any bytes.
 * Order: an image with the same name ("Song.opus" + "Song.jpg", what yt-dlp writes), then a
 * folder-wide cover ("cover.jpg", "folder.png", ...). Returns the chosen image name and its kind, or null.
 * Within a kind, jpg beats png beats webp (smaller, and what downloaders write).
 */
export function pickCover(audioName: string, namesInFolder: readonly string[]): { name: string; source: 'sidecar' | 'folder' } | null {
  const images = namesInFolder.filter(isImageFile);
  if (images.length === 0) return null;
  const rank = (n: string) => ['jpg', 'jpeg', 'png', 'webp'].indexOf(extensionOf(n));
  const best = (list: string[]) => list.sort((a, b) => rank(a) - rank(b))[0] ?? null;

  const audioStem = stem(audioName);
  const sidecar = best(images.filter((n) => stem(n) === audioStem));
  if (sidecar) return { name: sidecar, source: 'sidecar' };

  const folder = best(images.filter((n) => FOLDER_COVER_NAMES.includes(stem(n).toLowerCase())));
  return folder ? { name: folder, source: 'folder' } : null;
}

/** Hex SHA-256 of bytes: the content address of a cover, so one album cover is stored once. */
export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
