# TG Rust / Horizon Android integration

TG Launcher keeps its existing Kotlin/Compose application and adds Horizon as a separate native game engine for the existing Add Instance flow.

## Pinned upstream sources

- Horizon: `horizon-rust/horizon`, commit `4e159faaf5f882b33a205a520631c2f12ee1f5d9` (submodule `horizon-upstream`).
- Winit: `rust-windowing/winit`, tag `v0.30.13`, commit `e9809ef54b18499bb4f2cac945719ecc2a61061b` (submodule `winit-upstream`).

The Horizon source is used at the same pinned revision for the native game and its patched `libmimalloc-sys`; Winit is upstream 0.30.13 with a small reproducible AndroidApp injection patch applied by `scripts/patch_winit_android.py` during the Android build. The app does not copy Pojarush source or binaries.

## Android build

The GitHub Actions workflow checks out both source submodules, installs the Android NDK and the Rust `aarch64-linux-android` target, applies the Winit patch, then builds `libtg_horizon.so` for `arm64-v8a`. Gradle packages it alongside the existing TG Launcher APK.

## Runtime limitations

The instance picker exposes Horizon Minecraft Java Edition 26.4.1 as a distinct engine. It is not a Java/Fabric loader. The NativeActivity handoff and Microsoft-session bridge are in place, but a complete in-app Horizon resource preparation/install flow and device gameplay validation are still required before this variant can be marked playable. Horizon's preparation step must use the player's own Minecraft Java Edition files and the matching Java 25 runtime. Offline TG accounts are restricted to Horizon's documented local single-player mode; they are not used for online multiplayer.

Do not label the variant stable or enable it on the main branch until the ARM64 APK build, preparation pipeline, startup, rendering, touch input, saves and online/offline account modes have been tested on a real Android device.

## Licenses

Horizon is LGPL-3.0-or-later. Winit is Apache-2.0. The Android build copies the upstream license texts and third-party notices into the APK assets. Keep the pinned source submodules, notices and corresponding source changes available with every distributed build.
