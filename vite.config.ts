import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { pwaShell, withoutDoors, workerRules } from './scripts/pwaShell';

const APP = 'clearsky-music-jukebox';
/** What the app can reach without opening a feature's door (one walk per build). */
let reachable: Set<string> | null = null;

/**
 * THIRD_PARTY_LICENSES.txt: every npm package that ends up in the bundle, with
 * its OWN license file copied byte for byte (never retyped). Same approach as
 * watch-together. The fonts are OFL-1.1; their license files ship in the packages.
 */
/** Packages met in the workers' own bundles: they are written into the main bundle's list. */
const workerRoots = new Set<string>();
function bundledLicenses(inWorker = false): Plugin {
  const packageRoot = (id: string): string | null => {
    let dir = dirname(id.split('?')[0]);
    for (let depth = 0; depth < 12; depth += 1) {
      const manifest = join(dir, 'package.json');
      if (existsSync(manifest)) {
        try {
          const json = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string; version?: string };
          if (json.name && json.version) return dir;
        } catch {
          // keep walking up
        }
      }
      const parent = dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
    return null;
  };
  return {
    name: 'bundled-licenses',
    apply: 'build',
    generateBundle(_options, bundle) {
      const roots = new Set<string>();
      for (const output of Object.values(bundle)) {
        // Fonts arrive as CSS assets, not chunks: their packages are added from the module graph below.
        if (output.type !== 'chunk') continue;
        for (const id of Object.keys(output.modules)) {
          const normalized = id.replaceAll('\\', '/');
          if (normalized.includes(`/${APP}/src/`) || normalized.startsWith('\0')) continue;
          const root = packageRoot(id.replace(/^\0/, ''));
          if (root && !root.replaceAll('\\', '/').endsWith(`/${APP}`)) roots.add(root);
        }
      }
      for (const id of this.getModuleIds()) {
        if (/[\\/]node_modules[\\/]@fontsource/.test(id)) {
          const root = packageRoot(id);
          if (root) roots.add(root);
        }
      }
      // The node editor ships its own libraries inside its one file: they are found through its package.json, all the way down.
      const inside = (root: string) => {
        const { dependencies = {} } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
        for (const name of Object.keys(dependencies)) {
          let dir = root, at = join(dir, 'node_modules', name);
          while (!existsSync(join(at, 'package.json')) && dirname(dir) !== dir) (dir = dirname(dir)), (at = join(dir, 'node_modules', name));
          if (!existsSync(join(at, 'package.json')) || roots.has(at)) continue;
          roots.add(at);
          inside(at);
        }
      };
      for (const root of [...roots]) if (/react-blender-nodes$/.test(root)) inside(root);
      if (inWorker) return roots.forEach((r) => workerRoots.add(r));
      workerRoots.forEach((r) => roots.add(r));
      const entries = [...roots]
        .map((root) => {
          const json = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name: string; version: string; license?: string };
          const file = readdirSync(root).find((name) => /^(licen[cs]e|copying)(\.|$)/i.test(name));
          const text = file ? readFileSync(join(root, file), 'utf8') : null;
          return { ...json, text };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      const seen = new Set<string>();
      const parts = [`Third-party software bundled into ${APP} (generated at build time from each package's own files).`, ''];
      for (const entry of entries) {
        const key = `${entry.name}@${entry.version}`;
        if (seen.has(key)) continue;
        seen.add(key);
        parts.push('='.repeat(78), `${key} - ${entry.license ?? 'see license text'}`, '='.repeat(78), entry.text ?? '(the package ships no license file)', '');
      }
      // (and what is inside quick.wasm: scripts/quick.mjs writes that file)
      parts.push(readFileSync(new URL('./native/THIRD_PARTY.txt', import.meta.url), 'utf8'));
      this.emitFile({ type: 'asset', fileName: 'THIRD_PARTY_LICENSES.txt', source: parts.join('\n') });
    },
  };
}

export default defineConfig({
  // GitHub Pages serves the app from https://theclearsky.github.io/clearsky-music-jukebox/.
  // Routes live in the URL hash, so a deep link never asks Pages for a path it does not have.
  base: `/${APP}/`,
  plugins: [react(), tailwindcss(), bundledLicenses(), pwaShell()],
  // 2026-12-21: which build this page runs, so devices of a session can tell an older one (together/wire.ts).
  define: { 'import.meta.env.VITE_BUILD': JSON.stringify(new Date().toISOString().slice(0, 16)) },
  // (the browser tests write their traces while they run, .html files among them: each one reloaded the page under test)
  server: { watch: { ignored: ['**/e2e/.out/**'] } },
  // Workers (scanner, analysis) are ES modules.
  worker: { format: 'es', plugins: () => [bundledLicenses(true), workerRules()] },
  // The browser tests (e2e/, playwright.config.ts) look through every source file for packages before the first page,
  // so the dev server never reloads a page in the middle of a test when it meets a new one.
  ...(process.env.VITE_E2E_RELAYS ? { optimizeDeps: { entries: ['index.html', 'src/**/*.{ts,tsx}', '!src/__tests__/**'] } } : {}),
  build: {
    // The one big chunk is three.js (~540 kB, ~140 kB gzip) for the Now Playing stage: LAZY, fetched only when a stage
    // opens (checked 2026-12-10: index.js imports only vendor; engine/scenes/three come via import()).
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        // ONE long-lived vendor chunk (watch-together lesson 2026-10-03: hand-made vendor
        // chunks imported each other in a circle and the live site crashed on load).
        // three.js stays in its own lazy chunk (the Now Playing stage).
        manualChunks(id, graph) {
          // (small files of a session that are always loaded together: one file of them packs better than eight. Only what imports
          // nothing of the page's own may be named here, or it would be pulled along.)
          const leaf = /\/src\/together\/(.+)\.tsx?$/.exec(id.replaceAll('\\', '/'))?.[1];
          if (leaf && /^(bytes\/(blocks|oggIndex|protocol)|light\/(level|shelf|store)|library\/(lifecycle|sha256|verify))$/.test(leaf)) return 'bytes';
          if (leaf && /^(voice\/(hub|protocol)|noList|newest|react\/(protocol|limits|facts))$/.test(leaf)) return 'talk';
          if (!id.includes('node_modules')) return undefined;
          if (/[\\/]node_modules[\\/]three[\\/]/.test(id)) return undefined;
          // M10 Listen together: the peer-room library (and what only it uses) stays in its own LAZY chunk, loaded when
          // a Together surface opens. It comes from npm (node_modules/@theclearsky/easy-peer-room; it was a file: link
          // to ../easy-peer-room until 0.0.1 was published, 2026-12-13); its own dependencies are named here too.
          if (/[\\/](easy-peer-room|trystero|@trystero-p2p|@noble|uqr)[\\/]/.test(id)) return undefined;
          // M15 the node editor (its own libraries are inside its one file): only with its page ("Advanced Effects").
          if (/[\\/]react-blender-nodes[\\/]/.test(id)) return undefined;
          // 2027-01-02 a package that only a door needs (scripts/pwaShell.ts) comes with that door, not with the page.
          if (!(reachable ??= withoutDoors(graph)).has(id)) return undefined;
          return 'vendor';
        },
      },
    },
  },
  resolve: {
    dedupe: ['react', 'react-dom', 'zod'],
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
});
