//! From samples to what is measured per moment. The same steps as analysis/features.ts, parts/bands.ts and the Arrows game's map.
use crate::give;
use core::arch::wasm32::*;
use ears_core::{fft::*, maths::*};
use std::f64::consts::PI;

const SR: f64 = 22050.0;
fn mel(f: f64) -> f64 {
    2595.0 * (1.0 + f / 700.0).log10()
}
fn hz_of(m: f64) -> f64 {
    700.0 * (10f64.powf(m / 2595.0) - 1.0)
}
fn hann(n: usize) -> Vec<f32> {
    (0..n).map(|i| (0.5 - 0.5 * (2.0 * PI * i as f64 / n as f64).cos()) as f32).collect()
}
/// Whole rounds of frames: the sound with enough silence after it that every lane has something to read.
fn padded(x: &[f32], more: usize) -> Vec<f32> {
    let mut v = Vec::with_capacity(x.len() + more);
    v.extend_from_slice(x);
    v.resize(x.len() + more, 0.0);
    v
}

const N: usize = 2048;
const HOP: usize = 512;
const MELS: usize = 40;
const MFCC: usize = 12;
/// 29 numbers a frame, each kind in a row of its own: onset, low onset, energy, bass, high; then 12 + 12 per frame.
fn features<V: Lanes>(pcm: &[f32]) -> Vec<f32> {
    let (bins, hz) = (N / 2 + 1, SR / N as f64);
    let n = if pcm.len() < N { 1 } else { (pcm.len() - N) / HOP + 1 };
    // (only the last round of lanes can reach past the end)
    let last = (n - 1) / V::N * V::N;
    let tail = padded(&pcm[(last * HOP).min(pcm.len())..], N + V::N * HOP);
    let (lo, hi) = (mel(30.0), mel(11000f64.min(SR / 2.0)));
    let edges: Vec<f64> = (0..MELS + 2).map(|i| hz_of(lo + (hi - lo) * i as f64 / (MELS + 1) as f64) / hz).collect();
    let tri: Vec<(usize, Vec<V>)> = (0..MELS)
        .map(|m| {
            let (a, c, e) = (edges[m], edges[m + 1], edges[m + 2]);
            let w: Vec<(usize, f64)> = (a.floor() as usize..=e.ceil() as usize).map(|k| (k, if (k as f64) < c { (k as f64 - a) / (c - a) } else { (e - k as f64) / (e - c) })).filter(|x| x.1 > 0.0).collect();
            if w.is_empty() { (c.round() as usize, vec![V::all(1.0)]) } else { (w[0].0, w.iter().map(|x| V::all(x.1 as f32 as f64)).collect()) }
        })
        .collect();
    let low = edges.iter().enumerate().filter(|(i, e)| *i >= 1 && *i <= MELS && **e * hz < 200.0).count();
    let pitch: Vec<(usize, usize)> = (0..bins).filter(|k| (80.0..=5000.0).contains(&(*k as f64 * hz))).map(|k| (k, ((12.0 * (k as f64 * hz / 440.0).log2() + 69.0).round() as i64).rem_euclid(12) as usize)).collect();
    let dct: Vec<f64> = (0..MFCC * MELS).map(|i| (PI * (i / MELS + 1) as f64 * ((i % MELS) as f64 + 0.5) / MELS as f64).cos() as f32 as f64).collect();
    let band = |a: f64, b: f64| ((a / hz).round().max(1.0) as usize, ((b / hz).round() as usize).min(bins - 1));
    let (e, b, h) = (band(30.0, 11000.0), band(30.0, 120.0), band(4000.0, 11000.0));
    let norm = 1.0 / (N as f64 / 4.0).powi(2);
    let db = |p: f64| (10.0 * (p * norm + 1e-20).log10()).max(-100.0);
    let (win, mut fft) = (hann(N), Fft::<V>::new(N));
    let mut out = vec![0f32; n * 29];
    let (top, per) = out.split_at_mut(n * 5);
    let (chroma, mfcc) = per.split_at_mut(n * 12);
    let (mut prev, mut cur) = ([-100f32; MELS], [0f32; MELS]);
    for i in (0..n).step_by(V::N) {
        if i == last { fft.run(&tail, 0, HOP, &win) } else { fft.run(pcm, i * HOP, HOP, &win) }
        let p = &fft.power;
        let sum = |(a, b): (usize, usize)| p[a..=b].iter().fold(V::all(0.0), |s, v| s.add(*v));
        let (se, sb, sh) = (sum(e), sum(b), sum(h));
        let (mut c12, mut all) = ([V::all(0.0); 12], V::all(0.0));
        for &(k, c) in &pitch {
            let m = p[k].sqrt();
            c12[c] = c12[c].add(m).kept();
            all = all.add(m);
        }
        let mut m40 = [V::all(0.0); MELS];
        for (m, (from, w)) in tri.iter().enumerate() {
            m40[m] = w.iter().zip(&p[*from..]).fold(V::all(0.0), |s, (w, v)| s.add(w.mul(*v)));
        }
        for l in 0..V::N.min(n - i) {
            let f = i + l;
            top[2 * n + f] = db(se.get(l)) as f32;
            top[3 * n + f] = db(sb.get(l)) as f32;
            top[4 * n + f] = db(sh.get(l)) as f32;
            let s = all.get(l);
            if s > 0.0 {
                for c in 0..12 {
                    chroma[f * 12 + c] = (c12[c].get(l) / s) as f32;
                }
            }
            for m in 0..MELS {
                cur[m] = db(m40[m].get(l)) as f32;
            }
            let (mut fl, mut fll) = (0f64, 0f64);
            for m in 0..MELS {
                let near = prev[m.saturating_sub(1)].max(prev[m]).max(prev[(m + 1).min(MELS - 1)]);
                let d = cur[m] as f64 - near.max(-80.0) as f64;
                if d > 0.0 {
                    fl += d;
                    if m < low {
                        fll += d;
                    }
                }
            }
            if f > 0 {
                top[f] = (fl / MELS as f64) as f32;
                top[n + f] = (fll / low.max(1) as f64) as f32;
            }
            for c in (0..MFCC).step_by(2) {
                let (mut s, r0, r1) = (f64x2_splat(0.0), &dct[c * MELS..(c + 1) * MELS], &dct[(c + 1) * MELS..(c + 2) * MELS]);
                for m in 0..MELS {
                    s = f64x2_add(s, f64x2_mul(f64x2(r0[m], r1[m]), f64x2_splat(cur[m] as f64)));
                }
                mfcc[f * 12 + c] = (f64x2_extract_lane::<0>(s) / MELS as f64) as f32;
                mfcc[f * 12 + c + 1] = (f64x2_extract_lane::<1>(s) / MELS as f64) as f32;
            }
            core::mem::swap(&mut prev, &mut cur);
        }
    }
    out
}
/// # Safety
/// `x` holds `len` samples at 22050 a second.
#[no_mangle]
pub unsafe extern "C" fn frame_features(x: *const f32, len: usize) -> *const f32 {
    // (64 bits inside: bit for bit what the JavaScript says, for 45 ms more a song than with 32)
    give(features::<F64>(core::slice::from_raw_parts(x, len)))
}

