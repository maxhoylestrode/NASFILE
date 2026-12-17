import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { asyncHandler } from '../middleware/asyncHandler';
import { validate } from '../middleware/validate';
import { requireAuth, requireUserSession } from '../middleware/auth';
import { BadRequestError } from '../middleware/errors';

export const meRouter = Router();
meRouter.use(requireAuth);

// Hard cap on the stored blob. Real preferences are well under 2 KB;
// this just stops the endpoint being used as free arbitrary storage.
const MAX_PREFERENCES_BYTES = 16 * 1024;

// GET /me/preferences -- the caller's saved UI preferences, or null if
// they've never saved any (the frontend then keeps its local defaults).
meRouter.get(
  '/preferences',
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query<{ preferences: Record<string, unknown>; updated_at: Date }>(
      'SELECT preferences, updated_at FROM user_preferences WHERE user_id = $1',
      [req.user!.id],
    );
    const row = rows[0];
    res.status(200).json({
      preferences: row ? row.preferences : null,
      updatedAt: row ? row.updated_at.toISOString() : null,
    });
  }),
);

const putPreferencesSchema = z.object({
  preferences: z.record(z.unknown()),
});

// PUT /me/preferences -- replaces the whole blob (last write wins). The
// server never interprets the contents; the frontend validates on read.
meRouter.put(
  '/preferences',
  requireUserSession,
  validate(putPreferencesSchema),
  asyncHandler(async (req, res) => {
    const { preferences } = req.body as z.infer<typeof putPreferencesSchema>;
    const serialized = JSON.stringify(preferences);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_PREFERENCES_BYTES) {
      throw new BadRequestError('Preferences payload is too large');
    }
    const { rows } = await pool.query<{ updated_at: Date }>(
      `INSERT INTO user_preferences (user_id, preferences, updated_at)
       VALUES ($1, $2::jsonb, now())
       ON CONFLICT (user_id) DO UPDATE SET preferences = EXCLUDED.preferences, updated_at = now()
       RETURNING updated_at`,
      [req.user!.id, serialized],
    );
    res.status(200).json({ preferences, updatedAt: rows[0]!.updated_at.toISOString() });
  }),
);
