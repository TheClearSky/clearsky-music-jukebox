//! What the song analysis calls. Plain numbers in and out: the page writes into `room`, gets back a place to read from.
mod net;
mod sound;
use std::cell::UnsafeCell;

/// The answer of the last call: one thread, one call at a time.
pub struct Slot<T>(pub UnsafeCell<T>);
unsafe impl<T> Sync for Slot<T> {}
static OUT: Slot<Vec<f32>> = Slot(UnsafeCell::new(Vec::new()));
pub fn give(v: Vec<f32>) -> *const f32 {
    unsafe {
        *OUT.0.get() = v;
        (*OUT.0.get()).as_ptr()
    }
}
/// Room for `bytes`; give it back with the same number.
#[no_mangle]
pub extern "C" fn room(bytes: usize) -> *mut u8 {
    Box::into_raw(vec![0u128; bytes.div_ceil(16)].into_boxed_slice()) as *mut u8
}
/// # Safety
/// `at` came from `room(bytes)` and is not used again.
#[no_mangle]
pub unsafe extern "C" fn done(at: *mut u8, bytes: usize) {
    drop(Box::from_raw(core::ptr::slice_from_raw_parts_mut(at as *mut u128, bytes.div_ceil(16))));
}
/// Lets the last answer go.
#[no_mangle]
pub extern "C" fn clear() {
    give(Vec::new());
}
