# RackNAS

**Back up and sync the folders on your computers with your own NAS.**
RackNAS is the desktop companion to the Silo drive in this repo. Tick the
folders you care about (Documents, Desktop, Pictures...), and RackNAS keeps
a copy of them on your drive under **Computers / *this computer***, updated
a few seconds after anything changes. Switch a folder to **two-way sync**
and you can open it on your laptop too: edits on either computer (or on the
website) reach the others.

It runs quietly in the tray, starts when you log in if you want it to, and
never sees your password.

## Install

The easy way: open your drive in a browser and click **Computers** in the
sidebar. It offers the right installer for the computer you're on, and
shows the address to sign in with.

Otherwise, installers for Windows, macOS and Linux are built automatically
from this folder:

- **Released versions:** the repo's GitHub Releases page (tags
  `racknas-v*`). That's also where the web app's download buttons point.
- **Latest test build:** the Actions tab > "RackNAS desktop" > a run >
  *Artifacts*.

### Publishing a release

1. Set the version in `desktop/app/src-tauri/tauri.conf.json` (and
   `desktop/Cargo.toml`), and merge that.
2. On GitHub: **Actions > RackNAS desktop > Run workflow**, tick
   **publish**, run it. It tests the engine, creates the release
   `racknas-v<version>` and attaches the installers when the three builds
   finish (about 15 minutes). Publishing a release by hand with a
   `racknas-v...` tag does the same.

Drives pick up a new release within an hour. A drive set up from a fork
can point its download buttons at the fork's releases with
`RACKNAS_RELEASES_REPO=you/your-fork` in `.env` (or `RACKNAS_RELEASES_REPO=`
to hide them).

| System | File |
|---|---|
| Windows 10/11 | `.msi` or `-setup.exe` |
| macOS 11+ (Intel and Apple Silicon) | `.dmg` |
| Linux | `.AppImage` (any distro), `.deb` (Debian/Ubuntu), `.rpm` (Fedora) |

### First run: security warnings

The installers aren't code-signed yet, so your system will warn you once:

- **Windows:** "Windows protected your PC" > **More info** > **Run anyway**.
- **macOS:** "can't be opened because it is from an unidentified
  developer": in Finder, **right-click** RackNAS > **Open** > **Open**. You
  only need to do this once.
- **Linux:** for the AppImage, make it executable first:
  `chmod +x RackNAS_*.AppImage`.

## Using it

1. Open RackNAS, type your drive's address (e.g. `drive.example.com`) and
   a name for this computer, then click **Sign in**.
2. Your browser opens your drive. Check it shows the same code as the app,
   and click **Allow**. (Not signed in? Sign in first; it takes you
   straight back.)
3. Pick folders. Documents, Desktop and Pictures are ticked by default;
   Downloads, Music and Videos are there but off, as they tend to be big
   and noisy. **Choose another folder...** adds any other.

That's it. Your files appear on your drive under **Computers**, and the
window shows "Up to date" or "Uploading 3 of 120". Closing the window
keeps RackNAS running in the tray. Quit it from the tray icon.

### Two computers, one folder

Say you want your main PC's Documents on your laptop as well, kept in step
both ways:

1. **On the main PC:** in RackNAS, click Documents and switch it from
   **Back up** to **Two-way sync**.
2. **On the laptop:** install RackNAS, sign in, then **Sync a folder from
   your drive** (or **From drive** later on). Open **Computers > Main PC >
   Documents** and click **Sync "Documents"**. It goes to
   `RackNAS/Documents` in your home folder unless you pick somewhere else.

From then on, a file saved on one computer turns up on the other a few
seconds later. The same works for any folder in **My Drive**, such as a
folder you made on the website.

Step 1 matters: a folder in **Back up** mode only ever sends changes *up*,
so edits made on the laptop would reach the drive but never the main PC.
The app warns you about this when you pick another computer's folder.

To sign a computer out, use **Sign out this computer** in the app, or
**Settings > Devices** on your drive (handy if the laptop is lost).

## How it behaves

Every folder is in one of two modes:

- **Back up** (the default): one way, computer to drive. Editing a file
  on the website doesn't change it on the computer.
- **Two-way sync:** changes go both ways, between this computer, the
  drive, and any other computer syncing the same folder.

Both modes:

- **Changes go up within seconds.** RackNAS watches the folders, and
  checks everything every 10 minutes as well in case it missed something.
- **Only what changed is uploaded.** Unchanged files are recognised by size
  and modified time, and identical content by fingerprint (SHA-256).
- **Renames and moves are instant.** A renamed or moved file is renamed or
  moved on the drive, not uploaded again.
- **Skipped automatically:** system clutter (`.DS_Store`, `Thumbs.db`,
  `desktop.ini`...), temporary and half-downloaded files (`.tmp`,
  `.crdownload`, Office `~$` lock files...), and `node_modules` /
  `__pycache__` folders. Symlinks aren't followed. Files still being
  written are picked up a moment later.
- **Offline or NAS down:** it retries quietly, backing off up to every 5
  minutes, and catches up when it's back.

Backup mode:

- **Deletes go to the Bin.** Deleting a file on the computer moves its
  backup copy to the drive's Bin, where it's kept for 30 days. Turn off
  **Mirror deletions in backups** to keep backup copies forever instead.
