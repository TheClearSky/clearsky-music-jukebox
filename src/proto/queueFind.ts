/** Lower-case and accent-free, as the library's search does it. */
const plain = (s: string) => s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();

/** The search in the queue card: every word is somewhere in the title or the artist. Empty: null, nothing is searched. */
export function queueFind(text: string): ((title: string, artist: string) => boolean) | null {
  const words = plain(text).split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  return (title, artist) => {
    const hay = plain(`${title} ${artist}`);
    return words.every((w) => hay.includes(w));
  };
}
export const foundLine = (n: number, of: number) => (n ? `${n} of ${of} songs in the queue` : 'No song in the queue matches');
