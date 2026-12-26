import type { Response } from 'express';
import archiver from 'archiver';
import { logger } from '../logger';
import { getObjectStream } from '../storage';

export type ZipEntry =
  | {
      /** Path inside the zip, e.g. "Photos/2024/beach.jpg". */
      zipPath: string;
      storageKey: string;
      updatedAt: Date;
    }
  /** A folder entry ("Photos/2024/"), so empty folders come through too. */
  | { zipPath: string; dir: true };

/** attachment header that survives non-ASCII names (RFC 6266 / 5987). */
export function contentDisposition(name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, "'");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Streams a zip straight from MinIO to the client: nothing is buffered
 * on disk or held in memory beyond one object's in-flight chunk. Entries
 * are stored, not deflated (modpacks, photos and video are already
 * compressed; deflating them just burns NAS CPU for ~0% gain), and
 * appended one at a time so a 500-file folder doesn't open 500 MinIO
 * connections at once. ZIP64 kicks in automatically past 4 GB.
 */
export async function streamZip(res: Response, fileName: string, entries: ZipEntry[], clientGone: () => boolean) {
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', contentDisposition(fileName));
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
    if ('dir' in entry) {
      archive.append(Buffer.alloc(0), { name: entry.zipPath.endsWith('/') ? entry.zipPath : `${entry.zipPath}/` });
      continue;
    }
    const body = await getObjectStream(entry.storageKey);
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
    archive.append(body, { name: entry.zipPath, date: entry.updatedAt });
    await consumed;
  }
  if (!failed && !clientGone()) await archive.finalize();
}
