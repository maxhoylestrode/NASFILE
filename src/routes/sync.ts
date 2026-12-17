import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { asyncHandler } from '../middleware/asyncHandler';
import { validate } from '../middleware/validate';
import { requireAuth } from '../middleware/auth';
import { BadRequestError } from '../middleware/errors';
import {
  getOwnedFolder,
  isUniqueViolation,
  serializeFile,
  serializeFolder,
  type FileRow,
  type FolderRow,
  type Queryable,
} from '../lib/dbHelpers';
import { waitForChange } from '../lib/syncNotify';

/**
 * Sync API for desktop clients (and anything else that wants to mirror
 * a drive). Scoped to the caller's own files; things shared *with* you
 * aren't part of your sync.
 *
 * The model:
 *   1. GET /sync/snapshot?folderId=  -> every folder/file under a folder
 *      plus a `cursor`, read in one consistent database snapshot.
 *   2. GET /sync/changes?cursor=N&wait=30 -> what changed since N (latest
 *      state of each changed item, or `deleted`), and the new cursor. With
 *      `wait`, the request is held open until something changes (or the
 *      wait runs out), so clients hear about edits within moments
 *      without hammering the server.
 *   3. If a response says `reset: true`, history the client needed was
 *      pruned: take a new snapshot.
 *
 * Every file and folder carries a `version` that goes up on any change a
 * client cares about (content, name, location, Bin). Uploads can replace
 * a file "only if it's still version N" (see POST /files/uploads).
 */
export const syncRouter = Router();
syncRouter.use(requireAuth);

const MAX_WAIT_SECONDS = 30;

async function latestSeq(client: Queryable, ownerId: string): Promise<number> {
  const { rows } = await client.query<{ seq: string | null }>(
    'SELECT max(seq)::text AS seq FROM sync_changes WHERE owner_id = $1',
    [ownerId],
  );
  return Number(rows[0]?.seq ?? 0);
}

async function prunedThrough(): Promise<number> {
  const { rows } = await pool.query<{ p: string }>('SELECT pruned_through::text AS p FROM sync_meta WHERE id = 1');
  return Number(rows[0]?.p ?? 0);
}

// ---------------------------------------------------------------------
// GET /sync/changes?cursor=&limit=&wait=
// ---------------------------------------------------------------------
const changesQuerySchema = z.object({
  cursor: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
  wait: z.coerce.number().int().min(0).max(MAX_WAIT_SECONDS).default(0),
});

type ChangeEntry =
  | { type: 'folder'; id: string; seq: number; deleted: false; folder: ReturnType<typeof serializeFolder> }
  | { type: 'file'; id: string; seq: number; deleted: false; file: ReturnType<typeof serializeFile> }
  | { type: 'folder' | 'file'; id: string; seq: number; deleted: true };

async function readChanges(ownerId: string, cursor: number, limit: number) {
  // One row per changed item, at its latest seq. Paging by that seq is
  // safe: an item that changes again later simply reappears further on.
  const { rows } = await pool.query<{ item_type: 'file' | 'folder'; item_id: string; seq: string }>(
    `SELECT item_type, item_id, max(seq)::text AS seq FROM sync_changes
     WHERE owner_id = $1 AND seq > $2
     GROUP BY item_type, item_id
     ORDER BY max(seq)
     LIMIT $3`,
    [ownerId, cursor, limit + 1],
  );
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  if (page.length === 0) return { changes: [] as ChangeEntry[], cursor, hasMore: false };

  const folderIds = page.filter((r) => r.item_type === 'folder').map((r) => r.item_id);
  const fileIds = page.filter((r) => r.item_type === 'file').map((r) => r.item_id);
  const [folders, files] = await Promise.all([
    folderIds.length
      ? pool.query<FolderRow>('SELECT * FROM folders WHERE id = ANY($1::uuid[]) AND owner_id = $2', [folderIds, ownerId])
      : { rows: [] as FolderRow[] },
    fileIds.length
      ? pool.query<FileRow>('SELECT * FROM files WHERE id = ANY($1::uuid[]) AND owner_id = $2', [fileIds, ownerId])
      : { rows: [] as FileRow[] },
  ]);
  const folderById = new Map(folders.rows.map((f) => [f.id, f]));
  const fileById = new Map(files.rows.map((f) => [f.id, f]));

  const changes: ChangeEntry[] = [];
  for (const r of page) {
    const seq = Number(r.seq);
    if (r.item_type === 'folder') {
      const f = folderById.get(r.item_id);
      if (f && !f.deleted_at) changes.push({ type: 'folder', id: f.id, seq, deleted: false, folder: serializeFolder(f) });
      else changes.push({ type: 'folder', id: r.item_id, seq, deleted: true });
    } else {
      const f = fileById.get(r.item_id);
      // A file still uploading doesn't exist yet as far as sync goes; it
      // shows up when its upload completes (which logs another change).
      if (f && f.status === 'pending' && !f.deleted_at) continue;
      if (f && !f.deleted_at) changes.push({ type: 'file', id: f.id, seq, deleted: false, file: serializeFile(f) });
      else changes.push({ type: 'file', id: r.item_id, seq, deleted: true });
    }
  }
  return { changes, cursor: Number(page[page.length - 1]!.seq), hasMore };
}

