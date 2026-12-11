/**
 * OPT-IN check against a real music folder (never runs in CI):
 *   REAL_LIBRARY="/path/to/your/music" npx vitest run src/__tests__/real-library.test.ts
 * Read-only: files are read through Node's fs; nothing is written anywhere.
 */
import { opendir, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Track } from '@/library/model';
import { scanFolder, type DirLike, type FileLike } from '@/library/scan';

const ROOT = process.env.REAL_LIBRARY;

function dirLike(path: string): DirLike {
  return {
    kind: 'directory',
    name: basename(path),
    async *entries() {
      for await (const d of await opendir(path)) {
        const p = join(path, d.name);
        if (d.isDirectory()) yield [d.name, dirLike(p)] as [string, DirLike];
        else {
          const handle: FileLike = {
            kind: 'file',
            name: d.name,
            getFile: async () => new File([(await readFile(p)) as Uint8Array<ArrayBuffer>], d.name, { lastModified: (await stat(p)).mtimeMs }),
          };
          yield [d.name, handle] as [string, FileLike];
        }
      }
    },
  };
}

const ONE = process.env.REAL_FILE;
describe.skipIf(!ONE)('real file tags (debug)', () => {
  it('prints what readTags sees', async () => {
    const { readTags } = await import('@/library/readTags');
    const { parseBlob } = await import('music-metadata');
    const file = new File([(await readFile(ONE!)) as Uint8Array<ArrayBuffer>], basename(ONE!));
    const r = await readTags(file);
    console.log(JSON.stringify({ ...r.tags, comment: r.tags.comment?.slice(0, 300) }, null, 1));
    const meta = await parseBlob(file);
    console.log('common.comments:', JSON.stringify(meta.common.comments)?.slice(0, 200));
    console.log('native ids:', Object.entries(meta.native).map(([k, v]) => `${k}: ${v.map((t) => t.id).join(',')}`).join(' | '));
  });
});

describe.skipIf(!ROOT)('real library scan', () => {
  it('reads every file with tags, covers and identity', async () => {
    const tracks: Track[] = [];
    const coverIds = new Set<string>();
    const t0 = performance.now();
    const r = await scanFolder(dirLike(ROOT!), 'real', {
      existing: new Map(),
      saveBatch: async (t, c) => {
        tracks.push(...t);
        for (const x of c) coverIds.add(x.id);
      },
      removeMissing: async () => 0,
      progress: () => {},
    });
    const secs = (performance.now() - t0) / 1000;
    const n = tracks.length || 1;
    const pct = (k: number) => `${k} (${((100 * k) / n).toFixed(1)}%)`;
    const keys = new Map<string, number>();
    for (const t of tracks) keys.set(t.trackKey, (keys.get(t.trackKey) ?? 0) + 1);
    const report = [
      JSON.stringify(r),
      `time ${secs.toFixed(1)} s (${((1000 * secs) / Math.max(1, r.found)).toFixed(0)} ms/track)`,
      `with cover ${pct(tracks.filter((t) => t.coverId).length)}; unique covers ${coverIds.size}; plain lyrics ${pct(tracks.filter((t) => t.plainLyrics).length)}`,
      `Unknown artist ${pct(tracks.filter((t) => t.artist === 'Unknown artist').length)}; zero duration ${pct(tracks.filter((t) => !t.durationMs).length)}; album ${pct(tracks.filter((t) => t.album).length)}; genre ${pct(tracks.filter((t) => t.genres.length).length)}`,
      `trackKey collisions ${[...keys.values()].filter((v) => v > 1).length}`,
      ...tracks.filter((_, i) => i % 47 === 0).slice(0, 10).map((t) => `  ${t.artist} | ${t.title}${t.featuring.length ? ` (feat. ${t.featuring.join(', ')})` : ''} | ${(t.durationMs / 1000).toFixed(0)} s | cover:${t.coverSource} | lyrics:${t.plainLyrics ? 'yes' : 'no'}`),
    ];
    console.log(report.join('\n'));
    expect(r.failed).toBe(0);
    expect(tracks.length).toBe(r.found);
  }, 600_000);
});
