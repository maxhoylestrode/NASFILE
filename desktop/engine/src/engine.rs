//! The long-running sync loop: watches the chosen folders, runs backup
//! and two-way sync passes when things change (and every 10 minutes
//! regardless), and publishes status for the UI. For two-way folders a
//! second task long-polls the server's change feed, so edits made on the
//! drive (web app, another computer) arrive within seconds.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use notify_debouncer_mini::{new_debouncer, notify::RecursiveMode, DebounceEventResult};
use serde::Serialize;
use tokio::sync::{mpsc, watch};

use crate::api::Client;
use crate::config::{Config, Mode, TokenStore};
use crate::state::State;
use crate::sync::{Event, Pass, PassError, Report};
use crate::twoway::TwoWay;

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

    /// Where files removed by sync go when the system trash isn't usable.
    pub fn fallback_trash(&self) -> PathBuf {
        self.config.parent().map(|p| p.join("trash")).unwrap_or_else(|| PathBuf::from("racknas-trash"))
    }
}

/// What the change-feed watcher needs to know from the last passes.
#[derive(Default)]
struct Feed {
    /// Change-feed position already covered by a pass.
    cursor: i64,
    /// Ids of every folder/file inside a two-way folder.
    ids: HashSet<String>,
}

const FEED_WAIT_SECS: u32 = 25;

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
    let feed = Arc::new(Mutex::new(Feed::default()));
    tokio::spawn(watch_feed(paths.clone(), tokens.clone(), feed.clone(), cmd_tx.clone()));
    tokio::spawn(run(paths, tokens, feed, cmd_rx, cmd_tx.clone(), status_tx));
    EngineHandle { commands: cmd_tx, status: status_rx }
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

