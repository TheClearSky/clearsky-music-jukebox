//! The networks of analysis/parts: the one that listens (hearing.ts) and the ones that look at the whole song (passageNet.ts).
use crate::{give, Slot};
use core::arch::wasm32::*;
use ears_core::{maths::*, table::Table};
use std::cell::UnsafeCell;

/// The model file, as it came: a list of names, then the numbers (8 bits with one scale per output, or 32).
struct File {
    raw: Vec<u8>,
    /// Sorted by name: shape, bits, where.
    list: Vec<(String, (Vec<usize>, usize, usize))>,
}
impl File {
    fn open(raw: Vec<u8>) -> File {
        let long = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]) as usize;
        // [["name",[8,4],8,0],...]: between the quotes a name, then only numbers
        let (text, mut list) = (std::str::from_utf8(&raw[4..4 + long]).unwrap_or(""), Vec::new());
        let mut parts = text.split('"');
        parts.next();
        while let (Some(name), Some(rest)) = (parts.next(), parts.next()) {
            let v: Vec<usize> = rest.split(|c: char| !c.is_ascii_digit()).filter_map(|x| x.parse().ok()).collect();
            let n = v.len();
            if n >= 3 {
                list.push((name.to_string(), (v[..n - 2].to_vec(), v[n - 2], 4 + long + v[n - 1])));
            }
        }
        list.sort_unstable_by(|a, b| a.0.cmp(&b.0));
        File { raw, list }
    }
    fn find(&self, name: &str) -> Option<&(Vec<usize>, usize, usize)> {
        self.list.binary_search_by(|x| x.0.as_str().cmp(name)).ok().map(|i| &self.list[i].1)
    }
    fn has(&self, name: &str) -> bool {
        self.find(name).is_some()
    }
    fn shape(&self, name: &str) -> &[usize] {
        &self.find(name).expect("no such table").0
    }
    fn float(&self, at: usize) -> f32 {
        f32::from_le_bytes([self.raw[at], self.raw[at + 1], self.raw[at + 2], self.raw[at + 3]])
    }
    fn get(&self, name: &str) -> Vec<f32> {
        let (shape, bits, at) = self.find(name).expect("no such table");
        let (n, rows) = (shape.iter().product::<usize>(), shape[0]);
        if *bits == 32 {
            return (0..n).map(|i| self.float(at + 4 * i)).collect();
        }
        let w = n / rows;
        (0..n).map(|i| self.raw[at + 4 * rows + i] as i8 as f32 * self.float(at + 4 * (i / w))).collect()
    }
    /// A table by its name; `place`: where the input that comes `j`th in memory stands in the file.
    fn table(&self, name: &str, place: impl Fn(usize) -> usize) -> Table {
        let (w, b) = (self.get(&format!("{name}.weight")), self.get(&format!("{name}.bias")));
        let (o, k) = (b.len(), w.len() / b.len());
        Table::new(k, o, |i, j| w[i * k + place(j)], |i| b[i])
    }
}
static MODEL: Slot<Option<File>> = Slot(UnsafeCell::new(None));
fn model() -> &'static File {
    unsafe { (*MODEL.0.get()).as_ref().expect("no model") }
}
/// # Safety
/// `at` holds the model file, `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn open_model(at: *const u8, len: usize) {
    *MODEL.0.get() = Some(File::open(core::slice::from_raw_parts(at, len).to_vec()));
}

