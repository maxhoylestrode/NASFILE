# Silo: technical reference

Installing it? See the top-level [README](../README.md). This document is the
endpoint-by-endpoint reference for developers.

Self-hosted Google Drive clone MVP for a homelab. Node.js/Express + TypeScript,
Postgres, MinIO, invite-only JWT auth. Deployed behind Nginx Proxy Manager.

> Picking this project back up? Start with
> [`HANDOFF.md`](HANDOFF.md) — current live status, what's done,
> what to check next. This README is the endpoint-level technical reference.

## Status

**Session 1 — done:** accounts, invites, auth.
**Session 2 — done:** folder and file metadata CRUD.
**Session 3 — done:** resumable multipart upload/download, direct
browser-to-MinIO.
**Session 4 — done:** React + Tailwind frontend, served from this same
Express server.
**Session 5 — done:** visual redesign (Silo rebrand, dark mode), Storage
view, Bin/Trash, Sharing (user-to-user + public links).
**Session 6 — done:** second UI redesign, full-width layout, multi-select,
and a Settings page with per-account synced customisation.
- Postgres schema: `users`, `invites`, `folders`, `files` (folders/files form a
  real parent/child tree; schema in `db/migrations/001_init.sql`)
- argon2id password hashing
- JWT access + refresh tokens
- `POST /auth/login`, `POST /auth/refresh`
- `POST /invites` (admin-only), `POST /invites/accept`
- Invite tokens are single-use and stored only as a SHA-256 hash (never in
  plaintext), same hygiene as passwords
- Per-account and per-IP rate limiting on auth endpoints
- Redacted structured logging (pino) — passwords, tokens, and hashes never
  hit the log stream

### Session 2 endpoints

All require a valid access token (`Authorization: Bearer <token>`). Every
folder/file is strictly scoped to its owner — a mismatched owner returns
**404**, never 403, so an ID probe can't confirm something exists.

- `GET /folders/:id` — lists the folder itself plus its direct subfolders
  and files; also returns `ancestors` (breadcrumb trail, root-most
  first, ending with this folder) so a client can rebuild its location
  from just an id. For someone browsing via a share, the trail is cut at
  the folder that was shared with them, so it never reveals the names of
  the owner's folders above it
- `GET /files/storage` — `{ usedBytes }`, sum of the current user's
  completed files. No quota/cap exists yet — this is informational only.
- `POST /folders` — `{ name, parentId }`, creates a folder under an
  explicit parent
- `PATCH /folders/:id` — `{ name?, parentId? }`, rename and/or move; blocks
  moving a folder into its own subtree (walks the parent chain via a
  recursive CTE) and blocks any modification of the per-user root folder
- `DELETE /folders/:id` — **first call moves the folder (and everything
  inside it) to the Bin.** A second `DELETE` on an already-trashed folder
  is what actually removes it and its files' MinIO objects for good.
  Blocked for the root folder, either way.
- `POST /folders/:id/restore` — undoes a soft-delete for a folder and
  everything trashed alongside it in the same batch. 409s if the
  containing folder is also trashed (restore that first) or if something
  with the same name already exists in the destination.
- `GET /folders/trash/all` — everything currently in the Bin: one row per
  trashed subtree root (a trashed folder's descendants aren't listed
  separately), across both folders and files.
- `PATCH /files/:id` — `{ name?, folderId? }`, rename and/or move to a
  different folder
- `DELETE /files/:id` — a still-pending upload is always removed outright
  (nothing finished to preserve). A completed file's **first** `DELETE`
  moves it to the Bin instead of touching MinIO; calling `DELETE` again
  on an already-trashed file deletes the object and the row for good.
- `POST /files/:id/restore` — undoes a soft-delete. 409s if the containing
  folder is itself trashed (restore that first) or on a name collision.

Trashed items don't occupy their old name — you can create (or restore)
something with the same name a trashed item had; the unique-name indexes
on `folders`/`files` are `deleted_at IS NULL`-scoped. `npm run
purge-trash` (cron-able, same pattern as `cleanup-stale-uploads` below)
permanently removes anything that's been in the Bin longer than
`TRASH_RETENTION_DAYS` (default 30).

Every account gets exactly one root folder (`is_root = true`,
`parent_id IS NULL`), created at invite-acceptance time. `POST
/auth/login` and `POST /invites/accept` both include `rootFolderId`
in the response so a client always has a starting point. (`POST
/auth/refresh` only re-issues an access token, so it omits it.)

There's no way to create the very first user through the API (invites can
only be created by an existing admin, and account creation only happens via
invite acceptance) — see `npm run create-admin` below.

## Frontend

`frontend/` is a separate Vite + React + TypeScript + Tailwind app (no
relation to the backend's build — its own `package.json`, its own
`tsc`). It talks to the exact same endpoints documented below: login,
folder/file CRUD, and the full resumable multipart upload flow with a
real progress bar and cross-reload resume (re-select the same file after
a crash/reload — see `docs/session-4-qa-checklist.md`).

**Dev:** two processes. `npm run dev` here for the API (port 3000), and
`npm --prefix frontend run dev` for the frontend (its own Vite dev
server, default port 5173) — Vite proxies `/auth`, `/invites`,
`/folders`, `/files` back to port 3000 (see `frontend/vite.config.ts`),
so the browser only ever talks to one origin even in dev.

**Production:** `npm run build:all` installs backend packages, builds the frontend first, then the
backend. Express serves the built frontend as static files and falls
back to `index.html` for client-side routes (`/login`, `/accept-invite`,
etc.) — see the bottom of `src/app.ts`. One process, one Nginx Proxy
Manager host for the whole app. MinIO still needs its own separate
subdomain (see "Exposing MinIO" below) since upload/download bytes
bypass this server entirely.

