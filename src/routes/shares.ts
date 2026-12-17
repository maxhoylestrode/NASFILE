import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { asyncHandler } from '../middleware/asyncHandler';
import { validate } from '../middleware/validate';
import { requireAuth } from '../middleware/auth';
import { uuidParamSchema } from '../lib/ids';
import { BadRequestError, ConflictError, NotFoundError } from '../middleware/errors';
import {
  getOwnedFolder,
  getOwnedFile,
  isUniqueViolation,
  serializeFolder,
  serializeFile,
  type FolderRow,
  type FileRow,
} from '../lib/dbHelpers';
import { generateShareToken, hashShareToken } from '../lib/shareToken';
import { serializeLink, type LinkRow } from '../lib/shareLinks';

export const sharesRouter = Router();
sharesRouter.use(requireAuth);

// POST /shares — share a folder or file you own with another invited
// user on this instance. View/download only — there's no in-app editor,
// so no write permission level exists to grant.
const createShareSchema = z.object({
  resourceType: z.enum(['folder', 'file']),
  resourceId: z.string().uuid('resourceId must be a valid UUID'),
  email: z.string().email().toLowerCase().trim(),
});

sharesRouter.post(
  '/',
  validate(createShareSchema),
  asyncHandler(async (req, res) => {
    const { resourceType, resourceId, email } = req.body as z.infer<typeof createShareSchema>;

    // Ownership check is strict (getOwnedFolder/getOwnedFile, not the
    // shared-access variant) — you can only share things you own
    // yourself, not re-share something already shared with you.
    if (resourceType === 'folder') {
      await getOwnedFolder(pool, resourceId, req.user!.id);
    } else {
      await getOwnedFile(pool, resourceId, req.user!.id);
    }

    const { rows: targetRows } = await pool.query<{ id: string; email: string }>(
      'SELECT id, email FROM users WHERE email = $1',
      [email],
    );
    const target = targetRows[0];
    if (!target) {
      throw new NotFoundError('No user with that email');
    }
    if (target.id === req.user!.id) {
      throw new BadRequestError('You already have access to your own files');
    }

    try {
      const { rows } = await pool.query<{ id: string; created_at: Date }>(
        `INSERT INTO shares (owner_id, folder_id, file_id, share_type, shared_with_user_id)
         VALUES ($1, $2, $3, 'user', $4)
         RETURNING id, created_at`,
        [
          req.user!.id,
          resourceType === 'folder' ? resourceId : null,
          resourceType === 'file' ? resourceId : null,
          target.id,
        ],
      );
      res.status(201).json({
        id: rows[0]!.id,
        resourceType,
        resourceId,
        sharedWithEmail: target.email,
        createdAt: rows[0]!.created_at,
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictError('Already shared with this person');
      }
      throw err;
    }
  }),
);

// DELETE /shares/:id — revoke a user share. Owner-only, 404s (never
// 403) on mismatch, matching the rest of the app's ownership checks.
sharesRouter.delete(
  // UUID-only pattern so this never swallows DELETE /shares/link below.
  '/:id([0-9a-fA-F-]{36})',
  validate(uuidParamSchema, 'params'),
  asyncHandler(async (req, res) => {
    const { id } = req.params as unknown as z.infer<typeof uuidParamSchema>;
    const { rowCount } = await pool.query(
      `DELETE FROM shares WHERE id = $1 AND owner_id = $2 AND share_type = 'user'`,
      [id, req.user!.id],
    );
    if (rowCount === 0) {
      throw new NotFoundError('Share not found');
    }
    res.status(204).send();
  }),
);

// GET /shares?resourceType=&resourceId= — who a resource you own is
// currently shared with, plus whether a public link exists (never the
// token itself — see the public-link endpoints below for why).
const listSharesQuerySchema = z.object({
  resourceType: z.enum(['folder', 'file']),
  resourceId: z.string().uuid('resourceId must be a valid UUID'),
});

sharesRouter.get(
  '/',
  validate(listSharesQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const { resourceType, resourceId } = req.query as unknown as z.infer<typeof listSharesQuerySchema>;

    if (resourceType === 'folder') {
      await getOwnedFolder(pool, resourceId, req.user!.id);
    } else {
      await getOwnedFile(pool, resourceId, req.user!.id);
    }

    const column = resourceType === 'folder' ? 'folder_id' : 'file_id';
    const { rows } = await pool.query<
      LinkRow & {
        share_type: 'user' | 'public';
        shared_with_email: string | null;
      }
    >(
      `SELECT s.id, s.owner_id, s.folder_id, s.file_id, s.token, s.expires_at, s.download_count,
              s.share_type, u.email AS shared_with_email, s.created_at
       FROM shares s
       LEFT JOIN users u ON u.id = s.shared_with_user_id
       WHERE s.${column} = $1 AND s.owner_id = $2
       ORDER BY s.created_at`,
      [resourceId, req.user!.id],
    );

    res.status(200).json({
      userShares: rows
        .filter((r) => r.share_type === 'user')
        .map((r) => ({ id: r.id, email: r.shared_with_email, createdAt: r.created_at })),
      hasPublicLink: rows.some((r) => r.share_type === 'public'),
      publicLink: (() => {
        const link = rows.find((r) => r.share_type === 'public');
        return link ? serializeLink(link) : null;
      })(),
    });
  }),
);

