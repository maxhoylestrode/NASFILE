# RackNAS

**Back up the folders on your computer to your own NAS.** RackNAS is the
desktop companion to the Silo drive in this repo. Tick the folders you care
about (Documents, Desktop, Pictures...), and RackNAS keeps a copy of them on
your drive under **Computers / *this computer***, updated a few seconds
after anything changes.

It runs quietly in the tray, starts when you log in if you want it to, and
never sees your password.

## Install

Installers for Windows, macOS and Linux are built automatically from this
folder:

- **Released versions:** the repo's GitHub Releases page.
- **Latest test build:** the Actions tab > "RackNAS desktop" > a run >
  *Artifacts*.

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
window shows "Up to date" or "Backing up 3 of 120". Closing the window
keeps RackNAS running in the tray. Quit it from the tray icon.

To sign a computer out, use **Sign out this computer** in the app, or
**Settings > Devices** on your drive (handy if the laptop is lost).

## How it behaves

- **One way: computer to drive.** Editing a backed-up file on the website
  doesn't change it on the computer. (Two-way sync is planned.)
- **Changes go up within seconds.** RackNAS watches the folders, and
  checks everything every 10 minutes as well in case it missed something.
- **Only what changed is uploaded.** Unchanged files are recognised by size
  and modified time, and identical content by fingerprint (SHA-256).
- **Renames and moves are instant.** A renamed or moved file is renamed or
  moved on the drive, not uploaded again.
- **Deletes go to the Bin.** Deleting a file on the computer moves its
  backup copy to the drive's Bin, where it's kept for 30 days. Turn off
  **Mirror deletions** to keep backup copies forever instead.
- **Edits on the drive don't get lost silently.** If a backed-up file was
  changed on the drive, RackNAS still saves the computer's latest version
  (it's a backup, so the computer wins), using the server's safe-replace
  check rather than blindly overwriting.
- **Skipped automatically:** system clutter (`.DS_Store`, `Thumbs.db`,
  `desktop.ini`...), temporary and half-downloaded files (`.tmp`,
  `.crdownload`, Office `~$` lock files...), and `node_modules` /
  `__pycache__` folders. Symlinks aren't followed. Files still being
  written are picked up a moment later.
- **Safety valves:**
  - **A missing folder changes nothing.** If a backed-up folder isn't
    there (say an unplugged drive), nothing on the server is touched.
  - **A suddenly empty folder deletes nothing.** If a folder that had 10
    or more files suddenly looks empty, RackNAS refuses to delete the
    backup copies and shows a warning instead.
- **Offline or NAS down:** it retries quietly, backing off up to every 5
  minutes, and catches up when it's back.

## Security

- **Sign-in:** RackNAS never sees your password. Sign-in uses a one-time
  code you approve in the browser, and the app gets its own device token.
  You can revoke it any time in Settings > Devices.
- **Where the token is kept:** in the OS keychain (Windows Credential
  Manager, macOS Keychain, Linux Secret Service). On Linux setups without
  a working keychain it falls back to a file in RackNAS's config folder
  that only your user can read.
- **What a token can do:** it can back up files, but can't sign in other
  devices, create invites or change your account settings.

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

`racknas sync` runs one pass and exits, which is handy from cron. `list`,
`remove` and `logout` do what they say. Settings live in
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
| `engine/` | The sync engine (no UI): API client, sign-in, backup pass, watcher loop, local state (SQLite) |
| `cli/` | `racknas` command-line tool |
| `app/` | Desktop app: Tauri 2 (`src-tauri/`) + React window (`src/`) |

The engine talks to the server's sync API, described in
[docs/TECHNICAL.md](../docs/TECHNICAL.md) under "Sync groundwork".

## Known limitations

- **Backup only (one way).** Two-way sync between computers is the next
  phase.
- **No exclude list or bandwidth limit in the UI yet.**
- **The installers aren't code-signed** (see the first-run notes above).