**Deploying to a fresh server** (nothing installed yet but the OS):
`sudo bash scripts/provision-server.sh`. Installs Node.js, real
PostgreSQL, real MinIO (systemd units for both, following each project's
own documented install method), creates a dedicated non-root
`drive-clone` system user to actually run the app under, writes real
generated credentials into `.env`, then hands off into `deploy.sh`
below. Ends by printing exactly what to put into your reverse proxy —
domain → `<this box's LAN IP>:3000` for the app, another domain →
`<LAN IP>:9000` for MinIO. Doesn't touch a reverse proxy itself (assumes
you're running one elsewhere, e.g. Nginx Proxy Manager on a different
box) and won't touch the firewall without an explicit yes at that exact
step — it detects your actual SSH port first rather than assuming 22, to
avoid locking you out. **Only runs on Debian/Ubuntu** (apt-based).
Root-only on purpose — it's doing real system-level installs.

**Deploying where Postgres/MinIO already exist:** `bash scripts/deploy.sh`
from the repo root (no root needed). Generates real JWT secrets, checks
the rest of `.env` isn't still placeholder values, builds both frontend
and backend, runs migrations, optionally creates the admin account and a
systemd unit (`deploy/drive-clone.service`) — prints the `sudo systemctl`
commands rather than running them itself, since it doesn't assume root.
`provision-server.sh` calls this automatically as its last step.

If `frontend/dist` doesn't exist (frontend never built), the server logs
a warning at startup and runs API-only — nothing breaks, there's just no
UI to serve.

## Setup

**System dependency:** `ffmpeg` must be installed on the host (used only
for video thumbnail frame extraction — see "Thumbnails" below). Not
needed for anything else the app does.

```bash
npm install
cp .env.example .env   # fill in real secrets/connection info
npm run migrate
npm run create-admin -- --email you@yourdomain.com --password 'a-strong-password'
npm run build
npm start
```

For local development: `npm run dev` (ts-node-dev, auto-restart).

### Environment variables

See `.env.example`. Notably:
- `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` — must each be ≥32 chars, distinct
- `JWT_ACCESS_TTL` / `JWT_REFRESH_TTL` — default 15m / 30d
- `MINIO_*` — bucket is created automatically at startup if it doesn't exist
- `INVITE_TTL_HOURS` — default 72
- `PUBLIC_APP_URL` — **required, no default** (e.g. `https://drive.yourdomain.com`).
  Used to build the full `/public/:token` URL returned by the public-link
  endpoints. `scripts/deploy.sh` fails loudly on its placeholder-check if
  this is still unset.
- `TRASH_RETENTION_DAYS` — default 30, used by `npm run purge-trash`

## Conventions used throughout

- Route handlers are wrapped in `asyncHandler` (`src/middleware/asyncHandler.ts`)
  so rejected promises reach Express's error middleware instead of crashing.
- Request bodies/params are validated with `zod` via the `validate()` middleware
  (`src/middleware/validate.ts`), which replaces `req.body`/`req.params` with
  the parsed (coerced) value.
- `requireAuth` / `requireAdmin` (`src/middleware/auth.ts`) gate routes on a
  valid access JWT and, where needed, `is_admin`.
- Errors are thrown as typed subclasses of `HttpError`
  (`src/middleware/errors.ts`) and rendered uniformly by the central error
  handler as `{ error: { code, message } }`.
- Ownership checks return **404**, not 403, when a resource exists but
  belongs to someone else — avoids confirming existence to an attacker
  probing IDs.

## Known limitations (by design, for now)

- Refresh tokens are stateless JWTs with no server-side revocation list —
  there's no way to invalidate one before it expires. Fine for a
  single-operator homelab; would need a token table before adding
  multi-device sign-out or "log out everywhere."
- Sharing is view/download only — there's no in-app document editor, so
  write access is never granted via a share, only via ownership.
- Public links can't be password-protected yet (expiry is the only
  extra control). Anyone holding a link can download.

### Session 3: file upload/download

**Note on the storage client:** Session 1 used the `minio` npm package
for the one thing it needed (bucket bootstrap). Session 3 needs full
multipart + presigned-URL control, where `@aws-sdk/client-s3` +
`@aws-sdk/s3-request-presigner` have first-class, stable public APIs —
`minio`'s lower-level multipart primitives aren't part of its documented
public surface. `storage.ts` was rewritten around the AWS SDK
accordingly; the `minio` dependency is gone. MinIO itself is unaffected —
it's still just an S3-compatible object store, only the client library
talking to it changed.

**Note on the API surface:** `serializeFile()` (`src/lib/dbHelpers.ts`)
no longer includes `storageKey` in responses — it's internal MinIO
bookkeeping and shouldn't have been client-visible in Session 2's
metadata-only version either. Responses now include `status`
(`'pending' | 'complete'`) instead.


Large files (tested up to the default 20GiB cap, using genuinely
multi-part reassembly — not just a config value) upload via S3 multipart,
**directly to MinIO** — bytes never pass through this Node server. This
matters on a homelab box that's also running Postgres and MinIO itself:
proxying a 20GB upload through Express would double your bandwidth and
tie up a connection for as long as the transfer takes.

**Upload flow:**

1. `POST /files/uploads` — `{ folderId, name, sizeBytes, mimeType? }`.
   Validates ownership and size (`413` over `MAX_UPLOAD_SIZE_BYTES`),
   opens a multipart upload against MinIO, creates a `files` row with
   `status: 'pending'`, and returns a presigned PUT URL for every part.
2. Client uploads each part **directly to MinIO** using those URLs. If
   the connection drops, only the failed part needs retrying — not the
   whole file.
3. `GET /files/uploads/:id` — the resume endpoint. Asks MinIO (via
   `ListParts`) which parts have actually landed and returns fresh
   presigned URLs for whatever's missing. A client that lost its local
   progress entirely (crash, days-later reconnect) doesn't need to have
   remembered anything — MinIO is the source of truth.
4. `POST /files/uploads/:id/complete` — stitches the parts into the
   final object. Accepts an optional `{ parts: [{ partNumber, eTag }] }`
   body; if the client supplies its tracked list, that's used directly.
   If omitted, the server calls `ListParts` itself and completes with
   whatever MinIO reports — useful when the client doesn't trust its own
   state. Flips the row to `status: 'complete'`.
5. `DELETE /files/:id` on a still-pending upload aborts the multipart
   upload in MinIO instead of trying to delete a finished object that
   doesn't exist yet.

