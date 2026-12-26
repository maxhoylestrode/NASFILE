# Silo

**Your own Google Drive, on your own server.** Silo is a free, open-source,
self-hosted file drive for a home server or NAS. Upload, organise, preview
and share your files from any browser, with nothing stored on anyone
else's cloud.

![Silo in dark mode](docs/images/drive-dark.png)

## Features

- **Files and folders**: upload anything (resumable, so big files survive a
  dropped connection), drag and drop files *and whole folders* from your
  computer, drag items onto folders to move them, multi-select, search,
  filters, list and grid views.
- **Download whole folders**: right-click a folder (or select several
  things) and download it as a `.zip`, or as a normal folder straight onto
  your computer in Chrome and Edge. Works for folders shared with you too.
- **Previews**: photos and videos open in a built-in viewer, with
  thumbnails generated on the server.
- **Sharing**
  - with **specific people** who have an account on your drive, or
  - with **anyone with the link**: files or whole folders, no account
    needed. Links get a clean download page (folders download as a
    `.zip`), an optional expiry, a download counter, and a proper preview
    card when pasted into Discord, Slack or iMessage.
- **Make it yours**: name, logo, accent colour, light or dark theme,
  font, density, plus custom icons and colours for folders.
- **Installable app**: install it from Chrome or Edge (Windows, Mac,
  Linux, Android) or add it to your iPhone home screen, and it opens in
  its own window like a normal app.
