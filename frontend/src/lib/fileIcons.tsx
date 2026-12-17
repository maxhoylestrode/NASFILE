import {
  FileText,
  FileImage,
  FileVideo,
  FileAudio,
  FileArchive,
  FileCode,
  FileSpreadsheet,
  FileType,
  File as FileIcon,
  type LucideIcon,
} from 'lucide-react';
import { extOf } from './mediaType';

export type FileCategory = 'image' | 'video' | 'audio' | 'archive' | 'sheet' | 'pdf' | 'document' | 'code' | 'other';

/**
 * Colour-coded file icons + human type labels, keyed off extension.
 * Deliberately extension-only (no MIME sniffing): it's what the backend
 * gives us and what people recognise at a glance.
 */
const CATEGORIES: { key: FileCategory; label: string; extensions: string[]; icon: LucideIcon; color: string }[] = [
  {
    key: 'image',
    label: 'Image',
    extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'heic', 'avif', 'tif', 'tiff'],
    icon: FileImage,
    color: 'text-emerald-500',
  },
  { key: 'video', label: 'Video', extensions: ['mp4', 'mov', 'avi', 'mkv', 'webm', 'm4v'], icon: FileVideo, color: 'text-rose-500' },
  { key: 'audio', label: 'Audio', extensions: ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg'], icon: FileAudio, color: 'text-purple-500' },
  {
    key: 'archive',
    label: 'Archive',
    extensions: ['zip', 'tar', 'gz', 'rar', '7z', 'iso', 'bz2', 'xz', 'dmg', 'jar', 'mrpack'],
    icon: FileArchive,
    color: 'text-amber-500',
  },
  { key: 'sheet', label: 'Spreadsheet', extensions: ['xls', 'xlsx', 'csv', 'tsv', 'ods', 'numbers'], icon: FileSpreadsheet, color: 'text-green-600' },
  { key: 'pdf', label: 'PDF', extensions: ['pdf'], icon: FileType, color: 'text-red-500' },
  {
    key: 'document',
    label: 'Document',
    extensions: ['doc', 'docx', 'odt', 'rtf', 'txt', 'md', 'pages', 'ppt', 'pptx', 'key', 'odp'],
    icon: FileText,
    color: 'text-blue-500',
  },
  {
    key: 'code',
    label: 'Code',
    extensions: ['js', 'ts', 'tsx', 'jsx', 'py', 'go', 'rs', 'java', 'c', 'cpp', 'h', 'json', 'yml', 'yaml', 'sh', 'html', 'css', 'sql', 'toml', 'xml'],
    icon: FileCode,
    color: 'text-sky-500',
  },
];

const OTHER = { key: 'other' as FileCategory, label: 'File', icon: FileIcon, color: 'text-fg-subtle' };

export function getFileInfo(name: string): { key: FileCategory; label: string; icon: LucideIcon; color: string; ext: string } {
  const ext = extOf(name);
  const match = CATEGORIES.find((c) => c.extensions.includes(ext)) ?? OTHER;
  return { key: match.key, label: match.label, icon: match.icon, color: match.color, ext };
}

/** Back-compat shape used by a few smaller components. */
export function getFileIcon(name: string): { icon: LucideIcon; color: string } {
  const { icon, color } = getFileInfo(name);
  return { icon, color };
}

/** "PDF", "JPG image", "Folder"... for the Type column. */
export function typeLabel(name: string): string {
  const info = getFileInfo(name);
  if (info.key === 'pdf') return 'PDF';
  if (!info.ext) return info.label;
  return `${info.ext.toUpperCase()} ${info.label.toLowerCase()}`;
}