**Download:** `GET /files/:id/download` returns a presigned GET URL
(`{ url, expiresInSeconds }`) — the client fetches directly from MinIO.
Only works for `status: 'complete'` files.

**Stale upload cleanup:** an abandoned upload (initiated, never
completed or deleted) leaves its uploaded-so-far parts sitting in MinIO
indefinitely. `npm run cleanup-stale-uploads` aborts and removes any
`pending` row older than `STALE_UPLOAD_CLEANUP_HOURS` (default 48h) —
wire this up as a daily cron job / systemd timer.

**Testing note:** the automated test suite runs against `s3rver`, a
lightweight pure-JS S3-API test double, since this sandbox has neither
root/Docker (can't install real MinIO) nor access to `dl.min.io` (network
allowlist). s3rver correctly implements `CreateMultipartUpload`,
presigned `UploadPart`, and `CompleteMultipartUpload` with a
client-submitted parts list — verified with real HTTP PUTs of real
random bytes and a byte-for-byte comparison of the reassembled object.
It does **not** implement `ListParts` or `AbortMultipartUpload` (both
return 405), so the resume endpoint, the complete-without-a-body
fallback, and the abort-on-delete path could not be exercised
automatically. Run `scripts/smoke-test-multipart.sh` once against your
real deployed MinIO to verify those specifically — see the script header
for usage.

### Session 4: frontend

Stack: Vite, React 18, TypeScript, Tailwind v4 (CSS-based config via
`@tailwindcss/vite`, no `tailwind.config.js` needed), React Router,
TanStack Query, `lucide-react` for icons. No component library beyond
that — deliberately minimal for a first pass, per your call to keep it
"quick and simple" but on a stack worth building on.

**Auth:** tokens live in `localStorage` (`frontend/src/api/tokenStore.ts`).
The fetch wrapper (`frontend/src/api/client.ts`) auto-refreshes on a 401,
coalescing concurrent refresh attempts into one request, and forces
logout if the refresh token itself is dead.

**Upload UI:** `frontend/src/upload/uploadManager.ts` drives the actual
multipart flow — XHR (not `fetch`) for real upload-progress events,
bounded concurrency (3 parts at once), per-part retry with backoff. State
lives in `frontend/src/upload/uploadStore.ts`, a small external store
(via `useSyncExternalStore`) persisted to `localStorage` so an in-progress
upload survives a reload.

