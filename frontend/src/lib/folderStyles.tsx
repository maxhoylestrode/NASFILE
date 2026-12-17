import {
  Folder,
  Pickaxe,
  Sword,
  Gamepad2,
  Music,
  Image,
  Film,
  Video,
  Camera,
  Code,
  Server,
  Database,
  Cpu,
  Wrench,
  BookOpen,
  GraduationCap,
  FileText,
  Receipt,
  Briefcase,
  Users,
  Heart,
  Star,
  Gift,
  House,
  Car,
  Plane,
  Mountain,
  Rocket,
  Palette,
  Archive,
  Box,
  Cloud,
  Shield,
  Lock,
  type LucideIcon,
} from 'lucide-react';
import type { CSSProperties } from 'react';

/**
 * The fixed set of folder icons and colours. Stored on the folder as
 * short keys (see migration 008), so renaming an icon component here is
 * fine, but never reuse or remove a key that may already be saved:
 * unknown keys just fall back to the plain folder.
 */
export const FOLDER_ICONS: { key: string; label: string; icon: LucideIcon }[] = [
  { key: 'folder', label: 'Folder', icon: Folder },
  { key: 'pickaxe', label: 'Pickaxe', icon: Pickaxe },
  { key: 'sword', label: 'Sword', icon: Sword },
  { key: 'gamepad', label: 'Games', icon: Gamepad2 },
  { key: 'music', label: 'Music', icon: Music },
  { key: 'image', label: 'Pictures', icon: Image },
  { key: 'camera', label: 'Camera', icon: Camera },
  { key: 'film', label: 'Films', icon: Film },
  { key: 'video', label: 'Videos', icon: Video },
  { key: 'code', label: 'Code', icon: Code },
  { key: 'server', label: 'Server', icon: Server },
  { key: 'database', label: 'Database', icon: Database },
  { key: 'cpu', label: 'Hardware', icon: Cpu },
  { key: 'wrench', label: 'Tools', icon: Wrench },
  { key: 'book', label: 'Books', icon: BookOpen },
  { key: 'school', label: 'School', icon: GraduationCap },
  { key: 'document', label: 'Documents', icon: FileText },
  { key: 'receipt', label: 'Receipts', icon: Receipt },
  { key: 'work', label: 'Work', icon: Briefcase },
  { key: 'people', label: 'People', icon: Users },
  { key: 'heart', label: 'Favourites', icon: Heart },
  { key: 'star', label: 'Starred', icon: Star },
  { key: 'gift', label: 'Gifts', icon: Gift },
  { key: 'home', label: 'Home', icon: House },
  { key: 'car', label: 'Car', icon: Car },
  { key: 'travel', label: 'Travel', icon: Plane },
  { key: 'mountain', label: 'Outdoors', icon: Mountain },
  { key: 'rocket', label: 'Projects', icon: Rocket },
  { key: 'art', label: 'Art', icon: Palette },
  { key: 'archive', label: 'Archive', icon: Archive },
  { key: 'box', label: 'Box', icon: Box },
  { key: 'cloud', label: 'Cloud', icon: Cloud },
  { key: 'shield', label: 'Important', icon: Shield },
  { key: 'lock', label: 'Private', icon: Lock },
];

/** Hex pairs tuned for contrast on light and dark surfaces. */
export const FOLDER_COLORS: { key: string; label: string; light: string; dark: string }[] = [
  { key: 'red', label: 'Red', light: '#dc2626', dark: '#f87171' },
  { key: 'orange', label: 'Orange', light: '#ea580c', dark: '#fb923c' },
  { key: 'amber', label: 'Amber', light: '#d97706', dark: '#fbbf24' },
  { key: 'green', label: 'Green', light: '#16a34a', dark: '#4ade80' },
  { key: 'teal', label: 'Teal', light: '#0d9488', dark: '#2dd4bf' },
  { key: 'sky', label: 'Sky', light: '#0284c7', dark: '#38bdf8' },
  { key: 'blue', label: 'Blue', light: '#2563eb', dark: '#60a5fa' },
  { key: 'indigo', label: 'Indigo', light: '#4f46e5', dark: '#818cf8' },
  { key: 'violet', label: 'Violet', light: '#7c3aed', dark: '#a78bfa' },
  { key: 'pink', label: 'Pink', light: '#db2777', dark: '#f472b6' },
];

/** key -> icon component; look up with FOLDER_ICON_BY_KEY[key] ?? Folder. */
export const FOLDER_ICON_BY_KEY: Record<string, LucideIcon> = Object.fromEntries(FOLDER_ICONS.map((i) => [i.key, i.icon]));
export { Folder as DefaultFolderIcon };

/**
 * Inline CSS vars for a coloured folder tile; the tile's classes read
 * --folder (and switch to --folder-dark under .dark), so one element
 * works in both themes without a re-render.
 */
export function folderColorStyle(key: string | null | undefined): CSSProperties | undefined {
  const c = FOLDER_COLORS.find((x) => x.key === key);
  if (!c) return undefined;
  return { '--folder-light': c.light, '--folder-dark': c.dark } as CSSProperties;
}
