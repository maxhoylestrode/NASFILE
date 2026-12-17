import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { verifyAccessToken } from '../lib/jwt';
import { UnauthorizedError, ForbiddenError } from './errors';
import { pool } from '../db';
import { DEVICE_TOKEN_PREFIX, hashSecret } from '../lib/deviceTokens';

export interface AuthenticatedUser {
  id: string;
  email: string;
  isAdmin: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      /** Set when the request was made with a desktop device token. */
      deviceId?: string;
    }
  }
}

function extractBearerToken(req: Request): string {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    throw new UnauthorizedError('Missing or malformed Authorization header');
  }
  return header.slice('Bearer '.length).trim();
}

// Device tokens: last_seen_at is written at most once a minute per
// device, so a sync client polling every few seconds doesn't turn every
// request into a database write.
const lastSeenWritten = new Map<string, number>();

async function authenticateDevice(token: string): Promise<{ user: AuthenticatedUser; deviceId: string }> {
  const { rows } = await pool.query<{ device_id: string; user_id: string; email: string; is_admin: boolean }>(
    `SELECT d.id AS device_id, u.id AS user_id, u.email, u.is_admin
     FROM devices d JOIN users u ON u.id = d.user_id
     WHERE d.token_hash = $1 AND d.revoked_at IS NULL`,
    [hashSecret(token)],
  );
  const row = rows[0];
  if (!row) throw new UnauthorizedError('This device has been signed out');
  const now = Date.now();
  if (now - (lastSeenWritten.get(row.device_id) ?? 0) > 60_000) {
    lastSeenWritten.set(row.device_id, now);
    pool.query('UPDATE devices SET last_seen_at = now() WHERE id = $1', [row.device_id]).catch(() => undefined);
  }
  return { user: { id: row.user_id, email: row.email, isAdmin: row.is_admin }, deviceId: row.device_id };
}

/**
 * Accepts either a signed-in browser session (JWT access token) or a
 * desktop device token (silo_dev_...). Device requests also get
 * req.deviceId set.
 */
export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  let token: string;
  try {
    token = extractBearerToken(req);
  } catch (err) {
    next(err);
    return;
  }

  if (token.startsWith(DEVICE_TOKEN_PREFIX)) {
    authenticateDevice(token)
      .then(({ user, deviceId }) => {
        req.user = user;
        req.deviceId = deviceId;
        next();
      })
      .catch(next);
    return;
  }

  try {
    const payload = verifyAccessToken(token);
    req.user = { id: payload.sub, email: payload.email, isAdmin: payload.isAdmin };
    next();
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      next(new UnauthorizedError('Access token expired'));
      return;
    }
    if (err instanceof jwt.JsonWebTokenError) {
      next(new UnauthorizedError('Invalid access token'));
      return;
    }
    next(err);
  }
}

/**
 * For account-level actions (approving or revoking devices, invites,
 * settings): a device token can sync files, but must never be able to
 * sign in more devices or manage the account. Use after requireAuth.
 */
export function requireUserSession(req: Request, _res: Response, next: NextFunction): void {
  if (req.deviceId) {
    next(new ForbiddenError('Devices can\'t do this; sign in on the web instead'));
    return;
  }
  next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next(new UnauthorizedError());
    return;
  }
  if (!req.user.isAdmin) {
    next(new ForbiddenError('Admin privileges required'));
    return;
  }
  next();
}