**On resumability specifically** (the actual point of Session 3, carried
through to the UI): a browser can't hold onto a `File` object across a
reload — there's no getting around re-selecting the file. What resume
actually buys you is not re-uploading bytes MinIO already has. On resume,
the client doesn't trust its own stored progress — it calls `GET
/files/uploads/:id`, the server asks MinIO via `ListParts`, and only the
parts genuinely still missing get (re-)uploaded. See
`docs/session-4-qa-checklist.md` for exactly how to test this — kill the
tab mid-upload of something large, reopen, resume, confirm it doesn't
restart from zero.

**Not done in this pass** (flagging rather than silently skipping):
- No drag-and-drop *move* — moving is a folder-picker modal
  (`MoveModal.tsx`), not drag-and-drop onto folders. Drag-and-drop *is*
  wired up for uploads (drop anywhere on the drive view).
- No breadcrumb persistence across a hard refresh — reloading mid-navigation
  drops you back at "My Drive". The current folder's *contents* are still
  correct, just the path trail resets.
- Bucket CORS defaults to `AllowedOrigins: ['*']` (set in `storage.ts`
  from Session 3) — fine for a single-user homelab, worth tightening to
  your actual frontend origin once this is live.

### Session 5: visual redesign, Storage view, Bin/Trash, Sharing

**Rebrand:** display name changed to "Silo" (page title, sidebar brand
text) — the repo, npm package, database, S3 bucket, and systemd service
are all deliberately still named `drive-clone`, to avoid touching live
infra naming for a cosmetic change.

**Theme system:** light/dark mode via a `.dark` class on `<html>`
(`frontend/src/theme/ThemeContext.tsx`), toggled by the user or following
`prefers-color-scheme` until an explicit choice is made, persisted to
`localStorage`. An inline pre-paint script in `index.html` applies the
class before React mounts, so there's no flash of the wrong theme.

**Storage view:** `GET /files/storage` — `{ usedBytes }`, sum of
`size_bytes` across the current user's `status = 'complete'` files.
Deliberately no fake quota or percentage bar — there's no cap to measure
against yet.

**Bin/Trash:** every folder/file has a `deleted_at` column
(`db/migrations/003_soft_delete.sql`). Deleting is two-step: the first
`DELETE` soft-deletes (moves to the Bin, cascades to everything inside a
folder); a second `DELETE` on an already-trashed item is what actually
removes it, including its real MinIO object(s). `POST
.../:id/restore` undoes a soft-delete; 409s if the containing folder is
still trashed (restore that first) or if the name collides with
something already at the destination. `GET /folders/trash/all` lists
only trashed subtree *roots* — a trashed folder's already-trashed
children aren't listed again separately. `npm run purge-trash`
(cron-able) permanently sweeps anything past `TRASH_RETENTION_DAYS`.
Unique-name indexes are `deleted_at IS NULL`-scoped, so a trashed item's
old name is immediately reusable.

**Sharing** (`db/migrations/004_sharing.sql`, `src/routes/shares.ts`,
`src/routes/public.ts`): view/download only, never write — there's no
in-app editor, so a share can't grant more than ownership already
implies. Two kinds:

- **User-to-user.** Share a folder or file with another account by
  email. Access to a shared folder is inherited by everything under
  it — checked by walking up the `parent_id` chain (recursive CTE) to
  see whether any ancestor folder has a `share_type = 'user'` row for
  that recipient. Shared recipients can browse and download, never
  rename/move/delete/upload — write routes still use the original
  strict owner-only `getOwnedFolder`/`getOwnedFile` helpers, untouched.
  Trashing a shared folder immediately revokes the recipient's access
  (404); restoring it immediately restores access — the share row
  itself survives the whole cycle.
  - `POST /shares` — `{ resourceType: 'folder' | 'file', resourceId, email }`
  - `DELETE /shares/:id` — revoke
  - `GET /shares?resourceType=&resourceId=` — who a resource is shared
    with, plus whether it has an active public link
  - `GET /shares/with-me` — top-level items shared directly with you
- **Public links ("anyone with the link")**: originally files-only
  and shown once (hash-only storage). Superseded by the share-link
  upgrade below; `GET /public/:token` still behaves the same for files,
  so existing embeds keep working.

**Copy embed code:** the frontend (`frontend/src/lib/embedCode.ts`)
builds a ready-to-paste embed tag from the public link + the file's
extension — `<img>` for images, `<iframe>` for PDFs, `<video>`/`<audio>`
for those types, and a plain `<a href>` fallback (flagged as
non-embeddable) for anything else, like Word docs, that browsers won't
render inline from a URL.

### In-app photo/video preview + thumbnails

Clicking an image or video (in the drive view, grid view, right-click
menu, or Shared with me) opens a full-screen preview instead of
downloading — `frontend/src/components/PreviewModal.tsx` renders an
`<img>` or `<video controls autoPlay>` using the same presigned URL a
normal download uses (`Content-Disposition: attachment` doesn't stop a
browser from loading it as an `<img>`/`<video>` subresource — that
header only matters for top-level navigation). Everything else (PDF,
audio, Word/Excel/etc.) still just downloads on click, unchanged.
`frontend/src/lib/mediaType.ts` holds the single source of truth for
which extensions get a native in-browser renderer — `embedCode.ts`
imports from it too, instead of keeping its own copy of the same
extension lists.

The preview modal also supports arrow-key/click navigation through every
other image/video in the same list (current folder, or the current
Shared-with-me view) — `PreviewModal` takes an ordered `items` array plus
a `startIndex` rather than a single file, wraps around at either end, and
just swaps which player renders (`<img>` vs `<video>`) as you move
between an image and a video. On touch devices you can also swipe
left/right anywhere over the media to move prev/next — `onTouchStart`/
`onTouchEnd` on the media container measure the horizontal distance
between the two touch points and treat it as a swipe once it clears a
50px threshold and is more horizontal than vertical (so a vertical
scroll/pinch gesture isn't misread as navigation). For a video, a touch
starting in roughly the bottom 56px of the frame is assumed to be a drag
on the native scrub bar and is deliberately excluded from swipe
handling, so dragging to seek doesn't accidentally jump to the next
file.

**Thumbnails** (`GET /files/:id/thumbnail-url`, `src/lib/thumbnails.ts`)
are real server-generated images, not client-side scaling — deliberately
chosen for reliability: a phone-shot video (e.g. iPhone HEVC `.mov`)
doesn't reliably decode in every browser, but a real `ffmpeg` subprocess
decodes it once, server-side, regardless of what's viewing it afterward.
Images go through `sharp` (bundles libvips, no system dependency beyond
the npm package); video frames are grabbed via `ffmpeg -ss 1 ... -frames:v
1` (falls back to `-ss 0` for anything shorter than a second) — **this is
the one new system dependency this feature needs; `ffmpeg` must be
installed on the host** (see Setup above).

Generation is on-demand and cached, not a batch job: the first request
for a given file's thumbnail downloads the source object once, generates
a small JPEG (`sharp`/`ffmpeg`), uploads it to MinIO next to the
original, and flips `files.thumbnail_status` to `'ready'` — every
request after that just re-presigns the already-generated object
(single-digit milliseconds vs. tens-to-low-hundreds of ms for the actual
generation). This also means existing files uploaded before this feature
shipped get a thumbnail the first time anyone views them, with no
backfill migration needed. A generation failure (corrupt file, exotic
codec) is caught and recorded as `thumbnail_status = 'failed'` rather
than surfacing an error — the frontend (`FileThumbnail.tsx`) just falls
back to the plain file-type icon. Same access rule as download —
`getAccessibleFile` (owner or a valid share) — so a thumbnail is visible
anywhere the file itself would be, verified by sharing a file with a
guest account and confirming their thumbnail request is blocked before
the share exists and works after.

Migration `005_thumbnails.sql` adds two nullable/defaulted columns to
`files` (`thumbnail_status`, `thumbnail_key`) — additive only, no
backfill, existing rows just start at `'none'`. Thumbnail objects are
cleaned up alongside the original on permanent delete (`DELETE
/files/:id` second call) and by `npm run purge-trash`, same pattern as
the original object.

**Memory:** opening a folder full of never-thumbnailed files fires one
generation request per visible file. The source object is streamed
straight into `sharp`/`ffmpeg` (`getObjectStream` in `storage.ts`) —
never buffered whole in memory first — and `acquireThumbnailSlot` in
`src/lib/thumbnails.ts` caps actual generation work at 2 concurrent
regardless of how many requests land at once; everything past that just
waits its turn. This exists because the first version buffered full
source files (videos especially) in memory with no concurrency limit,
which maxed out RAM on the real NAS the first time it ran against a
real photo/video library — caught from real-world usage, not from
sandbox testing, and reproduced in sandbox afterward (12 concurrent
requests against 6 videos + 6 images, confirmed throttled to 2-at-a-time
and all still succeeding) before being called fixed.

### Mobile responsive layout

Below the `md` breakpoint the sidebar becomes an off-canvas drawer
instead of always eating ~240px of a phone-width screen: hidden by
default (`-translate-x-full`, `fixed`), toggled open by a hamburger
button in `TopBar.tsx` (`md:hidden`), dismissed by tapping the backdrop,
picking a nav destination, or navigating to a different route — closing
on route change is done as a render-time state adjustment (`if
(location.pathname !== lastPathname) { ...; setNavOpen(false); }`)
rather than a `useEffect`, since it's really a derived reset, not a
synchronization with an external system, and doing it as an effect trips
the `set-state-in-effect` lint rule for no benefit. At `md:` and above
the drawer classes are overridden back to a normal in-flow
`md:static md:translate-x-0` sidebar, unchanged from before.

`frontend/src/components/AppShell.tsx` is a new shared shell (Sidebar +
TopBar + scrollable main + UploadPanel) that `DrivePage`, `BinPage`,
`SharedWithMePage`, and `AdminInvitesPage` all render into, instead of
each page separately laying out its own Sidebar/TopBar/UploadPanel — the
mobile-drawer logic and the `navOpen` state live in exactly one place.

Two more touch-specific fixes: `ItemRow`'s per-row action icons
(download/share/etc.) were hover-only (`opacity-0
group-hover:opacity-100`), which is unreachable on a touchscreen — that
row is now `hidden ... md:flex`, and a mobile-only "more" kebab button
(`md:hidden`) opens the same context menu instead. `UploadPanel` was a
fixed `w-80` pinned to the bottom-right, which overflowed a phone's
width — it's now `left-4 right-4` (full width minus margins) below
`sm:`, reverting to the original fixed `w-80` at `sm:` and up.

### UI redesign + Settings (customisable branding/appearance)

A full visual pass modelled on a dense, neutral "ops console" look
(zinc greys, crisp borders, uppercase table headers, monospaced
figures), in both light and dark. Everything colour-related goes
through semantic CSS variables in `frontend/src/index.css`
(`--canvas`, `--surface`, `--line`, `--fg`, `--accent`, ...), exposed
to Tailwind as `bg-surface`, `text-fg-muted`, `border-line` etc., so
theme, accent, font, corner radius, density and interface scale are
all switchable at runtime with no rebuild.

- **Full-width file view.** The old `max-w-4xl` cap is gone; lists and
  the grid (`repeat(auto-fill, minmax(var(--card-min), 1fr))`) use the
  whole window. "Contained" is still available as a setting.
- **`FileBrowser.tsx`** is the one file list used by My Drive and
  Shared with me: search (`/` to focus), type filter chips, sortable
  column headers, a Columns menu, list/grid, inline "new folder" row,
  multi-select (checkboxes, shift-click ranges, Ctrl/Cmd+A, Esc,
  Delete) with a floating bulk bar (Move, Move to Bin).
- **Settings page** (`/settings`): app name, tagline, logo, accent
  colour (presets or any hex), theme (light/dark/system), font
  (Inter/Geist/system, self-hosted via `@fontsource-variable`, no CDN),
  interface size, corners, density, content width, default view, grid
  size, visible columns, sort, date format, file extensions,
  thumbnails, confirm-before-Bin, reduce motion.

Settings live in `frontend/src/settings/`. They're cached in
`localStorage` (`silo-settings`) so the first paint is already right
(`index.html` applies theme/accent before React mounts) and synced per
account through two new endpoints:

- `GET /me/preferences`: `{ preferences, updatedAt }`, `preferences`
  is `null` if the user has never saved any.
- `PUT /me/preferences`: `{ preferences: {...} }`, replaces the whole
  blob (last write wins). Must be a JSON object, max 16 KB.

The server treats the blob as opaque; the frontend `sanitize()`s
whatever it reads back against defaults, so an old or garbled blob
can't break the UI and new settings never need a migration. On
sign-in the server copy wins (that's what makes settings follow you
to a new device); if the server has none yet, the device's current
settings are pushed. Edits are pushed debounced (600 ms). If the
endpoint is unavailable the app quietly stays local-only.

Migration `006_user_preferences.sql` is additive only: one new table
(`user_preferences`, `user_id` PK, `ON DELETE CASCADE`).

### Folder URLs

The current folder lives in the URL: `/` is your root, `/drive/:id` any
other folder, `/shared` and `/shared/:id` the same for shares. Refresh,
back/forward and pasted links all land in the right place, and the
breadcrumbs come from the server's `ancestors` (above). Note the SPA
paths deliberately avoid `/folders/...`, which is an API route and would
return JSON on a refresh instead of the app.

### Share links v2: "anyone with the link" for files and folders

The share dialog now works like OneDrive/Google Drive: **General
access** is either "Only people added" (accounts on this drive, as
before) or "Anyone with the link". Built for dropping a download link
in a Discord server.

- **Files and folders.** A folder link lets visitors browse the subtree
  (never above it) and download single files or **everything as a
  .zip**.
- **Copyable any time.** Migration `007_share_links.sql` adds a `token`
  column so the owner can copy the link again later. Lookups still go
  through `token_hash`. Trade-off, made on purpose: someone with a DB
  dump could use live public links (they're public links anyway).
  Pre-007 links have no stored token; they keep working and show as
  "reset to get a copyable link".
- **Optional expiry** (`expires_at`; expired links answer 410) and a
  **download counter** (explicit downloads and zips only, not embeds).
- **Download page** at `/s/:token`: a public SPA route branded with the
  owner's saved name/logo/accent (only those cosmetic fields, never the
  owner's email). Express injects OpenGraph tags into `index.html` for
  that path (`src/lib/sharePreview.ts`), so the link unfurls into a card
  in Discord with the name, size and the owner's accent as the side bar.
- **Badges**: your own `GET /folders/:id` listing includes `sharing: {
  link, people }` per item, shown as globe/people icons next to names.

Owner endpoints (auth):
- `PUT /shares/link`: `{ resourceType, resourceId, expiresAt? }`,
  get-or-create; `expiresAt` (ISO or `null`) updates expiry. Your root
  folder can't be linked.
- `POST /shares/link/reset`: new token (old URL dies), count reset.
- `DELETE /shares/link?resourceType=&resourceId=`: turn the link off.
- `GET /shares?...` now also returns `publicLink` (url, rawUrl,
  copyable, expiresAt, expired, downloadCount, createdAt).

Public endpoints (no auth, `src/routes/public.ts`):
- `GET /public/:token`: file link: 302 to an inline presigned URL
  (embeds). Folder link: 302 to `/s/:token`.
- `GET /public/:token/info[?folder=id]`: JSON for the download page.
- `GET /public/:token/download[?file=id]`: 302 to an attachment
  presigned URL; counts a download.
- `GET /public/:token/zip[?folder=id]`: streams a zip straight from
  MinIO through the app (stored, not deflated; one object at a time;
  ZIP64 past 4 GB). Counts a download. This is the one public path
  whose bytes go through Node rather than directly from MinIO.

### Drag and drop, folder uploads, custom folder icons

- **Move by dragging** (`frontend/src/lib/dragItems.ts`): drag a row or
  card (or the whole selection) onto a folder, a breadcrumb (move up),
  or Bin in the sidebar (delete, honouring "confirm before Bin"). A
  toast offers **Undo** for moves. The dragged items live in module
  state, not `dataTransfer`, because `dataTransfer` can't be read during
  `dragover`; a custom MIME type keeps in-app drags apart from OS files.
  HTML5 drag and drop doesn't exist on touch screens; Move in the menu
  still covers phones.
- **Drop from the computer**: anywhere uploads into the current folder,
  onto a folder row uploads into that folder. Whole folders are walked
  recursively and their structure recreated (`lib/folderUpload.ts`);
  an existing folder with the same name is merged into, not duplicated.
  "New > Upload folder" does the same through a folder picker.
- **Upload queue**: `enqueueUpload` runs at most 3 files at once (each
  file already runs 3 parts in parallel), so a 500-file folder doesn't
  open 1500 connections. Failed uploads are now reported (e.g. "3 files
  skipped because a file with that name is already there") instead of
  failing silently.
- **Custom folder icons/colours**: right-click > Customise. Migration
  `008_folder_appearance.sql` adds nullable `folders.icon` / `.color`
  holding short keys from `lib/folderStyles.tsx` (unknown keys fall back
  to the default). `PATCH /folders/:id` accepts `icon`/`color` (string
  or `null`); an appearance-only change doesn't bump `updated_at`. Shown
  in lists, grid, Move dialog, Bin and public share pages.

### Installable web app (PWA)

The app can be installed from Chrome/Edge (Windows, Mac, Linux,
Android) or added to the home screen from Safari (iPhone/iPad): own
window, taskbar/Dock/home-screen icon, opens instantly.

- `GET /manifest.webmanifest` and `GET /app-icon.png` are generated by
  the server (`src/lib/appBranding.ts`) from the **instance branding**,
  i.e. the first admin's saved name, logo and accent, so the installed
  app is branded as your drive. Icons are rendered with `sharp` from the
  lucide glyph on an accent-coloured tile, including a full-bleed
  `maskable` variant for Android. `/app-icon.png` params are validated
  (`size` from a fixed list, `logo` from the known set, `accent` hex).
  Without `logo` it returns the instance icon (`apple-touch-icon`).
- `frontend/public/sw.js` is intentionally minimal: cache-first for
  Vite's hashed `/assets/`, network-first for page loads with the last
  app shell as the offline fallback, and **nothing else**: API calls,
  downloads, presigned MinIO URLs and other origins are never touched or
  stored. Registered in production builds only.
- Express serves `sw.js` with `no-cache` (so updates are picked up) and
  `/assets/` with a one-year immutable cache.
- "Install app" appears in the sidebar and in Settings > App when the
  browser offers it; iPhone gets two-tap instructions instead.
- The browser tab icon follows each user's own logo/accent.
- When the server can't be reached the file list says so ("You're
  offline" / "Can't reach your server") instead of loading forever, and
  a failed token refresh only signs you out if the server actually
  rejected the token (not on a network blip or a 5xx mid-deploy).

### Sync groundwork: devices, change feed, safe replace, My Computers

Server-side foundations for a desktop sync app (phase 1 of 3: this, then
a one-way backup app, then two-way sync). Migration
`009_sync_foundation.sql`, additive.

**Device sign-in** (`src/routes/devices.ts`). The device code flow, so the
app never sees your password:

1. App: `POST /devices/link {name, platform}` (no auth) returns
   `{linkId, pollSecret, code: "K7QM-2HXP", approveUrl, expiresAt}`.
2. The app opens `approveUrl` (`/link?code=...`). The signed-in user sees
   the device name, compares the code, and clicks Allow or Deny
   (`POST /devices/link/:code/approve|deny`, user session only).
3. App: `POST /devices/link/poll {linkId, pollSecret}` every ~2s gets
   `pending` / `denied` / `expired`, then `{status: 'approved', token}`
   **once**. Requests expire after 10 minutes.

Device tokens look like `silo_dev_...`. Only a SHA-256 hash is stored.
`requireAuth` accepts them anywhere a browser session works, setting
`req.deviceId`. `requireUserSession` blocks them from account-level
actions: approving or signing out devices, invites, and changing
settings. `GET /devices` lists devices, `PATCH /devices/:id {name}`
renames (a device may rename itself), and `DELETE /devices/:id` signs a
device out immediately (user session only). Rate limits: 10 sign-in
starts per 15 min per IP, 600 polls per 10 min.

**Versions.** `files.version` and `folders.version` start at 1 and are
bumped *by database triggers* on any change a sync client cares about:
content (`storage_key`), name, location, or Bin state. Thumbnails, icons
and colours don't count. No code path can forget.

**Change feed** (`src/routes/sync.ts`):

- `GET /sync/snapshot[?folderId=]` returns every live folder and complete
  file under a folder (default: the whole drive) plus a `cursor`, read
  in one `REPEATABLE READ` transaction, so snapshot and cursor are the
  same instant.
- `GET /sync/changes?cursor=N[&limit=500][&wait=0..30]` returns
  `{changes, cursor, hasMore, reset}`. Each change is the *latest state*
  of an item (`{type, id, seq, deleted: false, folder|file}`) or
  `{deleted: true}` (Bin, permanently deleted). Files still uploading
  are left out until their upload completes. With `wait`, an empty
  result is held open until something changes or the wait ends, woken
  by Postgres `LISTEN/NOTIFY` (`src/lib/syncNotify.ts`). `reset: true`
  means the history the client needed was pruned: take a new snapshot.
- Entries are written by triggers on `files` and `folders`
  (`sync_changes`), so uploads, renames, moves, the Bin, restores and
  the purge scripts are all covered. **Ordering guarantee:** the
  trigger takes a per-owner transaction-scoped advisory lock, so for any
  one user, sequence order equals commit order. A client that has read
  up to N can never later miss a smaller N committed by a slower
  transaction. Different users never block each other.
- `npm run purge-trash` prunes feed entries older than 90 days and
  records `sync_meta.pruned_through`.
- Scope: the caller's own files. Things shared *with* you aren't part of
  your sync.

**Safe replace uploads.** `POST /files/uploads {replaceFileId, ifVersion,
sizeBytes, mimeType?, contentHash?}` uploads new contents for an existing
file. It's refused with `409 VERSION_CONFLICT` if the file isn't at
`ifVersion`, and checked again on `complete`. Meanwhile the upload lives
in a hidden pending row (`files.replaces_file_id`), invisible in
listings and the feed. On complete, the new bytes are swapped into the
original row in one transaction: same id, `version + 1`, old object
deleted afterwards. If the file changed or went to the Bin mid-upload,
the new bytes are thrown away and the client gets `VERSION_CONFLICT`, so
it can keep both copies instead of overwriting. `contentHash` (hex
SHA-256, client-supplied, not verified) is stored and returned so
clients can skip uploading identical files.

**Empty files.** `sizeBytes: 0` used to be rejected. Now the empty object
is written immediately and the response is `{completed: true, file}`
with no parts (new files and replacements alike). The web uploader
handles this.

**My Computers.** One system folder per user (`folders.system =
'computers'`, top level, created on first use), with one folder per
device under it (`folders.device_id`).

- `POST /sync/device-folder` (device token) creates or returns this
  device's folder. Duplicate names become "Laptop (2)".
- `GET /sync/computers` returns its id, or `null` until a device has
  used it.
- The Computers folder can't be renamed, moved, deleted or link-shared,
  and nothing can be created, uploaded or moved directly into it. Device
  folders behave like any other folder.

Index note: 001's "one top-level folder per owner" index is narrowed to
`system IS NULL`, so Computers can sit beside the root. The root is
still unique.

- `GET /sync/roots` returns `{rootFolderId, computersFolderId}` (either
  can be `null`): where a client starts browsing, e.g. RackNAS's "Sync a
  folder from your drive" picker.

**Content hash rule.** `contentHash` is optional for new uploads (the
browser doesn't compute one) but **required** when replacing contents
(`replaceFileId`): a request without it gets 400. Sync clients rely on
"a file's hash only changes when its contents do": a version bump on a
file with no hash is therefore always a rename/move, never an edit.

**Desktop app downloads.** `GET /desktop/release` (signed in) returns the
newest non-draft `racknas-v*` GitHub release of `RACKNAS_RELEASES_REPO`
(default: this repo; empty disables), with installers grouped by
platform, best first: `.exe` then `.msi`, `.dmg`, then `.AppImage`, `.deb`,
`.rpm`. The server fetches it (cached 1 hour, 5 minutes after a failure,
keeping the last good answer), so visitors don't hit GitHub's rate limit
and nothing reaches GitHub until someone clicks Download. The web app's
**Computers** sidebar item is always shown: it opens the Computers folder
once one exists (with an **Add a computer** button), otherwise
`/computers`, which detects the visitor's OS and offers that installer.

### CI

Two GitHub Actions workflows:

- `.github/workflows/web.yml` (server and web app; runs when `src/`,
  `db/`, `scripts/`, `frontend/` or the package files change):
  - **checks**: `npm ci`, server typecheck, web app lint (`oxlint`) and
    build (`tsc -b && vite build`);
  - **smoke**: Postgres 16 and real MinIO (built from its public source at a pinned commit, since MinIO no longer publishes binaries or images; the build is cached), then
    `npm run build:all` with `NODE_ENV=production`, every migration on an
    empty database, a second `migrate` that must apply nothing, an admin,
    the production server, and `scripts/smoke-test.mjs` (sign in, presigned
    multipart upload, download, empty file, folder zip, web app served).
- `.github/workflows/desktop.yml` (RackNAS; runs when `desktop/` changes):
  engine tests, clippy, installers, and publishing releases.

**MinIO** no longer publishes binaries or Docker images for the free
version (`dl.min.io` answers 410 Gone). `scripts/install-minio.sh` builds
it from source: it downloads Go from Go's module proxy (version and
SHA-256 pinned per CPU type), runs `go install
github.com/minio/minio@<pinned commit>` with CGO off, installs the binary
and deletes the toolchain and caches. `provision-server.sh` calls it on a
fresh install; it can also be run by hand to replace an existing
`/usr/local/bin/minio`. CI builds the same pinned commit.

`build:all` and `deploy.sh` install with `--include=dev`: without it, a
shell with `NODE_ENV=production` makes npm skip TypeScript and Vite and
the build fails.

### Downloading folders

Signed-in downloads of folders, or any mix of files and folders, in
`src/routes/downloads.ts`:

- `POST /downloads/zip {folderIds, fileIds}` checks access (owner or a
  share, like single downloads) and returns `{url}`:
  `/downloads/zip/<ticket>`, a random one-off credential valid 10 minutes,
  kept in memory (a restart just means clicking Download again). The two
  steps exist because the browser must *navigate* to the zip to stream it
  to disk at any size, and a navigation can't carry the bearer token.
  Access is checked again when the ticket is used.
- The zip is streamed from MinIO by `src/lib/zipStream.ts` (shared with
  public share-link zips): stored not deflated, one object at a time,
  ZIP64 past 4 GB, with folder entries so empty folders survive. One
  folder gives `Folder.zip` with that folder inside; several items give
  `<parent folder>.zip` (or `Download.zip` from My Drive) with them at the
  top.
- `POST /downloads/manifest {folderIds, fileIds}` lists the folders and
  files (relative paths, ids, sizes) for **Download as folder**: the
  browser asks for a destination with `showDirectoryPicker()` (Chrome,
  Edge; Brave only with `brave://flags` File System Access API; not
  Firefox or Safari), creates the folders, then fetches each file through
  `GET /files/:id/download`, three at a time, piping it to disk. A
  top-level name that already exists there becomes "Name (2)". Browsers
  without the API get an explanation and the zip instead
  (`frontend/src/lib/downloads.ts`, `components/DownloadPanel.tsx`).

