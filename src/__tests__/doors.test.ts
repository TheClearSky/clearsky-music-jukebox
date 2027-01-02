import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { build, type Rollup, type UserConfig } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NAMES, pwaShell, workerRules, type Build, type Report } from '../../scripts/pwaShell';
import config from '../../vite.config';

/** The door rule (scripts/pwaShell.ts) and the weight check (scripts/weight.mjs), on a real build of a made-up app. */
const APP = join(process.cwd(), 'e2e', '.out', `doors-${process.pid}`);
const big = (word: string, kb: number) => `export const ${word} = ${JSON.stringify(`${word}:` + Array.from({ length: kb * 64 }, (_, i) => Math.sin(i * word.length + word.charCodeAt(1)).toString(36).slice(-16)).join(''))};\n`;
const SOURCES: Record<string, string> = {
  'index.html': '<script type="module" src="/src/main.js"></script>',
  'public/session-sw.js': 'const BUILD = null;\n',
  'src/main.js': `import { page } from 'page-lib';\nimport './main.css';\nconsole.log(page);\nsetTimeout(() => import('./page.js'));\nonclick = () => import('./tune/tune.door.js');\nonkeydown = () => import('./games/hall.js');\n`,
  'src/main.css': 'body { color: navy }',
  // an ordinary lazy page: with its worker, and the worker's own later part, as before the rule
  'src/page.js': `import { shared } from './shared.js';\nimport './page.css';\nnew Worker(new URL('./page.worker.js', import.meta.url), { type: 'module' }).postMessage(shared);\n`,
  'src/page.css': '.page { color: teal }',
  'src/page.worker.js': `import { shared } from './shared.js';\nonmessage = () => import('./decoder.js').then((m) => postMessage(m.decoder + shared));\n`,
  'src/decoder.js': big('decoder', 2),
  'src/shared.js': big('shared', 3),
  // a door: code, styles with a font and a picture, a worker with a later part, a worklet, a package, a later screen
  'src/tune/tune.door.ts': `import { shared } from '../shared.js';\nimport { tuneLib } from 'tune-lib';\nimport picture from './plate.png';\nimport worklet from './tune.worklet.js?worker&url';\nimport './tune.css';\nconsole.log(shared, tuneLib, picture);\nnew Worker(new URL('./tune.worker.js', import.meta.url), { type: 'module' });\nnew AudioContext().audioWorklet.addModule(worklet);\nexport const more = () => import('./tuneMore.js');\n`,
  'src/tune/tune.css': "@font-face { font-family: Tune; src: url('./tunefont.woff2') }\n.tune { font-family: Tune }",
  'src/tune/tunefont.woff2': 'f'.repeat(9000),
  'src/tune/plate.png': 'p'.repeat(9000),
  'src/tune/tune.worker.js': `import('./tuneNet.js').then((m) => postMessage(m.tuneNet));\n`,
  'src/tune/tuneNet.js': big('tuneNet', 2),
  'src/tune/tune.worklet.js': `registerProcessor('tune', class extends AudioWorkletProcessor { process() { return true } });\n`,
  'src/tune/tuneMore.js': big('tuneMore', 2),
  // a page in front of another door: the page is for everybody, the game is not
  'src/games/hall.js': `export const hall = 1;\nonclick = () => import('./dots/dots.game.js');\n`,
  'src/games/dots/dots.game.tsx': `import { dotsRules } from './rules.js';\nconsole.log(dotsRules);\n`,
  'src/games/dots/rules.js': big('dotsRules', 2),
  'node_modules/page-lib/package.json': '{"name":"page-lib","version":"1.0.0","type":"module","main":"i.js"}',
  'node_modules/page-lib/i.js': big('page', 1),
  'node_modules/tune-lib/package.json': '{"name":"tune-lib","version":"1.0.0","type":"module","main":"i.js"}',
  'node_modules/tune-lib/i.js': big('tuneLib', 2),
};
const put = (root: string, files: Record<string, string>) => {
  for (const [f, s] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), s);
  }
};
const make = async (root: string, manualChunks?: Rollup.ManualChunksOption) => {
  await build({
    root, configFile: false, logLevel: 'silent', plugins: [pwaShell({ report: 'notes.json' })], worker: { format: 'es', plugins: () => [workerRules()] },
    resolve: { extensions: ['.js', '.ts', '.tsx'] },
    build: { outDir: join(root, 'dist'), rollupOptions: { output: { manualChunks } } },
  });
  const notes = JSON.parse(readFileSync(join(root, 'notes.json'), 'utf8')) as Report;
  const list = JSON.parse(/const BUILD = (\{.*\});/.exec(readFileSync(join(root, 'dist', 'session-sw.js'), 'utf8'))![1]) as Build;
  return { notes, list };
};
const names = (files: string[]) => files.map((f) => f.replace(/^assets\//, '').replace(/-[\w-]{8}(?=\.\w+$)/, '')).sort();
const weigh = (root: string, edit?: (r: Report) => void) => {
  const notes = JSON.parse(readFileSync(join(root, 'notes.json'), 'utf8')) as Report;
  edit?.(notes);
  writeFileSync(join(root, 'edited.json'), JSON.stringify(notes));
  try {
    return execFileSync(process.execPath, ['scripts/weight.mjs', join(root, 'dist'), join(root, 'edited.json')], { encoding: 'utf8', stdio: 'pipe' });
  } catch (e) {
    return (e as { stderr: string }).stderr;
  }
};

let b: Awaited<ReturnType<typeof make>>;
beforeAll(async () => {
  put(APP, SOURCES);
  const out = (config as UserConfig).build!.rollupOptions!.output as Rollup.OutputOptions;
  b = await make(APP, out.manualChunks);
}, 120_000);
afterAll(() => rmSync(APP, { recursive: true, force: true }));

describe('what is behind a door is not in the first download', () => {
  it('its code, styles, font, picture, worker with its later part, worklet, package and later screen wait', () => {
    expect(names(b.list.later)).toEqual(['dots.game.js', 'plate.png', 'tune.css', 'tune.door.js', 'tune.worker.js', 'tune.worklet.js', 'tuneMore.js', 'tuneNet.js', 'tunefont.woff2']);
    const first = b.list.shell.filter((f) => /\.js$/.test(f)).map((f) => readFileSync(join(APP, 'dist', f), 'utf8')).join('');
    expect(first).toContain('page.worker'); // (the reading works)
    expect(first).toContain('shared:');
    for (const word of ['tuneLib', 'tuneNet', 'tuneMore', 'dotsRules']) expect(first).not.toContain(`${word}:`);
  });

  it('everything else is, a page with its worker too, and what a page and a door share', () => {
    expect(names(b.list.shell)).toEqual(['decoder.js', 'hall.js', 'index.css', 'index.js', 'page.css', 'page.js', 'page.worker.js', 'shared.js', 'vendor.js']);
    expect(names([b.list.entry])).toEqual(['index.js']);
  });

  it('the worker knows which files belong to one door, its own file first; the page in front of a game is no part of it', () => {
    const doors = b.list.doors!.map((d) => [names([d[0]])[0], names(d.slice(1))]);
    expect(doors).toContainEqual(['dots.game.js', []]);
    expect(doors).toContainEqual(['tune.door.js', ['plate.png', 'tune.css', 'tune.worker.js', 'tune.worklet.js', 'tuneMore.js', 'tuneNet.js', 'tunefont.woff2']]);
    expect(doors).toHaveLength(2);
    expect(b.notes.lost).toEqual([]);
    expect(b.notes.open).toEqual([]);
  });

  it('a door that is imported directly is named, with who does it', async () => {
    const root = `${APP}-open`;
    try {
      cpSync(APP, root, { recursive: true, filter: (f) => !/dist$/.test(f) });
      put(root, { 'src/page.js': `import './tune/tune.door.js';\n` });
      const { notes } = await make(root);
      expect(notes.open).toEqual([{ door: 'src/tune/tune.door.ts', by: ['src/page.js'] }]);
      expect(weigh(root)).toMatch(/FAIL[\s\S]*the door src\/tune\/tune\.door\.ts stands open: src\/page\.js imports it directly/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('what would slip past the door rule is said', () => {
  /** A small app of its own. */
  const small = async (name: string, files: Record<string, string>, look: (root: string, b: () => ReturnType<typeof make>) => Promise<void>) => {
    const root = `${APP}-${name}`;
    try {
      put(root, { 'index.html': SOURCES['index.html'], 'public/session-sw.js': SOURCES['public/session-sw.js'], ...files });
      await look(root, () => make(root));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  const starts = (w: string) => `new Worker(new URL('${w}', import.meta.url), { type: 'module' });\n`;

  it('a worker that opens a door, at once or later, stops the build and is named', async () => {
    const door = { 'src/karaoke.door.ts': big('karaoke', 1) }, later = `onmessage = () => import('./karaoke.door.js');\n`;
    for (const code of [later, `import { karaoke } from './karaoke.door.js';\npostMessage(karaoke);\n`])
      await small('worker', { 'src/main.js': starts('./net.worker.js'), 'src/net.worker.js': code, ...door }, async (_, b) => {
        await expect(b()).rejects.toThrow(/a worker must not open a door: \S+\/karaoke\.door\.ts is loaded by net\.worker\.js/);
      });
    // also when the worker itself is behind a door
    await small('worker2', { 'src/main.js': `onclick = () => import('./voice.door.js');\n`, 'src/voice.door.ts': starts('./net.worker.js'), 'src/net.worker.js': later, ...door }, async (_, b) => {
      await expect(b()).rejects.toThrow(/a worker must not open a door/);
    });
  }, 60_000);

  it('a page over 600 kB without a door fails: it would be missing offline', async () => {
    const heavy = (kb: number) => ({ 'src/main.js': `onclick = () => import('./feature.js').then((m) => console.log(m.feature));\n`, 'src/feature.js': big('feature', kb) });
    await small('heavy', heavy(900), async (root, b) => {
      expect(names((await b()).list.later)).toEqual(['feature.js']);
      expect(weigh(root)).toMatch(/FAIL[\s\S]*assets\/feature-\S+ is too heavy for the first download/);
    });
    await small('heavy', heavy(300), async (root, b) => {
      expect(names((await b()).list.shell)).toContain('feature.js');
      expect(weigh(root)).toContain('PASS');
    });
  }, 60_000);

  it('a worker of a game that the page starts is found too', async () => {
    await small('gamework', { 'src/main.js': starts('./games/arrows/map.worker.js'), 'src/games/arrows/map.worker.js': `import { notes } from './notes.js';\npostMessage(notes);\n`, 'src/games/arrows/notes.js': big('notes', 1) }, async (root, b) => {
      await b();
      expect(weigh(root)).toMatch(/games: src\/games\/arrows\/\S+ is loaded without playing the game \(in assets\/map\.worker/);
    });
  }, 60_000);

  it('one long word of packed data does not slow the search for names, and the same names are found', () => {
    const t = performance.now();
    expect('"a-b.x1.js",url(./c@2.css)[d.woff2]`e.js`'.match(NAMES)).toEqual(['a-b.x1.js', 'c@2.css', 'd.woff2', 'e.js']);
    expect(('k'.repeat(60_000) + ' end.js').match(NAMES)).toEqual(['end.js']); // (2 s before, 4 times more for each doubling)
    expect(performance.now() - t).toBeLessThan(500);
  });
});

describe('the weight check', () => {
  const asDoor = (word: string) => (r: Report) => void (r.doors = r.doors.filter((d) => /tune/.test(d.door)).map((d) => ({ ...d, door: `src/x/${word}.door.tsx` })));

  it('a door needs a limit of its own, and the line to write is said', () => {
    expect(weigh(APP)).toMatch(/FAIL[\s\S]*src\/tune\/tune\.door\.ts has no limit: give it a line in DOORS/);
  });

  it('passes inside the limits, and says each number', () => {
    expect(weigh(APP, asDoor('karaoke'))).toMatch(/PASS: start files [\d.]+ kB of 575; first download [\d.]+ kB of 1700; .*karaoke [\d.]+ kB of 45/);
  });

  it('fails above the limit of a door, and names the heaviest file', () => {
    expect(weigh(APP, asDoor('sleep'))).toMatch(/FAIL[\s\S]*sleep: [\d.]+ kB, the limit is 10 kB\. Heaviest: assets\/plate|FAIL[\s\S]*sleep: [\d.]+ kB, the limit is 10 kB\. Heaviest: assets\/tunefont/);
  });

  it('fails when the page or the first download is too heavy', () => {
    const f = 'assets/heavy-aaaaaaaa.png';
    writeFileSync(join(APP, 'dist', f), 'x'.repeat(1_800_000));
    expect(weigh(APP, (r) => (asDoor('karaoke')(r), r.shell.push(f)))).toMatch(/first download: .* the limit is 1700 kB\. Heaviest: assets\/heavy/);
    expect(weigh(APP, (r) => (asDoor('karaoke')(r), r.start.push(f)))).toMatch(/start files: .* the limit is 575 kB\. Heaviest: assets\/heavy/);
    expect(weigh(APP, (r) => (asDoor('karaoke')(r), r.shell.push(f), (r.modules[f] = ['src/together/x.ts'])))).toMatch(/Listen together: .* the limit is 134 kB/);
  });

  it('the quick program has a limit of its own', () => {
    const f = join(APP, 'dist/assets/quick-aaaaaaaa.wasm');
    writeFileSync(f, randomBytes(50_000));
    expect(weigh(APP, asDoor('karaoke'))).toMatch(/PASS: .*quick program 50\.\d kB of 60/);
    writeFileSync(f, randomBytes(70_000));
    expect(weigh(APP, asDoor('karaoke'))).toMatch(/FAIL[\s\S]*quick program: 70\.\d kB, the limit is 60 kB/);
    rmSync(f);
  });

  it('fails for a file nobody points to, and for a file behind a door that everybody gets', () => {
    expect(weigh(APP, (r) => (asDoor('karaoke')(r), r.lost.push('assets/x.bin')))).toContain('nothing points to assets/x.bin');
    expect(weigh(APP, (r) => (asDoor('karaoke')(r), r.shell.push(r.doors[0].all.find((x) => /worklet/.test(x))!)))).toMatch(/tune\.worklet-\S+ is behind a door and in the first download/);
  });

  it('a game\'s files are for that game only; its card and picture are for everybody', () => {
    const game = (r: Report) => (r.doors = r.doors.filter((d) => /dots/.test(d.door)).map((d) => ({ ...d, door: 'src/games/guess/guess.game.tsx' })));
    const page = b.list.shell.find((f) => /\/page-.*js$/.test(f))!;
    const as = (m: string) => weigh(APP, (r) => (game(r), (r.modules = { [page]: [m] })));
    expect(as('src/games/guess/rules.ts')).toMatch(/games: src\/games\/guess\/rules\.ts is loaded without playing the game/);
    expect(as('src/games/guess/game.json')).toContain('PASS');
    expect(as('src/games/_hall/Lobby.tsx')).toContain('PASS');
    expect(weigh(APP, (r) => (game(r), (r.modules = { [r.doors[0].file]: ['src/games/arrows/notes.ts'] })))).toMatch(/src\/games\/arrows\/notes\.ts is loaded by src\/games\/guess\/guess\.game\.tsx/);
  });

  it('does not judge one build by the notes of another', () => {
    expect(weigh(APP, (r) => void (r.id = '20270101000000-00000000'))).toContain('the notes are of another build');
  });

  it('runs in the build that is published', () => {
    expect((JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: { build: string } }).scripts.build).toMatch(/vite build && .*node scripts\/weight\.mjs/);
    expect(existsSync(join(APP, 'dist'))).toBe(true);
    expect(readdirSync(join(APP, 'dist'))).not.toContain('notes.json'); // (the notes are not published)
  });
});
