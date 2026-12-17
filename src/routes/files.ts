import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { pool } from '../db';
import { config } from '../config';
import { asyncHandler } from '../middleware/asyncHandler';
import { validate } from '../middleware/validate';
import { requireAuth } from '../middleware/auth';
import { uuidParamSchema, folderNameSchema } from '../lib/ids';
import { BadRequestError, ConflictError, HttpError, NotFoundError } from '../middleware/errors';
import { getOwnedFile, getOwnedFolder, getAccessibleFile, isUniqueViolation, serializeFile, type FileRow } from '../lib/dbHelpers';
import {
  buildObjectKey,
  buildThumbnailKey,
  createMultipartUpload,
  presignUploadPart,
  completeMultipartUpload,
  listUploadedParts,
  abortMultipartUpload,
  deleteObject,
  presignDownload,
  getObjectStream,
  putObject,
} from '../storage';
import { generateImageThumbnail, generateVideoThumbnail, acquireThumbnailSlot } from '../lib/thumbnails';
import { logger } from '../logger';

export const filesRouter = Router();

/** Only device folders live directly under "Computers"; nothing else may be put there. */
async function assertNotComputersRoot(folderId: string) {
  const { rows } = await pool.query<{ system: string | null }>('SELECT system FROM folders WHERE id = $1', [folderId]);
  if (rows[0]?.system === 'computers') {
    throw new BadRequestError('Computers only holds one folder per device. Put files inside a device folder.');
  }
}
filesRouter.use(requireAuth);

class PayloadTooLargeError extends HttpError {
  constructor(message = 'File too large') {
    super(413, 'PAYLOAD_TOO_LARGE', message);
  }
}

class VersionConflictError extends HttpError {
  constructor(message = 'This file changed since you last saw it') {
    super(409, 'VERSION_CONFLICT', message);
  }
}

/**
 * Swaps a freshly uploaded object in as the new contents of `originalId`,
 * but only if the original is still at `expectedVersion` and not in the
 * Bin. Otherwise the new object is thrown away and VERSION_CONFLICT is
 * returned, so a sync client can keep both copies instead of one edit
 * silently overwriting another. The version bump and change-feed entry
 * come from the database triggers (migration 009).
 */
async function swapInReplacement(opts: {
  ownerId: string;
  originalId: string;
  expectedVersion: number;
  newKey: string;
  sizeBytes: number;
  mimeType: string | null;
  contentHash: string | null;
  pendingRowId?: string;
}): Promise<FileRow> {
  const client = await pool.connect();
  let replaced: FileRow;
  let oldKeys: (string | null)[] = [];
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<FileRow>(
      'SELECT * FROM files WHERE id = $1 AND owner_id = $2 FOR UPDATE',
      [opts.originalId, opts.ownerId],
    );
    const original = rows[0];
    if (!original || original.deleted_at || original.status !== 'complete' || original.version !== opts.expectedVersion) {
      await client.query('ROLLBACK');
      if (opts.pendingRowId) await pool.query('DELETE FROM files WHERE id = $1', [opts.pendingRowId]);
      await deleteObject(opts.newKey).catch(() => undefined);
      throw new VersionConflictError(
        !original || original.deleted_at
          ? 'The file was deleted or moved to the Bin while you were uploading'
          : `The file changed while you were uploading (now version ${original.version}, expected ${opts.expectedVersion})`,
      );
    }
    oldKeys = [original.storage_key, original.thumbnail_key];
    // Delete the pending row first: it holds the new storage_key, which
    // is UNIQUE, and is about to move onto the original row.
    if (opts.pendingRowId) await client.query('DELETE FROM files WHERE id = $1', [opts.pendingRowId]);
    const upd = await client.query<FileRow>(
      `UPDATE files SET storage_key = $1, size_bytes = $2, mime_type = COALESCE($3, mime_type), content_hash = $4,
              thumbnail_status = 'none', thumbnail_key = NULL, updated_at = now()
       WHERE id = $5 RETURNING *`,
      [opts.newKey, opts.sizeBytes, opts.mimeType, opts.contentHash, original.id],
    );
    await client.query('COMMIT');
    replaced = upd.rows[0]!;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
  // Old bytes go only after the swap is committed; failure here just
  // leaves an orphan object, never a file pointing at nothing.
  for (const key of oldKeys) if (key) await deleteObject(key).catch(() => undefined);
  return replaced;
}