### Two-way sync (RackNAS, phase 3)

All of this is client-side, in `desktop/engine/src/twoway.rs`; the server
needs nothing beyond the sync API above. Each folder pair in the engine's
config has a `mode`: `backup` (one way, `sync.rs`) or `sync`.

Per pass, for one synced folder:

1. `GET /sync/snapshot?folderId=` gives the drive's side, which is
   turned into a path map. Names that can't exist locally (Windows
   reserved names and characters, case-only clashes on Windows/macOS,
   ignored junk) are skipped and reported, never renamed.
2. The local side is a stat-only walk. The **base** is the state DB
   (`files`/`dirs` tables, shared with backup mode): size, mtime, sha256,
   remote id and version per path, as last agreed by both sides.
3. **Drive-side moves first, by id.** A base folder whose id now sits at
   another path is renamed on disk (outermost first), and the DB is
   re-keyed (`State::rename_tree`). Then the same for single files.
4. **Local moves, by content.** A new local file whose sha256 matches a
   base file that vanished locally (and is unchanged on the drive) is
   moved on the drive with `PATCH /files/:id`.
5. **Three-way merge per path** (local L, base B, remote R):

   | L | B | R | Action |
   |---|---|---|---|
   | - | - | yes | download |
   | yes | - | - | upload new |
   | yes | - | yes | same hash: record; else conflict copy |
   | - | yes | yes | R changed: download again; else delete on drive (Bin) |
   | yes | yes | - | L changed: upload again; else local file to OS trash |
   | yes | yes | yes | only L changed: replace (`ifVersion`); only R changed: download; both: same hash = record, else conflict copy |

   "R changed" = different file id at that path, or a content hash that
   differs from the base. "L changed" = size/mtime differ *and* sha256
   differs. Conflict: the local file is renamed to
   `name (conflicted copy, <device>, <date>).ext` and uploaded, the
   drive's copy is downloaded to the original name.
