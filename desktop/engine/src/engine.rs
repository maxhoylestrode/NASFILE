//! The long-running sync loop: watches the chosen folders, runs backup
//! passes when things change (and every 10 minutes regardless), and
//! publishes status for the UI.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use notify_debouncer_mini::{new_debouncer, notify::RecursiveMode, DebounceEventResult};
use serde::Serialize;
use tokio::sync::{mpsc, watch};

use crate::api::Client;
use crate::config::{Config, TokenStore};
use crate::state::State;
use crate::sync::{Event, Pass, PassError, Report};

const FULL_SCAN_EVERY: Duration = Duration::from_secs(10 * 60);
const WATCH_DEBOUNCE: Duration = Duration::from_secs(3);

#[derive(Debug, Clone)]
pub struct Paths {
    pub config: PathBuf,
    pub state_db: PathBuf,
}

impl Paths {
    pub fn in_dir(dir: &std::path::Path) -> Self {
        Self { config: dir.join("config.json"), state_db: dir.join("state.db") }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    /// Not signed in, or signed out from the server.
    SignedOut,
    Idle,
    Syncing,
    Paused,
    /// Can't reach the server; retrying with backoff.
    Offline,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupStatus {
    pub id: String,
    pub files: u64,
    pub bytes: u64,
    pub last_report: Option<Report>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub phase: Phase,
    pub current: Option<Event>,
    /// Unix seconds of the last completed pass over everything.
    pub last_sync: Option<u64>,
    pub message: Option<String>,
    pub backups: Vec<BackupStatus>,
}

impl Default for Status {
    fn default() -> Self {
        Self { phase: Phase::Idle, current: None, last_sync: None, message: None, backups: vec![] }
    }
}

#[derive(Debug)]
pub enum Command {
    SyncNow,
    Pause,
    Resume,
    /// Config changed on disk (folders added/removed, signed in/out).
    Reload,
    Shutdown,
}

#[derive(Clone)]
pub struct EngineHandle {
    pub commands: mpsc::UnboundedSender<Command>,
    pub status: watch::Receiver<Status>,
}

impl EngineHandle {
    pub fn send(&self, c: Command) {
        let _ = self.commands.send(c);
    }
}

/// Starts the engine on the current tokio runtime.
pub fn spawn(paths: Paths, tokens: Arc<dyn TokenStore>) -> EngineHandle {
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let (status_tx, status_rx) = watch::channel(Status::default());
    tokio::spawn(run(paths, tokens, cmd_rx, cmd_tx.clone(), status_tx));
    EngineHandle { commands: cmd_tx, status: status_rx }
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

async fn run(
    paths: Paths,
    tokens: Arc<dyn TokenStore>,
    mut cmds: mpsc::UnboundedReceiver<Command>,
    self_tx: mpsc::UnboundedSender<Command>,
    status: watch::Sender<Status>,
) {
    let state = match State::open(&paths.state_db) {
        Ok(s) => s,
        Err(e) => {
            status.send_modify(|s| {
                s.phase = Phase::Error;
                s.message = Some(format!("can't open the local database: {e}"));
            });
            return;
        }
    };

    let mut watcher: Option<notify_debouncer_mini::Debouncer<notify::RecommendedWatcher>> = None;
    let mut retry_delay = Duration::from_secs(30);
    let mut next_full = tokio::time::Instant::now();
    let mut dirty = true; // run a pass at start
    let mut reports: HashMap<String, (Option<Report>, Option<String>)> = HashMap::new();

    loop {
        let cfg = Config::load(&paths.config).unwrap_or_default();

        // (Re)build the folder watcher when the folder list may have changed.
        if watcher.is_none() && cfg.signed_in() {
            let tx = self_tx.clone();
            match new_debouncer(WATCH_DEBOUNCE, move |res: DebounceEventResult| {
                if res.is_ok() {
                    let _ = tx.send(Command::SyncNow);
                }
            }) {
                Ok(mut d) => {
                    for b in cfg.backups.iter().filter(|b| b.enabled && b.local_path.is_dir()) {
                        if let Err(e) = d.watcher().watch(&b.local_path, RecursiveMode::Recursive) {
                            tracing::warn!("can't watch {}: {e}", b.local_path.display());
                        }
                    }
                    watcher = Some(d);
                }
                Err(e) => tracing::warn!("file watching unavailable, relying on periodic scans: {e}"),
            }
        }

        let publish_counts = |phase: Phase, current: Option<Event>, msg: Option<String>, last: Option<u64>, reports: &HashMap<String, (Option<Report>, Option<String>)>| {
            let backups = cfg
                .backups
                .iter()
                .map(|b| {
                    let (files, bytes) = state.counts(&b.id).unwrap_or((0, 0));
                    let (rep, err) = reports.get(&b.id).cloned().unwrap_or((None, None));
                    BackupStatus { id: b.id.clone(), files, bytes, last_report: rep, error: err }
                })
                .collect();
            status.send_modify(|s| {
                s.phase = phase;
                s.current = current;
                s.message = msg;
                if last.is_some() {
                    s.last_sync = last;
                }
                s.backups = backups;
            });
        };

        let token = tokens.get().ok().flatten().filter(|_| cfg.signed_in());
        if token.is_none() {
            publish_counts(Phase::SignedOut, None, None, None, &reports);
        } else if cfg.paused {
            publish_counts(Phase::Paused, None, None, None, &reports);
        } else if dirty || tokio::time::Instant::now() >= next_full {
            dirty = false;
            next_full = tokio::time::Instant::now() + FULL_SCAN_EVERY;
            publish_counts(Phase::Syncing, None, None, None, &reports);
            let outcome = run_all(&paths, &cfg, &state, token.unwrap_or_default(), &status, &mut reports).await;
            match outcome {
                Ok(()) => {
                    retry_delay = Duration::from_secs(30);
                    publish_counts(Phase::Idle, None, None, Some(now_secs()), &reports);
                }
                Err(PassError::SignedOut) => {
                    let _ = tokens.clear();
                    publish_counts(Phase::SignedOut, None, Some("This computer was signed out. Sign in again to keep backing up.".into()), None, &reports);
                }
                Err(PassError::Offline(m)) => {
                    publish_counts(Phase::Offline, None, Some(format!("Can't reach your server, retrying: {m}")), None, &reports);
                    next_full = tokio::time::Instant::now() + retry_delay;
                    retry_delay = (retry_delay * 2).min(Duration::from_secs(5 * 60));
                }
                Err(e) => publish_counts(Phase::Error, None, Some(e.to_string()), None, &reports),
            }
        }

        // Wait for something to do.
        let sleep_until = next_full;
        tokio::select! {
            cmd = cmds.recv() => match cmd {
                None | Some(Command::Shutdown) => return,
                Some(Command::SyncNow) => dirty = true,
                Some(Command::Pause) => { let mut c = cfg.clone(); c.paused = true; let _ = c.save(&paths.config); }
                Some(Command::Resume) => { let mut c = cfg.clone(); c.paused = false; let _ = c.save(&paths.config); dirty = true; }
                Some(Command::Reload) => { watcher = None; dirty = true; }
            },
            _ = tokio::time::sleep_until(sleep_until) => {}
        }
        // Coalesce a burst of watcher events into one pass.
        while let Ok(c) = cmds.try_recv() {
            match c {
                Command::Shutdown => return,
                Command::Reload => watcher = None,
                Command::Pause => { let mut c = Config::load(&paths.config).unwrap_or_default(); c.paused = true; let _ = c.save(&paths.config); }
                Command::Resume => { let mut c = Config::load(&paths.config).unwrap_or_default(); c.paused = false; let _ = c.save(&paths.config); }
                Command::SyncNow => {}
            }
            dirty = true;
        }
    }
}

/// One pass over every enabled backup. Per-folder problems are recorded
/// and the rest carry on; sign-out and offline stop the round.
async fn run_all(
    paths: &Paths,
    cfg: &Config,
    state: &State,
    token: String,
    status: &watch::Sender<Status>,
    reports: &mut HashMap<String, (Option<Report>, Option<String>)>,
) -> Result<(), PassError> {
    let server = cfg.server_url.as_deref().unwrap_or_default();
    let api = Client::new(server, Some(token)).map_err(PassError::from)?;
    let device_folder = match &cfg.device_folder_id {
        Some(id) => id.clone(),
        None => api.device_folder().await?.folder.id,
    };
    let mut cfg = cfg.clone();
    if cfg.device_folder_id.as_deref() != Some(device_folder.as_str()) {
        cfg.device_folder_id = Some(device_folder.clone());
        let _ = cfg.save(&paths.config);
    }

    let on_event = {
        let status = status.clone();
        move |e: Event| status.send_modify(|s| s.current = Some(e))
    };
    for i in 0..cfg.backups.len() {
        if !cfg.backups[i].enabled {
            continue;
        }
        let claimed: Vec<String> =
            cfg.backups.iter().enumerate().filter(|(j, _)| *j != i).filter_map(|(_, b)| b.remote_folder_id.clone()).collect();
        let mut backup = cfg.backups[i].clone();
        let pass = Pass { api: &api, state, device_folder_id: &device_folder, mirror_deletes: cfg.mirror_deletes, claimed_roots: &claimed, on_event: &on_event };
        let result = pass.run(&mut backup).await;
        if backup.remote_folder_id != cfg.backups[i].remote_folder_id {
            // Re-read before saving so we don't clobber edits made meanwhile.
            let mut fresh = Config::load(&paths.config).unwrap_or_else(|_| cfg.clone());
            if let Some(b) = fresh.backups.iter_mut().find(|b| b.id == backup.id) {
                b.remote_folder_id = backup.remote_folder_id.clone();
            }
            let _ = fresh.save(&paths.config);
            cfg.backups[i].remote_folder_id = backup.remote_folder_id.clone();
        }
        match result {
            Ok(r) => {
                reports.insert(backup.id.clone(), (Some(r), None));
            }
            Err(e @ (PassError::SignedOut | PassError::Offline(_))) => return Err(e),
            Err(e) => {
                reports.insert(backup.id.clone(), (None, Some(e.to_string())));
            }
        }
    }
    Ok(())
}