// ---------------------------------------------------------------------
// "Anyone with the link" -- one public link per file or folder.
//
// PUT    /shares/link          { resourceType, resourceId, expiresAt? }
//        Get-or-create. If `expiresAt` is present (ISO string or null) it
//        is applied, on create or on an existing link.
// POST   /shares/link/reset    { resourceType, resourceId }
//        New token (old URL stops working), same expiry, count back to 0.
// DELETE /shares/link?resourceType=&resourceId=   Turn the link off.
//
// The raw token is stored (see migration 007) so the owner can copy the
// link again any time; lookups still go through token_hash.
// ---------------------------------------------------------------------
const linkTargetSchema = z.object({
  resourceType: z.enum(['folder', 'file']),
  resourceId: z.string().uuid('resourceId must be a valid UUID'),
});

const putLinkSchema = linkTargetSchema.extend({
  expiresAt: z
    .string()
    .datetime({ offset: true, message: 'expiresAt must be an ISO date-time' })
    .nullable()
    .optional(),
});

async function assertOwnsTarget(resourceType: 'folder' | 'file', resourceId: string, userId: string) {
  if (resourceType === 'folder') {
    const folder = await getOwnedFolder(pool, resourceId, userId);
    if (folder.is_root || folder.system === 'computers') {
      throw new BadRequestError(
        folder.is_root
          ? "Your whole drive can't be shared by link. Share a folder inside it instead."
          : "All your computers can't be shared by link at once. Share a folder inside one instead.",
      );
    }
  } else {
    await getOwnedFile(pool, resourceId, userId);
  }
}

const LINK_COLUMNS = 'id, owner_id, folder_id, file_id, token, expires_at, download_count, created_at';

async function findLink(resourceType: 'folder' | 'file', resourceId: string, ownerId: string) {
  const column = resourceType === 'folder' ? 'folder_id' : 'file_id';
  const { rows } = await pool.query<LinkRow>(
    `SELECT ${LINK_COLUMNS} FROM shares WHERE ${column} = $1 AND owner_id = $2 AND share_type = 'public'`,
    [resourceId, ownerId],
  );
  return rows[0];
}