6. **Folders:** created on whichever side lacks them; deleted on the
   other side when they were in the base, are gone on one side and
   nothing new is inside.

Details that matter:

- **Busy files** (mtime under 2 s old and not exactly as recorded) are
  skipped. A base file missing locally is not deleted on the drive while a
  busy file of the same size exists (it's probably a fresh move), and its
  folder isn't deleted either.
- **Downloads** go to `.racknas-tmp-<uuid>` beside the target (ignored by
  the scanner), are checked against `contentHash` and size, then renamed
  over the target only if the target still matches the base.
- **Local deletes** use the `trash` crate (Recycle Bin / Trash /
  freedesktop trash), falling back to `<config dir>/trash/<timestamp>/`.
- **Safety valves:** missing local root or 404 on the drive folder stops
  the pass; either side suddenly empty while the base has 10+ files stops
  it with a warning.
- **Wake-ups:** besides the file watcher and the 10-minute rescan, a task
  in `engine.rs` long-polls `GET /sync/changes?cursor&wait=25` from the
  oldest snapshot cursor among synced folders, and triggers a pass when a
  change touches an id (or parent/folder id) seen in a synced folder.
- **Backup-mode conflicts:** when a backup replace gets a version conflict
  and the drive's hash differs from the base (someone else edited the
  contents), the drive copy is renamed to `name (conflicted copy,
  <date>).ext` and the computer's version is uploaded under the name.
