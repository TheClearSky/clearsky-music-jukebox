import { describe, expect, it } from 'vitest';
import { bytesAt, eachPacket, goodIndex, oggIndex, secondsOf } from '@/together/bytes/oggIndex';
import { webmView } from '@/together/bytes/virtualWebm';
import { oggCrc, oggOpus } from '@/together/light/ogg';

/** Packets of 20 ms (toc 0xfc). */
const packets = (n: number, len = (i: number) => 150 + ((i * 37) % 60)) => Array.from({ length: n }, (_, i) => Uint8Array.from({ length: len(i) }, (_, j) => (j ? (i * 31 + j * 7) & 255 : 0xfc)));
const join = (p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]));
type Page = { at: number; flags: number; gran: number; serial: number; seq: number; laces: number[]; crcOk: boolean };
function pagesOf(b: Uint8Array): Page[] {
  const out: Page[] = [];
  for (let at = 0; at < b.length; ) {
    const v = new DataView(b.buffer, b.byteOffset + at), laces = [...b.subarray(at + 27, at + 27 + b[at + 26])], size = 27 + laces.length + laces.reduce((a, x) => a + x, 0), page = b.slice(at, at + size), crc = v.getUint32(22, true);
    page.fill(0, 22, 26);
    out.push({ at, flags: b[at + 5], gran: Number(v.getBigInt64(6, true)), serial: v.getUint32(14, true), seq: v.getUint32(18, true), laces, crcOk: oggCrc(page) === crc });
    at += size;
  }
  return out;
}

describe('a lighter copy as an Ogg Opus file', () => {
  it('the check sum is the one of Ogg', () => {
    expect(oggCrc(new TextEncoder().encode('123456789'))).toBe(0x89a1897f); // (polynomial 04c11db7, start 0, nothing turned round)
  });
  it('is exactly as long as the song: skipped samples at the start, what is too much at the end', () => {
    for (const frames of [48_000, 592_560, 592_559, 960 * 100 - 312, 960 * 100 - 311, 1]) {
      const all = packets(Math.ceil((frames + 312) / 960) + 3), b = join(oggOpus(all, { channels: 2, skip: 312, frames, serial: 9 })!), pages = pagesOf(b), x = oggIndex(b);
      expect(pages.every((p) => p.crcOk && p.serial === 9)).toBe(true);
      expect(pages.map((p) => p.seq)).toEqual(pages.map((_, i) => i));
      expect([pages[0].flags, pages.at(-1)!.flags]).toEqual([2, 4]);
      expect(pages.at(-1)!.gran).toBe(312 + frames);
      expect(pages.slice(0, 2).map((p) => p.gran)).toEqual([0, 0]);
      // (the app's own table and view take it, and say the same length)
      if (frames === 1) continue;
      expect(x, String(frames)).not.toBeNull();
      expect(goodIndex(x!, b.length)).toBe(true);
      expect(Math.round(secondsOf(x!) * 48_000)).toBe(frames);
      expect(webmView(x!, b.length)).not.toBeNull();
      const got: number[][] = [];
      expect(eachPacket(b.subarray(x!.at), (p) => void got.push(p.flatMap((y) => [...y])))).toBe(true);
      expect(got).toEqual(all.slice(0, Math.ceil((frames + 312) / 960)).map((p) => [...p]));
      expect(bytesAt(x!, 0)[0]).toBe(pages[2].at);
    }
  });
  it('a page is about a second, and never more than it can hold', () => {
    const b = join(oggOpus(packets(600, () => 1300), { channels: 1, skip: 312, frames: 570_000 })!);
    const pages = pagesOf(b).slice(2);
    expect(pages.every((p) => p.laces.length <= 255 && p.crcOk)).toBe(true);
    expect(oggIndex(b)).not.toBeNull();
    const small = pagesOf(join(oggOpus(packets(600), { channels: 2, skip: 312, frames: 570_000 })!)).slice(2);
    expect(small.slice(0, -1).every((p) => p.laces.length === 50)).toBe(true);
  });
  it('nothing when samples are missing or a packet is none', () => {
    expect(oggOpus(packets(50), { channels: 2, skip: 312, frames: 48_000 })).toBeNull(); // (one packet short)
    expect(oggOpus([...packets(20), new Uint8Array(), ...packets(40)], { channels: 2, skip: 312, frames: 48_000 })).toBeNull();
    expect(oggOpus(packets(5), { channels: 2, skip: 312, frames: 0 })).toBeNull();
  });
});
