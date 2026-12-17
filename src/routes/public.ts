import { Router, type Response } from 'express';
import archiver from 'archiver';
import { z } from 'zod';
import { pool } from '../db';
import { logger } from '../logger';
import { asyncHandler } from '../middleware/asyncHandler';
import { validate } from '../middleware/validate';
import { NotFoundError } from '../middleware/errors';
import { getObjectStream, presignDownload } from '../storage';
import {
  isSameOrAncestor,
  serializeFile,
  serializeFolder,
  type FileRow,
  type FolderRow,
} from '../lib/dbHelpers';
import { bumpDownloadCount, ownerBrand, resolveLink, type LinkRow } from '../lib/shareLinks';

// No requireAuth on this router: that's the entire point. Anyone with a
// link token gets read-only access to exactly the one file, or the one
// folder subtree, that link was made for. Mounted at /public in app.ts.
//
//   GET /public/:token              raw: a file streams inline (embeds keep
//                                   working); a folder bounces to /s/:token
//   GET /public/:token/info         JSON for the /s/:token download page
//   GET /public/:token/download     download (file link, or ?file= inside
//                                   a folder link)
//   GET /public/:token/zip          a folder (or ?folder= subfolder) as .zip
export const publicRouter = Router();

const tokenParamSchema = z.object({ token: z.string().min(1).max(200) });
const optionalUuid = z.string().uuid().optional();

const NOT_FOUND = 'This link is invalid or has been turned off';

async function liveFile(id: string): Promise<FileRow> {
  const { rows } = await pool.query<FileRow>('SELECT * FROM files WHERE id = $1 AND deleted_at IS NULL', [id]);
  const file = rows[0];
  if (!file || file.status !== 'complete' || !file.storage_key) throw new NotFoundError(NOT_FOUND);
  return file;
}

async function liveFolder(id: string): Promise<FolderRow> {
  const { rows } = await pool.query<FolderRow>('SELECT * FROM folders WHERE id = $1 AND deleted_at IS NULL', [id]);
  if (!rows[0]) throw new NotFoundError(NOT_FOUND);
  return rows[0];
}

/** A folder inside a folder link: must be the shared folder or below it. */
async function folderWithinLink(link: LinkRow, folderId: string | undefined): Promise<FolderRow> {
  const id = folderId ?? link.folder_id!;
  // isSameOrAncestor(a, b): is `a` the same as, or an ancestor of, `b`.
  if (id !== link.folder_id && !(await isSameOrAncestor(pool, link.folder_id!, id))) {
    throw new NotFoundError('Not found in this shared folder');
  }
  return liveFolder(id);
}

/** Strip internal ids the public page has no use for. */
function publicFile(f: FileRow) {
  const { id, name, mimeType, sizeBytes, updatedAt } = serializeFile(f);
  return { id, name, mimeType, sizeBytes, updatedAt };
}

function publicFolder(f: FolderRow) {
  const { id, name, updatedAt, icon, color } = serializeFolder(f);
  return { id, name, updatedAt, icon, color };
}

/** attachment header that survives non-ASCII names (RFC 6266 / 5987). */
function contentDisposition(name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, "'");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

publicRouter.get(
  '/:token',
  validate(tokenParamSchema, 'params'),
  asyncHandler(async (req, res) => {
    const { token } = req.params as unknown as z.infer<typeof tokenParamSchema>;
    const link = await resolveLink(pool, token);
    if (link.folder_id) {
      await liveFolder(link.folder_id);
      res.redirect(302, `/s/${encodeURIComponent(token)}`);
      return;
    }
    const file = await liveFile(link.file_id!);
    // 'inline' so an <img>/<iframe>/<video> pointed at this renders it.
    const url = await presignDownload(file.storage_key!, file.name, { disposition: 'inline' });
    res.redirect(302, url);
  }),
);

publicRouter.get(
  '/:token/info',
  validate(tokenParamSchema, 'params'),
  asyncHandler(async (req, res) => {
    const { token } = req.params as unknown as z.infer<typeof tokenParamSchema>;
    const folderParam = optionalUuid.safeParse(req.query.folder);
    if (!folderParam.success) throw new NotFoundError('Not found in this shared folder');

    const link = await resolveLink(pool, token);
    const brand = await ownerBrand(pool, link.owner_id);
    const meta = {
      expiresAt: link.expires_at ? link.expires_at.toISOString() : null,
      downloadCount: link.download_count,
    };

    if (link.file_id) {
      const file = await liveFile(link.file_id);
      res.status(200).json({ kind: 'file', brand, link: meta, file: publicFile(file) });
      return;
    }

    const folder = await folderWithinLink(link, folderParam.data);
    const [subfolders, files, chain, totals] = await Promise.all([
      pool.query<FolderRow>(
        'SELECT * FROM folders WHERE parent_id = $1 AND deleted_at IS NULL ORDER BY name',
        [folder.id],
      ),
      pool.query<FileRow>(
        `SELECT * FROM files WHERE folder_id = $1 AND deleted_at IS NULL AND status = 'complete' ORDER BY name`,
        [folder.id],
      ),
      // Breadcrumb from the shared folder down to here; never above it.
      pool.query<{ id: string; name: string }>(
        `WITH RECURSIVE chain AS (
           SELECT id, name, parent_id, 0 AS depth FROM folders WHERE id = $1
           UNION ALL
           SELECT f.id, f.name, f.parent_id, c.depth + 1 FROM folders f
           JOIN chain c ON f.id = c.parent_id
           WHERE c.id <> $2
         )
         SELECT id, name FROM chain ORDER BY depth DESC`,
        [folder.id, link.folder_id],
      ),
      // Size/count of everything under this folder, for "Download all".
      pool.query<{ n: number; bytes: string | null }>(
        `WITH RECURSIVE tree AS (
           SELECT id FROM folders WHERE id = $1
           UNION ALL
           SELECT f.id FROM folders f JOIN tree t ON f.parent_id = t.id WHERE f.deleted_at IS NULL
         )
         SELECT count(*)::int AS n, sum(fi.size_bytes)::text AS bytes
         FROM files fi JOIN tree t ON fi.folder_id = t.id
         WHERE fi.deleted_at IS NULL AND fi.status = 'complete'`,
        [folder.id],
      ),
    ]);

    res.status(200).json({
      kind: 'folder',
      brand,
      link: meta,
      folder: {
        ...publicFolder(folder),
        path: chain.rows,
        subfolders: subfolders.rows.map(publicFolder),
        files: files.rows.map(publicFile),
        totalFiles: totals.rows[0]?.n ?? 0,
        totalBytes: Number(totals.rows[0]?.bytes ?? 0),
      },
    });
  }),
);

