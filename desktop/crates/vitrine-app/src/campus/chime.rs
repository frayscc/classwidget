//! A single bundled two-note sound. Plays from read-only memory, with no
//! device initialization, network or dedicated worker while idle.
#[cfg(not(test))]
pub(super) fn play() {
    #[link(name = "winmm")]
    unsafe extern "system" {
        fn PlaySoundW(sound: *const u8, module: *mut std::ffi::c_void, flags: u32) -> i32;
    }
    // SND_MEMORY | SND_ASYNC | SND_NODEFAULT | SND_NOSTOP
    // The embedded WAV lives for the process lifetime. Never touch system volume.
    let wave = include_bytes!("../../res/ripple.wav");
    unsafe {
        PlaySoundW(wave.as_ptr(), std::ptr::null_mut(), 4 | 1 | 2 | 16);
    }
}
#[cfg(test)]
pub(super) fn play() {}
