import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Plugin } from 'vite';

/**
 * Start without internet (2027-01-01): at build time the list of this release's files is written into the service worker
 * (public/session-sw.js, its `BUILD` line).
 *   shell  fetched in the background after the first visit: the page, its code, styles and fonts, Now Playing included
 *   later  heavy or rarely opened: kept when first used (speech and sound engine, song-parts model, node editor, licences)
 *
 * THE DOOR RULE (2027-01-02). A feature's door is a file `<feature>.door.ts(x)`, or `<id>.game.tsx` for a game, and it is
 * only ever loaded with `import()`, by the page and never by a worker (workerRules stops the build: a worker's files are
 * built apart, so nobody would see that everybody gets them; a worker behind a door is fine). What is reached only through a door goes into `later`: code, styles, fonts, pictures,
 * workers and worklets. It is kept when it is first used. The next release brings all of a door that was used (`doors`),
 * also parts that are new in it. What is found here is written down for scripts/weight.mjs, which checks the sizes.
 */
export type BuildFile = { name: string; size: number };
export const WORKER_FILE = 'session-sw.js';
export const WORKER_MARK = 'const BUILD = null;';
/** A file above this is never in the first download, unless the start page itself loads it. */
export const HEAVY_BYTES = 600_000;

const isHeavy = (f: BuildFile) => f.size > HEAVY_BYTES || /\.(wasm|bin|txt)$/.test(f.name) || /(^|\/)(transformers|ort-)[^/]*$/.test(f.name);

export function sortFiles(files: BuildFile[], start: ReadonlySet<string>, optional: ReadonlySet<string>): { shell: string[]; later: string[] } {
  const shell: string[] = [];
  const later: string[] = [];
  for (const f of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    // (.woff: every browser with service workers takes the .woff2 beside it)
    if (f.name === 'index.html' || f.name === WORKER_FILE || /\.(map|woff)$/.test(f.name)) continue;
    ((isHeavy(f) || optional.has(f.name)) && !start.has(f.name) ? later : shell).push(f.name);
  }
  return { shell, later };
}

/** `doors`: what belongs to one door without its heavy files, the door's own file first. */
export type Build = { id: string; entry: string; shell: string[]; later: string[]; doors?: string[][] };
/** The worker of this build: its source with the list written in. */
export function writeWorker(source: string, build: Build): string {
  if (source.split(WORKER_MARK).length !== 2) throw new Error(`${WORKER_FILE}: the line "${WORKER_MARK}" must be there once`);
  return source.replace(WORKER_MARK, () => `const BUILD = ${JSON.stringify(build)};`);
}

type Chunk = { type: 'chunk'; fileName: string; code: string; isEntry: boolean; facadeModuleId: string | null; imports: string[]; dynamicImports: string[]; moduleIds: string[]; viteMetadata?: { importedCss: Set<string>; importedAssets: Set<string> } };
type Asset = { type: 'asset'; fileName: string; source: string | Uint8Array };

/** The node editor is a door too: it was there before the rule, so its file keeps its name. */
export const DOOR = /\/src\/(?:.+\/)?[^/]+\.(?:door\.tsx?|game\.tsx)$|\/src\/effects\/AdvancedEffects\.tsx$/;
const DEV_ROUTES = /\/src\/devRoutes\.tsx$/;
const slash = (id: string) => id.replaceAll('\\', '/').split('?')[0];

/** What scripts/weight.mjs checks. Paths of sources begin with `src/`, files are named as in the build. */
export type Report = {
  id: string;
  /** Loaded at once by the page. */
  start: string[];
  /** The whole first download, the page's own files included. */
  shell: string[];
  doors: { door: string; file: string; /** Loaded when it opens. */ first: string[]; /** And with everything it can load after that. */ all: string[] }[];
  /** A door that is part of another file, because something imports it directly. */
  open: { door: string; by: string[] }[];
  /** Files that nothing points to: nobody can say whether they are behind a door. */
  lost: string[];
  /** Not in the first download only because they are heavy, with no door in front: they would be missing offline. */
  heavy: string[];
  /** The app's own modules in each file, workers too (games: who loads what of whom). */
  modules: Record<string, string[]>;
  /** The local design tools are in this build (never in the published one). */
  dev: boolean;
};

/** What can be a file's name. (It starts only where a word starts: without that, one long word of packed data is searched
 *  again from each of its letters, minutes for some 100 kB.) */
export const NAMES = /(?<![\w.@~$+-])[\w.@~$+-]+\.\w+/g;

