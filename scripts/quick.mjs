// Builds the quick program of the song analysis: native/ (Rust) -> src/analysis/quick/quick.wasm.
//
//   node scripts/quick.mjs            needs Rust 1.100.1 with the target wasm32-unknown-unknown (native/rust-toolchain.toml)
//   node scripts/quick.mjs --check    needs nothing: does the program belong to this source? (a unit test runs it)
//
// The program carries a stamp: a hash of the source it was built from and one of its own bytes. So nobody can change the
// source and forget to build, or put another program in its place.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUST = '1.100.1', NAME = 'made-from';
const check = process.argv.includes('--check');
const app = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? fileURLToPath(new URL('..', import.meta.url));
const native = join(app, 'native'), target = join(app, 'src/analysis/quick/quick.wasm');
const sha = (...parts) => parts.reduce((h, p) => h.update(p), createHash('sha256')).digest('hex');
const stop = (why) => {
  console.error(`[quick] FAIL: ${why}`);
  process.exit(1);
};

/** Only what this program is made of (line ends do not count: git may change them). */
const files = ['Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', ...['core', 'quick'].flatMap((c) => [`${c}/Cargo.toml`, ...readdirSync(join(native, c, 'src')).sort().map((f) => `${c}/src/${f}`)])];
const source = sha(...files.map((f) => `${f}\n${readFileSync(join(native, f), 'utf8').replaceAll('\r', '')}\0`));
/** The stamp is a section of its own at the end, which browsers pass over. */
const stampOf = (body) => {
  const text = Buffer.from(JSON.stringify({ source, body: sha(body), rust: RUST })), size = text.length + NAME.length + 1;
  return Buffer.concat([Buffer.from([0, (size & 127) | 128, size >> 7, NAME.length]), Buffer.from(NAME), text]);
};

/** native/THIRD_PARTY.txt: what of others is inside, copied from the files that come with this Rust. The app's build adds it to
 *  THIRD_PARTY_LICENSES.txt. Inside are Rust's own library, the package of it that hands out memory, and its maths (sine,
 *  logarithm, power), which is the package libm: its text stands in the file about Rust's own programs. */
function licences(docs) {
  const part = (from, to, file = 'COPYRIGHT-library.html') => {
    const page = join(docs, file);
    if (!existsSync(page)) stop(`${page} is missing: the licences cannot be written`);
    const html = readFileSync(page, 'utf8').replaceAll('\r', ''), a = html.indexOf(from), b = html.indexOf(to, a + 1);
    if (a < 0 || b < 0) stop(`"${from}" is not in ${page}`);
    return html.slice(a, b).replace(/<[^>]*>/g, '').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replaceAll('&amp;', '&').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  };
  const text = (f) => readFileSync(join(docs, 'licenses', f), 'utf8').replaceAll('\r', '').trim();
  const line = '='.repeat(78), head = (s) => `${line}\n${s}\n${line}`;
  writeFileSync(join(native, 'THIRD_PARTY.txt'), [
    head(`The Rust Standard Library ${RUST}, compiled into quick.wasm - Apache-2.0 OR MIT`), part('<h2 id="longer-version">', '<h2 id="out-of-tree'), text('MIT.txt'), text('Apache-2.0.txt'), text('Unicode-3.0.txt'), text('LLVM-exception.txt'),
    head('dlmalloc, a part of it - MIT OR Apache-2.0'), part('<h3>\u{1F4E6} dlmalloc', '<h3>\u{1F4E6} either'),
    head('libm, its maths (a part of compiler-builtins) - MIT, with parts from musl libc (MIT) and others'), part('<h3>\u{1F4E6} libm-0.2.16', '</pre>', 'COPYRIGHT.html'), ''].join('\n\n'));
}

if (check) {
  const file = readFileSync(target), long = stampOf(Buffer.alloc(0)).length, body = file.subarray(0, -long);
  const [told] = WebAssembly.Module.customSections(new WebAssembly.Module(file), NAME);
  if (!told) stop('quick.wasm has no stamp: build it with `node scripts/quick.mjs`');
  if (JSON.parse(Buffer.from(told).toString()).source !== source) stop('quick.wasm was built from another source than native/: run `node scripts/quick.mjs`');
  if (!file.subarray(-long).equals(stampOf(body))) stop('quick.wasm was changed after it was built: run `node scripts/quick.mjs`');
  console.log(`[quick] PASS: ${file.length} bytes, source ${source.slice(0, 12)}, Rust ${RUST}`);
} else {
  const run = (cmd, args, more) => execFileSync(cmd, args, { cwd: native, encoding: 'utf8', ...more });
  const has = run('rustc', ['--version']).trim();
  if (!has.startsWith(`rustc ${RUST} `)) stop(`this is ${has}, quick.wasm is built with ${RUST}`);
  const out = join(app, 'node_modules/.cache/native');
  run('cargo', ['build', '--release', '--locked', '--offline', '--target', 'wasm32-unknown-unknown', '-p', 'ears-quick'], { stdio: 'inherit', env: { ...process.env, CARGO_TARGET_DIR: out, CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS: '-C target-feature=+simd128' } });
  const body = readFileSync(join(out, 'wasm32-unknown-unknown/release/ears_quick.wasm'));
  writeFileSync(target, Buffer.concat([body, stampOf(body)]));
  licences(join(run('rustc', ['--print', 'sysroot']).trim(), 'share/doc/rust'));
  console.log(`[quick] ${has}: ${body.length} bytes, sha256 ${sha(body).slice(0, 16)} before the stamp`);
}
