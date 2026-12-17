import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { config } from '../config';
import { asyncHandler } from '../middleware/asyncHandler';
import { validate } from '../middleware/validate';
import { requireAuth, requireUserSession } from '../middleware/auth';
import { deviceLinkPollLimiter, deviceLinkStartLimiter } from '../middleware/rateLimit';
import { BadRequestError, NotFoundError } from '../middleware/errors';
import { uuidParamSchema } from '../lib/ids';
import {
  generateDeviceToken,
  generatePollSecret,
  generateUserCode,
  hashSecret,
  normaliseUserCode,
} from '../lib/deviceTokens';

/**
 * Signing a desktop app in, without it ever seeing your password
 * (the same pattern as signing a TV into an account):
 *
 *   1. App:     POST /devices/link {name, platform}
 *               -> code "K7QM-2HXP", approveUrl, linkId + pollSecret
 *   2. App opens approveUrl in your browser. You're already signed in
 *      there, and see "Allow 'Laptop' (Windows) to sync your files?".
 *   3. Browser: POST /devices/link/:code/approve (or /deny)
 *   4. App:     POST /devices/link/poll {linkId, pollSecret} every ~2s
 *               -> {status: 'approved', token}, exactly once.
 *
 * The token is only ever handed to whoever holds the pollSecret (the
 * app that started the request), and only its hash is stored.
 * Requests expire after 10 minutes.
 */
export const devicesRouter = Router();

const LINK_TTL_MS = 10 * 60 * 1000;

interface LinkRow {
  id: string;
  code: string;
  poll_secret_hash: string;
  name: string;
  platform: string;
  status: 'pending' | 'approved' | 'denied' | 'delivered';
  user_id: string | null;
  device_id: string | null;
  expires_at: Date;
}

interface DeviceRow {
  id: string;
  name: string;
  platform: string;
  created_at: Date;
  last_seen_at: Date | null;
  revoked_at: Date | null;
}

function serializeDevice(d: DeviceRow, currentDeviceId?: string) {
  return {
    id: d.id,
    name: d.name,
    platform: d.platform,
    createdAt: d.created_at,
    lastSeenAt: d.last_seen_at,
    revoked: d.revoked_at !== null,
    current: d.id === currentDeviceId,
  };
}

const deviceNameSchema = z.string().trim().min(1, 'name must not be empty').max(100);
const platformSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(32)
  .regex(/^[a-z0-9 ._-]*$/, 'platform must be a short label like "windows"')
  .default('unknown');

// --- 1. App starts a sign-in (no account yet, so no auth) -------------
devicesRouter.post(
  '/link',
  deviceLinkStartLimiter,
  validate(z.object({ name: deviceNameSchema, platform: platformSchema })),
  asyncHandler(async (req, res) => {
    const { name, platform } = req.body as { name: string; platform: string };
    const pollSecret = generatePollSecret();
    // Retry on the (astronomically unlikely) code collision.
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generateUserCode();
      try {
        const { rows } = await pool.query<{ id: string; expires_at: Date }>(
          `INSERT INTO device_links (code, poll_secret_hash, name, platform, expires_at)
           VALUES ($1, $2, $3, $4, now() + ($5 || ' milliseconds')::interval)
           RETURNING id, expires_at`,
          [code, hashSecret(pollSecret), name, platform || 'unknown', String(LINK_TTL_MS)],
        );
        res.status(201).json({
          linkId: rows[0]!.id,
          pollSecret,
          code,
          approveUrl: `${config.PUBLIC_APP_URL}/link?code=${encodeURIComponent(code)}`,
          expiresAt: rows[0]!.expires_at,
          pollIntervalSeconds: 2,
        });
        return;
      } catch (err) {
        if ((err as { code?: string }).code !== '23505') throw err;
      }
    }
    throw new Error('Could not allocate a sign-in code');
  }),
);

