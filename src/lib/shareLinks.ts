import { config } from '../config';
import { GoneError, NotFoundError } from '../middleware/errors';
import { hashShareToken } from './shareToken';
import type { Queryable } from './dbHelpers';

/** A row of `shares` with share_type = 'public' ("anyone with the link"). */
export interface LinkRow {
  id: string;
  owner_id: string;
  folder_id: string | null;
  file_id: string | null;
  token: string | null;
  expires_at: Date | null;
  download_count: number;
  created_at: Date;
}

export function isExpired(link: Pick<LinkRow, 'expires_at'>): boolean {
  return link.expires_at !== null && link.expires_at.getTime() <= Date.now();
}

/**
 * What the owner sees about their link. `url` is the human download page
 * (what you paste into Discord), `rawUrl` goes straight to the file (what
 * an <img>/<iframe> embed needs). Both are null for links created before
 * migration 007, whose raw token was never stored: those still work for
 * anyone who has them, but can only be copied again by resetting.
 */
export function serializeLink(link: LinkRow) {
  return {
    url: link.token ? `${config.PUBLIC_APP_URL}/s/${link.token}` : null,
    rawUrl: link.token ? `${config.PUBLIC_APP_URL}/public/${link.token}` : null,
    copyable: link.token !== null,
    expiresAt: link.expires_at ? link.expires_at.toISOString() : null,
    expired: isExpired(link),
    downloadCount: link.download_count,
    createdAt: link.created_at.toISOString(),
  };
}

/**
 * Resolves a public token to its live link row. Unknown/revoked tokens
 * are 404; expired ones are 410 so the page can say so plainly. Does NOT
 * check the shared resource itself (trashed etc.); callers do that.
 */
export async function resolveLink(client: Queryable, token: string): Promise<LinkRow> {
  const { rows } = await client.query<LinkRow>(
    `SELECT id, owner_id, folder_id, file_id, token, expires_at, download_count, created_at
     FROM shares WHERE token_hash = $1 AND share_type = 'public'`,
    [hashShareToken(token)],
  );
  const link = rows[0];
  if (!link) throw new NotFoundError('This link is invalid or has been turned off');
  if (isExpired(link)) throw new GoneError('This link has expired');
  return link;
}

/**
 * The owner's own branding (from their saved Settings), so a download
 * page looks like their drive. Only the cosmetic fields, length-capped,
 * never the owner's email or anything else from the blob.
 */
export async function ownerBrand(client: Queryable, ownerId: string) {
  const { rows } = await client.query<{ preferences: Record<string, unknown> }>(
    'SELECT preferences FROM user_preferences WHERE user_id = $1',
    [ownerId],
  );
  const p = rows[0]?.preferences ?? {};
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : null);
  const accent = typeof p.accent === 'string' && /^#[0-9a-f]{6}$/i.test(p.accent) ? p.accent : null;
  return {
    appName: str(p.appName, 40)?.trim() || 'Silo',
    tagline: str(p.tagline, 60),
    logo: str(p.logo, 32),
    accent,
  };
}

export async function bumpDownloadCount(client: Queryable, linkId: string) {
  await client.query('UPDATE shares SET download_count = download_count + 1 WHERE id = $1', [linkId]);
}
