use core::arch::wasm32::*;

pub const ZERO: v128 = f32x4(0.0, 0.0, 0.0, 0.0);
#[inline(always)]
pub fn load(x: &[f32], i: usize) -> v128 {
    debug_assert!(i + 4 <= x.len());
    unsafe { v128_load(x.as_ptr().add(i) as *const v128) }
}
#[inline(always)]
pub fn store(x: &mut [f32], i: usize, v: v128) {
    debug_assert!(i + 4 <= x.len());
    unsafe { v128_store(x.as_mut_ptr().add(i) as *mut v128, v) }
}
#[inline(always)]
pub fn mla(a: v128, b: v128, c: v128) -> v128 {
    #[cfg(target_feature = "relaxed-simd")]
    return f32x4_relaxed_madd(b, c, a);
    #[cfg(not(target_feature = "relaxed-simd"))]
    f32x4_add(a, f32x4_mul(b, c))
}
#[inline(always)]
pub fn total(v: v128) -> f32 {
    f32x4_extract_lane::<0>(v) + f32x4_extract_lane::<1>(v) + f32x4_extract_lane::<2>(v) + f32x4_extract_lane::<3>(v)
}
/// e to the x (Cephes' expf: about 1e-7 off, relative); under -87 it is 0.
#[inline(always)]
pub fn exp4(x: v128) -> v128 {
    let s = f32x4_splat;
    let alive = f32x4_gt(x, s(-87.0));
    let x = f32x4_pmin(f32x4_pmax(x, s(-87.0)), s(88.0));
    let n = f32x4_floor(mla(s(0.5), x, s(std::f32::consts::LOG2_E)));
    let r = f32x4_sub(f32x4_sub(x, f32x4_mul(n, s(0.693_359_4))), f32x4_mul(n, s(-2.121_944_4e-4)));
    let mut y = s(1.987_569_1e-4);
    for c in [1.398_199_9e-3, 8.333_452e-3, 4.166_579_6e-2, 1.666_666_5e-1, 5.0e-1] {
        y = mla(s(c), y, r);
    }
    y = f32x4_add(mla(r, f32x4_mul(r, r), y), s(1.0));
    let two = i32x4_shl(i32x4_add(i32x4_trunc_sat_f32x4(n), i32x4_splat(127)), 23);
    v128_and(f32x4_mul(y, two), alive)
}
/// The natural logarithm (Cephes' logf); for x > 0 that is not denormal.
#[inline(always)]
pub fn ln4(x: v128) -> v128 {
    let s = f32x4_splat;
    let e = i32x4_sub(u32x4_shr(x, 23), i32x4_splat(126));
    let m = v128_or(v128_and(x, i32x4_splat(0x007f_ffff)), i32x4_splat(0x3f00_0000));
    let small = f32x4_lt(m, s(std::f32::consts::FRAC_1_SQRT_2));
    let e = f32x4_sub(f32x4_convert_i32x4(e), v128_and(small, s(1.0)));
    let m = f32x4_sub(f32x4_add(m, v128_and(small, m)), s(1.0));
    let z = f32x4_mul(m, m);
    let mut y = s(7.037_683_6e-2);
    for c in [-1.151_461e-1, 1.167_699_9e-1, -1.242_014_1e-1, 1.424_932_3e-1, -1.666_805_8e-1, 2.000_071_5e-1, -2.499_999_4e-1, 3.333_333_1e-1] {
        y = mla(s(c), y, m);
    }
    let y = f32x4_add(f32x4_mul(f32x4_mul(y, m), z), f32x4_mul(e, s(-2.121_944_4e-4)));
    f32x4_add(f32x4_add(m, f32x4_sub(y, f32x4_mul(z, s(0.5)))), f32x4_mul(e, s(0.693_359_4)))
}
/// x times the share of a bell curve below x (Abramowitz and Stegun 7.1.26).
#[inline(always)]
pub fn bend4(x: v128) -> v128 {
    let s = f32x4_splat;
    let z = f32x4_mul(f32x4_abs(x), s(std::f32::consts::FRAC_1_SQRT_2));
    let t = f32x4_div(s(1.0), mla(s(1.0), z, s(0.327_591_1)));
    let mut p = s(1.061_405_4);
    for c in [-1.453_152, 1.421_413_7, -0.284_496_74, 0.254_829_6] {
        p = mla(s(c), p, t);
    }
    // half of what is above |x|
    let above = f32x4_mul(f32x4_mul(s(0.5), f32x4_mul(p, t)), exp4(f32x4_neg(f32x4_mul(z, z))));
    let below = v128_bitselect(f32x4_sub(s(1.0), above), above, f32x4_ge(x, ZERO));
    f32x4_mul(x, below)
}
pub fn bend(v: &mut [f32]) {
    let n = v.len() & !3;
    for i in (0..n).step_by(4) {
        let y = bend4(load(v, i));
        store(v, i, y);
    }
    if n < v.len() {
        let mut t = [0f32; 4];
        t[..v.len() - n].copy_from_slice(&v[n..]);
        let y = bend4(load(&t, 0));
        store(&mut t, 0, y);
        let k = v.len() - n;
        v[n..].copy_from_slice(&t[..k]);
    }
}
pub fn relu(v: &mut [f32]) {
    for x in v {
        *x = x.max(0.0);
    }
}
