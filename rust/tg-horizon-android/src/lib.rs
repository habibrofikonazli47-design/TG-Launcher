//! TG Launcher's Android entry point for the Horizon Rust game engine.
//!
//! TG keeps ownership of its normal launcher UI. NativeActivity is started only for a Rust
//! instance. The Winit adapter receives AndroidApp here because Horizon creates its event loops
//! internally and Winit 0.30 requires the activity to be supplied to each event-loop builder.

#[cfg(target_os = "android")]
use std::fs;
#[cfg(target_os = "android")]
use std::path::PathBuf;

#[cfg(target_os = "android")]
use serde::Deserialize;
#[cfg(target_os = "android")]
use winit::platform::android::activity::AndroidApp;

#[cfg(target_os = "android")]
#[derive(Deserialize)]
struct LaunchConfig {
    resources_dir: PathBuf,
    game_dir: PathBuf,
    home_dir: PathBuf,
    #[serde(default)]
    session: Option<MinecraftSession>,
    #[serde(default)]
    multiplayer_server: Option<String>,
}

#[cfg(target_os = "android")]
#[derive(Deserialize)]
struct MinecraftSession {
    name: String,
    uuid: String,
    access_token: String,
    #[serde(default)]
    user_type: Option<String>,
    #[serde(default)]
    xuid: Option<String>,
}

/// Called by Android's NativeActivity glue on the activity's native main-loop thread.
#[cfg(target_os = "android")]
#[no_mangle]
pub fn android_main(app: AndroidApp) {
    if let Err(error) = run_horizon(app) {
        // Do not print the launch config or session: it contains an access token.
        eprintln!("TG Horizon: {error}");
    }
}

#[cfg(target_os = "android")]
fn run_horizon(app: AndroidApp) -> Result<(), String> {
    let data_dir = app
        .internal_data_path()
        .ok_or_else(|| "TG Horizon: app-private data folder is unavailable".to_owned())?;
    let launch_file = data_dir.join("tg-horizon/launch.json");

    // The Kotlin launcher writes this file immediately before opening NativeActivity. Remove it
    // immediately after parsing: credentials are never passed through command-line arguments.
    let bytes = fs::read(&launch_file)
        .map_err(|error| format!("TG Horizon: launch settings are missing: {error}"))?;
    let _ = fs::remove_file(&launch_file);
    let config: LaunchConfig = serde_json::from_slice(&bytes)
        .map_err(|error| format!("TG Horizon: invalid launch settings: {error}"))?;

    if !config.resources_dir.join("horizon-resources.json").is_file() {
        return Err("TG Horizon: Minecraft 26.4.1 resources are not prepared yet".to_owned());
    }

    fs::create_dir_all(&config.game_dir)
        .map_err(|error| format!("TG Horizon: cannot create instance folder: {error}"))?;
    fs::create_dir_all(&config.home_dir)
        .map_err(|error| format!("TG Horizon: cannot create logs folder: {error}"))?;

    let mut args = vec![
        "--resources".to_owned(),
        config.resources_dir.to_string_lossy().into_owned(),
        "--game-dir".to_owned(),
        config.game_dir.to_string_lossy().into_owned(),
        "--home".to_owned(),
        config.home_dir.to_string_lossy().into_owned(),
        "--width".to_owned(),
        "1280".to_owned(),
        "--height".to_owned(),
        "720".to_owned(),
    ];

    let session_file = data_dir.join("tg-horizon/session.json");
    // Remove any previous login before deciding which account mode this launch uses.
    let _ = fs::remove_file(&session_file);

    if let Some(session) = config.session {
        if session.user_type.as_deref().is_some_and(|kind| kind != "msa") {
            return Err("TG Horizon only accepts Microsoft Java Edition sessions".to_owned());
        }
        if session.name.trim().is_empty()
            || session.uuid.trim().is_empty()
            || session.access_token.trim().is_empty()
        {
            return Err("TG Horizon: the Microsoft session is incomplete".to_owned());
        }

        let mut session_json = serde_json::Map::new();
        session_json.insert("name".into(), serde_json::Value::String(session.name));
        session_json.insert("uuid".into(), serde_json::Value::String(session.uuid));
        session_json.insert(
            "access_token".into(),
            serde_json::Value::String(session.access_token),
        );
        session_json.insert("user_type".into(), serde_json::Value::String("msa".into()));
        if let Some(xuid) = session.xuid.filter(|value| !value.trim().is_empty()) {
            session_json.insert("xuid".into(), serde_json::Value::String(xuid));
        }

        if let Some(parent) = session_file.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("TG Horizon: cannot create session folder: {error}"))?;
        }
        let _ = fs::remove_file(&session_file);
        use std::io::Write;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&session_file)
            .map_err(|error| format!("TG Horizon: cannot create private session file: {error}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))
                .map_err(|error| format!("TG Horizon: cannot protect session file: {error}"))?;
        }
        file.write_all(
            serde_json::to_string(&session_json)
                .map_err(|error| format!("TG Horizon: cannot encode session: {error}"))?
                .as_bytes(),
        )
        .map_err(|error| format!("TG Horizon: cannot write session file: {error}"))?;
        file.sync_all()
            .map_err(|error| format!("TG Horizon: cannot sync session file: {error}"))?;
        args.extend(["--session-file".to_owned(), session_file.to_string_lossy().into_owned()]);
    } else {
        // TG's offline accounts can use the engine only for local single-player. Horizon explicitly
        // disables networking and LAN hosting in this mode.
        args.push("--developer-single-player".to_owned());
    }

    if let Some(server) = config
        .multiplayer_server
        .filter(|server| !server.trim().is_empty())
    {
        if args.iter().any(|arg| arg == "--developer-single-player") {
            return Err("TG Horizon: offline accounts cannot join multiplayer servers".to_owned());
        }
        args.extend(["--quickPlayMultiplayer".to_owned(), server]);
    }

    // Winit must get this activity's AndroidApp before Horizon constructs an EventLoop. It must be
    // passed on the Android main-loop thread; do not move it to a detached worker.
    winit::event_loop::set_android_app(app);
    horizon_client::entry::set_args(args);
    horizon_game::run_main(horizon_game::main);
    Ok(())
}

#[cfg(not(target_os = "android"))]
pub fn android_main() {}
