import { door } from '@/lib/door';
import { definePart } from './part';

/** The recap after a session (M24). It sends nothing: recap/recap-note.door.ts only looks. */
const notes = door(() => import('../recap/recap-note.door'));
type Book = ReturnType<Awaited<ReturnType<typeof notes.get>>['keepNotes']>;
let book: Book | null = null;
let n = 0;

export default definePart({
  name: 'recap',
  order: 'recap',
  channels: {},
  async start(room, live) {
    const me = ++n;
    // (also when no recap is wanted: it drops what was written before, and begins when that is changed)
    // (did not come: this session has no recap, and that is all)
    const m = await notes.get().catch(() => null);
    if (m && me === n) book = m.keepNotes(room, live);
  },
  end(e) {
    n++;
    const b = book;
    book = null;
    b?.end(e);
  },
  logHead: (): Record<string, string> => (book ? { recap: `${book.songs()} songs noted` } : {}),
});