const UP: usize = 320;
const DOWN: usize = 441;
const HALF: usize = 40;
fn to16k(x: &[f32]) -> Vec<f32> {
    let (w, cut) = (2 * HALF, UP as f64 / DOWN as f64 * 0.97);
    let mut taps = vec![0f32; UP * w];
    for p in 0..UP {
        let mut sum = 0f64;
        for k in 0..w {
            let d = k as f64 - HALF as f64 + 1.0 - p as f64 / UP as f64;
            let (a, h) = (PI * d * cut, if d.abs() < HALF as f64 { 0.5 + 0.5 * (PI * d / HALF as f64).cos() } else { 0.0 });
            let t = (if a != 0.0 { a.sin() / a } else { 1.0 }) * h;
            taps[p * w + k] = t as f32;
            sum += t;
        }
        for t in &mut taps[p * w..(p + 1) * w] {
            *t = (*t as f64 / sum) as f32;
        }
    }
    // (in 64 bits: a whole number of this program has 32, and ten minutes of sound times 320 is more than that)
    let (up, down) = (UP as u64, DOWN as u64);
    (0..(x.len() as u64 * up / down) as usize)
        .map(|i| {
            let at = i as u64 * down;
            let (whole, p) = ((at / up) as usize, (at % up) as usize);
            let row = &taps[p * w..(p + 1) * w];
            if whole + 1 >= HALF && whole + 1 + HALF <= x.len() {
                let at = &x[whole + 1 - HALF..whole + 1 + HALF];
                let mut s = [ZERO; 4];
                for k in (0..w).step_by(16) {
                    for q in 0..4 {
                        s[q] = mla(s[q], load(at, k + 4 * q), load(row, k + 4 * q));
                    }
                }
                total(f32x4_add(f32x4_add(s[0], s[1]), f32x4_add(s[2], s[3])))
            } else {
                let mut s = 0f32;
                for k in 0..w {
                    if whole + 1 + k >= HALF && whole + 1 + k - HALF < x.len() {
                        s += x[whole + 1 + k - HALF] * row[k];
                    }
                }
                s
            }
        })
        .collect()
}
const BANDS: usize = 80;
static HEARD: crate::Slot<Vec<u8>> = crate::Slot(std::cell::UnsafeCell::new(Vec::new()));
/// 80 bands, 50 times a second, 0-255. How many bytes there are: `bands_size`.
/// # Safety
/// `x` holds `len` samples at 22050 a second.
#[no_mangle]
pub unsafe extern "C" fn bands(x: *const f32, len: usize) -> *const u8 {
    *HEARD.0.get() = bands_of(&to16k(core::slice::from_raw_parts(x, len)));
    (*HEARD.0.get()).as_ptr()
}
#[no_mangle]
pub extern "C" fn bands_size() -> usize {
    unsafe { (*HEARD.0.get()).len() }
}
fn bands_of(x: &[f32]) -> Vec<u8> {
    const SIZE: usize = 1024;
    const STEP: usize = 320;
    if x.len() < SIZE {
        return vec![];
    }
    let (t, n) = (x.len() / STEP + 1, x.len());
    let (lo, hi) = (mel(30.0), mel(8000.0));
    let edge: Vec<f64> = (0..BANDS + 2).map(|i| hz_of(lo + (hi - lo) * i as f64 / (BANDS + 1) as f64)).collect();
    let tri: Vec<(usize, Vec<F32>)> = (0..BANDS)
        .map(|b| {
            let (l, c, r) = (edge[b], edge[b + 1], edge[b + 2]);
            let w: Vec<(usize, f64)> = (0..=SIZE / 2).map(|k| (k, k as f64 * 16000.0 / SIZE as f64)).map(|(k, f)| (k, ((f - l) / (c - l)).min((r - f) / (r - c)))).filter(|x| x.1 > 0.0).collect();
            (w.first().map_or(0, |x| x.0), w.iter().map(|x| F32::all(x.1)).collect())
        })
        .collect();
    let (win, mut fft, mut out) = (hann(SIZE), Fft::<F32>::new(SIZE), vec![0u8; t * BANDS]);
    // The ends are heard as in a mirror.
    let side = |from: isize, rows: usize| -> Vec<f32> {
        (0..SIZE + rows * STEP).map(|i| from + i as isize).map(|i| { let j = if i < 0 { -i } else if i as usize >= n { 2 * n as isize - 2 - i } else { i }; x.get(j.max(0) as usize).copied().unwrap_or(0.0) }).collect()
    };
    for i in (0..t).step_by(4) {
        let from = (i * STEP) as isize - (SIZE / 2) as isize;
        if from >= 0 && from as usize + SIZE + 3 * STEP <= n { fft.run(x, from as usize, STEP, &win) } else { fft.run(&side(from, 3), 0, STEP, &win) }
        for (b, (k, w)) in tri.iter().enumerate() {
            let s = w.iter().zip(&fft.power[*k..]).fold(F32(ZERO), |s, (w, v)| s.add(w.mul(*v)));
            let v = f32x4_mul(ln4(f32x4_pmax(s.0, f32x4_splat(1e-9))), f32x4_splat(10.0 / std::f32::consts::LN_10));
            let v: [f32; 4] = unsafe { core::mem::transmute(f32x4_mul(f32x4_add(v, f32x4_splat(70.0)), f32x4_splat(255.0 / 110.0))) };
            for l in 0..4.min(t - i) {
                out[(i + l) * BANDS + b] = v[l] as u8;
            }
        }
    }
    out
}

