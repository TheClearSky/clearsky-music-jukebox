//! The shared transform: the power of several real frames at once, one frame in each lane. Real input is packed into half as many
//! complex numbers; four at a time, Stockham (no bit reversal).
use core::arch::wasm32::*;

/// Numbers side by side: four of 32 bits, or two of 64.
pub trait Lanes: Copy {
    const N: usize;
    fn all(x: f64) -> Self;
    /// One number of 32 bits from each place.
    fn take(x: &[f32], at: usize, hop: usize, w: f32) -> Self;
    fn add(self, o: Self) -> Self;
    fn sub(self, o: Self) -> Self;
    fn mul(self, o: Self) -> Self;
    fn sqrt(self) -> Self;
    fn get(self, i: usize) -> f64;
    /// As a list of 32 bit numbers would keep it: JavaScript stores its steps in such lists, and the answers have to be the same.
    fn kept(self) -> Self;
}
#[derive(Clone, Copy)]
pub struct F32(pub v128);
#[derive(Clone, Copy)]
pub struct F64(pub v128);
impl Lanes for F32 {
    const N: usize = 4;
    #[inline(always)]
    fn all(x: f64) -> Self {
        F32(f32x4_splat(x as f32))
    }
    #[inline(always)]
    fn take(x: &[f32], at: usize, hop: usize, w: f32) -> Self {
        assert!(at + 3 * hop < x.len());
        let g = |i: usize| unsafe { *x.get_unchecked(at + i * hop) };
        F32(f32x4_mul(f32x4(g(0), g(1), g(2), g(3)), f32x4_splat(w)))
    }
    #[inline(always)]
    fn add(self, o: Self) -> Self {
        F32(f32x4_add(self.0, o.0))
    }
    #[inline(always)]
    fn sub(self, o: Self) -> Self {
        F32(f32x4_sub(self.0, o.0))
    }
    #[inline(always)]
    fn mul(self, o: Self) -> Self {
        F32(f32x4_mul(self.0, o.0))
    }
    #[inline(always)]
    fn sqrt(self) -> Self {
        F32(f32x4_sqrt(self.0))
    }
    #[inline(always)]
    fn get(self, i: usize) -> f64 {
        let a: [f32; 4] = unsafe { core::mem::transmute(self.0) };
        a[i] as f64
    }
    #[inline(always)]
    fn kept(self) -> Self {
        self
    }
}
impl Lanes for F64 {
    const N: usize = 2;
    #[inline(always)]
    fn all(x: f64) -> Self {
        F64(f64x2_splat(x))
    }
    #[inline(always)]
    fn take(x: &[f32], at: usize, hop: usize, w: f32) -> Self {
        assert!(at + hop < x.len());
        let g = |i: usize| unsafe { *x.get_unchecked(at + i * hop) };
        F64(f64x2((g(0) * w) as f64, (g(1) * w) as f64))
    }
    #[inline(always)]
    fn add(self, o: Self) -> Self {
        F64(f64x2_add(self.0, o.0))
    }
    #[inline(always)]
    fn sub(self, o: Self) -> Self {
        F64(f64x2_sub(self.0, o.0))
    }
    #[inline(always)]
    fn mul(self, o: Self) -> Self {
        F64(f64x2_mul(self.0, o.0))
    }
    #[inline(always)]
    fn sqrt(self) -> Self {
        F64(f64x2_sqrt(self.0))
    }
    #[inline(always)]
    fn get(self, i: usize) -> f64 {
        let a: [f64; 2] = unsafe { core::mem::transmute(self.0) };
        a[i]
    }
    #[inline(always)]
    fn kept(self) -> Self {
        F64(f64x2_promote_low_f32x4(f32x4_demote_f64x2_zero(self.0)))
    }
}