async fn run(
    paths: Paths,
    tokens: Arc<dyn TokenStore>,
    feed: Arc<Mutex<Feed>>,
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
            let outcome = run_all(&paths, &cfg, &state, token.unwrap_or_default(), &status, &mut reports, &feed).await;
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

/// One pass over every enabled folder. Per-folder problems are recorded
/// and the rest carry on; sign-out and offline stop the round.
async fn run_all(
    paths: &Paths,
    cfg: &Config,
    state: &State,
    token: String,
    status: &watch::Sender<Status>,
    reports: &mut HashMap<String, (Option<Report>, Option<String>)>,
    feed: &Mutex<Feed>,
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

    // Progress for the UI. Also refreshes the folder's file/size counts
    // now and then mid-pass (at most once a second), so a long first
    // backup visibly fills up instead of saying "0 files" until the end.
    let last_counts = std::sync::Mutex::new(std::time::Instant::now());
    let on_event = |e: Event| {
        let busy_id = match &e {
            Event::Uploading { backup_id, .. } | Event::Downloading { backup_id, .. } => Some(backup_id.clone()),
            Event::Scanning { .. } => None,
        };
        let counts = busy_id.and_then(|id| {
            let mut last = last_counts.lock().unwrap_or_else(|p| p.into_inner());
            if last.elapsed() < Duration::from_secs(1) {
                return None;
            }
            *last = std::time::Instant::now();
            state.counts(&id).ok().map(|c| (id, c))
        });
        status.send_modify(|s| {
            s.current = Some(e);
            if let Some((id, (files, bytes))) = counts {
                if let Some(b) = s.backups.iter_mut().find(|b| b.id == id) {
                    b.files = files;
                    b.bytes = bytes;
                }
            }
        })
    };
    let device_name = cfg.device_name.clone().unwrap_or_else(crate::signin::default_device_name);
    let trash = paths.fallback_trash();
    let mut feed_ids: HashSet<String> = HashSet::new();
    let mut feed_cursor: Option<i64> = None;
    let mut all_ok = true;

    for i in 0..cfg.backups.len() {
        if !cfg.backups[i].enabled {
            continue;
        }
        let claimed: Vec<String> =
            cfg.backups.iter().enumerate().filter(|(j, _)| *j != i).filter_map(|(_, b)| b.remote_folder_id.clone()).collect();
        let mut backup = cfg.backups[i].clone();
        let pass = Pass { api: &api, state, device_folder_id: &device_folder, mirror_deletes: cfg.mirror_deletes, claimed_roots: &claimed, on_event: &on_event };
        let result = match backup.mode {
            Mode::Backup => pass.run(&mut backup).await,
            Mode::Sync => {
                let res = async {
                    if !backup.local_path.is_dir() {
                        return Err(PassError::LocalMissing(backup.local_path.clone()));
                    }
                    // A folder switched from backup to sync that never got
                    // its drive folder yet: make it the usual way.
                    let root_id = match backup.remote_folder_id.clone() {
                        Some(id) => id,
                        None => pass.ensure_backup_root(&mut backup).await?,
                    };
                    let tw = TwoWay { api: &api, state, device_name: &device_name, fallback_trash: &trash, on_event: &on_event };
                    tw.run(&backup, &root_id).await
                }
                .await;
                match res {
                    Ok(o) => {
                        feed_ids.extend(o.ids);
                        feed_cursor = Some(feed_cursor.map_or(o.cursor, |c| c.min(o.cursor)));
                        Ok(o.report)
                    }
                    Err(e) => {
                        all_ok = false;
                        Err(e)
                    }
                }
            }
        };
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

    // Tell the feed watcher what we've covered. The cursor is the *oldest*
    // listing among the two-way folders, so nothing between listings is
    // skipped; if a two-way folder failed, it isn't advanced at all (the
    // periodic retry covers that folder).
    let mut f = feed.lock().unwrap_or_else(|e| e.into_inner());
    f.ids = feed_ids;
    if let (Some(c), true) = (feed_cursor, all_ok) {
        f.cursor = f.cursor.max(c);
    }
    Ok(())
}

/// Long-polls the server's change feed while any two-way folder exists,
/// and asks for a pass when something inside one of them changed.
async fn watch_feed(paths: Paths, tokens: Arc<dyn TokenStore>, feed: Arc<Mutex<Feed>>, tx: mpsc::UnboundedSender<Command>) {
    let mut cursor: i64 = 0;
    loop {
        if tx.is_closed() {
            return;
        }
        let cfg = Config::load(&paths.config).unwrap_or_default();
        let wanted = cfg.signed_in() && !cfg.paused && cfg.backups.iter().any(|b| b.enabled && b.mode == Mode::Sync);
        let token = tokens.get().ok().flatten();
        let (covered, ids) = {
            let f = feed.lock().unwrap_or_else(|e| e.into_inner());
            (f.cursor, f.ids.clone())
        };
        let (Some(token), Some(server), true, true) = (token, cfg.server_url.as_deref(), wanted, covered > 0) else {
            tokio::time::sleep(Duration::from_secs(5)).await;
            continue;
        };
        cursor = cursor.max(covered);
        let Ok(api) = Client::new(server, Some(token)) else {
            tokio::time::sleep(Duration::from_secs(30)).await;
            continue;
        };
        match api.changes(cursor, FEED_WAIT_SECS).await {
            Ok(page) => {
                if page.reset {
                    cursor = 0;
                    feed.lock().unwrap_or_else(|e| e.into_inner()).cursor = 0;
                    let _ = tx.send(Command::SyncNow);
                    continue;
                }
                let relevant = page.changes.iter().any(|c| {
                    let field = |obj: &str, key: &str| c.get(obj).and_then(|o| o.get(key)).and_then(|v| v.as_str()).map(str::to_owned);
                    let candidates = [
                        c.get("id").and_then(|v| v.as_str()).map(str::to_owned),
                        field("folder", "parentId"),
                        field("file", "folderId"),
                    ];
                    candidates.into_iter().flatten().any(|id| ids.contains(&id))
                });
                cursor = cursor.max(page.cursor);
                if relevant {
                    let _ = tx.send(Command::SyncNow);
                }
            }
            Err(_) => tokio::time::sleep(Duration::from_secs(30)).await,
        }
    }
}
