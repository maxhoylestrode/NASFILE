//! RackNAS desktop app: a window for setup and status, a tray icon for
//! everything day to day, and the racknas-engine doing the actual work in
//! the background. Closing the window keeps backing up; Quit (tray) stops.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use racknas_engine::{
    api::{Ancestor, Client, LinkStart, RemoteFolder, Roots},
    signin,
    subscribe::{self, RemotePick},
    Backup, Command, Config, EngineHandle, Mode, Paths, Phase, Status, TokenStore,
};
use serde::Serialize;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_opener::OpenerExt;

const MINIMIZED_ARG: &str = "--minimized";

/// Device token in the OS keychain: Windows Credential Manager, macOS
/// Keychain, or the Secret Service on Linux. Some Linux setups have no
/// usable keychain (minimal desktops, no default collection); there the
/// token falls back to a file in the app's config folder that only this
/// user can read, rather than failing the sign-in after the server has
/// already handed the (one-time) token over.
struct KeychainTokenStore {
    fallback: racknas_engine::FileTokenStore,
}

impl KeychainTokenStore {
    fn entry() -> keyring::Result<keyring::Entry> {
        keyring::Entry::new("app.racknas.desktop", "device-token")
    }
}

impl TokenStore for KeychainTokenStore {
    fn get(&self) -> anyhow::Result<Option<String>> {
        match Self::entry().and_then(|e| e.get_password()) {
            Ok(t) => Ok(Some(t)),
            Err(keyring::Error::NoEntry) | Err(_) => self.fallback.get(),
        }
    }
    fn set(&self, token: &str) -> anyhow::Result<()> {
        match Self::entry().and_then(|e| e.set_password(token)) {
            Ok(()) => {
                let _ = self.fallback.clear(); // don't leave an older copy on disk
                Ok(())
            }
            Err(e) => {
                tracing::warn!("system keychain unavailable ({e}); storing the device token in a private file instead");
                self.fallback.set(token)
            }
        }
    }
    fn clear(&self) -> anyhow::Result<()> {
        if let Ok(e) = Self::entry() {
            match e.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(err) => tracing::warn!("couldn't remove token from keychain: {err}"),
            }
        }
        self.fallback.clear()
    }
}

struct AppState {
    paths: Paths,
    tokens: Arc<dyn TokenStore>,
    engine: EngineHandle,
    /// The sign-in in progress (between "show code" and "approved").
    pending_link: Mutex<Option<(String, LinkStart)>>,
}

