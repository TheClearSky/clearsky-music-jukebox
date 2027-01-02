//! The heavy loops of the song analysis, four numbers at a time (WebAssembly SIMD). No outside crates.
#![allow(clippy::needless_range_loop, clippy::too_many_arguments)]
pub mod fft;
pub mod maths;
pub mod table;
