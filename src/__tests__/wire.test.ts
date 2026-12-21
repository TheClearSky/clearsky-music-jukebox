import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PROTO, VER_WAIT_MS, versionLine, versionNotes, type VerHeard } from '@/together/wire';
import { WIRE } from '@/together/wireSchemas';

/** The fingerprint of every session message's shape. A new entry here = a new PROTO (2026-12-21, wire.ts). */
const KNOWN: Record<number, string> = {
  2: '5d654e303caea81d', // 2026-12-21: the first build that says its version (builds before it say nothing = older)
  3: 'b23d3b1119e73bb5', // 2026-12-21: guest requests carry their page id (once.ts)
};
const fingerprint = () => {
  const shapes = Object.fromEntries(Object.entries(WIRE).sort(([a], [b]) => a.localeCompare(b)).map(([k, s]) => [k, z.toJSONSchema(s, { unrepresentable: 'any', io: 'input' })]));
  return createHash('sha256').update(JSON.stringify(shapes)).digest('hex').slice(0, 16);
};
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? (f === '__tests__' ? [] : files(p)) : /\.tsx?$/.test(f) ? [p] : []; });

describe('the version of the session messages (wire.ts)', () => {
  it('PROTO goes up whenever a message changes shape', () => {
    const now = fingerprint();
    expect(KNOWN[PROTO], `the session messages changed (fingerprint ${now}): raise PROTO in wire.ts to ${PROTO + 1} and add "${PROTO + 1}: '${now}'" to KNOWN`).toBe(now);
  });
  it('every channel the app opens is in the list (so the fingerprint sees it)', () => {
    const opened = files(join(__dirname, '..')).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/^(?!\s*(?:\*|\/\/)).*\broom\.channel\(/gm)].map(() => f));
    expect(opened.length).toBe(Object.keys(WIRE).length - 1); // (the byte messages go over the data channel, not room.channel)
  });
  it('who reloads: older (or silent for long enough) = them; newer = me; same = nobody', () => {
    const m = [{ id: 'a', name: 'Pocket' }, { id: 'b', name: 'Desk' }];
    const h = (ver: VerHeard['ver'], since = 0) => ({ ver, since });
    expect(versionNotes(m, new Map([['a', h({ proto: PROTO, build: 'x' })], ['b', h({ proto: PROTO, build: 'y' })]]), 10)).toEqual([]);
    expect(versionNotes(m, new Map([['a', h({ proto: PROTO - 1, build: 'x' })]]), 10)).toEqual([{ id: 'a', name: 'Pocket', reload: 'them' }]);
    expect(versionNotes(m, new Map([['a', h({ proto: PROTO + 1, build: 'x' })]]), 10)).toEqual([{ id: 'a', name: 'Pocket', reload: 'me' }]);
    expect(versionNotes(m, new Map([['a', h(null, 0)]]), VER_WAIT_MS - 1)).toEqual([]);
    expect(versionNotes(m, new Map([['a', h(null, 0)]]), VER_WAIT_MS)).toEqual([{ id: 'a', name: 'Pocket', reload: 'them' }]);
    expect(versionLine([{ id: 'a', name: 'Pocket', reload: 'them' }])).toBe('Pocket runs an older version of the app: reload it');
    expect(versionLine([{ id: 'a', name: 'Pocket', reload: 'them' }, { id: 'b', name: 'Desk', reload: 'them' }])).toBe('2 devices run an older version of the app: reload them');
    expect(versionLine([{ id: 'b', name: 'Desk', reload: 'me' }])).toMatch(/^This page runs an older version/);
  });
});
