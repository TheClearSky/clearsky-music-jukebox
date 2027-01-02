//! y = x times a table plus b: the one heavy step of every network. The table is laid out once, 8 outputs side by side.
use crate::maths::*;
use core::arch::wasm32::*;

const WIDE: usize = 8;
/// A table with more inputs than this is worked through in parts, so that one part stays in the processor's nearest memory.
const LONG: usize = 512;
pub struct Table {
    pub k: usize,
    pub o: usize,
    w: Vec<f32>,
    b: Vec<f32>,
}
impl Table {
    /// `w(out, in)` and `b(out)`.
    pub fn new(k: usize, o: usize, w: impl Fn(usize, usize) -> f32, b: impl Fn(usize) -> f32) -> Self {
        let o8 = o.div_ceil(WIDE) * WIDE;
        let mut t = Table { k, o, w: vec![0.0; o8 * k], b: vec![0.0; o8] };
        for i in 0..o {
            t.b[i] = b(i);
            for j in 0..k {
                t.w[(i - i % WIDE) * k + j * WIDE + i % WIDE] = w(i, j);
            }
        }
        t
    }
    /// `rows` rows of x, `from` apart, give rows of y, `to` apart.
    pub fn times(&self, x: &[f32], from: usize, rows: usize, y: &mut [f32], to: usize) {
        let (k, o) = (self.k, self.o);
        if rows == 0 {
            return;
        }
        assert!(x.len() >= (rows - 1) * from + k && y.len() >= (rows - 1) * to + o);
        let (mut part, o8) = ([0f32; WIDE * 4], o.div_ceil(WIDE) * WIDE);
        for c in (0..k).step_by(LONG) {
            let m = (k - c).min(LONG);
            for i in (0..rows).step_by(4) {
                let r = (rows - i).min(4);
                for p in (0..o8).step_by(WIDE) {
                    let (w, b) = (&self.w[p * k + c * WIDE..][..m * WIDE], &self.b[p..p + WIDE]);
                    let (whole, px) = (o - p >= WIDE, unsafe { x.as_ptr().add(i * from + c) });
                    if !whole && c > 0 {
                        for q in 0..r {
                            part[q * WIDE..q * WIDE + o - p].copy_from_slice(&y[(i + q) * to + p..(i + q) * to + o]);
                        }
                    }
                    let (py, step) = if whole { (unsafe { y.as_mut_ptr().add(i * to + p) }, to) } else { (part.as_mut_ptr(), WIDE) };
                    let first = (c == 0).then_some(b);
                    unsafe {
                        match r {
                            4 => block::<4>(px, from, m, w, first, py, step),
                            3 => block::<3>(px, from, m, w, first, py, step),
                            2 => block::<2>(px, from, m, w, first, py, step),
                            _ => block::<1>(px, from, m, w, first, py, step),
                        }
                    }
                    if !whole {
                        for q in 0..r {
                            y[(i + q) * to + p..(i + q) * to + o].copy_from_slice(&part[q * WIDE..q * WIDE + o - p]);
                        }
                    }
                }
            }
        }
    }
}
#[inline(always)]
unsafe fn block<const R: usize>(x: *const f32, from: usize, k: usize, w: &[f32], b: Option<&[f32]>, y: *mut f32, to: usize) {
    const V: usize = WIDE / 4;
    let (mut sum, mut pw) = ([[ZERO; V]; R], w.as_ptr());
    for r in 0..R {
        for v in 0..V {
            // (the first part starts from b, the others from what is there)
            sum[r][v] = match b {
                Some(b) => load(b, 4 * v),
                None => v128_load(y.add(r * to + 4 * v) as *const v128),
            };
        }
    }
    for j in 0..k {
        let mut ws = [ZERO; V];
        for v in 0..V {
            ws[v] = v128_load(pw.add(4 * v) as *const v128);
        }
        pw = pw.add(WIDE);
        for r in 0..R {
            let x = v128_load32_splat(x.add(r * from + j) as *const u32);
            for v in 0..V {
                sum[r][v] = mla(sum[r][v], x, ws[v]);
            }
        }
    }
    for r in 0..R {
        for v in 0..V {
            v128_store(y.add(r * to + 4 * v) as *mut v128, sum[r][v]);
        }
    }
}