// POST /files/uploads — start an upload. Returns presigned PUT URLs for
// every part; the client uploads parts directly to MinIO.
//   New file:          { folderId, name, sizeBytes, mimeType?, contentHash? }
//   Replace contents:  { replaceFileId, ifVersion, sizeBytes, mimeType?, contentHash }
//     -> only succeeds if the file is still at `ifVersion` (else 409
//        VERSION_CONFLICT), checked again when the upload completes.
//        contentHash is required here: sync clients rely on "a file's
//        hash only changes when its contents do" to tell an edit from a
//        rename, so a replacement must never leave a stale or null hash.
// Empty (0-byte) files are written immediately and come back with
// `completed: true` and the finished file; there's nothing to upload.
const initiateUploadSchema = z
  .object({
    folderId: z.string().uuid('folderId must be a valid UUID').optional(),
    name: folderNameSchema.optional(),
    replaceFileId: z.string().uuid().optional(),
    ifVersion: z.coerce.number().int().positive().optional(),
    sizeBytes: z.coerce.number().int().min(0, 'sizeBytes must not be negative'),
    mimeType: z.string().max(255).optional(),
    contentHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/i, 'contentHash must be a hex SHA-256')
      .transform((v) => v.toLowerCase())
      .optional(),
  })
  .refine((b) => (b.replaceFileId ? b.ifVersion !== undefined : b.folderId !== undefined && b.name !== undefined), {
    message: 'Give folderId and name for a new file, or replaceFileId and ifVersion to replace one',
  })
  .refine((b) => !b.replaceFileId || b.contentHash !== undefined, {
    message: 'contentHash is required when replacing a file',
  });