type Pair<V> = (V, V);
pub struct Fft<V: Lanes> {
    pub n: usize,
    turns: Vec<Vec<[Pair<V>; 3]>>,
    ends: Vec<Pair<V>>,
    a: Vec<Pair<V>>,
    b: Vec<Pair<V>>,
    pub power: Vec<V>,
}
#[inline(always)]
fn times<V: Lanes>(x: Pair<V>, w: Pair<V>) -> Pair<V> {
    (x.0.mul(w.0).sub(x.1.mul(w.1)), x.0.mul(w.1).add(x.1.mul(w.0)))
}
#[inline(always)]
fn add<V: Lanes>(x: Pair<V>, y: Pair<V>) -> Pair<V> {
    (x.0.add(y.0), x.1.add(y.1))
}
#[inline(always)]
fn sub<V: Lanes>(x: Pair<V>, y: Pair<V>) -> Pair<V> {
    (x.0.sub(y.0), x.1.sub(y.1))
}
impl<V: Lanes> Fft<V> {
    pub fn new(n: usize) -> Self {
        assert!(n >= 8 && n.is_power_of_two());
        let half = n / 2;
        let turn = |k: usize, m: usize| {
            let a = 2.0 * std::f64::consts::PI * k as f64 / m as f64;
            (V::all(a.cos()), V::all(-a.sin()))
        };
        let (mut turns, mut m) = (vec![], half);
        while m >= 4 {
            turns.push((0..m / 4).map(|p| [turn(p, m), turn(2 * p, m), turn(3 * p, m)]).collect());
            m /= 4;
        }
        let none = (V::all(0.0), V::all(0.0));
        Fft { n, turns, ends: (0..=half).map(|k| turn(k, n)).collect(), a: vec![none; half], b: vec![none; half], power: vec![V::all(0.0); half + 1] }
    }
    /// |X|^2 of the frames at `at`, `at + hop`, ... (one per lane), each times `win`; into `self.power`, n / 2 + 1 of them.
    pub fn run(&mut self, x: &[f32], at: usize, hop: usize, win: &[f32]) {
        let half = self.n / 2;
        assert!(win.len() == self.n);
        for i in 0..half {
            self.a[i] = (V::take(x, at + 2 * i, hop, win[2 * i]), V::take(x, at + 2 * i + 1, hop, win[2 * i + 1]));
        }
        let (mut m, mut s) = (half, 1);
        for t in &self.turns {
            let (q, j) = (m / 4, m / 4 * s);
            let (a0, rest) = self.a.split_at(j);
            let (a1, rest) = rest.split_at(j);
            let (a2, a3) = rest.split_at(j);
            for p in 0..q {
                let [w1, w2, w3] = t[p];
                let out = &mut self.b[4 * p * s..4 * p * s + 4 * s];
                let (y0, rest) = out.split_at_mut(s);
                let (y1, rest) = rest.split_at_mut(s);
                let (y2, y3) = rest.split_at_mut(s);
                let (a0, a1, a2, a3) = (&a0[p * s..][..s], &a1[p * s..][..s], &a2[p * s..][..s], &a3[p * s..][..s]);
                for i in 0..s {
                    let (u, v, x, y) = (add(a0[i], a2[i]), sub(a0[i], a2[i]), add(a1[i], a3[i]), sub(a1[i], a3[i]));
                    y0[i] = add(u, x);
                    y1[i] = times((v.0.add(y.1), v.1.sub(y.0)), w1);
                    y2[i] = times(sub(u, x), w2);
                    y3[i] = times((v.0.sub(y.1), v.1.add(y.0)), w3);
                }
            }
            core::mem::swap(&mut self.a, &mut self.b);
            m /= 4;
            s *= 4;
        }
        if m == 2 {
            for i in 0..s {
                self.b[i] = add(self.a[i], self.a[i + s]);
                self.b[i + s] = sub(self.a[i], self.a[i + s]);
            }
            core::mem::swap(&mut self.a, &mut self.b);
        }
        let (z, half1) = (&self.a[..half], V::all(0.5));
        let (e, d) = (z[0].0.add(z[0].1), z[0].0.sub(z[0].1));
        self.power[0] = e.mul(e).kept();
        self.power[half] = d.mul(d).kept();
        for k in 1..=half / 2 {
            let (a, b) = (z[k], z[half - k]);
            let even = (a.0.add(b.0).mul(half1), a.1.sub(b.1).mul(half1));
            let odd = times((a.1.add(b.1).mul(half1), b.0.sub(a.0).mul(half1)), self.ends[k]);
            let (p, q) = (add(even, odd), sub(even, odd));
            self.power[k] = p.0.mul(p.0).add(p.1.mul(p.1)).kept();
            self.power[half - k] = q.0.mul(q.0).add(q.1.mul(q.1)).kept();
        }
    }
}