impl AppState {
    fn config(&self) -> Config {
        Config::load(&self.paths.config).unwrap_or_default()
    }
    fn save(&self, cfg: &Config) -> Result<(), String> {
        cfg.save(&self.paths.config).map_err(|e| e.to_string())?;
        self.engine.send(Command::Reload);
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    config: Config,
    status: Status,
    default_device_name: String,
    platform: &'static str,
    version: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SuggestedFolder {
    label: &'static str,
    path: PathBuf,
    /// Ticked by default (Downloads, Music and Videos are opt-in: often big and noisy).
    default_on: bool,
}

// ---------------------------------------------------------------------
// Commands the window calls
// ---------------------------------------------------------------------

#[tauri::command]
fn get_snapshot(state: State<'_, AppState>) -> Snapshot {
    Snapshot {
        config: state.config(),
        status: state.engine.status.borrow().clone(),
        default_device_name: signin::default_device_name(),
        platform: signin::platform(),
        version: env!("CARGO_PKG_VERSION"),
    }
}

#[tauri::command]
fn suggested_folders() -> Vec<SuggestedFolder> {
    let candidates = [
        ("Documents", dirs::document_dir(), true),
        ("Desktop", dirs::desktop_dir(), true),
        ("Pictures", dirs::picture_dir(), true),
        ("Downloads", dirs::download_dir(), false),
        ("Music", dirs::audio_dir(), false),
        ("Videos", dirs::video_dir(), false),
    ];
    candidates
        .into_iter()
        .filter_map(|(label, p, on)| p.filter(|p| p.is_dir()).map(|path| SuggestedFolder { label, path, default_on: on }))
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LinkInfo {
    code: String,
    approve_url: String,
}

/// Step 1: get a code and open the approval page in the browser.
#[tauri::command]
async fn sign_in_start(app: AppHandle, state: State<'_, AppState>, server: String, name: String) -> Result<LinkInfo, String> {
    let api = Client::new(&server, None).map_err(|e| e.to_string())?;
    let name = if name.trim().is_empty() { signin::default_device_name() } else { name.trim().to_string() };
    let link = signin::start(&api, &name).await.map_err(|e| match e.status() {
        Some(404) => "That address answered, but it doesn't look like a Silo server.".to_string(),
        _ => e.to_string(),
    })?;
    let _ = app.opener().open_url(&link.approve_url, None::<&str>);
    let info = LinkInfo { code: link.code.clone(), approve_url: link.approve_url.clone() };
    *state.pending_link.lock().unwrap() = Some((api.base_url().to_string(), link));
    Ok(info)
}

/// Step 2: wait until it's approved (or denied/expired), then save.
#[tauri::command]
async fn sign_in_wait(state: State<'_, AppState>) -> Result<Config, String> {
    let (server, link) = state.pending_link.lock().unwrap().clone().ok_or("No sign-in in progress")?;
    let api = Client::new(&server, None).map_err(|e| e.to_string())?;
    let signed = signin::wait_for_approval(&api, &link).await.map_err(|e| e.to_string())?;
    state.tokens.set(&signed.token).map_err(|e| format!("Couldn't save the sign-in: {e}"))?;
    // Save "signed in" straight away: the token was handed over exactly
    // once, so nothing after this point may throw it away. The device's
    // folder is fetched here if possible, otherwise by the engine on its
    // first pass.
    let folder = api.with_token(signed.token).device_folder().await.ok().map(|f| f.folder.id);
    let mut cfg = state.config();
    cfg.server_url = Some(server);
    cfg.device_id = Some(signed.device.id);
    cfg.device_name = Some(signed.device.name);
    cfg.device_folder_id = folder;
    cfg.paused = false;
    state.save(&cfg)?;
    *state.pending_link.lock().unwrap() = None;
    Ok(cfg)
}

#[tauri::command]
fn add_folders(state: State<'_, AppState>, paths: Vec<PathBuf>) -> Result<Config, String> {
    let mut cfg = state.config();
    for p in paths {
        let p = std::fs::canonicalize(&p).map_err(|_| format!("{} doesn't exist", p.display()))?;
        if !p.is_dir() {
            return Err(format!("{} isn't a folder", p.display()));
        }
        if let Some(b) = cfg.backups.iter().find(|b| b.local_path == p || p.starts_with(&b.local_path) || b.local_path.starts_with(&p)) {
            return Err(format!("{} overlaps {}, which is already backed up or synced", p.display(), b.local_path.display()));
        }
        cfg.backups.push(Backup {
            id: uuid::Uuid::new_v4().to_string(),
            local_path: p,
            remote_folder_id: None,
            enabled: true,
            mode: Mode::Backup,
            remote_label: None,
        });
    }
    state.save(&cfg)?;
    Ok(cfg)
}

/// Stops backing up a folder. Copies already on the server are kept.
#[tauri::command]
fn remove_folder(state: State<'_, AppState>, id: String) -> Result<Config, String> {
    let mut cfg = state.config();
    cfg.backups.retain(|b| b.id != id);
    state.save(&cfg)?;
    Ok(cfg)
}

/// Backup (one way, this computer -> drive) or Sync (both ways).
#[tauri::command]
fn set_folder_mode(state: State<'_, AppState>, id: String, mode: Mode) -> Result<Config, String> {
    let mut cfg = state.config();
    let b = cfg.backups.iter_mut().find(|b| b.id == id).ok_or("That folder isn't set up here any more")?;
    if mode == Mode::Backup && b.remote_label.is_some() {
        return Err("This folder comes from your drive, so it can only sync both ways. Remove it to stop syncing.".into());
    }
    b.mode = mode;
    state.save(&cfg)?;
    Ok(cfg)
}

fn signed_in_client(state: &AppState) -> Result<(Client, Config), String> {
    let cfg = state.config();
    let token = state.tokens.get().map_err(|e| e.to_string())?.filter(|_| cfg.signed_in()).ok_or("Not signed in")?;
    let api = Client::new(cfg.server_url.as_deref().unwrap_or_default(), Some(token)).map_err(|e| e.to_string())?;
    Ok((api, cfg))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DriveListing {
    folder: RemoteFolder,
    ancestors: Vec<Ancestor>,
    subfolders: Vec<RemoteFolder>,
    files: usize,
    /// Where you can start: My Drive and Computers.
    roots: Roots,
}

/// A folder on the drive, for the "Sync a folder from your drive" picker.
/// Without an id: My Drive.
#[tauri::command]
async fn browse_drive(state: State<'_, AppState>, folder_id: Option<String>) -> Result<DriveListing, String> {
    let (api, _) = signed_in_client(&state)?;
    let roots = api.roots().await.map_err(|e| e.to_string())?;
    let id = folder_id.or_else(|| roots.root_folder_id.clone()).ok_or("Your drive has no folders yet")?;
    let l = api.get_folder(&id).await.map_err(|e| e.to_string())?;
    Ok(DriveListing { folder: l.folder, ancestors: l.ancestors, subfolders: l.subfolders, files: l.files.len(), roots })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PickInfo {
    pick: RemotePick,
    suggested_path: PathBuf,
}

/// Checks a picked drive folder and suggests where it goes on this computer.
#[tauri::command]
async fn inspect_drive_folder(state: State<'_, AppState>, folder_id: String) -> Result<PickInfo, String> {
    let (api, cfg) = signed_in_client(&state)?;
    let pick = subscribe::inspect(&api, &cfg, &folder_id).await.map_err(|e| e.to_string())?;
    let home = dirs::home_dir().ok_or("Can't find your home folder")?;
    let suggested_path = subscribe::default_local_path(&home, &pick);
    Ok(PickInfo { pick, suggested_path })
}

/// Starts syncing a drive folder into `local_path`, both ways.
#[tauri::command]
async fn subscribe_folder(state: State<'_, AppState>, folder_id: String, local_path: PathBuf) -> Result<Config, String> {
    let (api, cfg) = signed_in_client(&state)?;
    let pick = subscribe::inspect(&api, &cfg, &folder_id).await.map_err(|e| e.to_string())?;
    let mut cfg = state.config();
    subscribe::add_subscription(&mut cfg, &pick, &local_path).map_err(|e| e.to_string())?;
    state.save(&cfg)?;
    Ok(cfg)
}

/// Opens a synced/backed-up folder in Explorer/Finder/Files.
#[tauri::command]
fn open_local_folder(app: AppHandle, path: PathBuf) -> Result<(), String> {
    app.opener().open_path(path.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_mirror_deletes(state: State<'_, AppState>, on: bool) -> Result<Config, String> {
    let mut cfg = state.config();
    cfg.mirror_deletes = on;
    state.save(&cfg)?;
    Ok(cfg)
}

#[tauri::command]
fn sync_now(state: State<'_, AppState>) {
    state.engine.send(Command::SyncNow);
}

#[tauri::command]
fn set_paused(app: AppHandle, state: State<'_, AppState>, paused: bool) {
    state.engine.send(if paused { Command::Pause } else { Command::Resume });
    refresh_tray(&app, paused);
}

/// Forget this computer here. (Removing it from the server is done in the
/// web app, under Settings > Devices: a device can't sign itself out.)
#[tauri::command]
fn sign_out(state: State<'_, AppState>) -> Result<Config, String> {
    state.tokens.clear().map_err(|e| e.to_string())?;
    let mut cfg = state.config();
    cfg.device_id = None;
    cfg.device_folder_id = None;
    state.save(&cfg)?;
    Ok(cfg)
}

/// Opens the web app; at this computer's backups if signed in.
#[tauri::command]
fn open_in_browser(app: AppHandle, state: State<'_, AppState>, settings: Option<bool>) -> Result<(), String> {
    let cfg = state.config();
    let base = cfg.server_url.ok_or("Not signed in")?;
    let url = match (settings.unwrap_or(false), cfg.device_folder_id) {
        (true, _) => format!("{base}/settings#devices"),
        (false, Some(id)) => format!("{base}/drive/{id}"),
        (false, None) => base,
    };
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn set_autostart(app: AppHandle, on: bool) -> Result<bool, String> {
    let al = app.autolaunch();
    if on { al.enable() } else { al.disable() }.map_err(|e| e.to_string())?;
    Ok(al.is_enabled().unwrap_or(on))
}

// ---------------------------------------------------------------------
// Tray
// ---------------------------------------------------------------------

fn status_line(s: &Status) -> String {
    match s.phase {
        Phase::SignedOut => "Not signed in".into(),
        Phase::Paused => "Paused".into(),
        Phase::Offline => "Can't reach your NAS".into(),
        Phase::Error => "Something needs attention".into(),
        Phase::Syncing => match &s.current {
            Some(racknas_engine::sync::Event::Uploading { index, total, .. }) => format!("Uploading {index} of {total}"),
            Some(racknas_engine::sync::Event::Downloading { index, total, .. }) => format!("Downloading {index} of {total}"),
            _ => "Checking for changes".into(),
        },
        Phase::Idle => "Up to date".into(),
    }
}

fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn build_tray_menu(app: &AppHandle, status: &str, paused: bool) -> tauri::Result<Menu<tauri::Wry>> {
    let status_item = MenuItem::with_id(app, "status", status, false, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open RackNAS", true, None::<&str>)?;
    let web = MenuItem::with_id(app, "web", "Open in browser", true, None::<&str>)?;
    let now = MenuItem::with_id(app, "sync", "Back up now", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", if paused { "Resume syncing" } else { "Pause syncing" }, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit RackNAS", true, None::<&str>)?;
    Menu::with_items(
        app,
        &[&status_item, &PredefinedMenuItem::separator(app)?, &open, &web, &now, &pause, &PredefinedMenuItem::separator(app)?, &quit],
    )
}

fn refresh_tray(app: &AppHandle, paused: bool) {
    let state = app.state::<AppState>();
    let line = status_line(&state.engine.status.borrow());
    if let Some(tray) = app.tray_by_id("main") {
        if let Ok(menu) = build_tray_menu(app, &line, paused) {
            let _ = tray.set_menu(Some(menu));
        }
        let _ = tray.set_tooltip(Some(format!("RackNAS: {line}")));
    }
}

// ---------------------------------------------------------------------

pub fn run() {
    tracing_subscriber::fmt().with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "warn".into())).init();

    tauri::Builder::default()
        // A second launch just brings the existing window forward.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_window(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![MINIMIZED_ARG])))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let dir = app.path().app_config_dir()?;
            let paths = Paths::in_dir(&dir);
            let tokens: Arc<dyn TokenStore> =
                Arc::new(KeychainTokenStore { fallback: racknas_engine::FileTokenStore(dir.join("device-token")) });
            // The engine runs on Tauri's tokio runtime.
            let engine = tauri::async_runtime::block_on(async { racknas_engine::spawn(paths.clone(), tokens.clone()) });
            app.manage(AppState { paths, tokens, engine: engine.clone(), pending_link: Mutex::new(None) });

            // Tray icon + menu.
            let menu = build_tray_menu(app.handle(), "Starting", false)?;
            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().cloned().expect("app icon"))
                .tooltip("RackNAS")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| {
                    let state = app.state::<AppState>();
                    match e.id().as_ref() {
                        "open" => show_window(app),
                        "web" => {
                            let _ = open_in_browser(app.clone(), state, None);
                        }
                        "sync" => state.engine.send(Command::SyncNow),
                        "pause" => {
                            let paused = !state.config().paused;
                            state.engine.send(if paused { Command::Pause } else { Command::Resume });
                            refresh_tray(app, paused);
                        }
                        "quit" => {
                            state.engine.send(Command::Shutdown);
                            app.exit(0);
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                        show_window(tray.app_handle());
                    }
                })
                .build(app)?;

            // Push engine status to the window and the tray.
            let handle = app.handle().clone();
            let mut rx = engine.status.clone();
            tauri::async_runtime::spawn(async move {
                while rx.changed().await.is_ok() {
                    let s = rx.borrow().clone();
                    let _ = handle.emit("status", &s);
                    refresh_tray(&handle, s.phase == Phase::Paused);
                }
            });

            // Started at login: stay in the tray. Otherwise, or if there's
            // setup to do, show the window.
            let minimized = std::env::args().any(|a| a == MINIMIZED_ARG);
            let cfg = Config::load(&app.state::<AppState>().paths.config).unwrap_or_default();
            if !minimized || !cfg.signed_in() || cfg.backups.is_empty() {
                show_window(app.handle());
            }
            Ok(())
        })
        // Closing the window hides it; backups keep running in the tray.
        .on_window_event(|w, e| {
            if let WindowEvent::CloseRequested { api, .. } = e {
                api.prevent_close();
                let _ = w.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            suggested_folders,
            sign_in_start,
            sign_in_wait,
            add_folders,
            remove_folder,
            set_folder_mode,
            browse_drive,
            inspect_drive_folder,
            subscribe_folder,
            open_local_folder,
            set_mirror_deletes,
            sync_now,
            set_paused,
            sign_out,
            open_in_browser,
            get_autostart,
            set_autostart,
        ])
        .run(tauri::generate_context!())
        .expect("error while running RackNAS");
}
