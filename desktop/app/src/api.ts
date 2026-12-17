import { invoke } from '@tauri-apps/api/core';

export interface Backup {
  id: string;
  localPath: string;
  remoteFolderId: string | null;
  enabled: boolean;
}
export interface Config {
  serverUrl: string | null;
  deviceId: string | null;
  deviceName: string | null;
  deviceFolderId: string | null;
  backups: Backup[];
  mirrorDeletes: boolean;
  paused: boolean;
}
export interface Report {
  uploaded: number;
  updated: number;
  moved: number;
  deleted: number;
  unchanged: number;
  busy: number;
  bytesUploaded: number;
  errors: { path: string; message: string }[];
  warning: string | null;
}
export interface BackupStatus {
  id: string;
  files: number;
  bytes: number;
  lastReport: Report | null;
  error: string | null;
}
export type Phase = 'signedOut' | 'idle' | 'syncing' | 'paused' | 'offline' | 'error';
export type EngineEvent =
  | { kind: 'scanning'; backupId: string }
  | { kind: 'uploading'; backupId: string; path: string; size: number; index: number; total: number };
export interface Status {
  phase: Phase;
  current: EngineEvent | null;
  lastSync: number | null;
  message: string | null;
  backups: BackupStatus[];
}
export interface Snapshot {
  config: Config;
  status: Status;
  defaultDeviceName: string;
  platform: string;
  version: string;
}
export interface SuggestedFolder {
  label: string;
  path: string;
  defaultOn: boolean;
}

export const api = {
  snapshot: () => invoke<Snapshot>('get_snapshot'),
  suggestedFolders: () => invoke<SuggestedFolder[]>('suggested_folders'),
  signInStart: (server: string, name: string) => invoke<{ code: string; approveUrl: string }>('sign_in_start', { server, name }),
  signInWait: () => invoke<Config>('sign_in_wait'),
  addFolders: (paths: string[]) => invoke<Config>('add_folders', { paths }),
  removeFolder: (id: string) => invoke<Config>('remove_folder', { id }),
  setMirrorDeletes: (on: boolean) => invoke<Config>('set_mirror_deletes', { on }),
  syncNow: () => invoke<void>('sync_now'),
  setPaused: (paused: boolean) => invoke<void>('set_paused', { paused }),
  signOut: () => invoke<Config>('sign_out'),
  openInBrowser: (settings = false) => invoke<void>('open_in_browser', { settings }),
  getAutostart: () => invoke<boolean>('get_autostart'),
  setAutostart: (on: boolean) => invoke<boolean>('set_autostart', { on }),
};

export function folderName(path: string) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const v = bytes / 1024 ** i;
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function ago(unixSeconds: number | null): string {
  if (!unixSeconds) return 'not yet';
  const s = Math.max(0, Math.round(Date.now() / 1000 - unixSeconds));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(unixSeconds * 1000).toLocaleDateString();
}
