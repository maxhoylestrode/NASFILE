import { Router } from 'express';
import { config } from '../config';
import { asyncHandler } from '../middleware/asyncHandler';
import { logger } from '../logger';
import { requireAuth } from '../middleware/auth';

/**
 * Where to download the RackNAS desktop app.
 *
 * GET /desktop/release -> the newest published `racknas-v*` GitHub
 * Release of RACKNAS_RELEASES_REPO, with its installers sorted by
 * platform. Looked up server-side (not from the browser) so it's cached
 * for everyone, isn't subject to GitHub's per-visitor rate limit, and
 * the browser never talks to GitHub until someone clicks Download.
 */
export const desktopRouter = Router();
desktopRouter.use(requireAuth);

export type Platform = 'windows' | 'macos' | 'linux';
export interface Installer {
  name: string;
  url: string;
  sizeBytes: number;
  /** e.g. "Installer (.exe)", "AppImage" */
  label: string;
}
export interface DesktopRelease {
  available: boolean;
  version: string | null;
  releaseUrl: string | null;
  /** Best pick first, per platform. */
  installers: Record<Platform, Installer[]>;
  /** Where to read about building it yourself. */
  docsUrl: string | null;
}

const SUCCESS_TTL_MS = 60 * 60 * 1000;
const FAILURE_TTL_MS = 5 * 60 * 1000;
let cache: { at: number; ttl: number; value: DesktopRelease } | null = null;

// Order = preference within a platform.
const KINDS: { platform: Platform; test: RegExp; label: string }[] = [
  { platform: 'windows', test: /-setup\.exe$/i, label: 'Installer (.exe)' },
  { platform: 'windows', test: /\.msi$/i, label: 'Windows Installer (.msi)' },
  { platform: 'macos', test: /\.dmg$/i, label: 'Disk image (.dmg)' },
  { platform: 'linux', test: /\.AppImage$/, label: 'AppImage (any distro)' },
  { platform: 'linux', test: /\.deb$/i, label: 'Debian / Ubuntu (.deb)' },
  { platform: 'linux', test: /\.rpm$/i, label: 'Fedora (.rpm)' },
];

interface GhAsset {
  name: string;
  browser_download_url: string;
  size: number;
}
interface GhRelease {
  tag_name: string;
  html_url: string;
  draft: boolean;
  prerelease: boolean;
  assets: GhAsset[];
}

function empty(): DesktopRelease {
  const repo = config.RACKNAS_RELEASES_REPO;
  return {
    available: false,
    version: null,
    releaseUrl: null,
    installers: { windows: [], macos: [], linux: [] },
    docsUrl: repo ? `https://github.com/${repo}/tree/main/desktop#building-from-source` : null,
  };
}

/** Exported for tests. */
export function pickRelease(releases: GhRelease[]): DesktopRelease {
  const out = empty();
  const candidates = releases.filter((r) => !r.draft && r.tag_name.startsWith('racknas-v') && r.assets.length > 0);
  const rel = candidates.find((r) => !r.prerelease) ?? candidates[0];
  if (!rel) return out;
  for (const kind of KINDS) {
    for (const a of rel.assets) {
      // Skip updater bundles and signatures (.app.tar.gz, .sig, ...).
      if (kind.test.test(a.name)) {
        out.installers[kind.platform].push({ name: a.name, url: a.browser_download_url, sizeBytes: a.size, label: kind.label });
      }
    }
  }
  out.available = Object.values(out.installers).some((l) => l.length > 0);
  out.version = rel.tag_name.replace(/^racknas-v/, '');
  out.releaseUrl = rel.html_url;
  return out;
}

async function lookup(): Promise<DesktopRelease> {
  const repo = config.RACKNAS_RELEASES_REPO;
  if (!repo) return empty();
  const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=30`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'silo-drive' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return pickRelease((await res.json()) as GhRelease[]);
}

desktopRouter.get(
  '/release',
  asyncHandler(async (_req, res) => {
    const now = Date.now();
    if (!cache || now - cache.at > cache.ttl) {
      try {
        cache = { at: now, ttl: SUCCESS_TTL_MS, value: await lookup() };
      } catch (err) {
        logger.warn({ err }, 'could not look up RackNAS releases');
        // Keep serving the last good answer if there is one.
        cache = { at: now, ttl: FAILURE_TTL_MS, value: cache?.value ?? empty() };
      }
    }
    res.status(200).json(cache.value);
  }),
);