filesRouter.post(
  '/uploads',
  validate(initiateUploadSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof initiateUploadSchema>;
    const { sizeBytes, mimeType, contentHash } = body;
    const ownerId = req.user!.id;

    if (sizeBytes > config.MAX_UPLOAD_SIZE_BYTES) {
      throw new PayloadTooLargeError(
        `File is ${sizeBytes} bytes, which exceeds the ${config.MAX_UPLOAD_SIZE_BYTES}-byte limit`,
      );
    }

    let folderId: string;
    let name: string;
    let original: FileRow | null = null;
    if (body.replaceFileId) {
      original = await getOwnedFile(pool, body.replaceFileId, ownerId);
      if (original.status !== 'complete') throw new ConflictError('That file is still uploading');
      if (original.version !== body.ifVersion) {
        throw new VersionConflictError(`The file is at version ${original.version}, not ${body.ifVersion}`);
      }
      folderId = original.folder_id;
      name = original.name;
    } else {
      folderId = body.folderId!;
      name = body.name!;
      await getOwnedFolder(pool, folderId, ownerId); // 404s if missing/not-owned
      await assertNotComputersRoot(folderId);
    }

    const fileId = uuidv4();
    const storageKey = buildObjectKey(ownerId, fileId);

    // Empty files: nothing to upload in parts (and multipart needs at
    // least one non-empty part on some S3 implementations), so write the
    // empty object directly and finish now.
    if (sizeBytes === 0) {
      await putObject(storageKey, Buffer.alloc(0), mimeType || 'application/octet-stream');
      if (original) {
        const file = await swapInReplacement({
          ownerId,
          originalId: original.id,
          expectedVersion: original.version,
          newKey: storageKey,
          sizeBytes: 0,
          mimeType: mimeType ?? null,
          contentHash: contentHash ?? null,
        });
        res.status(200).json({ completed: true, file: serializeFile(file), fileId: file.id, parts: [], totalParts: 0 });
        return;
      }
      try {
        const { rows } = await pool.query<FileRow>(
          `INSERT INTO files (id, owner_id, folder_id, name, mime_type, size_bytes, storage_key, status, content_hash)
           VALUES ($1, $2, $3, $4, $5, 0, $6, 'complete', $7) RETURNING *`,
          [fileId, ownerId, folderId, name, mimeType ?? null, storageKey, contentHash ?? null],
        );
        res.status(201).json({ completed: true, file: serializeFile(rows[0]!), fileId, parts: [], totalParts: 0 });
      } catch (err) {
        await deleteObject(storageKey).catch(() => undefined);
        if (isUniqueViolation(err)) throw new ConflictError('A file with this name already exists in this folder');
        throw err;
      }
      return;
    }

    const partSize = config.UPLOAD_PART_SIZE_BYTES;
    const totalParts = Math.max(1, Math.ceil(sizeBytes / partSize));
    if (totalParts > 10000) {
      throw new BadRequestError('File is too large for the configured part size (exceeds 10,000 parts)');
    }

    const uploadId = await createMultipartUpload(storageKey);

    try {
      await pool.query(
        `INSERT INTO files (id, owner_id, folder_id, name, mime_type, size_bytes, storage_key, status, upload_id,
                            part_size_bytes, content_hash, replaces_file_id, replaces_version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9, $10, $11, $12)`,
        [
          fileId,
          ownerId,
          folderId,
          name,
          mimeType ?? null,
          sizeBytes,
          storageKey,
          uploadId,
          partSize,
          contentHash ?? null,
          original?.id ?? null,
          original?.version ?? null,
        ],
      );
    } catch (err: unknown) {
      // Row insert failed (most likely a duplicate name in this folder) —
      // don't leave an orphaned multipart upload sitting in MinIO.
      await abortMultipartUpload(storageKey, uploadId).catch(() => undefined);
      if (isUniqueViolation(err)) {
        throw new ConflictError('A file with this name already exists in this folder');
      }
      throw err;
    }

    const parts = await Promise.all(
      Array.from({ length: totalParts }, (_, i) => i + 1).map(async (partNumber) => ({
        partNumber,
        url: await presignUploadPart(storageKey, uploadId, partNumber),
      })),
    );

    res.status(201).json({
      completed: false,
      fileId,
      uploadId,
      partSize,
      totalParts,
      parts,
      expiresInSeconds: config.PRESIGN_UPLOAD_TTL_SECONDS,
    });
  }),
);

// GET /files/uploads/:id — resume support. Asks MinIO which parts have
// actually landed and returns fresh presigned URLs for whatever's still
// missing, so a client that lost its local progress can pick back up
// without restarting the whole upload.
filesRouter.get(
  '/uploads/:id',
  validate(uuidParamSchema, 'params'),
  asyncHandler(async (req, res) => {
    const { id } = req.params as unknown as z.infer<typeof uuidParamSchema>;
    const file = await getOwnedFile(pool, id, req.user!.id);

    if (file.status !== 'pending' || !file.upload_id || !file.part_size_bytes) {
      throw new NotFoundError('No in-progress upload for this file');
    }

    const partSize = Number(file.part_size_bytes);
    const totalParts = Math.max(1, Math.ceil(Number(file.size_bytes) / partSize));

    const uploaded = await listUploadedParts(file.storage_key!, file.upload_id);
    const uploadedNumbers = new Set(uploaded.map((p) => p.partNumber));
    const missing = Array.from({ length: totalParts }, (_, i) => i + 1).filter((n) => !uploadedNumbers.has(n));

    const freshUrls = await Promise.all(
      missing.map(async (partNumber) => ({
        partNumber,
        url: await presignUploadPart(file.storage_key!, file.upload_id!, partNumber),
      })),
    );

    res.status(200).json({
      fileId: file.id,
      uploadId: file.upload_id,
      partSize,
      totalParts,
      uploadedParts: uploaded,
      missingParts: freshUrls,
      expiresInSeconds: config.PRESIGN_UPLOAD_TTL_SECONDS,
    });
  }),
);

