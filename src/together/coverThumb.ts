import { coverUrl } from '@/library/store';

/** A cover as a small JPEG data URL for the other devices: `px` wide, at most `max` characters. Null: none, or unreadable. */
export async function coverThumb(coverId: string, px: number, max: number): Promise<string | null> {
  try {
    const url = await coverUrl(coverId);
    if (!url) return null;
    const bmp = await createImageBitmap(await (await fetch(url)).blob(), { resizeWidth: px, resizeHeight: px, resizeQuality: 'medium' });
    const cv = document.createElement('canvas');
    cv.width = cv.height = px;
    cv.getContext('2d')?.drawImage(bmp, 0, 0);
    bmp.close();
    for (const q of [0.72, 0.55, 0.4, 0.25]) {
      const d = cv.toDataURL('image/jpeg', q);
      if (d.length <= max) return d;
    }
  } catch {
    // not a picture this browser reads
  }
  return null;
}