const BANDS: usize = 80;
const HEARD: usize = 96;
struct Look {
    t: Table,
    tall: usize,
    skip: usize,
    deep: usize,
}
/// One step of the picture part: patches of `tall` bands x 3 moments, every second band, every `skip`th moment.
fn look(l: &Look, x: &[f32], high: usize, wide: usize) -> (Vec<f32>, usize, usize) {
    const PART: usize = 16;
    let (h, n, o, d, pad) = (high.div_ceil(2), wide.div_ceil(l.skip), l.t.o, l.deep, l.tall / 2);
    let (k, mut y) = (l.t.k, vec![0f32; n * h * o]);
    let mut rows = vec![0f32; PART * k];
    let mut used = 0;
    let mut from = 0;
    for at in 0..n * h {
        let (i, f) = (at / h, at % h);
        let row = &mut rows[used * k..(used + 1) * k];
        for q in 0..3 {
            let s = i * l.skip + q;
            for p in 0..l.tall {
                let (g, to) = (2 * f + p, (q * l.tall + p) * d);
                if g >= pad && g - pad < high && s >= 1 && s - 1 < wide {
                    row[to..to + d].copy_from_slice(&x[((s - 1) * high + g - pad) * d..][..d]);
                } else {
                    row[to..to + d].fill(0.0);
                }
            }
        }
        used += 1;
        if used == PART || at + 1 == n * h {
            l.t.times(&rows, k, used, &mut y[from * o..], o);
            (from, used) = (at + 1, 0);
        }
    }
    bend(&mut y);
    (y, h, n)
}
struct Block {
    d: usize,
    w: Vec<f32>,
    bias: Vec<f32>,
    g: Vec<f32>,
    e: Vec<f32>,
    k: Vec<f32>,
    b: Table,
    t: Table,
}
/// Every moment looks at four others, `d` apart; then it is thought over.
fn block(b: &Block, h: &mut [f32], n: usize, c: usize) {
    let mut y = vec![0f32; n * c];
    for (i, row) in y.chunks_exact_mut(c).enumerate() {
        row.copy_from_slice(&b.bias);
        for q in 0..5 {
            let s = i + q * b.d;
            if s >= 2 * b.d && s - 2 * b.d < n {
                let (x, w) = (&h[(s - 2 * b.d) * c..][..c], &b.w[q * c..][..c]);
                for j in (0..c).step_by(4) {
                    store(row, j, mla(load(row, j), load(x, j), load(w, j)));
                }
            }
        }
    }
    let size = y.len() as f64;
    let sum = |f: &dyn Fn(v128) -> v128| y.chunks_exact(c).map(|r| total((0..c).step_by(4).fold(ZERO, |s, j| f32x4_add(s, f(load(r, j))))) as f64).sum::<f64>();
    let m = sum(&|v| v) / size;
    let m4 = f32x4_splat(m as f32);
    let v = sum(&|v| { let d = f32x4_sub(v, m4); f32x4_mul(d, d) }) / size;
    let over = f32x4_splat((1.0 / (v + 1e-5).sqrt()) as f32);
    const ROWS: usize = 16;
    let (mut mid, mut z) = (vec![0f32; ROWS * b.b.o], vec![0f32; ROWS * c]);
    for a in (0..n).step_by(ROWS) {
        let r = ROWS.min(n - a);
        let part = &mut y[a * c..(a + r) * c];
        for row in part.chunks_exact_mut(c) {
            for j in (0..c).step_by(4) {
                store(row, j, mla(load(&b.e, j), f32x4_mul(f32x4_sub(load(row, j), m4), over), load(&b.g, j)));
            }
        }
        b.b.times(part, c, r, &mut mid, b.b.o);
        bend(&mut mid[..r * b.b.o]);
        b.t.times(&mid, b.b.o, r, &mut z, c);
        for (row, z) in h[a * c..(a + r) * c].chunks_exact_mut(c).zip(z.chunks_exact(c)) {
            for j in (0..c).step_by(4) {
                store(row, j, mla(load(row, j), load(&b.k, j), load(z, j)));
            }
        }
    }
}
/// `mel`: rows of 80 numbers, 0-255. The answer: a row of 96 per ten rows (rows / 10 of them).
/// # Safety
/// `at` holds `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn hear(at: *const u8, len: usize) -> *const f32 {
    give(hear_all(core::slice::from_raw_parts(at, len)))
}
fn hear_all(mel: &[u8]) -> Vec<f32> {
    const PIECE: usize = 1000;
    const PAST: usize = 8;
    let (net, rows) = (model(), mel.len() / BANDS / 10 * 10);
    if rows == 0 {
        return vec![];
    }
    let mut deep = 1;
    let looks: Vec<Look> = [("p.0", 5, 1), ("p.3", 3, 2), ("p.6", 3, 1)]
        .map(|(name, tall, skip)| {
            let d = deep;
            // (in the file: channel, band, moment; here: moment, band, channel, so that neighbours lie together)
            let t = net.table(name, |j| (j % d) * tall * 3 + (j / d % tall) * 3 + j / d / tall);
            deep = t.o;
            Look { t, tall, skip, deep: d }
        })
        .into();
    let high = BANDS.div_ceil(2).div_ceil(2).div_ceil(2);
    let first = net.table("i", |j| (j % deep) * high + j / deep);
    let c = first.o;
    let mut n = rows / 2;
    let mut h = vec![0f32; n * c];
    for a in (0..rows).step_by(PIECE) {
        let (from, to) = (a.saturating_sub(PAST), rows.min(a + PIECE + PAST));
        let mut x: Vec<f32> = mel[from * BANDS..to * BANDS].iter().map(|v| (*v as f32 - 128.0) / 50.0).collect();
        let (mut tall, mut wide) = (BANDS, to - from);
        for l in &looks {
            (x, tall, wide) = look(l, &x, tall, wide);
        }
        let (skip, m) = ((a - from) / 2, PIECE.min(rows - a) / 2);
        first.times(&x[skip * first.k..], first.k, m, &mut h[a / 2 * c..], c);
    }
    let open = |name: String, d: usize| {
        let w = net.get(&format!("{name}.a.weight"));
        Block { d, w: (0..5 * c).map(|i| w[i % c * 5 + i / c]).collect(), bias: net.get(&format!("{name}.a.bias")), g: net.get(&format!("{name}.n.weight")), e: net.get(&format!("{name}.n.bias")), k: net.get(&format!("{name}.g")), b: net.table(&format!("{name}.b"), |j| j), t: net.table(&format!("{name}.d"), |j| j) }
    };
    for i in (0..).take_while(|i| net.has(&format!("x.{i}.g"))) {
        block(&open(format!("x.{i}"), [1, 2, 4][i % 3]), &mut h, n, c);
    }
    // Five moments become one.
    let (five, m) = (net.table("dn", |j| j % c * 5 + j / c), n / 5);
    let mut y = vec![0f32; m * c];
    five.times(&h, 5 * c, m, &mut y, c);
    (h, n) = (y, m);
    for i in (0..).take_while(|i| net.has(&format!("y.{i}.g"))) {
        block(&open(format!("y.{i}"), [1, 2, 4, 8][i % 4]), &mut h, n, c);
    }
    let mut y = vec![0f32; n * HEARD];
    net.table("o", |j| j).times(&h, c, n, &mut y, HEARD);
    y
}

