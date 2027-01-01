import { readFileSync } from 'node:fs';
import { earsOf } from '@/analysis/parts/ears';

/** The song model, read from the disk (a test has no site to load it from). */
export function testEars() {
  const b = readFileSync('src/analysis/parts/parts.bin');
  return earsOf(b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer);
}
