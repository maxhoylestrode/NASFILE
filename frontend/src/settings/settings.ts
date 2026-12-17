/**
 * Everything the user can customise from the Settings page lives in this
 * one object. It's cached in localStorage (so the very first paint is
 * already right, even on the login screen) and synced to the server per
 * account via GET/PUT /me/preferences (see SettingsContext.tsx), so it
 * follows you between devices.
 *
 * Never trust what comes back from storage or the server: `sanitize`
 * rebuilds a valid Settings from defaults + whatever fields still check
 * out, so an old/garbled blob can't crash the app, and adding a new
 * setting never needs a migration.
 */

export type ThemeMode = 'light' | 'dark' | 'system';
export type FontChoice = 'inter' | 'geist' | 'system';
export type Scale = 'sm' | 'md' | 'lg';
export type Radius = 'sharp' | 'default' | 'round';
export type Density = 'compact' | 'comfortable' | 'spacious';
export type ContentWidth = 'full' | 'contained';
export type ViewMode = 'list' | 'grid';
export type GridSize = 'sm' | 'md' | 'lg';
export type DateFormat = 'relative' | 'short' | 'iso';
export type SortKey = 'name' | 'type' | 'size' | 'modified';
export type SortDir = 'asc' | 'desc';
export type ColumnKey = 'type' | 'size' | 'modified' | 'created';

export const LOGO_KEYS = [
  'hard-drive',
  'server',
  'database',
  'cloud',
  'archive',
  'box',
  'boxes',
  'layers',
  'folder',
  'vault',
  'shield',
  'zap',
  'orbit',
  'mountain',
  'leaf',
  'sparkles',
] as const;
export type LogoKey = (typeof LOGO_KEYS)[number];

export const ACCENT_PRESETS = [
  { key: 'mono', label: 'Mono', hex: null },
  { key: 'indigo', label: 'Indigo', hex: '#6366f1' },
  { key: 'blue', label: 'Blue', hex: '#3b82f6' },
  { key: 'sky', label: 'Sky', hex: '#0ea5e9' },
  { key: 'teal', label: 'Teal', hex: '#14b8a6' },
  { key: 'emerald', label: 'Emerald', hex: '#10b981' },
  { key: 'lime', label: 'Lime', hex: '#84cc16' },
  { key: 'amber', label: 'Amber', hex: '#f59e0b' },
  { key: 'orange', label: 'Orange', hex: '#f97316' },
  { key: 'rose', label: 'Rose', hex: '#f43f5e' },
  { key: 'pink', label: 'Pink', hex: '#ec4899' },
  { key: 'violet', label: 'Violet', hex: '#8b5cf6' },
] as const;

export interface Settings {
  // Branding
  appName: string;
  tagline: string;
  logo: LogoKey;
  showBrand: boolean;
  // Appearance
  theme: ThemeMode;
  /** 'mono' or a #rrggbb hex. */
  accent: string;
  font: FontChoice;
  scale: Scale;
  radius: Radius;
  density: Density;
  monoNumbers: boolean;
  reduceMotion: boolean;
  // Layout
  contentWidth: ContentWidth;
  showStorageCard: boolean;
  // Files
  view: ViewMode;
  gridSize: GridSize;
  columns: Record<ColumnKey, boolean>;
  sortKey: SortKey;
  sortDir: SortDir;
  foldersFirst: boolean;
  showExtensions: boolean;
  showThumbnails: boolean;
  dateFormat: DateFormat;
  confirmBin: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  appName: 'Silo',
  tagline: 'Home NAS',
  logo: 'hard-drive',
  showBrand: true,
  theme: 'system',
  accent: 'mono',
  font: 'inter',
  scale: 'md',
  radius: 'default',
  density: 'comfortable',
  monoNumbers: true,
  reduceMotion: false,
  contentWidth: 'full',
  showStorageCard: true,
  view: 'list',
  gridSize: 'md',
  columns: { type: true, size: true, modified: true, created: false },
  sortKey: 'name',
  sortDir: 'asc',
  foldersFirst: true,
  showExtensions: true,
  showThumbnails: true,
  dateFormat: 'short',
  confirmBin: false,
};

export const STORAGE_KEY = 'silo-settings';
const LEGACY_THEME_KEY = 'drive-clone-theme';
const LEGACY_VIEW_KEY = 'drive-clone-view';

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}
function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}
function text(value: unknown, fallback: string, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : fallback;
}

export const HEX_RE = /^#[0-9a-f]{6}$/i;

