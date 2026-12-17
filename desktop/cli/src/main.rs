//! `racknas`: the engine without a window.
//!
//!   racknas login <server> [--name NAME]   sign this computer in
//!   racknas add <folder> [--sync]          back up a folder (or sync it two way)
//!   racknas mode <folder> backup|sync      switch a folder between the two
//!   racknas browse [FOLDER_ID]             list folders on the drive, with ids
//!   racknas subscribe FOLDER_ID [PATH]     sync a drive folder to this computer
//!                                          (default PATH: ~/RackNAS/<name>)
//!   racknas remove <folder>                stop backing up / syncing it
//!   racknas list                           show folders and status
//!   racknas sync                           one pass, then exit
//!   racknas run                            keep running: watch + sync
//!   racknas logout                         forget this computer's token
//!
//! Settings live in --config-dir (default: ~/.config/racknas).

use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{bail, Context};
use racknas_engine::{api::Client, signin, subscribe, Backup, Config, FileTokenStore, Mode, Paths, TokenStore};

fn usage() -> ! {
    eprintln!(
        "usage: racknas [--config-dir DIR] <login SERVER [--name NAME] | add FOLDER [--sync] | mode FOLDER backup|sync | browse [FOLDER_ID] | subscribe FOLDER_ID [PATH] | remove FOLDER | list | sync | run | logout>"
    );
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
                let mode = if args.iter().any(|a| a == "--sync") { Mode::Sync } else { Mode::Backup };
                cfg.backups.push(Backup {
                    id: uuid::Uuid::new_v4().to_string(),
                    local_path: folder.clone(),
                    remote_folder_id: None,
                    enabled: true,
                    mode,
                    remote_label: None,
                });
                match mode {
                    Mode::Backup => println!("Backing up {}", folder.display()),
                    Mode::Sync => println!("Syncing {} two way", folder.display()),
                }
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
        "mode" => {
            let folder = PathBuf::from(args.get(1).unwrap_or_else(|| usage()));
            let folder = std::fs::canonicalize(&folder).with_context(|| format!("{} doesn't exist", folder.display()))?;
            let mode = match args.get(2).map(String::as_str) {
                Some("sync") => Mode::Sync,
                Some("backup") => Mode::Backup,
                _ => usage(),
            };
            let mut cfg = Config::load(&paths.config)?;
            let Some(b) = cfg.backups.iter_mut().find(|b| b.local_path == folder) else {
                bail!("{} isn't backed up or synced", folder.display());
            };
            if mode == Mode::Backup && b.remote_label.is_some() {
                bail!("{} comes from your drive, so it can only sync both ways (use `remove` to stop)", folder.display());
            }
            b.mode = mode;
            cfg.save(&paths.config)?;
            match mode {
                Mode::Sync => println!("{} now syncs both ways", folder.display()),
                Mode::Backup => println!("{} is now backed up one way (changes on the drive won't come down)", folder.display()),
            }
        }
        "browse" | "subscribe" => {
            let cfg = Config::load(&paths.config)?;
            let token = tokens.get()?.filter(|_| cfg.signed_in()).context("not signed in: run `racknas login` first")?;
            let api = Client::new(cfg.server_url.as_deref().unwrap_or_default(), Some(token))?;
            if cmd == "browse" {
                let id = match args.get(1) {
                    Some(id) => id.clone(),
                    None => {
                        let roots = api.roots().await?;
                        println!("My Drive   {}", roots.root_folder_id.clone().unwrap_or_default());
                        if let Some(c) = &roots.computers_folder_id {
                            println!("Computers  {c}");
                        }
                        roots.root_folder_id.context("no drive yet")?
                    }
                };
                let listing = api.get_folder(&id).await?;
                println!("\nIn {}:", listing.ancestors.iter().map(|a| if a.is_root { "My Drive" } else { a.name.as_str() }).collect::<Vec<_>>().join(" / "));
                for f in &listing.subfolders {
                    println!("  {:<40} {}", format!("{}/", f.name), f.id);
                }
                println!("  ({} files)", listing.files.len());
                return Ok(());
            }
            let id = args.get(1).unwrap_or_else(|| usage()).clone();
            let pick = subscribe::inspect(&api, &cfg, &id).await?;
            let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).context("no home folder")?;
            let local = args.get(2).map(PathBuf::from).unwrap_or_else(|| subscribe::default_local_path(&home, &pick));
            let mut cfg = cfg;
            subscribe::add_subscription(&mut cfg, &pick, &local)?;
            cfg.save(&paths.config)?;
            println!("Syncing {} ({} files) to {}", pick.label, pick.files, local.display());
            if let Some(pc) = &pick.other_computer {
                println!(
                    "Note: this is {pc}'s folder. If {pc} only backs it up (the default), changes made here won't reach it; switch it to two-way sync on {pc} too."
                );
            }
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
