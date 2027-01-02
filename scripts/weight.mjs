// Fails the build when the app gets too heavy (2027-01-02). It runs after the build and reads what scripts/pwaShell.ts
// wrote down about it (which files the page loads, which wait behind a feature's door, which module sits in which file).
//
//   node scripts/weight.mjs [dist] [the notes of the build]
//
// Sizes are packed: gzip, as the server sends it; fonts (.woff2) and pictures (.png) as they are. 1 kB = 1000 bytes.
// A new feature: its door is `<feature>.door.tsx`, its first word is its name in DOORS below.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

/** kB. What everybody gets, asked for or not. */
const START = 575;
const FIRST = 1700; // the page and all that follows in the background
/** Files with code of Listen together beyond the page's own, its worker too: 126 in release 18, and 8 more for voice, games and singing
 *  together before one of them is opened. */
const SESSION = 134;
/** The Rust program of the song analysis: 48 today. (The plan allows 300 for one program; a second one gets a line of its own.) */
const PROGRAM = 60;
/** The local design tools (never published) make a build this much heavier: their routes and their styles. */
const TOOLS = { start: 12, first: 16, session: 3 };
/**
 * kB behind the doors of one feature, all of them together. The first name that fits counts: `voice` is for
 * voice.door.tsx and voice-check.door.tsx. `inside`: opened from another feature, whose files are there already.
 * The engine and the models are not counted: they are only fetched after a press that says how big they are.
 */
const DOORS = [
  { is: /^(voice|mic|react)/, name: 'voice and reactions', kb: 35 },
  { is: /^recap/, name: 'recap', kb: 20 },
  { is: /^sleep/, name: 'sleep', kb: 10 },
  { is: /^wake/, name: 'wake', kb: 20 },
  { is: /^autodj/, name: 'autodj', kb: 40 },
  { is: /^cleanup/, name: 'cleanup', kb: 45 },
  { is: /^lyrics/, name: 'lyrics', kb: 30 },
  { is: /^look-theatre/, name: 'look-theatre', kb: 60, inside: 'lyrics' },
  { is: /^look-[a-z]+/, each: true, kb: 12, inside: 'lyrics' },
  { is: /^karaoke/, name: 'karaoke', kb: 45 },
  { is: /^games/, name: 'games', kb: 45 },
  { is: /^guess/, name: 'guess', kb: 15, inside: 'games' },
  { is: /^arrows/, name: 'arrows', kb: 25, inside: 'games' },
  { is: /^sing/, name: 'sing', kb: 25, inside: 'games' },
  { is: /^AdvancedEffects/, name: 'AdvancedEffects', kb: 920 }, // (the node editor, as it was: 905 in release 18)
];
const QUICK = /(^|\/)quick-[^/]*\.wasm$/;
/** What may be missing offline until it was used once, although no door stands in front of it. */
const HEAVY = [/(^|\/)(transformers|ort-)[^/]*$/, /(^|\/)parts-[^/]*\.bin$/, QUICK, /^THIRD_PARTY_LICENSES\.txt$/];
const MODEL = /\.(wasm|bin)$|(^|\/)(transformers|ort-)[^/]*$/;

const dist = process.argv[2] ?? fileURLToPath(new URL('../dist/', import.meta.url));
const notes = process.argv[3] ?? fileURLToPath(new URL('../node_modules/.cache/jukebox-weight.json', import.meta.url));
const stop = (lines) => {
  console.error(`[weight] FAIL:\n  ${lines.join('\n  ')}`);
  process.exit(1);
};
if (!existsSync(notes)) stop(['the build wrote no notes (scripts/pwaShell.ts): build first']);
const r = JSON.parse(readFileSync(notes, 'utf8'));
if (!readFileSync(join(dist, 'session-sw.js'), 'utf8').includes(r.id)) stop([`the notes are of another build than ${dist}: build again`]);

