import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * M12 regression (2026-12-19): TogetherSealPopover called useHostRules() only when `s.role === 'host'`, so the hook
 * order changed the moment hosting started and the app fell to the router's error page. The repo has no DOM test
 * renderer (and takes no new dependencies), so this guards the class of bug statically: in the Listen together UI and
 * the shared files M12 touched, no React hook is called inside a ternary branch or after `&&` / `||` on one line. The
 * real idle -> host transition is driven in the browser by the M12 WP4 e2e (no page error allowed).
 */
const ROOT = join(__dirname, '..');
const files = [
  ...readdirSync(join(ROOT, 'together/ui')).filter((f) => f.endsWith('.tsx')).map((f) => join(ROOT, 'together/ui', f)),
  join(ROOT, 'collections/PlaylistsTab.tsx'),
  join(ROOT, 'collections/tempPlayerLink.ts'),
];

/** Lines where a hook call follows a `?`, `&&` or `||` operator (comments and strings blanked first). */
export function conditionalHooks(src: string): string[] {
  const out: string[] = [];
  src.split(/\r?\n/).forEach((raw, i) => {
    const line = raw
      .replace(/\/\/.*$/, '')
      .replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, '""');
    const op = line.search(/\s\?\s|&&|\|\|/);
    if (op < 0) return;
    if (/\buse[A-Z]\w*\s*\(/.test(line.slice(op))) out.push(`${i + 1}: ${raw.trim()}`);
  });
  return out;
}

describe('M12: hooks are never called conditionally', () => {
  it('catches the shape of the original bug', () => {
    expect(conditionalHooks("  const askKey = s.role === 'host' ? (fullCards(useHostRules().book).at(-1)?.key ?? null) : null;")).toHaveLength(1);
    expect(conditionalHooks('  const ok = ready && useRemote().active;')).toHaveLength(1);
    expect(conditionalHooks('  const book = useHostRules().book;\n  const k = s.role === "host" ? fullCards(book) : null;')).toHaveLength(0);
  });
  for (const f of files) {
    it(f.slice(ROOT.length + 1).replace(/\\/g, '/'), () => {
      expect(conditionalHooks(readFileSync(f, 'utf8'))).toEqual([]);
    });
  }
});