/// The Arrows game's listening: three layers' rise over three frames, the level and where the rise lies; 5 rows of n.
/// # Safety
/// `x` holds `len` samples at 22050 a second.
#[no_mangle]
pub unsafe extern "C" fn rises(x: *const f32, len: usize) -> *const f32 {
    give(rises_of(core::slice::from_raw_parts(x, len)))
}
fn rises_of(pcm: &[f32]) -> Vec<f32> {
    const N: usize = 512;
    const HOP: usize = 128;
    const LAG: usize = 3;
    const BINS: usize = N / 2 + 1;
    let (hz, n) = (SR / N as f64, if pcm.len() < N { 1 } else { (pcm.len() - N) / HOP + 1 });
    let last = (n - 1) / 4 * 4;
    let tail = padded(&pcm[(last * HOP).min(pcm.len())..], N + 4 * HOP);
    let edge = |f: f64| (1..BINS).find(|k| *k as f64 * hz >= f).unwrap_or(BINS);
    let cuts = [1, edge(160.0), edge(5000.0), BINS];
    let high: Vec<f32> = (0..BINS + 3).map(|k| if k > 0 && k < BINS { (k as f64 * hz).log2() as f32 } else { 0.0 }).collect();
    let norm = (1.0 / (N as f64 / 4.0).powi(2)) as f32;
    // (one number before bin 0 and some after the last, so that neighbours can be read four at a time)
    let mut past = vec![[-80f32; BINS + 8]; LAG + 1];
    let (win, mut fft, mut out) = (hann(N), Fft::<F32>::new(N), vec![0f32; n * 5]);
    let s4 = f32x4_splat;
    for i in (0..n).step_by(4) {
        if i == last { fft.run(&tail, 0, HOP, &win) } else { fft.run(pcm, i * HOP, HOP, &win) }
        let mut pow = [[0f32; BINS + 3]; 4];
        for (k, v) in fft.power.iter().enumerate() {
            let a: [f32; 4] = unsafe { core::mem::transmute(v.0) };
            for l in 0..4 {
                pow[l][k] = a[l];
            }
        }
        for l in 0..4.min(n - i) {
            let f = i + l;
            let mut cur = core::mem::replace(&mut past[f % (LAG + 1)], [0.0; BINS + 8]);
            let old = &past[(f + 1) % (LAG + 1)];
            let (mut num, mut den, mut all) = (ZERO, ZERO, ZERO);
            for lay in 0..3 {
                let mut sum = ZERO;
                let (mut k, end) = (cuts[lay], cuts[lay + 1]);
                while k < end {
                    let keep = if end - k >= 4 { i32x4_splat(-1) } else { let m = end - k; i32x4(-1, if m > 1 { -1 } else { 0 }, if m > 2 { -1 } else { 0 }, 0) };
                    let p = v128_and(load(&pow[l], k), keep);
                    all = f32x4_add(all, p);
                    let db = f32x4_pmax(s4(-70.0), f32x4_mul(ln4(mla(s4(1e-12), p, s4(norm))), s4(10.0 / std::f32::consts::LN_10)));
                    let near = f32x4_pmax(f32x4_pmax(load(old, k), load(old, k + 1)), f32x4_pmax(load(old, k + 2), s4(-70.0)));
                    let d = v128_and(f32x4_pmax(f32x4_sub(db, near), ZERO), keep);
                    sum = f32x4_add(sum, d);
                    num = mla(num, d, load(&high, k));
                    den = f32x4_add(den, d);
                    // (each layer's last numbers are written over by the next layer's first)
                    store(&mut cur, k + 1, db);
                    k += 4;
                }
                out[lay * n + f] = if f < LAG { 0.0 } else { total(sum) / (end - cuts[lay]) as f32 };
            }
            cur[0] = -80.0;
            cur[1] = -80.0;
            cur[BINS + 1] = -80.0;
            past[f % (LAG + 1)] = cur;
            out[3 * n + f] = (10.0 * (total(all) as f64 * norm as f64 + 1e-12).log10()) as f32;
            let d = total(den);
            out[4 * n + f] = if d > 0.0 { total(num) / d } else { 0.0 };
        }
    }
    out
}
