//! TG Launcher's Android entry point for the Horizon Rust game engine.
//!
//! The Java launcher keeps ownership of account UI and instance selection. Android starts this
//! library in a separate NativeActivity only after a Rust instance is explicitly selected.
//! The Winit shim receives AndroidApp here because Horizon creates its event loops internally.

#[cfg(target_os = "android")]
use winit::platform::android::activity::AndroidApp;

#[cfg(target_os = "android")]
#[no_mangle]
pub fn android_main(app: AndroidApp) {
    winit::set_android_app(app);
    horizon_game::run_main(|| {
        horizon_game::main();
    });
}