publicRouter.get(
  '/:token/download',
  validate(tokenParamSchema, 'params'),
  asyncHandler(async (req, res) => {
    const { token } = req.params as unknown as z.infer<typeof tokenParamSchema>;
    const fileParam = optionalUuid.safeParse(req.query.file);
    if (!fileParam.success) throw new NotFoundError(NOT_FOUND);

    const link = await resolveLink(pool, token);
    let file: FileRow;
    if (link.file_id) {
      file = await liveFile(link.file_id);
    } else {
      if (!fileParam.data) throw new NotFoundError('Pick a file to download');
      file = await liveFile(fileParam.data);
      await folderWithinLink(link, file.folder_id);
    }
    await bumpDownloadCount(pool, link.id);
    const url = await presignDownload(file.storage_key!, file.name, { disposition: 'attachment' });
    res.redirect(302, url);
  }),
);

publicRouter.get(
  '/:token/zip',
  validate(tokenParamSchema, 'params'),
  asyncHandler(async (req, res) => {
    const { token } = req.params as unknown as z.infer<typeof tokenParamSchema>;
    const folderParam = optionalUuid.safeParse(req.query.folder);
    if (!folderParam.success) throw new NotFoundError('Not found in this shared folder');

    const link = await resolveLink(pool, token);
    if (!link.folder_id) throw new NotFoundError('Only folder links can be downloaded as a zip');
    const folder = await folderWithinLink(link, folderParam.data);

    // Every live file under the folder, with its path relative to it.
    const { rows: entries } = await pool.query<{ name: string; storage_key: string; updated_at: Date; path: string }>(
      `WITH RECURSIVE tree AS (
         SELECT id, ''::text AS path FROM folders WHERE id = $1
         UNION ALL
         SELECT f.id, t.path || f.name || '/' FROM folders f
         JOIN tree t ON f.parent_id = t.id
         WHERE f.deleted_at IS NULL
       )
       SELECT fi.name, fi.storage_key, fi.updated_at, t.path
       FROM files fi JOIN tree t ON fi.folder_id = t.id
       WHERE fi.deleted_at IS NULL AND fi.status = 'complete' AND fi.storage_key IS NOT NULL
       ORDER BY t.path, fi.name`,
      [folder.id],
    );

    await bumpDownloadCount(pool, link.id);
    await streamZip(res, folder.name, entries, () => req.destroyed);
  }),
);

/**
 * Streams a zip straight from MinIO to the client: nothing is buffered
 * on disk or held in memory beyond one object's in-flight chunk. Entries
 * are stored, not deflated (modpacks, photos and video are already
 * compressed; deflating them just burns NAS CPU for ~0% gain), and
 * appended one at a time so a 500-file folder doesn't open 500 MinIO
 * connections at once. ZIP64 kicks in automatically past 4 GB.
 */
async function streamZip(
  res: Response,
  rootName: string,
  entries: { name: string; storage_key: string; updated_at: Date; path: string }[],
  clientGone: () => boolean,
) {
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', contentDisposition(`${rootName}.zip`));
  res.setHeader('Cache-Control', 'no-store');

  const archive = archiver('zip', { store: true });
  let failed = false;
  archive.on('warning', (err) => logger.warn({ err }, 'zip warning'));
  archive.on('error', (err) => {
    failed = true;
    logger.error({ err }, 'zip stream failed');
    res.destroy(err);
  });
  res.on('close', () => {
    if (!res.writableFinished) archive.abort();
  });
  archive.pipe(res);

  for (const entry of entries) {
    if (failed || clientGone()) return;
    const body = await getObjectStream(entry.storage_key);
    const consumed = new Promise<void>((resolve) => {
      const done = () => {
        // Client went away mid-file: don't leave the MinIO stream open.
        if (!res.writableFinished && res.destroyed) body.destroy();
        archive.off('entry', done);
        archive.off('error', done);
        res.off('close', done);
        resolve();
      };
      archive.on('entry', done);
      archive.on('error', done);
      res.on('close', done);
    });
    archive.append(body, { name: `${rootName}/${entry.path}${entry.name}`, date: entry.updated_at });
    await consumed;
  }
  if (!failed && !clientGone()) await archive.finalize();
}
