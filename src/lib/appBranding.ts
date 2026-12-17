import sharp from 'sharp';
import * as lucide from 'lucide';
import { pool } from '../db';
import { ownerBrand } from './shareLinks';

/**
 * Installable web app (PWA) branding: the manifest and the app icons are
 * generated from the instance's branding, i.e. the first admin's saved
 * Settings (name, logo, accent), so the installed app on someone's
 * taskbar/home screen looks like *their* drive, not a generic one.
 */

// Settings logo keys -> lucide icon export names. Keep in step with
// frontend/src/settings/settings.ts (LOGO_KEYS).
const LOGO_EXPORTS: Record<string, string> = {
  'hard-drive': 'HardDrive',
  server: 'Server',
  database: 'Database',
  cloud: 'Cloud',
  archive: 'Archive',
  box: 'Box',
  boxes: 'Boxes',
  layers: 'Layers',
  folder: 'Folder',
  vault: 'Vault',
  shield: 'Shield',
  zap: 'Zap',
  orbit: 'Orbit',
  mountain: 'Mountain',
  leaf: 'Leaf',
  sparkles: 'Sparkles',
};

export const ICON_SIZES = [32, 64, 180, 192, 512] as const;
const HEX = /^#?([0-9a-f]{6})$/i;

type IconNode = [string, Record<string, string | number>][];

export interface InstanceBrand {
  appName: string;
  tagline: string | null;
  logo: string;
  accent: string | null;
}

let cached: { at: number; brand: InstanceBrand } | null = null;

/** The first admin's branding, cached for a minute (it's read on every manifest/icon fetch). */
export async function instanceBrand(): Promise<InstanceBrand> {
  if (cached && Date.now() - cached.at < 60_000) return cached.brand;
  const { rows } = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE is_admin = true ORDER BY created_at ASC LIMIT 1',
  );
  const b = rows[0] ? await ownerBrand(pool, rows[0].id) : null;
  const brand: InstanceBrand = {
    appName: b?.appName ?? 'Silo',
    tagline: b?.tagline ?? null,
    logo: b?.logo && LOGO_EXPORTS[b.logo] ? b.logo : 'hard-drive',
    accent: b?.accent ?? null,
  };
  cached = { at: Date.now(), brand };
  return brand;
}

export function normaliseIconParams(q: { logo?: unknown; accent?: unknown; size?: unknown; maskable?: unknown }) {
  const logo = typeof q.logo === 'string' && LOGO_EXPORTS[q.logo] ? q.logo : undefined;
  const hex = typeof q.accent === 'string' ? HEX.exec(q.accent)?.[1] : undefined;
  const sizeNum = Number(q.size);
  const size = (ICON_SIZES as readonly number[]).includes(sizeNum) ? sizeNum : 192;
  const maskable = q.maskable === '1' || q.maskable === 'true';
  return { logo, accent: hex ? `#${hex.toLowerCase()}` : undefined, size, maskable };
}

function contrastText(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return lum > 0.45 ? '#0b0b0d' : '#ffffff';
}

function esc(v: string | number) {
  return String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * The icon as SVG: the logo glyph centred on a tile in the accent colour
 * (near-black when the accent is Mono). Maskable icons are full-bleed
 * with the glyph inside the 80% safe zone, because the OS crops them to
 * its own shape; normal icons get rounded corners of their own.
 */
export function iconSvg(logo: string, accent: string | null, maskable: boolean): string {
  const node = (lucide as unknown as Record<string, IconNode>)[LOGO_EXPORTS[logo] ?? 'HardDrive'] ?? [];
  const bg = accent ?? '#111113';
  const fg = accent ? contrastText(accent) : '#f4f4f5';
  const glyph = maskable ? 0.46 : 0.56; // share of the tile the 24px glyph spans
  const scale = (512 * glyph) / 24;
  const offset = (512 - 24 * scale) / 2;
  const children = node
    .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${esc(v)}"`).join(' ')}/>`)
    .join('');
  const tile = maskable
    ? `<rect width="512" height="512" fill="${bg}"/>`
    : `<rect width="512" height="512" rx="112" fill="${bg}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${tile}<g transform="translate(${offset} ${offset}) scale(${scale})" fill="none" stroke="${fg}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${children}</g></svg>`;
}

const pngCache = new Map<string, Buffer>();

export async function iconPng(logo: string, accent: string | null, size: number, maskable: boolean): Promise<Buffer> {
  const key = `${logo}|${accent}|${size}|${maskable}`;
  const hit = pngCache.get(key);
  if (hit) return hit;
  const png = await sharp(Buffer.from(iconSvg(logo, accent, maskable))).resize(size, size).png().toBuffer();
  if (pngCache.size > 200) pngCache.clear(); // bounded: params are validated, but don't grow forever
  pngCache.set(key, png);
  return png;
}

function iconUrl(brand: InstanceBrand, size: number, maskable = false) {
  const p = new URLSearchParams({ size: String(size), logo: brand.logo });
  if (brand.accent) p.set('accent', brand.accent.slice(1));
  if (maskable) p.set('maskable', '1');
  return `/app-icon.png?${p.toString()}`;
}

export async function manifest() {
  const brand = await instanceBrand();
  const name = brand.appName;
  return {
    id: '/',
    name,
    short_name: name.length > 12 ? name.slice(0, 12) : name,
    description: brand.tagline || 'Your files, on your own server.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#111113',
    theme_color: brand.accent ?? '#111113',
    icons: [
      { src: iconUrl(brand, 192), sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: iconUrl(brand, 512), sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: iconUrl(brand, 512, true), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [
      { name: 'Shared with me', url: '/shared', icons: [{ src: iconUrl(brand, 192), sizes: '192x192' }] },
      { name: 'Bin', url: '/bin', icons: [{ src: iconUrl(brand, 192), sizes: '192x192' }] },
      { name: 'Settings', url: '/settings', icons: [{ src: iconUrl(brand, 192), sizes: '192x192' }] },
    ],
  };
}