- **The computer wins, but nothing is lost.** If a backed-up file was
  renamed on the website, the computer's latest version still replaces it.
  If its *contents* were changed elsewhere (another computer syncing the
  folder), that version is kept on the drive as
  `name (conflicted copy, <date>).ext` and the computer's version keeps
  the name.

Two-way sync:

- **Changes on the drive arrive within seconds.** RackNAS keeps a
  connection open to your NAS and is told the moment something in a synced
  folder changes, whether on the website or another computer.
- **Edited in two places at once?** Both versions are kept. The drive's
  version keeps the name, and this computer's is saved next to it as
  `notes (conflicted copy, Work Laptop, 2026-12-17).md`, on both
  computers. Nothing is overwritten silently.
- **Deleted on one side, edited on the other?** The edit wins and the file
  comes back.
- **Deletes are always recoverable.** Deleted here: it goes to the drive's
  Bin. Deleted on the drive or the other computer: it goes to this
  computer's Recycle Bin (Windows) or Trash (macOS, Linux).
- **Renames and moves on the website are followed**, including whole
  folders, without downloading anything again.
- **Downloads can't leave half-written files.** Each download goes to a
  hidden temporary file, is checked against the drive's fingerprint, and
  only then replaces the real one, and only if you didn't change it in the
  meantime.
- **Names your system can't store are skipped, not mangled.** For example
  a file called `a:b.txt` made on Linux can't exist on Windows, so it's
  listed as a problem on the Windows computer and left alone on the drive.
  The same goes for two files whose names differ only in upper/lower case
  on Windows and macOS.
- **Folders from the drive stay two-way.** A folder you added with **Sync a
  folder from your drive** can't be switched to Back up (it would overwrite
  the other computer's copy without ever receiving its changes). Remove it
  to stop syncing; nothing is deleted.

Safety valves (both modes):

- **A missing folder changes nothing.** If a folder isn't there (say an
  unplugged drive), nothing on the server is touched.
- **A suddenly empty folder deletes nothing.** If a folder that had 10 or
  more files suddenly looks empty, RackNAS refuses to delete anything and
  shows a warning instead. In two-way sync this works in both directions:
  if the drive's copy is suddenly empty, nothing is removed from the
  computer either.
- **A synced folder deleted on the drive** stops with a message; the files
  on the computer are left alone.

## Security

- **Sign-in:** RackNAS never sees your password. Sign-in uses a one-time
  code you approve in the browser, and the app gets its own device token.
  You can revoke it any time in Settings > Devices.
- **Where the token is kept:** in the OS keychain (Windows Credential
  Manager, macOS Keychain, Linux Secret Service). On Linux setups without
  a working keychain it falls back to a file in RackNAS's config folder
  that only your user can read.
- **What a token can do:** it can read and change your files (it has to,
  to sync them), but can't sign in other devices, create invites or change
  your account settings.

## Headless: the `racknas` command

For servers or other machines without a desktop, the same engine runs from
the command line:

```bash
racknas login drive.example.com --name "Media server"
```

```bash
racknas add /srv/photos
```

```bash
racknas run
```

`racknas sync` runs one pass and exits, which is handy from cron. Two-way
sync from the command line:

- `racknas add FOLDER --sync` adds a folder in two-way mode, and
  `racknas mode FOLDER sync|backup` switches an existing one.
- `racknas browse [FOLDER_ID]` lists folders on your drive with their ids,
  and `racknas subscribe FOLDER_ID [PATH]` syncs one of them to this
  machine (default `~/RackNAS/<name>`).

`list`, `remove` and `logout` do what they say. Settings live in
`~/.config/racknas`; add `--config-dir DIR` to use another folder.

## Building from source

You need Rust (stable) and Node.js 20+. On Linux you also need the WebKit
libraries:

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev
```

Then:

```bash
cd desktop/app && npm install && npx tauri build
```

and the installers land in `desktop/target/release/bundle/`. Other
commands:

- Develop with live reload: `npx tauri dev`
- Engine tests: `cargo test -p racknas-engine` (from `desktop/`)
- Just the CLI: `cargo build --release -p racknas-cli`

### Layout

| Path | What |
|---|---|
| `engine/` | The sync engine (no UI): API client, sign-in, backup pass (`sync.rs`), two-way pass (`twoway.rs`), watcher + change-feed loop (`engine.rs`), local state (SQLite) |
| `cli/` | `racknas` command-line tool |
| `app/` | Desktop app: Tauri 2 (`src-tauri/`) + React window (`src/`) |

The engine talks to the server's sync API, described in
[docs/TECHNICAL.md](../docs/TECHNICAL.md) under "Sync groundwork".

## Known limitations

- **No drive letter or "files on demand".** Synced folders are ordinary
  folders with full copies of the files, not placeholders like OneDrive's.
- **A folder renamed on this computer is moved file by file** on the drive
  (it ends up the same, but the drive folder gets a new id, so a share link
  to the *folder* stops working; links to files keep working).
- **Conflicts are per file.** Two people editing the same document at the
  same time get two copies to merge by hand, as with Dropbox or OneDrive.
- **No exclude list or bandwidth limit in the UI yet.**
- **The installers aren't code-signed** (see the first-run notes above).
