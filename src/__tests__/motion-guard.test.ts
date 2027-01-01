import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * What opens must also close smoothly. A menu, dialog or part that is shown with a condition needs a way out: `ref={pop}`
 * / `ref={fold}` (ui/motion.ts) or <Fold> (ui/Fold.tsx). This reads the app's own files and names the ones without.
 */
const SRC = join(__dirname, '..');
// Design boards and earlier shells: the app does not show them.
const SKIP = /[\\/](picker|label|__tests__)[\\/]|[\\/]Proto[A-Z]?\d?\.tsx$|ProtoPage|[Bb]oards?\.tsx$|LibraryPage|registry/;
const LIVE_SHELL = /ProtoA3\.tsx$/;
const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx') && (LIVE_SHELL.test(f) || !SKIP.test(`/${f}`)));
const read = (f: string) => readFileSync(join(SRC, f), 'utf8');

/** Cards with a way out of their own (a class, or the page transition of kit.tsx `go`). */
const OWN = ['tk tk-', 'tg-pop ', 'ly-sheet', 'pb-qcard', 'fx-sheet', 'fx-palette', 'px-np', 'snd-sheet', 'sheet'];

describe('what opens also closes smoothly', () => {
  it('finds the files', () => expect(files.length).toBeGreaterThan(60));

  it('every floating menu and dialog has a way out', () => {
    const bad: string[] = [];
    for (const f of files) {
      const s = read(f);
      for (const m of s.matchAll(/<(?:div|section|aside|span)\b[^>]*?\brole=(?:"(?:menu|dialog|alertdialog)"|\{[^}]*'dialog'[^}]*\})[\s\S]*?>/g)) {
        const tag = m[0];
        if (/ref=\{(?:pop|folds?|fade|\w*(?:Ref|Out))\}/.test(tag) || OWN.some((c) => tag.includes(c))) continue;
        // (a dialog inside its own scrim leaves with it)
        if (/ref=\{pop\}[^>]*scrim/.test(s.slice(Math.max(0, m.index - 400), m.index))) continue;
        bad.push(`${f}: ${tag.replace(/\s+/g, ' ').slice(0, 120)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('nothing folds with <details> (it cannot close smoothly)', () => {
    expect(files.filter((f) => /<details[\s>](?!, )/.test(read(f).replace(/\/\*[\s\S]*?\*\//g, '')))).toEqual([]);
  });

  it('a key that opens something next to it does not cut it off', () => {
    // `{open && <ol ...>}` right under a key with aria-expanded: the list must fold.
    const bad: string[] = [];
    for (const f of files)
      for (const m of read(f).matchAll(/aria-expanded=\{!?(\w+)\}/g)) {
        const s = read(f);
        const hit = new RegExp(`\\{${m[1]} && (?:\\(\\s*)?<(?:ol|ul|div|p|section)\\b[^>]*>`).exec(s.slice(m.index));
        if (hit && !/ref=\{/.test(hit[0])) bad.push(`${f}: ${hit[0].slice(0, 100)}`);
      }
    expect(bad).toEqual([]);
  });
});
