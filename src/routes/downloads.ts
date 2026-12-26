import { randomBytes } from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { asyncHandler } from '../middleware/asyncHandler';
import { requireAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { BadRequestError, NotFoundError } from '../middleware/errors';
import { getAccessibleFile, getAccessibleFolder } from '../lib/dbHelpers';
import { streamZip, type ZipEntry } from '../lib/zipStream';

/**
 * Download folders, or any mix of files and folders, as one .zip.
 *
 *   POST /downloads/zip {folderIds, fileIds}  (signed in) -> {url}
 *   GET  /downloads/zip/:ticket                -> the zip, streamed
 *
 * Two steps because the browser has to *navigate* to the zip (so it can
 * stream straight to disk, whatever the size), and a navigation can't
 * carry the Authorization header. The ticket is a random one-off
 * credential, valid for 10 minutes, kept in memory: losing them on a
 * restart only means clicking Download again. Access is checked when the
 * ticket is made and again when it's used (a share may have been revoked).
 */
export const downloadsRouter = Router();

const TICKET_TTL_MS = 10 * 60 * 1000;
const MAX_TICKETS = 1000;
const MAX_ITEMS = 1000;

interface Ticket {
  userId: string;
  folderIds: string[];
  fileIds: string[];
  fileName: string;
  expires: number;
}
const tickets = new Map<string, Ticket>();

function sweep(now = Date.now()) {
  for (const [k, t] of tickets) if (t.expires < now) tickets.delete(k);
  // Still full of live tickets: drop the oldest.
  while (tickets.size >= MAX_TICKETS) tickets.delete(tickets.keys().next().value!);
}

const zipBody = z
  .object({
    folderIds: z.array(z.string().uuid()).max(MAX_ITEMS).default([]),
    fileIds: z.array(z.string().uuid()).max(MAX_ITEMS).default([]),
  })
  .refine((b) => b.folderIds.length + b.fileIds.length > 0, { message: 'Pick at least one file or folder' });

/** Zip-safe name: no slashes (they'd become folders inside the zip). */
const safe = (name: string) => name.replace(/[\\/]/g, '_');

/** Every live, finished file under a folder, with its path inside it ("" or "sub/dir/"). */
async function filesUnder(folderId: string) {
  const { rows } = await pool.query<{ id: string; name: string; size_bytes: string; storage_key: string; updated_at: Date; path: string }>(
    `WITH RECURSIVE tree AS (
       SELECT id, ''::text AS path FROM folders WHERE id = $1
       UNION ALL
       SELECT f.id, t.path || f.name || '/' FROM folders f
       JOIN tree t ON f.parent_id = t.id
       WHERE f.deleted_at IS NULL
     )
     SELECT fi.id, fi.name, fi.size_bytes, fi.storage_key, fi.updated_at, t.path
     FROM files fi JOIN tree t ON fi.folder_id = t.id
     WHERE fi.deleted_at IS NULL AND fi.status = 'complete' AND fi.storage_key IS NOT NULL
       AND fi.replaces_file_id IS NULL
     ORDER BY t.path, fi.name`,
    [folderId],
  );
  return rows;
}

/** Every live subfolder under a folder, as paths ("sub/", "sub/dir/"), so empty ones survive too. */
async function foldersUnder(folderId: string) {
  const { rows } = await pool.query<{ path: string }>(
    `WITH RECURSIVE tree AS (
       SELECT id, ''::text AS path FROM folders WHERE id = $1
       UNION ALL
       SELECT f.id, t.path || f.name || '/' FROM folders f
       JOIN tree t ON f.parent_id = t.id
       WHERE f.deleted_at IS NULL
     )
     SELECT path FROM tree WHERE path <> '' ORDER BY path`,
    [folderId],
  );
  return rows.map((r) => r.path);
}

/**
 * POST /downloads/manifest {folderIds, fileIds} -> what to write when
 * saving as a normal folder (browsers that can write to a folder the user
 * picks). Paths are relative to that folder; each file is then fetched
 * with GET /files/:id/download like any single download.
 */
downloadsRouter.post(
  '/manifest',
  requireAuth,
  validate(zipBody),
  asyncHandler(async (req, res) => {
    const { folderIds, fileIds } = req.body as z.infer<typeof zipBody>;
    const userId = req.user!.id;
    const folders = await Promise.all([...new Set(folderIds)].map((id) => getAccessibleFolder(pool, id, userId)));
    const files = await Promise.all([...new Set(fileIds)].map((id) => getAccessibleFile(pool, id, userId)));
    const dirs: string[] = [];
    const entries: { path: string; fileId: string; sizeBytes: number }[] = [];
    for (const folder of folders) {
      const top = `${safe(folder.is_root ? 'My Drive' : folder.name)}/`;
      dirs.push(top, ...(await foldersUnder(folder.id)).map((p) => top + p));
      for (const r of await filesUnder(folder.id)) entries.push({ path: `${top}${r.path}${safe(r.name)}`, fileId: r.id, sizeBytes: Number(r.size_bytes) });
    }
    for (const f of files) {
      if (f.status === 'complete' && f.storage_key) entries.push({ path: safe(f.name), fileId: f.id, sizeBytes: Number(f.size_bytes) });
    }
    res.status(200).json({ dirs, files: entries, totalBytes: entries.reduce((n, e) => n + e.sizeBytes, 0) });
  }),
);

downloadsRouter.post(
  '/zip',
  requireAuth,
  validate(zipBody),
  asyncHandler(async (req, res) => {
    const { folderIds, fileIds } = req.body as z.infer<typeof zipBody>;
    const userId = req.user!.id;
    const folders = await Promise.all([...new Set(folderIds)].map((id) => getAccessibleFolder(pool, id, userId)));
    const files = await Promise.all([...new Set(fileIds)].map((id) => getAccessibleFile(pool, id, userId)));
    if (files.some((f) => f.status !== 'complete')) throw new BadRequestError('A file is still uploading');

    // One folder: "Photos.zip". Anything else: named after the folder the
    // items are in, like Google Drive does.
    let fileName: string;
    const [only] = folders;
    if (only && folders.length === 1 && files.length === 0) {
      fileName = `${safe(only.is_root ? 'My Drive' : only.name)}.zip`;
    } else {
      const parents = new Set([...folders.map((f) => f.parent_id), ...files.map((f) => f.folder_id)]);
      const parentId = parents.size === 1 ? [...parents][0] : null;
      const parent = parentId ? await getAccessibleFolder(pool, parentId, userId).catch(() => null) : null;
      fileName = `${safe(parent && !parent.is_root ? parent.name : 'Download')}.zip`;
    }

    sweep();
    const ticket = randomBytes(24).toString('base64url');
    tickets.set(ticket, {
      userId,
      folderIds: folders.map((f) => f.id),
      fileIds: files.map((f) => f.id),
      fileName,
      expires: Date.now() + TICKET_TTL_MS,
    });
    res.status(201).json({ url: `/downloads/zip/${ticket}`, fileName, expiresInSeconds: TICKET_TTL_MS / 1000 });
  }),
);

downloadsRouter.get(
  '/zip/:ticket',
  validate(z.object({ ticket: z.string().regex(/^[\w-]{20,64}$/) }), 'params'),
  asyncHandler(async (req, res) => {
    const { ticket } = req.params as { ticket: string };
    const t = tickets.get(ticket);
    if (!t || t.expires < Date.now()) {
      tickets.delete(ticket);
      throw new NotFoundError('This download link has expired. Click Download again.');
    }
    const folders = await Promise.all(t.folderIds.map((id) => getAccessibleFolder(pool, id, t.userId)));
    const files = await Promise.all(t.fileIds.map((id) => getAccessibleFile(pool, id, t.userId)));

    const entries: ZipEntry[] = [];
    const single = folders.length === 1 && files.length === 0;
    for (const folder of folders) {
      const rows = await filesUnder(folder.id);
      const top = single ? t.fileName.replace(/\.zip$/, '') : safe(folder.name);
      entries.push({ zipPath: `${top}/`, dir: true });
      for (const d of await foldersUnder(folder.id)) entries.push({ zipPath: `${top}/${d}`, dir: true });
      for (const r of rows) entries.push({ zipPath: `${top}/${r.path}${safe(r.name)}`, storageKey: r.storage_key, updatedAt: r.updated_at });
    }
    for (const f of files) {
      if (f.status === 'complete' && f.storage_key) entries.push({ zipPath: safe(f.name), storageKey: f.storage_key, updatedAt: f.updated_at });
    }
    await streamZip(res, t.fileName, entries, () => req.destroyed);
  }),
);