export function sanitize(raw: unknown): Settings {
  const d = DEFAULT_SETTINGS;
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const cols = r.columns && typeof r.columns === 'object' ? (r.columns as Record<string, unknown>) : {};
  const accent = typeof r.accent === 'string' && (r.accent === 'mono' || HEX_RE.test(r.accent)) ? r.accent : d.accent;
  return {
    appName: text(r.appName, d.appName, 40),
    tagline: text(r.tagline, d.tagline, 60),
    logo: pick(r.logo, LOGO_KEYS, d.logo),
    showBrand: bool(r.showBrand, d.showBrand),
    theme: pick(r.theme, ['light', 'dark', 'system'] as const, d.theme),
    accent: accent.toLowerCase(),
    font: pick(r.font, ['inter', 'geist', 'system'] as const, d.font),
    scale: pick(r.scale, ['sm', 'md', 'lg'] as const, d.scale),
    radius: pick(r.radius, ['sharp', 'default', 'round'] as const, d.radius),
    density: pick(r.density, ['compact', 'comfortable', 'spacious'] as const, d.density),
    monoNumbers: bool(r.monoNumbers, d.monoNumbers),
    reduceMotion: bool(r.reduceMotion, d.reduceMotion),
    contentWidth: pick(r.contentWidth, ['full', 'contained'] as const, d.contentWidth),
    showStorageCard: bool(r.showStorageCard, d.showStorageCard),
    view: pick(r.view, ['list', 'grid'] as const, d.view),
    gridSize: pick(r.gridSize, ['sm', 'md', 'lg'] as const, d.gridSize),
    columns: {
      type: bool(cols.type, d.columns.type),
      size: bool(cols.size, d.columns.size),
      modified: bool(cols.modified, d.columns.modified),
      created: bool(cols.created, d.columns.created),
    },
    sortKey: pick(r.sortKey, ['name', 'type', 'size', 'modified'] as const, d.sortKey),
    sortDir: pick(r.sortDir, ['asc', 'desc'] as const, d.sortDir),
    foldersFirst: bool(r.foldersFirst, d.foldersFirst),
    showExtensions: bool(r.showExtensions, d.showExtensions),
    showThumbnails: bool(r.showThumbnails, d.showThumbnails),
    dateFormat: pick(r.dateFormat, ['relative', 'short', 'iso'] as const, d.dateFormat),
    confirmBin: bool(r.confirmBin, d.confirmBin),
  };
}

/** Local cache, with a one-time pickup of the old pre-Settings theme/view keys. */
export function loadLocalSettings(): Settings {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) return sanitize(JSON.parse(stored));
    const legacy: Partial<Settings> = {};
    const theme = localStorage.getItem(LEGACY_THEME_KEY);
    if (theme === 'light' || theme === 'dark') legacy.theme = theme;
    if (localStorage.getItem(LEGACY_VIEW_KEY) === 'grid') legacy.view = 'grid';
    return sanitize({ ...DEFAULT_SETTINGS, ...legacy });
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveLocalSettings(s: Settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Private mode / quota: settings just won't persist locally.
  }
}

export function resolveDark(theme: ThemeMode): boolean {
  if (theme === 'system') return window.matchMedia('(prefers-color-scheme: dark)').matches;
  return theme === 'dark';
}

/** Readable text colour (near-black or white) on top of an accent hex. */
export function contrastText(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.45 ? '#0b0b0d' : '#ffffff';
}

/**
 * Push settings onto <html>: theme class + data-* attributes the CSS keys
 * off, plus accent custom properties. index.html runs a minimal copy of
 * this before first paint so there's no flash of the wrong theme.
 */
export function applySettingsToDocument(s: Settings) {
  const root = document.documentElement;
  root.classList.toggle('dark', resolveDark(s.theme));
  root.dataset.font = s.font;
  root.dataset.scale = s.scale;
  root.dataset.radius = s.radius;
  root.dataset.density = s.density;
  root.dataset.grid = s.gridSize;
  root.dataset.mono = s.monoNumbers ? 'on' : 'off';
  root.dataset.motion = s.reduceMotion ? 'off' : 'on';
  if (s.accent === 'mono') {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-fg');
  } else {
    root.style.setProperty('--accent', s.accent);
    root.style.setProperty('--accent-fg', contrastText(s.accent));
  }
  document.title = s.appName.trim() || DEFAULT_SETTINGS.appName;

  // Tab icon and browser UI colour follow your own logo/accent.
  const accentHex = s.accent === 'mono' ? null : s.accent.slice(1);
  let icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!icon) {
    icon = document.createElement('link');
    icon.rel = 'icon';
    document.head.appendChild(icon);
  }
  icon.type = 'image/png';
  icon.href = `/app-icon.png?size=64&logo=${s.logo}${accentHex ? `&accent=${accentHex}` : ''}`;
  const theme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (theme) theme.content = accentHex ? `#${accentHex}` : resolveDark(s.theme) ? '#0e0e10' : '#fafafa';
}
