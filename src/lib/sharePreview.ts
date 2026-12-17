import { pool } from '../db';
import { config } from '../config';
import { ownerBrand, resolveLink } from './shareLinks';
import type { FileRow, FolderRow } from './dbHelpers';

const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp'];

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const v = bytes / 1024 ** i;
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/**
 * OpenGraph tags for a /s/:token download page, so pasting the link in
 * Discord (or Slack, iMessage...) shows a proper card: the file name,
 * its size, the owner's drive name, and the owner's accent colour as
 * the embed's side bar. Returns '' for a bad/expired link so the page
 * itself can explain. Never throws: a broken preview must not break the
 * page.
 */
export async function sharePreviewTags(token: string): Promise<string> {
  try {
    const link = await resolveLink(pool, token);
    const brand = await ownerBrand(pool, link.owner_id);
    let title: string;
    let description: string;
    let image: string | null = null;

    if (link.file_id) {
      const { rows } = await pool.query<FileRow>(
        `SELECT * FROM files WHERE id = $1 AND deleted_at IS NULL AND status = 'complete'`,
        [link.file_id],
      );
      const file = rows[0];
      if (!file) return '';
      title = file.name;
      description = `${formatBytes(Number(file.size_bytes))} · Download from ${brand.appName}`;
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      if (IMAGE_EXT.includes(ext)) image = `${config.PUBLIC_APP_URL}/public/${encodeURIComponent(token)}`;
    } else {
      const { rows } = await pool.query<FolderRow>('SELECT * FROM folders WHERE id = $1 AND deleted_at IS NULL', [
        link.folder_id,
      ]);
      const folder = rows[0];
      if (!folder) return '';
      const { rows: totals } = await pool.query<{ n: number; bytes: string | null }>(
        `WITH RECURSIVE tree AS (
           SELECT id FROM folders WHERE id = $1
           UNION ALL
           SELECT f.id FROM folders f JOIN tree t ON f.parent_id = t.id WHERE f.deleted_at IS NULL
         )
         SELECT count(*)::int AS n, sum(fi.size_bytes)::text AS bytes
         FROM files fi JOIN tree t ON fi.folder_id = t.id
         WHERE fi.deleted_at IS NULL AND fi.status = 'complete'`,
        [folder.id],
      );
      const n = totals[0]?.n ?? 0;
      title = folder.name;
      description = `Folder · ${n} file${n === 1 ? '' : 's'} · ${formatBytes(Number(totals[0]?.bytes ?? 0))} · Download from ${brand.appName}`;
    }

    const tags = [
      `<meta property="og:type" content="website" />`,
      `<meta property="og:site_name" content="${esc(brand.appName)}" />`,
      `<meta property="og:title" content="${esc(title)}" />`,
      `<meta property="og:description" content="${esc(description)}" />`,
      `<meta property="og:url" content="${esc(`${config.PUBLIC_APP_URL}/s/${token}`)}" />`,
      `<meta name="description" content="${esc(description)}" />`,
      `<meta name="robots" content="noindex" />`,
    ];
    if (brand.accent) tags.push(`<meta name="theme-color" content="${esc(brand.accent)}" />`);
    if (image) {
      tags.push(`<meta property="og:image" content="${esc(image)}" />`, `<meta name="twitter:card" content="summary_large_image" />`);
    }
    tags.push(`<title>${esc(title)} · ${esc(brand.appName)}</title>`);
    return tags.join('\n    ');
  } catch {
    return '';
  }
}