// --- 4. App polls until approved (no auth: holds the pollSecret) -----
devicesRouter.post(
  '/link/poll',
  deviceLinkPollLimiter,
  validate(z.object({ linkId: z.string().uuid(), pollSecret: z.string().min(1).max(200) })),
  asyncHandler(async (req, res) => {
    const { linkId, pollSecret } = req.body as { linkId: string; pollSecret: string };
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<LinkRow>('SELECT * FROM device_links WHERE id = $1 FOR UPDATE', [linkId]);
      const link = rows[0];
      // Wrong secret looks exactly like an unknown link.
      if (!link || link.poll_secret_hash !== hashSecret(pollSecret)) {
        await client.query('ROLLBACK');
        throw new NotFoundError('Unknown sign-in request');
      }
      if (link.status === 'delivered') {
        await client.query('ROLLBACK');
        throw new NotFoundError('This sign-in was already completed');
      }
      if (link.status === 'denied') {
        await client.query('ROLLBACK');
        res.status(200).json({ status: 'denied' });
        return;
      }
      if (link.status === 'pending') {
        await client.query('ROLLBACK');
        res.status(200).json({ status: link.expires_at.getTime() <= Date.now() ? 'expired' : 'pending' });
        return;
      }
      // Approved: create the device and hand over its token, exactly once.
      const token = generateDeviceToken();
      const { rows: dev } = await client.query<DeviceRow>(
        `INSERT INTO devices (user_id, name, platform, token_hash) VALUES ($1, $2, $3, $4)
         RETURNING id, name, platform, created_at, last_seen_at, revoked_at`,
        [link.user_id, link.name, link.platform, hashSecret(token)],
      );
      await client.query(`UPDATE device_links SET status = 'delivered', device_id = $1 WHERE id = $2`, [dev[0]!.id, link.id]);
      await client.query('COMMIT');
      res.status(200).json({ status: 'approved', token, device: serializeDevice(dev[0]!, dev[0]!.id) });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }),
);

// --- 2/3. The signed-in browser looks up and approves the request -----
const codeParamSchema = z.object({ code: z.string().min(4).max(20) });

async function pendingLink(rawCode: string): Promise<LinkRow> {
  const { rows } = await pool.query<LinkRow>('SELECT * FROM device_links WHERE code = $1', [normaliseUserCode(rawCode)]);
  const link = rows[0];
  if (!link || link.status !== 'pending' || link.expires_at.getTime() <= Date.now()) {
    throw new NotFoundError('That code has expired or was already used. Start the sign-in again from the app.');
  }
  return link;
}

devicesRouter.get(
  '/link/:code',
  requireAuth,
  requireUserSession,
  validate(codeParamSchema, 'params'),
  asyncHandler(async (req, res) => {
    const link = await pendingLink(req.params.code!);
    res.status(200).json({ code: link.code, name: link.name, platform: link.platform, expiresAt: link.expires_at });
  }),
);

devicesRouter.post(
  '/link/:code/:decision(approve|deny)',
  requireAuth,
  requireUserSession,
  validate(z.object({ code: z.string().min(4).max(20), decision: z.enum(['approve', 'deny']) }), 'params'),
  asyncHandler(async (req, res) => {
    const link = await pendingLink(req.params.code!);
    const approve = req.params.decision === 'approve';
    const { rowCount } = await pool.query(
      `UPDATE device_links SET status = $1, user_id = $2 WHERE id = $3 AND status = 'pending'`,
      [approve ? 'approved' : 'denied', req.user!.id, link.id],
    );
    if (rowCount === 0) throw new NotFoundError('That code was already used');
    res.status(200).json({ status: approve ? 'approved' : 'denied', name: link.name });
  }),
);

// --- Managing devices ----------------------------------------------------
devicesRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query<DeviceRow>(
      `SELECT id, name, platform, created_at, last_seen_at, revoked_at FROM devices
       WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at`,
      [req.user!.id],
    );
    res.status(200).json({ devices: rows.map((d) => serializeDevice(d, req.deviceId)) });
  }),
);

devicesRouter.patch(
  '/:id',
  requireAuth,
  validate(uuidParamSchema, 'params'),
  validate(z.object({ name: deviceNameSchema })),
  asyncHandler(async (req, res) => {
    const { id } = req.params as unknown as { id: string };
    // A device may rename itself; managing others needs a user session.
    if (req.deviceId && req.deviceId !== id) throw new BadRequestError('A device can only rename itself');
    const { rows } = await pool.query<DeviceRow>(
      `UPDATE devices SET name = $1 WHERE id = $2 AND user_id = $3 AND revoked_at IS NULL
       RETURNING id, name, platform, created_at, last_seen_at, revoked_at`,
      [(req.body as { name: string }).name, id, req.user!.id],
    );
    if (!rows[0]) throw new NotFoundError('Device not found');
    res.status(200).json(serializeDevice(rows[0], req.deviceId));
  }),
);

// Signs a device out. Its token stops working immediately; anything it
// already uploaded stays where it is.
devicesRouter.delete(
  '/:id',
  requireAuth,
  requireUserSession,
  validate(uuidParamSchema, 'params'),
  asyncHandler(async (req, res) => {
    const { id } = req.params as unknown as { id: string };
    const { rowCount } = await pool.query(
      `UPDATE devices SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [id, req.user!.id],
    );
    if (rowCount === 0) throw new NotFoundError('Device not found');
    res.status(204).send();
  }),
);
