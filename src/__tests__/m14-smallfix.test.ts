import { afterEach, describe, expect, it } from 'vitest';
import { keyColumns, remoteFit } from '@/together/ui/m12Look';

/**
 * M14 leftovers item 10 (2026-12-19): look b's key columns. Made-up song ids only. (The host's Undo of a guest's move
 * on its own list is gone with that list, 2026-12-22.)
 */

afterEach(() => {
  remoteFit.keyColumns = true;
});

describe('M14 item 10: look b keeps its key columns', () => {
  type A = { label: string; op: string };
  const k = (label: string, op: string): A => ({ label, op });
  const full = [k('Play now', 'now'), k('Play next', 'next'), k('Move up', 'move'), k('Move down', 'move'), k('Remove', 'remove')];
  it('the first row of a part (no Move up) and the last (no Move down) get an empty cell in that column', () => {
    const first = full.filter((a) => a.label !== 'Move up');
    const last = full.filter((a) => a.label !== 'Move down');
    const only = full.filter((a) => a.op !== 'move');
    expect(keyColumns(first).map((a) => a?.label ?? null)).toEqual(['Play now', 'Play next', null, 'Move down', 'Remove']);
    expect(keyColumns(last).map((a) => a?.label ?? null)).toEqual(['Play now', 'Play next', 'Move up', null, 'Remove']);
    expect(keyColumns(only).map((a) => a?.label ?? null)).toEqual(['Play now', 'Play next', null, null, 'Remove']);
    expect(keyColumns(full)).toEqual(full);
  });
  it('a search result (three keys, no Remove) is unchanged; the switch off gives the old rows', () => {
    const lib = [k('Play next', 'next'), k('Add to the end', 'add'), k('Play now', 'now')];
    expect(keyColumns(lib)).toEqual(lib);
    remoteFit.keyColumns = false;
    const first = full.slice(0, 2).concat(full.slice(3));
    expect(keyColumns(first)).toEqual(first);
  });
});