- **Picking a drive folder** (`engine/src/subscribe.rs`): must be your own
  (snapshot succeeds), not the Computers folder, not this device's own
  folder, and must not overlap a folder already configured (same, inside,
  or containing). Folders added this way can't be switched to backup mode.

Tested by `e2e-twoway` (two real engine binaries plus web-API edits
against Postgres + S3): 46 checks covering the table above, conflicts,
renames/moves both ways, delete-vs-edit, OS trash, fingerprint-less files,
the live feed (browser upload on the laptop in under a second), and the
safety valves.

### Exposing MinIO for direct browser upload/download

Presigned URLs are signed for whatever host is configured as
`MINIO_PUBLIC_URL`, and a browser has to be able to reach that host
directly (uploads/downloads bypass this app server entirely). That means
MinIO needs its own public-facing route through Nginx Proxy Manager,
separate from wherever this API is exposed:

1. **New Proxy Host in NPM** — domain `s3.yourdomain.com` (or whatever
   you set `MINIO_PUBLIC_URL` to), forwarding to MinIO's internal
   host:port (the same one in `MINIO_ENDPOINT`/`MINIO_PORT`). Enable
   SSL/force SSL as usual.
2. **Bump the body size limit.** Nginx defaults to rejecting bodies over
   1MB, which will reject every part upload (parts are 100MB by
   default). In the Proxy Host's "Advanced" tab, add:
   ```nginx
   client_max_body_size 0;
   proxy_read_timeout 3600s;
   proxy_send_timeout 3600s;
   ```
   (`0` means unlimited. The timeouts give slow homelab uplinks room for
   a full 100MB part without NPM cutting the connection.)
3. **Don't rewrite the Host header or the path.** Presigned URLs are
   SigV4-signed against the exact hostname in `MINIO_PUBLIC_URL` — if NPM
   changes the `Host` header or alters the request path on its way to
   MinIO, signature verification fails with `SignatureDoesNotMatch`. NPM's
   default proxy behavior passes both through unchanged, so this is
   usually a non-issue as long as you haven't added custom rewrite rules.
4. **CORS.** The app tries to set bucket CORS automatically at startup
   (`PutBucketCors`, best-effort — logs a warning rather than crashing if
   your MinIO version doesn't support it). If browser uploads fail with a
   CORS error, set it manually once via the MinIO client:
   ```bash
   mc anonymous set-json cors.json myminio/drive-clone
   ```
   with a `cors.json` allowing `GET`/`PUT` from your frontend's origin
   and exposing the `ETag` header.

`MINIO_ENDPOINT` stays internal-only (private network, never needs to be
internet-reachable) — only `MINIO_PUBLIC_URL` needs the NPM setup above.