syncRouter.get(
  '/changes',
  validate(changesQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const { cursor, limit, wait } = req.query as unknown as z.infer<typeof changesQuerySchema>;
    const ownerId = req.user!.id;

    if (cursor > 0 && cursor < (await prunedThrough())) {
      res.status(200).json({ reset: true, changes: [], cursor: 0, hasMore: false });
      return;
    }

    let result = await readChanges(ownerId, cursor, limit);
    if (result.changes.length === 0 && !result.hasMore && wait > 0 && result.cursor === cursor) {
      let gone = false;
      const abortHandlers: (() => void)[] = [];
      req.on('close', () => {
        gone = true;
        abortHandlers.forEach((fn) => fn());
      });
      await waitForChange(ownerId, wait * 1000, { aborted: gone, onAbort: (fn) => abortHandlers.push(fn) });
      if (gone) return;
      result = await readChanges(ownerId, cursor, limit);
    }
    res.status(200).json({ reset: false, ...result });
  }),
);

// ---------------------------------------------------------------------
// GET /sync/snapshot?folderId=   (default: your whole drive)
// ---------------------------------------------------------------------
syncRouter.get(
  '/snapshot',
  validate(z.object({ folderId: z.string().uuid().optional() }), 'query'),
  asyncHandler(async (req, res) => {
    const { folderId } = req.query as { folderId?: string };
    const ownerId = req.user!.id;
    if (folderId) await getOwnedFolder(pool, folderId, ownerId);

    // One REPEATABLE READ transaction: the cursor and the listing are
    // the same moment in time, so replaying changes after `cursor` on
    // top of this snapshot is exact.
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const cursor = await latestSeq(client, ownerId);
      const tree = folderId
        ? `WITH RECURSIVE tree AS (
             SELECT id FROM folders WHERE id = $2 AND owner_id = $1 AND deleted_at IS NULL
             UNION ALL
             SELECT f.id FROM folders f JOIN tree t ON f.parent_id = t.id WHERE f.deleted_at IS NULL
           )`
        : `WITH tree AS (SELECT id FROM folders WHERE owner_id = $1 AND deleted_at IS NULL)`;
      const params = folderId ? [ownerId, folderId] : [ownerId];
      const folders = await client.query<FolderRow>(
        `${tree} SELECT f.* FROM folders f JOIN tree t ON t.id = f.id ORDER BY f.created_at`,
        params,
      );
      const files = await client.query<FileRow>(
        `${tree} SELECT fi.* FROM files fi JOIN tree t ON t.id = fi.folder_id
         WHERE fi.deleted_at IS NULL AND fi.status = 'complete' AND fi.replaces_file_id IS NULL
         ORDER BY fi.created_at`,
        params,
      );
      await client.query('COMMIT');
      res.status(200).json({
        cursor,
        folderId: folderId ?? null,
        folders: folders.rows.map(serializeFolder),
        files: files.rows.map(serializeFile),
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }),
);

// ---------------------------------------------------------------------
// "My Computers"
// ---------------------------------------------------------------------

async function computersRoot(ownerId: string, create: boolean): Promise<FolderRow | null> {
  const { rows } = await pool.query<FolderRow>(
    `SELECT * FROM folders WHERE owner_id = $1 AND system = 'computers'`,
    [ownerId],
  );
  if (rows[0] || !create) return rows[0] ?? null;
  try {
    const ins = await pool.query<FolderRow>(
      `INSERT INTO folders (owner_id, parent_id, name, system) VALUES ($1, NULL, 'Computers', 'computers') RETURNING *`,
      [ownerId],
    );
    return ins.rows[0]!;
  } catch (err) {
    if (!isUniqueViolation(err)) throw err; // raced another device: use theirs
    return computersRoot(ownerId, false);
  }
}

// GET /sync/roots -> where a client can start browsing your drive: your
// root ("My Drive") and the Computers folder (null until a device made it).
// Lets a desktop app offer "sync a folder from your drive" without a
// browser session.
syncRouter.get(
  '/roots',
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query<{ id: string }>(
      'SELECT id FROM folders WHERE owner_id = $1 AND is_root = true',
      [req.user!.id],
    );
    const computers = await computersRoot(req.user!.id, false);
    res.status(200).json({ rootFolderId: rows[0]?.id ?? null, computersFolderId: computers?.id ?? null });
  }),
);

// GET /sync/computers -> the Computers folder id (null until a device has used it).
syncRouter.get(
  '/computers',
  asyncHandler(async (req, res) => {
    const root = await computersRoot(req.user!.id, false);
    res.status(200).json({ folderId: root?.id ?? null });
  }),
);

// POST /sync/device-folder -> this device's own folder under Computers,
// created on first call and reused after. Device tokens only.
syncRouter.post(
  '/device-folder',
  asyncHandler(async (req, res) => {
    if (!req.deviceId) throw new BadRequestError('Only a signed-in device has its own folder');
    const ownerId = req.user!.id;
    const root = (await computersRoot(ownerId, true))!;

    const existing = await pool.query<FolderRow>(
      `SELECT * FROM folders WHERE owner_id = $1 AND device_id = $2 AND deleted_at IS NULL`,
      [ownerId, req.deviceId],
    );
    if (existing.rows[0]) {
      res.status(200).json({ computersFolderId: root.id, folder: serializeFolder(existing.rows[0]) });
      return;
    }

    const { rows: dev } = await pool.query<{ name: string }>('SELECT name FROM devices WHERE id = $1', [req.deviceId]);
    const base = dev[0]?.name ?? 'Computer';
    // Two computers both called "Laptop" become "Laptop" and "Laptop (2)".
    for (let n = 1; n <= 50; n++) {
      const name = n === 1 ? base : `${base} (${n})`;
      try {
        const { rows } = await pool.query<FolderRow>(
          `INSERT INTO folders (owner_id, parent_id, name, device_id) VALUES ($1, $2, $3, $4) RETURNING *`,
          [ownerId, root.id, name, req.deviceId],
        );
        res.status(201).json({ computersFolderId: root.id, folder: serializeFolder(rows[0]!) });
        return;
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
    throw new Error('Could not name the device folder');
  }),
);