- **Bin**: deleted things go to the Bin first, so mistakes are easy to
  undo. Old Bin items are cleared out after 30 days (see
  [nightly clean-up](#recommended-nightly-clean-up)).
- **Invite-only accounts**: nobody can sign up unless you send them an
  invite.
- **Computer backups and sync**: the RackNAS desktop app keeps folders on
  your Windows, Mac or Linux computers backed up to the drive, or synced
  two way between computers (see below).

| Light mode, grid view | Sharing a folder | What people get from the link |
|---|---|---|
| ![Grid view](docs/images/drive-light.png) | ![Share dialog](docs/images/sharing.png) | ![Public download page](docs/images/share-page.png) |

## Back up and sync your computers: RackNAS

**RackNAS** is the desktop app for Windows, macOS and Linux. Tick folders
like Documents and Pictures, and they're kept backed up to your drive under
**Computers / *your computer***, a few seconds after anything changes.
Switch a folder to **two-way sync** and open it on your laptop as well:
edits on either computer, or on the website, reach the others, and if a
file is edited in two places at once both versions are kept. You sign it in
by approving a code in your browser, so it never sees your password, and
you can sign it out from **Settings > Devices**.

To add a computer, open your drive in its browser and click **Computers**
in the sidebar: it offers the right installer and shows the address to
sign in with. See [desktop/README.md](desktop/README.md) for details. There's
also a `racknas` command-line version for headless servers.

## What you need

- **A computer to run it on**, on all the time: a home server, an old PC,
  a mini PC or a NAS, running **Debian 12 or Ubuntu 22.04 or newer**,
  64-bit (Intel/AMD, or ARM such as a Raspberry Pi 4/5 on a 64-bit OS).
- **Storage**: a disk or folder for your files, e.g. `/mnt/storage`.
- **A domain name** you control, with two addresses pointing at your
  home connection, for example:
  - `drive.example.com` for the app
  - `s3.example.com` for file transfers (uploads and downloads go
    straight to the storage server, which keeps big transfers fast)
- **A reverse proxy that does HTTPS**, such as
  [Nginx Proxy Manager](https://nginxproxymanager.com) or
  [Caddy](https://caddyserver.com). HTTPS is required: logins and
  installing the app both depend on it.

## Install

On the server, as a user with `sudo`:

**1. Download Silo.**

```bash
sudo apt-get install -y git
```

```bash
sudo git clone https://github.com/maxhoylestrode/NASFILE.git /opt/drive-clone
```

**2. Run the installer.**

```bash
cd /opt/drive-clone && sudo bash scripts/provision-server.sh
```

It installs everything Silo needs: Node.js, PostgreSQL (the database),
MinIO (the file storage) and ffmpeg (video thumbnails). MinIO no longer
offers ready-made downloads, so the script builds it from MinIO's public
source code: this adds a few minutes to the install and needs about 2 GB
of free memory and 3 GB of free disk while it runs. It also creates a
dedicated `drive-clone` user to run Silo under, and generates all the
passwords and secret keys for you. Along the way it asks:

- where to store your files (e.g. `/mnt/storage`)
- your two addresses (`s3.example.com` and `drive.example.com`)
- the email and password for your **admin account**
- whether to start Silo automatically on boot (say **yes**)
- whether to turn on the firewall (optional; read the prompt carefully)

It's safe to run again if anything fails partway through: it skips what's
already done.

**3. Set up your reverse proxy** (next section).

**4. Sign in** at `https://drive.example.com` with the admin account. Then:

- **Settings**: name it, pick a logo and colour, choose light or dark.
- **Invites**: create invite links for anyone else who should have an
  account.

## Reverse proxy

You need two proxy hosts, both with HTTPS. Replace `192.168.1.10` with
your server's local IP address; the installer prints it at the end.

| Address | Forward to | Notes |
|---|---|---|
| `drive.example.com` | `192.168.1.10:3000` | The app |
| `s3.example.com` | `192.168.1.10:9000` | File transfers. Needs the extra settings below |

**Nginx Proxy Manager**: create both proxy hosts and request an SSL
certificate for each. On the `s3` host, open the **Advanced** tab and paste:

```nginx
client_max_body_size 0;
proxy_read_timeout 3600s;
proxy_send_timeout 3600s;
```

Without this, nginx rejects anything over 1 MB, so every upload fails.
Don't add rules that rewrite the `Host` header or the path on the `s3`
host: transfer links are signed for that exact address, and changing it
breaks them with `SignatureDoesNotMatch`.

**Caddy**: this is the whole config. Caddy gets the HTTPS certificates
itself and has no upload size limit by default.

```caddy
drive.example.com {
	reverse_proxy 192.168.1.10:3000
}

s3.example.com {
	reverse_proxy 192.168.1.10:9000
}
```

## Updating

Run these on the server. Always run them as the `drive-clone` user (as
shown), not as root.

```bash
sudo -u drive-clone -H git -C /opt/drive-clone pull
```

```bash
sudo -u drive-clone -H bash -c "cd /opt/drive-clone && npm run build:all && npm run migrate"
```

```bash
sudo systemctl restart drive-clone
```

To check everything works after an update (sign in, upload, download,
zip), run the smoke test with an account it can use. It makes a folder
called `smoke-...` and moves it to the Bin when it's done:

```bash
node /opt/drive-clone/scripts/smoke-test.mjs https://drive.example.com you@example.com 'your-password'
```

Updates are written never to delete your data: database changes add new things rather than removing existing ones.

## Recommended: nightly clean-up

Two small jobs keep things tidy: emptying Bin items older than 30 days,
and clearing out uploads that were abandoned halfway. Open the
`drive-clone` user's schedule:

```bash
sudo crontab -u drive-clone -e
```

and add these two lines:

```cron
15 3 * * * cd /opt/drive-clone && npm run --silent purge-trash
45 3 * * * cd /opt/drive-clone && npm run --silent cleanup-stale-uploads
```

## Backups

Silo keeps your data in three places. Back up all three:

1. **The database** (folders, file names, accounts, shares):

   ```bash
   sudo -u postgres pg_dump drive_clone > silo-db-$(date +%F).sql
   ```

2. **Your files**: the `minio-data` folder inside the storage location
   you picked during install (e.g. `/mnt/storage/minio-data`). Copy the
   whole folder, for example with `rsync`, to another disk or machine.
3. **`/opt/drive-clone/.env`**: your settings and secret keys. Keep it
   somewhere private; it contains passwords.

The database and the file store only make sense together, so back them
up at the same time.

## Settings file (`.env`)

The installer fills this in for you. The ones you might change later:

| Setting | What it does |
|---|---|
| `PUBLIC_APP_URL` | Your app's address. Share links are built from it |
| `MINIO_PUBLIC_URL` | Your file transfer address (`https://s3.example.com`) |
| `MAX_UPLOAD_SIZE_BYTES` | Largest file you can upload (default 20 GB) |
| `TRASH_RETENTION_DAYS` | How long things stay in the Bin (default 30) |
| `INVITE_TTL_HOURS` | How long an invite link works (default 72 hours) |

After editing, restart Silo: `sudo systemctl restart drive-clone`.

## Troubleshooting

- **Uploads fail, or downloads say `SignatureDoesNotMatch`**: check the
  `s3` proxy host (see [Reverse proxy](#reverse-proxy)). It needs the
  Advanced settings, and must not rewrite the `Host` header.
  `MINIO_PUBLIC_URL` in `.env` must match that address exactly.
- **Share links point at the wrong address**: set `PUBLIC_APP_URL` in
  `.env` and restart.
- **Videos have no thumbnails**: install ffmpeg with
  `sudo apt-get install -y ffmpeg`.
- **Slow, or not loading, on your home network but fine outside it**:
  your router may not support "hairpin NAT". Point the two addresses at
  the server's local IP in your local DNS (for example in Pi-hole or your
  router's settings).
- **An update fails with `Cannot find module`**: run the update commands
  exactly as written, as the `drive-clone` user. If you've run npm as
  root before, fix the file ownership first with
  `sudo chown -R drive-clone:drive-clone /opt/drive-clone`.
- **Locked out of the admin account**: there's no "forgot password"
  yet. Create a new admin from the server:
  `cd /opt/drive-clone && sudo -u drive-clone -H npm run create-admin -- --email you@example.com --password 'a-long-password'`
- **See what Silo is doing**: `journalctl -u drive-clone -f`

## For developers

Silo is TypeScript throughout: an Express API with PostgreSQL and MinIO
(any S3-compatible storage), and a React + Vite + Tailwind frontend
served by the same process.

- [docs/TECHNICAL.md](docs/TECHNICAL.md): architecture and every API
  endpoint.
- [docs/HANDOFF.md](docs/HANDOFF.md): project status and development
  notes.

To run it locally you need Node.js 20+, PostgreSQL and MinIO. Copy
`.env.example` to `.env` and fill it in, then:

```bash
npm install && npm run migrate && npm run dev
```

and in a second terminal:

```bash
cd frontend && npm install && npm run dev
```

## Licence

No licence has been chosen yet. Until one is added, the default copyright
rules apply.