/** Follow a build from its start file. Exported for the tests. */
export function follow(out: readonly (Chunk | Asset)[], o: { devPages?: ReadonlySet<string>; importers?: (id: string) => readonly string[]; root?: string } = {}) {
  const files = new Map(out.map((f) => [f.fileName, f]));
  const byName = new Map(out.map((f) => [f.fileName.split('/').at(-1)!, f.fileName]));
  const chunks = out.filter((f): f is Chunk => f.type === 'chunk');
  const cssOfChunks = new Set(chunks.flatMap((c) => [...(c.viteMetadata?.importedCss ?? [])]));
  const isDoor = (c: Chunk) => !!c.facadeModuleId && DOOR.test(slash(c.facadeModuleId));
  const stop = (f: Chunk | Asset) => f.type === 'chunk' && (isDoor(f) || (!!o.devPages && f.moduleIds.some((id) => o.devPages!.has(slash(id)))));
  // Workers, worklets, fonts and pictures are no chunks of this build: they are known by their names in the text of the
  // file that uses them, which is the address the browser will ask for.
  const named = new Map<string, string[]>();
  const names = (f: Chunk | Asset): string[] => {
    let list = named.get(f.fileName);
    if (!list) {
      list = [];
      if (/\.(m?js|css)$/.test(f.fileName)) {
        const text = f.type === 'chunk' ? f.code : typeof f.source === 'string' ? f.source : Buffer.from(f.source).toString('utf8');
        for (const m of new Set(text.match(NAMES) ?? [])) {
          const n = byName.get(m);
          // (a chunk also lists the code and the styles of everything it can import: those come by `dynamicImports`)
          if (n && n !== f.fileName && !(f.type === 'chunk' && (files.get(n)!.type === 'chunk' || cssOfChunks.has(n)))) list.push(n);
        }
      }
      named.set(f.fileName, list);
    }
    return list;
  };
  /** Everything from here. `lazy`: with all that is loaded later, up to the next door. */
  const walk = (from: readonly (Chunk | Asset)[], lazy: boolean): Set<string> => {
    const seen = new Set<string>();
    const visit = (f: Chunk | Asset | undefined, asked: boolean) => {
      if (!f || seen.has(f.fileName) || (asked && stop(f))) return;
      seen.add(f.fileName);
      if (f.type === 'chunk') {
        f.viteMetadata?.importedCss.forEach((x) => visit(files.get(x), false));
        f.imports.forEach((x) => visit(files.get(x), false));
        if (lazy) f.dynamicImports.forEach((x) => visit(files.get(x), true));
      }
      if (lazy) names(f).forEach((x) => visit(files.get(x), true));
    };
    from.forEach((f) => visit(f, false));
    return seen;
  };
  const entry = chunks.find((c) => c.isEntry);
  if (!entry) throw new Error('pwa-shell: no start file in the build');
  const start = walk([entry], false);
  const reached = walk([entry], true);
  const not = (s: Set<string>) => [...s].filter((x) => !reached.has(x));
  const doorChunks = chunks.filter((c) => isDoor(c) && !reached.has(c.fileName));
  const doors = doorChunks.map((c) => ({ chunk: c, first: not(walk([c], false)), all: not(walk([c], true)) }));
  // Behind a door, or only on the pages of the design tools.
  const optional = new Set([...doors.flatMap((d) => d.all), ...not(walk(chunks.filter((c) => !reached.has(c.fileName)), true))]);
  const open = chunks.flatMap((c) => c.moduleIds.filter((id) => DOOR.test(slash(id)) && (slash(id) !== slash(c.facadeModuleId ?? '') || reached.has(c.fileName))).map((id) => ({ door: id, by: [...(o.importers?.(id) ?? [])] })));
  const lost = out.filter((f) => f.type === 'asset' && !reached.has(f.fileName) && !optional.has(f.fileName)).map((f) => f.fileName);
  return { entry, start, reached, optional, doors, open, lost, chunks };
}

type Graph = { getModuleIds(): Iterable<string>; getModuleInfo(id: string): { isEntry: boolean; importedIds: readonly string[]; dynamicallyImportedIds: readonly string[] } | null };
/** Every module that can be reached without going through a door. A package outside of it must not join the one vendor
 *  file (vite.config.ts): that is loaded with the page. */
export function withoutDoors(g: Graph): Set<string> {
  const seen = new Set<string>();
  const todo = [...g.getModuleIds()].filter((id) => g.getModuleInfo(id)?.isEntry);
  for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    const m = g.getModuleInfo(id);
    if (m) todo.push(...m.importedIds, ...m.dynamicallyImportedIds.filter((x) => !DOOR.test(slash(x))));
  }
  return seen;
}

