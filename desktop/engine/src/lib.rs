//! RackNAS sync engine. Backs up chosen folders on this computer into
//! "Computers / <this computer>" on a Silo server, keeps them up to date
//! as files change, and never needs the user's password.
//!
//! - `api`     HTTP client for the server
//! - `signin`  device sign-in (approve in the browser)
//! - `sync`    one backup pass over one folder
//! - `engine`  the long-running loop: watching, scheduling, status
//! - `state`   local SQLite record of what's backed up
//! - `config`  the user's choices, and where the token is kept

pub mod api;
pub mod config;
pub mod engine;
pub mod filter;
pub mod signin;
pub mod state;
pub mod subscribe;
pub mod sync;
pub mod twoway;

pub use api::Client;
pub use config::{Backup, Config, FileTokenStore, Mode, TokenStore};
pub use engine::{spawn, Command, EngineHandle, Paths, Phase, Status};