const sizes = new Map();
const size = (f) => {
  if (!sizes.has(f)) sizes.set(f, /\.(woff2|png)$/.test(f) ? statSync(join(dist, f)).size : gzipSync(readFileSync(join(dist, f))).length);
  return sizes.get(f);
};
const sum = (files) => files.reduce((n, f) => n + size(f), 0) / 1000;
const kb = (n) => `${n.toFixed(1)} kB`;
const bad = [];
/** Over the limit: the files that weigh most are named, for the one that grew is nearly always among them. */
const check = (what, files, limit) => {
  const n = sum(files);
  if (n > limit) bad.push(`${what}: ${kb(n)}, the limit is ${limit} kB. Heaviest: ${[...files].sort((a, b) => size(b) - size(a)).slice(0, 5).map((f) => `${f} ${kb(size(f) / 1000)}`).join(', ')}`);
  return `${what} ${kb(n)} of ${limit}`;
};
const more = (k) => (r.dev ? TOOLS[k] : 0);
const said = [];

/* ---- what everybody gets ---- */
const start = new Set(r.start);
said.push(check('start files', r.start, START + more('start')));
said.push(check('first download', ['index.html', ...r.shell], FIRST + more('first')));
const session = r.shell.filter((f) => !start.has(f) && r.modules[f]?.some((m) => m.startsWith('src/together/')));
said.push(check('Listen together', session, SESSION + more('session')));
if (r.lost.length) bad.push(`nothing points to ${r.lost.join(', ')}: it cannot be told whether it is behind a door, and everybody would get it`);

for (const f of r.heavy) if (!HEAVY.some((x) => x.test(f))) bad.push(`${f} is too heavy for the first download (over 600 kB unpacked, or a model): it would be missing without internet. Cut it in two, put it behind a door, or name it in HEAVY (scripts/weight.mjs)`);

/* ---- programs of our own: fetched without a question when a song is listened to, so they stay small ---- */
const programs = readdirSync(join(dist, 'assets')).map((f) => `assets/${f}`).filter((f) => QUICK.test(f));
if (programs.length) said.push(check('quick program', programs, PROGRAM));

/* ---- the doors ---- */
for (const o of r.open) bad.push(`the door ${o.door} stands open: ${o.by.join(', ') || 'a file'} imports it directly. Load it with import()`);
for (const a of r.doors) for (const b of r.doors) if (a !== b && a.first.includes(b.file)) bad.push(`the door ${b.door} stands open: ${a.door} loads it at once. Load it with import()`);
const features = new Map();
const names = new Map();
for (const d of r.doors) {
  const word = d.door.split('/').at(-1).replace(/\.(door|game)?\.?tsx?$/, '');
  if (names.has(word)) bad.push(`two doors are called ${word} (${names.get(word)}, ${d.door}): a device could not tell which one it has used`);
  names.set(word, d.door);
  const rule = DOORS.find((x) => x.is.test(word));
  if (!rule) {
    bad.push(`the door ${d.door} has no limit: give it a line in DOORS (scripts/weight.mjs)`);
    continue;
  }
  const name = rule.each ? rule.is.exec(word)[0] : rule.name;
  const f = features.get(name) ?? { rule, files: new Set() };
  d.all.forEach((x) => MODEL.test(x) || f.files.add(x));
  features.set(name, f);
}
for (const [name, { rule, files }] of features) {
  const there = features.get(rule.inside)?.files;
  said.push(check(name, [...files].filter((f) => !there?.has(f)), rule.kb));
}
const byDoor = new Set(r.doors.flatMap((d) => d.all));
for (const f of r.shell) if (byDoor.has(f) && !start.has(f)) bad.push(`${f} is behind a door and in the first download`);

/* ---- games: a game's files are loaded by that game only ---- */
// (its card and its picture are for the list of games; folders that begin with _ are the section's own)
for (const [file, modules] of Object.entries(r.modules)) {
  for (const m of modules) {
    const id = /^src\/games\/([^/_][^/]*)\/(?!game\.json$|picture\.svg$)/.exec(m)?.[1];
    if (!id) continue;
    const users = r.doors.filter((d) => d.all.includes(file)).filter((d) => !d.door.startsWith(`src/games/${id}/`));
    if (r.shell.includes(file) || start.has(file)) bad.push(`games: ${m} is loaded without playing the game (in ${file})`);
    else if (users.length) bad.push(`games: ${m} is loaded by ${users[0].door} (in ${file})`);
  }
}

if (bad.length) stop(bad);
console.log(`[weight] PASS: ${said.join('; ')}${r.dev ? ' (with the local design tools)' : ''}`);