/** What the workers of this build are made of: file -> modules. Each worker is a build of its own. */
const inWorkers = new Map<string, string[]>();
/** For `worker.plugins` in vite.config.ts. */
export function workerRules(): Plugin {
  return {
    name: 'worker-rules',
    apply: 'build',
    generateBundle(_, bundle) {
      for (const c of Object.values(bundle)) {
        if (c.type !== 'chunk') continue;
        for (const id of c.moduleIds) {
          if (!DOOR.test(slash(id))) continue;
          const m = this.getModuleInfo(id), by = [...(m?.importers ?? []), ...(m?.dynamicImporters ?? [])].map((x) => slash(x).split('/').at(-1));
          this.error(`a worker must not open a door: ${slash(id)} is loaded by ${by.join(', ') || 'a worker'}. Let the page open the door, or give the file another name (scripts/pwaShell.ts)`);
        }
        inWorkers.set(c.fileName, [...c.moduleIds]);
      }
    },
  };
}

export function pwaShell({ report = 'node_modules/.cache/jukebox-weight.json' }: { report?: string } = {}): Plugin {
  let publicDir = '';
  let root = '';
  return {
    name: 'pwa-shell',
    apply: 'build',
    configResolved: (c) => void ((publicDir = c.publicDir), (root = c.root)),
    writeBundle(options, bundle) {
      const out = Object.values(bundle) as unknown as (Chunk | Asset)[];
      const devPages = new Set<string>();
      for (const id of this.getModuleIds()) if (DEV_ROUTES.test(slash(id))) this.getModuleInfo(id)?.dynamicallyImportedIds.forEach((x) => devPages.add(slash(x)));
      const { entry, start, optional, doors, open, lost, chunks } = follow(out, { devPages, importers: (id) => this.getModuleInfo(id)?.importers ?? [] });

      const bytes = new Map<string, Buffer>();
      for (const o of out) bytes.set(o.fileName, Buffer.from(o.type === 'chunk' ? o.code : o.source));
      const own = existsSync(publicDir) ? readdirSync(publicDir) : [];
      for (const n of own) bytes.set(n, readFileSync(join(publicDir, n)));
      const { shell, later } = sortFiles([...bytes].map(([name, b]) => ({ name, size: b.byteLength })), start, optional);

      const page = bytes.get('index.html');
      if (!page?.includes(entry.fileName)) throw new Error('pwa-shell: index.html does not load the start file');
      const print = createHash('sha256').update(page).update(shell.join()).update(later.join()).digest('hex').slice(0, 8);
      // (the time first: the worker takes the newest whole release by name)
      const id = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${print}`;
      const source = bytes.get(WORKER_FILE);
      if (!source) throw new Error(`pwa-shell: public/${WORKER_FILE} is missing`);
      const groups = doors.map((d) => [d.chunk.fileName, ...d.all.filter((n) => n !== d.chunk.fileName && later.includes(n) && !isHeavy({ name: n, size: bytes.get(n)!.byteLength }))]);
      writeFileSync(join(options.dir!, WORKER_FILE), writeWorker(source.toString('utf8'), { id, entry: entry.fileName, shell, later, doors: groups }));

      const src = (x: string) => relative(root, slash(x).replace(/^\0/, '')).replaceAll('\\', '/');
      const facts: Report = {
        id,
        start: [...start],
        shell,
        doors: doors.map((d) => ({ door: src(d.chunk.facadeModuleId!), file: d.chunk.fileName, first: d.first, all: d.all })),
        open: open.map((x) => ({ door: src(x.door), by: x.by.map(src) })),
        lost: lost.filter((n) => shell.includes(n) && !own.includes(n)),
        heavy: later.filter((n) => !optional.has(n)),
        modules: Object.fromEntries([...chunks.map((c) => [c.fileName, c.moduleIds] as const), ...[...inWorkers].filter(([n]) => bytes.has(n))].map(([n, ids]) => [n, ids.map(src).filter((m) => m.startsWith('src/'))])),
        dev: devPages.size > 0,
      };
      const at = join(root, report);
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, JSON.stringify(facts));

      const all = ['index.html', ...shell].map((n) => bytes.get(n)!);
      const mb = (n: number) => `${(n / 1e6).toFixed(2)} MB`;
      const sent = all.reduce((n, b, i) => n + (i && /\.(woff2|png)$/.test(shell[i - 1]) ? b.byteLength : gzipSync(b).byteLength), 0);
      console.log(`\n[pwa-shell] first download: ${all.length} files, ${mb(sent)} sent (${mb(all.reduce((n, b) => n + b.byteLength, 0))} unpacked); ${later.length} files kept when first used`);
    },
  };
}
