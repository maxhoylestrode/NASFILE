//! `racknas`: the engine without a window.
//!
//!   racknas login <server> [--name NAME]   sign this computer in
//!   racknas add <folder>                   back up a folder
//!   racknas remove <folder>                stop backing it up
//!   racknas list                           show folders and status
//!   racknas sync                           one backup pass, then exit
//!   racknas run                            keep running: watch + back up
//!   racknas logout                         forget this computer's token
//!
//! Settings live in --config-dir (default: ~/.config/racknas).

use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{bail, Context};
use racknas_engine::{api::Client, signin, Backup, Config, FileTokenStore, Paths, TokenStore};

fn usage() -> ! {
    eprintln!("usage: racknas [--config-dir DIR] <login SERVER [--name NAME] | add FOLDER | remove FOLDER | list | sync | run | logout>");
    std::process::exit(2);
}

fn default_dir() -> PathBuf {
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
        .or_else(|| std::env::var_os("APPDATA").map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("."))
        .join("racknas")
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt().with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "warn".into())).init();
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let mut dir = default_dir();
    if args.first().map(String::as_str) == Some("--config-dir") {
        if args.len() < 2 {
            usage();
        }
        dir = PathBuf::from(&args[1]);
        args.drain(0..2);
    }
    let paths = Paths::in_dir(&dir);
    let tokens = FileTokenStore(dir.join("token"));
    let cmd = args.first().cloned().unwrap_or_else(|| usage());

    match cmd.as_str() {
        "login" => {
            let server = args.get(1).unwrap_or_else(|| usage());
            let name = args.iter().position(|a| a == "--name").and_then(|i| args.get(i + 1)).cloned().unwrap_or_else(signin::default_device_name);
            let api = Client::new(server, None)?;
            let link = signin::start(&api, &name).await?;
            println!("Open this link to approve \"{name}\":\n\n  {}\n\nand check it shows the code  {}\n\nWaiting...", link.approve_url, link.code);
            let signed = signin::wait_for_approval(&api, &link).await?;
            tokens.set(&signed.token)?;
            let mut cfg = Config::load(&paths.config)?;
            cfg.server_url = Some(api.base_url().to_string());
            cfg.device_id = Some(signed.device.id.clone());
            cfg.device_name = Some(signed.device.name.clone());
            // Best effort: the engine fetches it on first sync if this fails.
            cfg.device_folder_id = api.with_token(signed.token).device_folder().await.ok().map(|f| f.folder.id);
            cfg.save(&paths.config)?;
            println!("Signed in as \"{}\". Backups go to Computers / {}.", signed.device.name, signed.device.name);
        }
        "add" | "remove" => {
            let folder = PathBuf::from(args.get(1).unwrap_or_else(|| usage()));
            let folder = std::fs::canonicalize(&folder).with_context(|| format!("{} doesn't exist", folder.display()))?;
            let mut cfg = Config::load(&paths.config)?;
            if cmd == "add" {
                if !folder.is_dir() {
                    bail!("{} isn't a folder", folder.display());
                }
                if cfg.backups.iter().any(|b| b.local_path == folder || folder.starts_with(&b.local_path) || b.local_path.starts_with(&folder)) {
                    bail!("{} overlaps a folder that's already backed up", folder.display());
                }
                cfg.backups.push(Backup { id: uuid::Uuid::new_v4().to_string(), local_path: folder.clone(), remote_folder_id: None, enabled: true });
                println!("Backing up {}", folder.display());
            } else {
                let before = cfg.backups.len();
                cfg.backups.retain(|b| b.local_path != folder);
                if cfg.backups.len() == before {
                    bail!("{} isn't being backed up", folder.display());
                }
                println!("Stopped backing up {} (copies already on the server are kept)", folder.display());
            }
            cfg.save(&paths.config)?;
        }
        "list" => {
            let cfg = Config::load(&paths.config)?;
            println!("{}", serde_json::to_string_pretty(&cfg)?);
        }
        "logout" => {
            tokens.clear()?;
            let mut cfg = Config::load(&paths.config)?;
            cfg.device_id = None;
            cfg.save(&paths.config)?;
            println!("Signed out on this computer. Also remove it under Settings > Devices on the server.");
        }
        "sync" | "run" => {
            let handle = racknas_engine::spawn(paths, Arc::new(tokens));
            let mut status = handle.status.clone();
            if cmd == "run" {
                println!("Backing up. Ctrl+C to stop.");
                tokio::signal::ctrl_c().await?;
                handle.send(racknas_engine::Command::Shutdown);
                return Ok(());
            }
            // `sync`: wait for the first pass to finish, print the result.
            let mut saw_sync = false;
            loop {
                status.changed().await?;
                let s = status.borrow().clone();
                match s.phase {
                    racknas_engine::Phase::Syncing => saw_sync = true,
                    racknas_engine::Phase::Idle if saw_sync => {
                        println!("{}", serde_json::to_string_pretty(&s)?);
                        break;
                    }
                    racknas_engine::Phase::Idle | racknas_engine::Phase::Paused => {}
                    _ => {
                        println!("{}", serde_json::to_string_pretty(&s)?);
                        std::process::exit(1);
                    }
                }
            }
            handle.send(racknas_engine::Command::Shutdown);
        }
        _ => usage(),
    }
    Ok(())
}