const OUTS: usize = 22;
const BAR: usize = 4;
const UV: usize = 8;
const BUCKETS: f64 = 24.0;
/// One family of passage networks over a song of `n` bars. `x`: n rows of `wide`; `like`: n x n rows of `ch`; `start`: n + 1 times,
/// the last one the song's end. The answer: n x 22, n x 4, then n x n (what may not be a passage: -Infinity).
/// # Safety
/// The places hold that many numbers.
#[no_mangle]
pub unsafe extern "C" fn passages(name: *const u8, long: usize, x: *const f32, wide: usize, like: *const f32, ch: usize, start: *const f64, n: usize) -> *const f32 {
    use core::slice::from_raw_parts as s;
    let name = std::str::from_utf8(s(name, long)).unwrap_or("");
    give(family(name, s(x, n * wide), wide, s(like, n * n * ch), ch, s(start, n + 1), n))
}
fn family(name: &str, x: &[f32], wide: usize, like: &[f32], ch: usize, start: &[f64], n: usize) -> Vec<f32> {
    let net = model();
    let mut slot = vec![255u8; n * n];
    for i in 0..n {
        for j in i..n {
            let d = start[j + 1] - start[i];
            if (8.0..=260.0).contains(&d) {
                slot[i * n + j] = ((d / 6.0).log2() * 4.4).floor().clamp(0.0, BUCKETS - 1.0) as u8;
            }
        }
    }
    let most = if n > 900 { 1 } else if n > 450 { 2 } else { usize::MAX };
    let many = (0..most).take_while(|m| net.has(&format!("{name}.{m}.T"))).count();
    let mut out = vec![0f32; n * (OUTS + BAR) + n * n];
    // (being alike goes both ways: half is enough)
    let pairs = n * (n + 1) / 2;
    let mut half = vec![0f32; pairs * ch];
    let mut p = 0;
    for i in 0..n {
        let row = (n - i) * ch;
        half[p..p + row].copy_from_slice(&like[(i * n + i) * ch..][..row]);
        p += row;
    }
    for m in 0..many {
        one(net, &format!("{name}.{m}."), x, wide, &half, ch, n, &slot, 1.0 / many as f32, &mut out);
    }
    for (v, s) in out[n * (OUTS + BAR)..].iter_mut().zip(&slot) {
        if *s == 255 {
            *v = f32::NEG_INFINITY;
        }
    }
    out
}
fn add(a: &mut [f32], b: &[f32]) {
    for (a, b) in a.iter_mut().zip(b) {
        *a += b;
    }
}
fn one(net: &File, name: &str, x: &[f32], wide: usize, half: &[f32], ch: usize, n: usize, slot: &[u8], share: f32, out: &mut [f32]) {
    let (d, heads) = (net.shape(&format!("{name}n0.i.weight"))[0], net.shape(&format!("{name}n0.b.0.rel"))[0]);
    let (dh, root, n4) = (d / heads, 1.0 / ((d / heads) as f32).sqrt(), n.div_ceil(4) * 4);
    let line = |v: &[f32], k: &str| {
        let t = net.table(&format!("{name}{k}"), |j| j);
        let mut y = vec![0f32; n * t.o];
        t.times(v, t.k, n, &mut y, t.o);
        y
    };
    let norm = |v: &[f32], k: &str| {
        let (g, b, mut y) = (net.get(&format!("{name}{k}.weight")), net.get(&format!("{name}{k}.bias")), v.to_vec());
        for row in y.chunks_exact_mut(d) {
            let m = row.iter().sum::<f32>() / d as f32;
            let s = (row.iter().map(|v| (v - m) * (v - m)).sum::<f32>() / d as f32 + 1e-5).sqrt();
            for c in 0..d {
                row[c] = (row[c] - m) / s * g[c] + b[c];
            }
        }
        y
    };
    debug_assert!(x.len() == n * wide);
    let mut h = line(x, "n0.i");
    // Keys and values lie head by head, number by number, all bars side by side.
    let (mut keys, mut vals, mut steer) = (vec![0f32; d * n4], vec![0f32; d * n4], vec![0f32; heads * n * n4]);
    let (mut pull, mut mid, mut two) = (vec![0f32; n4], [0f32; 64 * 32], [0f32; 64 * 8]);
    for l in (0..).take_while(|l| net.has(&format!("{name}n0.b.{l}.rel"))) {
        let b = format!("n0.b.{l}");
        let q = line(&norm(&h, &format!("{b}.n1")), &format!("{b}.qkv"));
        for j in 0..n {
            for c in 0..d {
                keys[c * n4 + j] = q[j * 3 * d + d + c];
                vals[c * n4 + j] = q[j * 3 * d + 2 * d + c];
            }
        }
        let rel = net.get(&format!("{name}{b}.rel"));
        let span = rel.len() / heads;
        let reach = (span / 2) as isize;
        // How much two bars look at each other for being alike.
        let (s1, s2) = (net.table(&format!("{name}{b}.s1"), |j| j), net.table(&format!("{name}{b}.s2"), |j| j));
        let (mut i, mut j) = (0, 0);
        for part in half.chunks(64 * ch) {
            let m = part.len() / ch;
            s1.times(part, ch, m, &mut mid, s1.o);
            relu(&mut mid[..m * s1.o]);
            s2.times(&mid, s1.o, m, &mut two, heads);
            for v in two[..m * heads].chunks_exact(heads) {
                for (q, v) in v.iter().enumerate() {
                    steer[(q * n + i) * n4 + j] = *v;
                    steer[(q * n + j) * n4 + i] = *v;
                }
                j += 1;
                if j == n {
                    i += 1;
                    j = i;
                }
            }
        }
        let mut y = vec![0f32; n * d];
        for i in 0..n {
            for head in 0..heads {
                let own = &q[i * 3 * d + head * dh..][..dh];
                for (j, p) in pull[..n].iter_mut().enumerate() {
                    *p = rel[((head * span) as isize + reach + (j as isize - i as isize).clamp(-reach, reach)) as usize];
                }
                let st = &steer[(head * n + i) * n4..][..n4];
                let mut top = f32x4_splat(f32::MIN);
                pull[n..].fill(f32::MIN);
                for j in (0..n4).step_by(4) {
                    let mut s = ZERO;
                    for k in 0..dh {
                        s = mla(s, f32x4_splat(own[k]), load(&keys, (head * dh + k) * n4 + j));
                    }
                    let v = f32x4_add(f32x4_add(mla(ZERO, s, f32x4_splat(root)), load(st, j)), load(&pull, j));
                    store(&mut pull, j, v);
                    top = f32x4_pmax(top, v);
                }
                let t: [f32; 4] = unsafe { core::mem::transmute(top) };
                let top = f32x4_splat(t[0].max(t[1]).max(t[2]).max(t[3]));
                let mut sum = ZERO;
                for j in (0..n4).step_by(4) {
                    let e = exp4(f32x4_sub(load(&pull, j), top));
                    store(&mut pull, j, e);
                    sum = f32x4_add(sum, e);
                }
                let over = 1.0 / total(sum);
                for k in 0..dh {
                    let v = &vals[(head * dh + k) * n4..][..n4];
                    y[i * d + head * dh + k] = over * total((0..n4).step_by(4).fold(ZERO, |s, j| mla(s, load(&pull, j), load(v, j))));
                }
            }
        }
        add(&mut h, &line(&y, &format!("{b}.o")));
        let (cw, cb) = (net.get(&format!("{name}{b}.cv.weight")), net.get(&format!("{name}{b}.cv.bias")));
        let mut c = vec![0f32; n * d];
        for i in 0..n {
            for k in 0..d {
                let mut s = cb[k];
                for t in 0..5 {
                    if i + t >= 2 && i + t - 2 < n {
                        s += h[(i + t - 2) * d + k] * cw[k * 5 + t];
                    }
                }
                c[i * d + k] = s;
            }
        }
        add(&mut h, &c);
        let mut f = line(&norm(&h, &format!("{b}.n2")), &format!("{b}.f1"));
        relu(&mut f);
        add(&mut h, &line(&f, &format!("{b}.f2")));
    }
    let e = norm(&h, "n0.n");
    let (z, q, t) = (line(&e, "n0.o"), line(&e, "q"), net.get(&format!("{name}T")));
    let r = q.len() / n;
    let mut sum = vec![0f64; n + 1];
    for i in 0..n {
        sum[i + 1] = sum[i] + q[i * r + 2] as f64;
    }
    let (zs, rest) = out.split_at_mut(n * OUTS);
    let (bars, pairs) = rest.split_at_mut(n * BAR);
    for (a, z) in zs.iter_mut().zip(&z) {
        *a += z * share;
    }
    for i in 0..n {
        for c in 0..BAR {
            bars[i * BAR + c] += q[i * r + 3 + c] * share;
        }
        for j in i..n {
            let s = slot[i * n + j];
            if s != 255 {
                let both: f32 = (0..UV).map(|k| q[i * r + 7 + k] * q[j * r + 7 + UV + k]).sum();
                pairs[i * n + j] += (q[i * r] + q[j * r + 1] + both / (UV as f32).sqrt() + 0.25 * (sum[j + 1] - sum[i]) as f32 + t[s as usize]) * share;
            }
        }
    }
}