// POST /files/uploads/:id/complete — stitches the uploaded parts into
// the final object. If the client supplies its tracked {partNumber, eTag}
// list, that's used directly. If omitted, falls back to asking MinIO via
// ListParts for the authoritative list — useful when the client doesn't
// trust its own local state after a long gap or a crash.
const completeUploadSchema = z.object({
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().positive(),
        eTag: z.string().min(1),
      }),
    )
    .optional(),
});

filesRouter.post(
  '/uploads/:id/complete',
  validate(uuidParamSchema, 'params'),
  validate(completeUploadSchema),
  asyncHandler(async (req, res) => {
    const { id } = req.params as unknown as z.infer<typeof uuidParamSchema>;
    const { parts: clientParts } = req.body as z.infer<typeof completeUploadSchema>;

    const file = await getOwnedFile(pool, id, req.user!.id);
    if (file.status !== 'pending' || !file.upload_id) {
      throw new NotFoundError('No in-progress upload for this file');
    }

    const partSize = Number(file.part_size_bytes ?? config.UPLOAD_PART_SIZE_BYTES);
    const expectedParts = Math.max(1, Math.ceil(Number(file.size_bytes) / partSize));

    const parts =
      clientParts && clientParts.length > 0 ? clientParts : await listUploadedParts(file.storage_key!, file.upload_id);

    if (parts.length !== expectedParts) {
      throw new BadRequestError(
        `Expected ${expectedParts} uploaded part(s), got ${parts.length}. Use GET /files/uploads/${id} to check what's missing.`,
      );
    }

    await completeMultipartUpload(file.storage_key!, file.upload_id, parts);

    if (file.replaces_file_id) {
      // A replacement: swap the new bytes in as the original file (same
      // id, version + 1), or 409 if it changed meanwhile.
      const replaced = await swapInReplacement({
        ownerId: req.user!.id,
        originalId: file.replaces_file_id,
        expectedVersion: file.replaces_version ?? 0,
        newKey: file.storage_key!,
        sizeBytes: Number(file.size_bytes),
        mimeType: file.mime_type,
        contentHash: file.content_hash,
        pendingRowId: file.id,
      });
      res.status(200).json(serializeFile(replaced));
      return;
    }

    const { rows } = await pool.query<FileRow>(
      `UPDATE files SET status = 'complete', upload_id = NULL, updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [id],
    );
    res.status(200).json(serializeFile(rows[0]!));
  }),
);

// GET /files/:id/download — presigned GET URL for a completed file. The
// actual bytes flow browser-to-MinIO directly, never through this server.
filesRouter.get(
  '/:id/download',
  validate(uuidParamSchema, 'params'),
  asyncHandler(async (req, res) => {
    const { id } = req.params as unknown as z.infer<typeof uuidParamSchema>;
    // Owner OR a valid share (direct on this file, or inherited from an
    // ancestor folder share) — see dbHelpers.ts getAccessibleFile.
    const file = await getAccessibleFile(pool, id, req.user!.id);

    if (file.status !== 'complete' || !file.storage_key) {
      throw new NotFoundError('File is not available for download (upload not complete)');
    }

    const url = await presignDownload(file.storage_key, file.name);
    res.status(200).json({ url, expiresInSeconds: config.PRESIGN_DOWNLOAD_TTL_SECONDS });
  }),
);

// GET /files/:id/thumbnail-url — presigned URL for a small cached
// thumbnail image (images and videos only). Generated on first request
// per file, ever: the source object is fetched from MinIO once, resized
// (sharp for images, a real ffmpeg subprocess for a video frame — not a
// browser-side frame grab, so it works regardless of what codec the
// original video used), the result is stashed in MinIO next to the
// original, and the files row is updated so every later request just
// re-presigns the already-generated object. Same access rule as
// download (owner or a valid share) so a thumbnail is visible anywhere
// the file itself would be.
filesRouter.get(
  '/:id/thumbnail-url',
  validate(uuidParamSchema, 'params'),
  asyncHandler(async (req, res) => {
    const { id } = req.params as unknown as z.infer<typeof uuidParamSchema>;
    const file = await getAccessibleFile(pool, id, req.user!.id);

    if (file.status !== 'complete' || !file.storage_key) {
      res.status(200).json({ url: null, status: 'unavailable' });
      return;
    }

    const mime = file.mime_type ?? '';
    const isImage = mime.startsWith('image/');
    const isVideo = mime.startsWith('video/');
    if (!isImage && !isVideo) {
      res.status(200).json({ url: null, status: 'unsupported' });
      return;
    }

    if (file.thumbnail_status === 'ready' && file.thumbnail_key) {
      const url = await presignDownload(file.thumbnail_key, `${file.name}-thumb.jpg`, { disposition: 'inline' });
      res.status(200).json({ url, status: 'ready' });
      return;
    }

    if (file.thumbnail_status === 'failed') {
      res.status(200).json({ url: null, status: 'failed' });
      return;
    }

    // thumbnail_status === 'none' — generate it now, once. Bounded by
    // acquireThumbnailSlot so at most a couple of these run at once
    // regardless of how many files a folder view requests simultaneously
    // (a full folder of unthumbnailed videos used to fire one generation
    // per visible file in parallel, each streaming a whole video through
    // at once — fine individually, but concurrently it's what maxed out
    // RAM on the NAS the first time this ran against a real library).
    // Any failure here (corrupt file, unsupported codec even for ffmpeg,
    // etc.) is caught and recorded as 'failed' rather than surfacing a
    // 500 — the frontend just falls back to the plain file-type icon.
    const release = await acquireThumbnailSlot();
    try {
      const sourceStream = await getObjectStream(file.storage_key);
      const thumbBuffer = isImage
        ? await generateImageThumbnail(sourceStream)
        : await generateVideoThumbnail(sourceStream, extFromMime(mime));

      const thumbKey = buildThumbnailKey(file.owner_id, file.id);
      await putObject(thumbKey, thumbBuffer, 'image/jpeg');
      await pool.query(`UPDATE files SET thumbnail_status = 'ready', thumbnail_key = $1 WHERE id = $2`, [
        thumbKey,
        file.id,
      ]);

      const url = await presignDownload(thumbKey, `${file.name}-thumb.jpg`, { disposition: 'inline' });
      res.status(200).json({ url, status: 'ready' });
    } catch (err) {
      logger.warn(
        { fileId: file.id, err: err instanceof Error ? err.message : err },
        'Thumbnail generation failed',
      );
      await pool
        .query(`UPDATE files SET thumbnail_status = 'failed' WHERE id = $1`, [file.id])
        .catch(() => undefined);
      res.status(200).json({ url: null, status: 'failed' });
    } finally {
      release();
    }
  }),
);

function extFromMime(mime: string): string {
  const subtype = mime.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin';
  return `.${subtype}`;
}

// GET /files/storage — aggregate bytes used by the current user's
// completed files. No quota/cap concept exists yet, so this is purely
// informational (a real number, not a fake "X of Y GB" that implies a
// limit we don't actually enforce). Pending uploads are excluded since
// their bytes aren't durably stored as a finished object yet.
filesRouter.get(
  '/storage',
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query<{ total: string }>(
      `SELECT COALESCE(SUM(size_bytes), 0) AS total FROM files WHERE owner_id = $1 AND status = 'complete'`,
      [req.user!.id],
    );
    res.status(200).json({ usedBytes: Number(rows[0]!.total) });
  }),
);

// PATCH /files/:id — rename and/or move to a different folder.
const patchFileSchema = z
  .object({
    name: folderNameSchema.optional(),
    folderId: z.string().uuid('folderId must be a valid UUID').optional(),
  })
  .refine((body) => body.name !== undefined || body.folderId !== undefined, {
    message: 'At least one of name or folderId must be provided',
  });

filesRouter.patch(
  '/:id',
  validate(uuidParamSchema, 'params'),
  validate(patchFileSchema),
  asyncHandler(async (req, res) => {
    const { id } = req.params as unknown as z.infer<typeof uuidParamSchema>;
    const { name, folderId } = req.body as z.infer<typeof patchFileSchema>;

    const file = await getOwnedFile(pool, id, req.user!.id);

    let newFolderId = file.folder_id;
    if (folderId !== undefined) {
      await getOwnedFolder(pool, folderId, req.user!.id); // 404s if missing/not-owned
      await assertNotComputersRoot(folderId);
      newFolderId = folderId;
    }
    const newName = name ?? file.name;

    try {
      const { rows } = await pool.query<FileRow>(
        `UPDATE files SET name = $1, folder_id = $2, updated_at = now()
         WHERE id = $3
         RETURNING *`,
        [newName, newFolderId, id],
      );
      res.status(200).json(serializeFile(rows[0]!));
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        throw new ConflictError('A file with this name already exists in the destination folder');
      }
      throw err;
    }
  }),
);

// DELETE /files/:id — a still-pending upload has no finished object to
// preserve, so it's always removed outright (abort + row delete), same
// as before. A completed file's first DELETE moves it to the Bin
// instead of touching MinIO. Calling DELETE again on an already-trashed
// file is what actually deletes the object and the row for good.
filesRouter.delete(
  '/:id',
  validate(uuidParamSchema, 'params'),
  asyncHandler(async (req, res) => {
    const { id } = req.params as unknown as z.infer<typeof uuidParamSchema>;
    const file = await getOwnedFile(pool, id, req.user!.id, { includeTrashed: true });

    if (file.status === 'pending') {
      if (file.upload_id && file.storage_key) {
        await abortMultipartUpload(file.storage_key, file.upload_id).catch((err) => {
          if (!(err instanceof Error) || !/NoSuchUpload/i.test(err.message)) throw err;
        });
      }
      await pool.query('DELETE FROM files WHERE id = $1', [id]);
      res.status(204).send();
      return;
    }

    if (!file.deleted_at) {
      await pool.query('UPDATE files SET deleted_at = now() WHERE id = $1', [id]);
      res.status(204).send();
      return;
    }

    if (file.storage_key) {
      await deleteObject(file.storage_key);
    }
    if (file.thumbnail_key) {
      await deleteObject(file.thumbnail_key).catch(() => undefined);
    }
    await pool.query('DELETE FROM files WHERE id = $1', [id]);
    res.status(204).send();
  }),
);

// POST /files/:id/restore — undoes a soft-delete. The containing folder
// must not itself be trashed (restore that first) — trying to browse
// into a trashed folder already 404s everywhere else, so a file
// restored into one would be unreachable anyway.
filesRouter.post(
  '/:id/restore',
  validate(uuidParamSchema, 'params'),
  asyncHandler(async (req, res) => {
    const { id } = req.params as unknown as z.infer<typeof uuidParamSchema>;
    const file = await getOwnedFile(pool, id, req.user!.id, { includeTrashed: true });
    if (!file.deleted_at) {
      throw new BadRequestError('This file is not in the Bin');
    }

    const folder = await getOwnedFolder(pool, file.folder_id, req.user!.id, { includeTrashed: true });
    if (folder.deleted_at) {
      throw new ConflictError('The containing folder is also in the Bin — restore that first');
    }

    try {
      const { rows } = await pool.query<FileRow>(
        'UPDATE files SET deleted_at = NULL WHERE id = $1 RETURNING *',
        [id],
      );
      res.status(200).json(serializeFile(rows[0]!));
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictError('A file with this name already exists in the destination — rename it first');
      }
      throw err;
    }
  }),
);
