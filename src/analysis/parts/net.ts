/**
 * The network that hears a song's shape: every bar looks at every other bar, steered by how alike the two are, four times
 * over. Small (about 41,000 numbers), taught with many songs' sections; it knows nothing about any single song.
 * Out, per bar: 5 broad names (edge, instrumental, lead-up, chorus, verse), a new section starts here, the catchy part starts /
 * ends here, the hook starts here, (a drop), then 12 finer names.
 */
export const OUTS = 22, LINE = 5, CATCHY = 6, CATCHY_END = 7, HOOK = 8, FINE = 10;
export const FINE_NAMES = ['intro', 'verse', 'prechorus', 'chorus', 'postchorus', 'bridge', 'instrumental', 'build', 'drop', 'breakdown', 'outro', 'talk'] as const;
type Packed = { shape: number[]; scale: number; data: string };
export type NetFile = { width: number; heads: number; layers: number; names: string[]; t: Record<string, Packed> };

/** Whole numbers of 16 bits, times one scale. */
function open(p: Packed): Float32Array {
  const s = atob(p.data), out = new Float32Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = (((s.charCodeAt(2 * i) | (s.charCodeAt(2 * i + 1) << 8)) << 16) >> 16) * p.scale;
  return out;
}

/** How much two bars should look at each other for being alike, per head (n x n x heads). Likeness goes both ways, so half is worked out. */
function steering(M: Float32Array, ch: number, n: number, A: Float32Array, a: Float32Array, B: Float32Array, b: Float32Array): Float32Array {
  const m = a.length, H = b.length, out = new Float32Array(n * n * H), mid = new Float64Array(m);
  for (let i = 0; i < n; i++)
    for (let j = i; j < n; j++) {
      const at = (i * n + j) * ch, p = (i * n + j) * H, r = (j * n + i) * H;
      for (let q = 0; q < m; q++) {
        let s = a[q];
        for (let k = 0; k < ch; k++) s += M[at + k] * A[q * ch + k];
        mid[q] = s > 0 ? s : 0;
      }
      for (let q = 0; q < H; q++) {
        let s = b[q];
        for (let k = 0; k < m; k++) s += mid[k] * B[q * m + k];
        out[p + q] = out[r + q] = s;
      }
    }
  return out;
}

export function runNet(file: NetFile, x: Float32Array, wide: number, M: Float32Array, ch: number, n: number): Float32Array {
  // ("x" n x wide; "M" n x n x ch, the same both ways)
  const D = file.width, H = file.heads, dh = D / H, T = new Map<string, Float32Array>(), w = (k: string) => T.get(k) ?? (T.set(k, open(file.t[k])), T.get(k)!);
  const linear = (v: Float32Array, a: number, name: string, rows = n) => {
    const W = w(`${name}.weight`), b = w(`${name}.bias`), o = b.length, y = new Float32Array(rows * o);
    for (let i = 0; i < rows; i++)
      for (let q = 0; q < o; q++) {
        let s = b[q];
        for (let k = 0; k < a; k++) s += v[i * a + k] * W[q * a + k];
        y[i * o + q] = s;
      }
    return y;
  };
  const norm = (v: Float32Array, name: string) => {
    const g = w(`${name}.weight`), b = w(`${name}.bias`), y = new Float32Array(n * D);
    for (let i = 0; i < n; i++) {
      let m = 0, s = 0;
      for (let k = 0; k < D; k++) m += v[i * D + k] / D;
      for (let k = 0; k < D; k++) s += (v[i * D + k] - m) ** 2 / D;
      s = Math.sqrt(s + 1e-5);
      for (let k = 0; k < D; k++) y[i * D + k] = ((v[i * D + k] - m) / s) * g[k] + b[k];
    }
    return y;
  };
  const relu = (v: Float32Array) => (v.forEach((a, i) => a < 0 && (v[i] = 0)), v);
  const add = (a: Float32Array, b: Float32Array) => a.forEach((v, i) => (a[i] = v + b[i]));
  const h = linear(x, wide, 'i');
  for (let l = 0; l < file.layers; l++) {
    const B = `b.${l}`, Q = linear(norm(h, `${B}.n1`), D, `${B}.qkv`), rel = w(`${B}.rel`), reach = (rel.length / H - 1) / 2, y = new Float32Array(n * D), pull = new Float64Array(n), root = 1 / Math.sqrt(dh);
    const steer = steering(M, ch, n, w(`${B}.s1.weight`), w(`${B}.s1.bias`), w(`${B}.s2.weight`), w(`${B}.s2.bias`));
    for (let i = 0; i < n; i++)
      for (let q = 0; q < H; q++) {
        let top = -Infinity, sum = 0;
        const own = i * 3 * D + q * dh, mid = q * (2 * reach + 1) + reach;
        for (let j = 0; j < n; j++) {
          let s = 0;
          for (let k = 0, p = j * 3 * D + D + q * dh; k < dh; k++) s += Q[own + k] * Q[p + k];
          const d = j - i;
          pull[j] = s * root + steer[(i * n + j) * H + q] + rel[mid + (d < -reach ? -reach : d > reach ? reach : d)];
          if (pull[j] > top) top = pull[j];
        }
        for (let j = 0; j < n; j++) sum += pull[j] = Math.exp(pull[j] - top);
        for (let j = 0; j < n; j++) {
          const p = pull[j] / sum;
          if (p > 1e-7) for (let k = 0, v = j * 3 * D + 2 * D + q * dh, o = i * D + q * dh; k < dh; k++) y[o + k] += p * Q[v + k];
        }
      }
    add(h, linear(y, D, `${B}.o`));
    const cw = w(`${B}.cv.weight`), cb = w(`${B}.cv.bias`), c = new Float32Array(n * D);
    for (let i = 0; i < n; i++) for (let k = 0; k < D; k++) {
      let s = cb[k];
      for (let d = 0; d < 5; d++) if (i + d - 2 >= 0 && i + d - 2 < n) s += h[(i + d - 2) * D + k] * cw[k * 5 + d];
      c[i * D + k] = s;
    }
    add(h, c);
    add(h, linear(relu(linear(norm(h, `${B}.n2`), D, `${B}.f1`)), 2 * D, `${B}.f2`));
  }
  return linear(norm(h, 'n'), D, 'o');
}
