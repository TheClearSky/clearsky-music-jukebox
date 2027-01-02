/** The one heavy step of every network here. y (rows x O, from `at`) = x (rows x K) times w (O x K) plus b. */
export type Times = (x: Float32Array, rows: number, K: number, w: Float32Array, O: number, b: Float32Array, y: Float32Array, at: number) => void;
export const plainTimes: Times = (x, rows, K, w, O, b, y, at) => {
  for (let i = 0; i < rows; i++) {
    const r = i * K;
    let o = 0;
    for (; o + 4 <= O; o += 4) {
      let s0 = b[o], s1 = b[o + 1], s2 = b[o + 2], s3 = b[o + 3];
      for (let k = 0, p0 = o * K, p1 = p0 + K, p2 = p1 + K, p3 = p2 + K; k < K; k++) {
        const v = x[r + k];
        (s0 += v * w[p0 + k]), (s1 += v * w[p1 + k]), (s2 += v * w[p2 + k]), (s3 += v * w[p3 + k]);
      }
      const q = at + i * O + o;
      (y[q] = s0), (y[q + 1] = s1), (y[q + 2] = s2), (y[q + 3] = s3);
    }
    for (; o < O; o++) {
      let s = b[o];
      for (let k = 0, p = o * K; k < K; k++) s += x[r + k] * w[p + k];
      y[at + i * O + o] = s;
    }
  }
};
/**
 * The same multiplication, 10 times faster: a very small WebAssembly program, written out here instruction by instruction,
 * that works out 4 rows x 8 outputs at a time. Where a browser has no such thing, the plain way does it.
 */
type Block = (x: number, stepX: number, end: number, w: number, b: number, y: number, stepY: number) => void;
const ROWS = 4, WIDE = 8, V128 = 0x7b, I32 = 0x7f;
/** Whole numbers as WebAssembly writes them. */
const u = (n: number): number[] => (n < 128 ? [n] : [(n & 127) | 128, ...u(n >>> 7)]);
const part = (id: number, body: number[]) => [id, ...u(body.length), ...body];
function program(): Uint8Array<ArrayBuffer> {
  // Given: 0 x, 1 bytes to the next row of x, 2 bytes in a row, 3 w, 4 b, 5 y, 6 bytes to the next row of y. Own: 7-9 places, 10-17 sums, 18-20.
  const get = (i: number) => [0x20, i], set = (i: number) => [0x21, i], add = [0x6a], simd = (...op: number[]) => [0xfd, ...op], SUM = 10, LO = 18, HI = 19, ONE = 20, AT = 7, ROW = 8;
  const loadV = (from: number, off: number) => [...get(from), ...simd(0x00, 2, ...u(off))], plus = simd(0xe4, 0x01), mul = simd(0xe6, 0x01), code: number[] = [];
  for (let r = 0; r < ROWS; r++) code.push(...loadV(4, 0), ...set(SUM + 2 * r), ...loadV(4, 16), ...set(SUM + 2 * r + 1));
  code.push(...get(0), ...get(2), ...add, ...set(AT), 0x03, 0x40); // until x reaches its row's end
  code.push(...loadV(3, 0), ...set(LO), ...loadV(3, 16), ...set(HI), ...get(0), ...set(ROW));
  for (let r = 0; r < ROWS; r++) {
    code.push(...get(ROW), ...simd(0x09, 2, 0), ...set(ONE));
    for (let q = 0; q < 2; q++) code.push(...get(SUM + 2 * r + q), ...get(ONE), ...get(LO + q), ...mul, ...plus, ...set(SUM + 2 * r + q));
    if (r < ROWS - 1) code.push(...get(ROW), ...get(1), ...add, ...set(ROW));
  }
  code.push(...get(3), 0x41, 32, ...add, ...set(3), ...get(0), 0x41, 4, ...add, 0x22, 0, ...get(AT), 0x49, 0x0d, 0, 0x0b);
  for (let r = 0; r < ROWS; r++) {
    for (let q = 0; q < 2; q++) code.push(...get(5), ...get(SUM + 2 * r + q), ...simd(0x0b, 2, ...u(16 * q)));
    if (r < ROWS - 1) code.push(...get(5), ...get(6), ...add, ...set(5));
  }
  const body = [2, 3, I32, 11, V128, ...code, 0x0b];
  return new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...part(1, [1, 0x60, 7, ...Array<number>(7).fill(I32), 0]), ...part(3, [1, 0]), ...part(5, [1, 0, 1]), ...part(7, [2, 1, 0x6d, 2, 0, 1, 0x66, 0, 0]), ...part(10, [1, ...u(body.length), ...body])]);
}

export function makeTimes(): Times {
  let memory: WebAssembly.Memory, block: Block;
  try {
    const e = new WebAssembly.Instance(new WebAssembly.Module(program())).exports;
    (memory = e.m as WebAssembly.Memory), (block = e.f as unknown as Block);
  } catch {
    return plainTimes;
  }
  let used = 16, view = new Float32Array(memory.buffer);
  const room = (floats: number) => {
    const at = used;
    used += Math.ceil((floats * 4) / 16) * 16;
    if (used > memory.buffer.byteLength) memory.grow(Math.ceil((used - memory.buffer.byteLength) / 65536) + 64), (view = new Float32Array(memory.buffer));
    return at;
  };
  // Every table of numbers is laid out once in the order it is read.
  const kept = new Map<Float32Array, { w: number; b: number }>(), PART = 256;
  let desk = { size: 0, at: 0 };
  return (x, rows, K, w, O, b, y, at) => {
    const O8 = Math.ceil(O / WIDE) * WIDE, size = PART * (K + O8);
    let t = kept.get(w);
    if (!t) {
      kept.set(w, (t = { w: room(O8 * K), b: room(O8) }));
      for (let o = 0; o < O8; o++) {
        view[t.b / 4 + o] = o < O ? b[o] : 0;
        const to = t.w / 4 + (o - (o % WIDE)) * K + (o % WIDE);
        for (let k = 0; k < K; k++) view[to + k * WIDE] = o < O ? w[o * K + k] : 0;
      }
    }
    if (desk.size < size) desk = { size, at: room(size) };
    const X = desk.at, Y = X + PART * K * 4;
    for (let a = 0; a < rows; a += PART) {
      const m = Math.min(PART, rows - a);
      view.set(x.subarray(a * K, (a + m) * K), X / 4);
      for (let i = 0; i < m; i += ROWS) for (let o = 0; o < O8; o += WIDE) block(X + i * K * 4, K * 4, K * 4, t.w + o * K * 4, t.b + o * 4, Y + (i * O8 + o) * 4, O8 * 4);
      if (O === O8) y.set(view.subarray(Y / 4, Y / 4 + m * O), at + a * O);
      else for (let i = 0, p = Y / 4, q = at + a * O; i < m; i++, p += O8, q += O) for (let o = 0; o < O; o++) y[q + o] = view[p + o];
    }
  };
}