sharesRouter.put(
  '/link',
  validate(putLinkSchema),
  asyncHandler(async (req, res) => {
    const { resourceType, resourceId, expiresAt } = req.body as z.infer<typeof putLinkSchema>;
    const userId = req.user!.id;
    await assertOwnsTarget(resourceType, resourceId, userId);

    const expires = expiresAt === undefined ? undefined : expiresAt === null ? null : new Date(expiresAt);
    if (expires && expires.getTime() <= Date.now()) {
      throw new BadRequestError('Expiry must be in the future');
    }

    const existing = await findLink(resourceType, resourceId, userId);
    if (existing) {
      if (expires === undefined) {
        res.status(200).json(serializeLink(existing));
        return;
      }
      const { rows } = await pool.query<LinkRow>(
        `UPDATE shares SET expires_at = $1 WHERE id = $2 RETURNING ${LINK_COLUMNS}`,
        [expires, existing.id],
      );
      res.status(200).json(serializeLink(rows[0]!));
      return;
    }

    const token = generateShareToken();
    try {
      const { rows } = await pool.query<LinkRow>(
        `INSERT INTO shares (owner_id, folder_id, file_id, share_type, token_hash, token, expires_at)
         VALUES ($1, $2, $3, 'public', $4, $5, $6)
         RETURNING ${LINK_COLUMNS}`,
        [
          userId,
          resourceType === 'folder' ? resourceId : null,
          resourceType === 'file' ? resourceId : null,
          hashShareToken(token),
          token,
          expires ?? null,
        ],
      );
      res.status(201).json(serializeLink(rows[0]!));
    } catch (err) {
      // Two tabs racing to create the same link: return the winner's.
      if (isUniqueViolation(err)) {
        const winner = await findLink(resourceType, resourceId, userId);
        if (winner) {
          res.status(200).json(serializeLink(winner));
          return;
        }
      }
      throw err;
    }
  }),
);

sharesRouter.post(
  '/link/reset',
  validate(linkTargetSchema),
  asyncHandler(async (req, res) => {
    const { resourceType, resourceId } = req.body as z.infer<typeof linkTargetSchema>;
    await assertOwnsTarget(resourceType, resourceId, req.user!.id);
    const existing = await findLink(resourceType, resourceId, req.user!.id);
    if (!existing) throw new NotFoundError('There is no link to reset');
    const token = generateShareToken();
    const { rows } = await pool.query<LinkRow>(
      `UPDATE shares SET token_hash = $1, token = $2, download_count = 0, created_at = now()
       WHERE id = $3 RETURNING ${LINK_COLUMNS}`,
      [hashShareToken(token), token, existing.id],
    );
    res.status(200).json(serializeLink(rows[0]!));
  }),
);

sharesRouter.delete(
  '/link',
  validate(linkTargetSchema, 'query'),
  asyncHandler(async (req, res) => {
    const { resourceType, resourceId } = req.query as unknown as z.infer<typeof linkTargetSchema>;
    await assertOwnsTarget(resourceType, resourceId, req.user!.id);
    const column = resourceType === 'folder' ? 'folder_id' : 'file_id';
    await pool.query(`DELETE FROM shares WHERE ${column} = $1 AND owner_id = $2 AND share_type = 'public'`, [
      resourceId,
      req.user!.id,
    ]);
    res.status(204).send();
  }),
);

// GET /shares/with-me — top-level items shared directly with you (not
// things merely nested inside one of them — opening a shared folder and
// browsing into it goes through the normal GET /folders/:id, which
// already understands inherited share access).
sharesRouter.get(
  '/with-me',
  asyncHandler(async (req, res) => {
    const [folders, files] = await Promise.all([
      pool.query<FolderRow & { owner_email: string }>(
        `SELECT f.*, u.email AS owner_email
         FROM shares s
         JOIN folders f ON f.id = s.folder_id
         JOIN users u ON u.id = s.owner_id
         WHERE s.share_type = 'user' AND s.shared_with_user_id = $1 AND f.deleted_at IS NULL
         ORDER BY f.name`,
        [req.user!.id],
      ),
      pool.query<FileRow & { owner_email: string }>(
        `SELECT fi.*, u.email AS owner_email
         FROM shares s
         JOIN files fi ON fi.id = s.file_id
         JOIN users u ON u.id = s.owner_id
         WHERE s.share_type = 'user' AND s.shared_with_user_id = $1 AND fi.deleted_at IS NULL
         ORDER BY fi.name`,
        [req.user!.id],
      ),
    ]);

    res.status(200).json({
      folders: folders.rows.map((r) => ({ ...serializeFolder(r), ownerEmail: r.owner_email })),
      files: files.rows.map((r) => ({ ...serializeFile(r), ownerEmail: r.owner_email })),
    });
  }),
);
