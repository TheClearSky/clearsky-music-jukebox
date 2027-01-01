import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Plugin } from 'vite';

/**
 * Start without internet (2027-01-01): at build time the list of this release's files is written into the service worker
 * (public/session-sw.js, its `BUILD` line).
 *   shell  fetched in the background after the first visit: the page, its code, styles and fonts, Now Playing included
 *   later  heavy or rarely opened: kept when first used (speech and sound engine, song-parts model, node editor, licences)
 */
export type BuildFile = { name: string; size: number };
export const WORKER_FILE = 'session-sw.js';
export const WORKER_MARK = 'const BUILD = null;';
/** A file above this is never in the first download, unless the start page itself loads it. */
export const HEAVY_BYTES = 600_000;

export function sortFiles(files: BuildFile[], start: ReadonlySet<string>, optional: ReadonlySet<string>): { shell: string[]; later: string[] } {
  const shell: string[] = [];
  const later: string[] = [];
  for (const f of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    // (.woff: every browser with service workers takes the .woff2 beside it)
    if (f.name === 'index.html' || f.name === WORKER_FILE || /\.(map|woff)$/.test(f.name)) continue;
    const heavy = f.size > HEAVY_BYTES || optional.has(f.name) || /\.(wasm|bin|txt)$/.test(f.name) || /(^|\/)(transformers|ort-)[^/]*$/.test(f.name);
    (heavy && !start.has(f.name) ? later : shell).push(f.name);
  }
  return { shell, later };
}

/** The worker of this build: its source with the list written in. */
export function writeWorker(source: string, build: { id: string; entry: string; shell: string[]; later: string[] }): string {
  if (source.split(WORKER_MARK).length !== 2) throw new Error(`${WORKER_FILE}: the line "${WORKER_MARK}" must be there once`);
  return source.replace(WORKER_MARK, () => `const BUILD = ${JSON.stringify(build)};`);
}

type Chunk = { type: 'chunk'; fileName: string; code: string; isEntry: boolean; imports: string[]; dynamicImports: string[]; moduleIds: string[]; viteMetadata?: { importedCss: Set<string>; importedAssets: Set<string> } };
type Asset = { type: 'asset'; fileName: string; source: string | Uint8Array };

/** Pages opened by few people, with everything only they need: the node editor and the local design tools. */
const OPTIONAL_PAGE = /\/src\/effects\/AdvancedEffects\.tsx$/;
const DEV_ROUTES = /\/src\/devRoutes\.tsx$/;

export function pwaShell(): Plugin {
  let publicDir = '';
  return {
    name: 'pwa-shell',
    apply: 'build',
    configResolved: (c) => void (publicDir = c.publicDir),
    writeBundle(options, bundle) {
      const out = Object.values(bundle) as unknown as (Chunk | Asset)[];
      const chunks = new Map(out.flatMap((o) => (o.type === 'chunk' ? [[o.fileName, o] as const] : [])));
      const slash = (id: string) => id.replaceAll('\\', '/');
      const devPages = new Set<string>();
      for (const id of this.getModuleIds()) if (DEV_ROUTES.test(slash(id))) this.getModuleInfo(id)?.dynamicallyImportedIds.forEach((x) => devPages.add(slash(x)));
      const stop = (c: Chunk) => c.moduleIds.some((id) => OPTIONAL_PAGE.test(slash(id)) || devPages.has(slash(id)));
      const walk = (from: Chunk[], lazy: boolean) => {
        const seen = new Set<string>();
        const visit = (c: Chunk | undefined, asked: boolean) => {
          if (!c || seen.has(c.fileName) || (asked && stop(c))) return;
          seen.add(c.fileName);
          c.viteMetadata?.importedCss.forEach((x) => seen.add(x));
          c.imports.forEach((x) => visit(chunks.get(x), false));
          if (lazy) c.dynamicImports.forEach((x) => visit(chunks.get(x), true));
        };
        from.forEach((c) => visit(c, false));
        return seen;
      };
      const entry = [...chunks.values()].find((c) => c.isEntry);
      if (!entry) throw new Error('pwa-shell: no start file in the build');
      const start = walk([entry], false);
      const reached = walk([entry], true);
      const optional = new Set<string>();
      for (const c of chunks.values()) if (!reached.has(c.fileName)) [c.fileName, ...(c.viteMetadata?.importedCss ?? [])].forEach((x) => !reached.has(x) && optional.add(x));

      const bytes = new Map<string, Buffer>();
      for (const o of out) bytes.set(o.fileName, Buffer.from(o.type === 'chunk' ? o.code : o.source));
      if (existsSync(publicDir)) for (const n of readdirSync(publicDir)) bytes.set(n, readFileSync(join(publicDir, n)));
      const { shell, later } = sortFiles([...bytes].map(([name, b]) => ({ name, size: b.byteLength })), start, optional);

      const page = bytes.get('index.html');
      if (!page?.includes(entry.fileName)) throw new Error('pwa-shell: index.html does not load the start file');
      const print = createHash('sha256').update(page).update(shell.join()).update(later.join()).digest('hex').slice(0, 8);
      // (the time first: the worker takes the newest whole release by name)
      const id = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${print}`;
      const source = bytes.get(WORKER_FILE);
      if (!source) throw new Error(`pwa-shell: public/${WORKER_FILE} is missing`);
      writeFileSync(join(options.dir!, WORKER_FILE), writeWorker(source.toString('utf8'), { id, entry: entry.fileName, shell, later }));
      const all = ['index.html', ...shell].map((n) => bytes.get(n)!);
      const mb = (n: number) => `${(n / 1e6).toFixed(2)} MB`;
      const sent = all.reduce((n, b, i) => n + (i && /\.(woff2|png)$/.test(shell[i - 1]) ? b.byteLength : gzipSync(b).byteLength), 0);
      console.log(`\n[pwa-shell] first download: ${all.length} files, ${mb(sent)} sent (${mb(all.reduce((n, b) => n + b.byteLength, 0))} unpacked); ${later.length} files kept when first used`);
    },
  };
}
