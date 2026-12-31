#!/usr/bin/env python3
"""Apply TG's AndroidApp handoff patch to the pinned upstream Winit source.

Horizon constructs Winit event loops internally, so the Android activity object must be
injected by the NativeActivity entry point before the game starts.
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EVENT_LOOP = ROOT / "winit-upstream" / "src" / "event_loop.rs"

source = EVENT_LOOP.read_text(encoding="utf-8")

if "TG_ANDROID_APP" in source:
    raise SystemExit("Winit AndroidApp handoff patch is already present.")

anchor = "use crate::window::{CustomCursor, CustomCursorSource, Theme, Window, WindowAttributes};\n"
injection = anchor + """
// TG Android integration: the game's platform layer creates the Winit event loop internally.
// NativeActivity supplies AndroidApp to android_main(), so keep it on that same UI thread and
// fill it into EventLoopBuilder immediately before Winit creates its Android event loop.
#[cfg(android_platform)]
thread_local! {
    static TG_ANDROID_APP: std::cell::RefCell<
        Option<crate::platform::android::activity::AndroidApp>
    > = const { std::cell::RefCell::new(None) };
}

#[cfg(android_platform)]
pub fn set_android_app(app: crate::platform::android::activity::AndroidApp) {
    TG_ANDROID_APP.with(|stored| *stored.borrow_mut() = Some(app));
}

"""
if source.count(anchor) != 1:
    raise SystemExit("Winit event_loop.rs import anchor changed; refusing a blind patch.")
source = source.replace(anchor, injection, 1)

build_anchor = """    pub fn build(&mut self) -> Result<EventLoop<T>, EventLoopError> {
        let _span = tracing::debug_span!("winit::EventLoopBuilder::build").entered();

"""
build_injection = build_anchor + """        #[cfg(android_platform)]
        if self.platform_specific.android_app.is_none() {
            self.platform_specific.android_app =
                TG_ANDROID_APP.with(|stored| stored.borrow().clone());
        }

"""
if source.count(build_anchor) != 1:
    raise SystemExit("Winit EventLoopBuilder::build anchor changed; refusing a blind patch.")
source = source.replace(build_anchor, build_injection, 1)
EVENT_LOOP.write_text(source, encoding="utf-8")
print("Patched Winit EventLoopBuilder to receive AndroidApp from TG NativeActivity.")
