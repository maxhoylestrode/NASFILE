import { useSyncExternalStore } from 'react';
import { api, ApiError } from '../api/client';
import type { DownloadSelection } from '../api/types';

/**
 * Downloading folders (or several items at once), two ways:
 *  - as a .zip: the server streams one archive (works in every browser);
 *  - as a normal folder: the browser writes the files straight into a
 *    folder the user picks (File System Access API: Chrome, Edge; Brave
 *    only with a flag; not Firefox or Safari).
 */

export type Unsupported = 'brave' | 'other';

/** Whether this browser can save into a folder, and if not, why. */
export function folderSaveSupport(): true | Unsupported {
  if (typeof window !== 'undefined' && 'showDirectoryPicker' in window) return true;
  const nav = navigator as Navigator & { brave?: unknown };
  return nav.brave ? 'brave' : 'other';
}

export async function downloadZip(sel: DownloadSelection) {
  const { url, fileName } = await api.createZipDownload(sel);
  // A plain navigation, so the browser streams the zip straight to disk
  // (with its own progress bar) however big it is.
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// ---- Save as folder: progress store ---------------------------------------

export interface FolderJob {
  id: number;
  name: string;
  doneFiles: number;
  totalFiles: number;
  doneBytes: number;
  totalBytes: number;
  state: 'running' | 'done' | 'failed' | 'cancelled';
  error?: string;
  failedFiles: string[];
  abort: AbortController;
}

interface StoreState {
  jobs: FolderJob[];
  notice: Unsupported | null;
}

let state: StoreState = { jobs: [], notice: null };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const update = (fn: (s: StoreState) => StoreState) => {
  state = fn(state);
  emit();
};
const patchJob = (id: number, patch: Partial<FolderJob>) =>
  update((s) => ({ ...s, jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)) }));

export function useDownloads() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}
export const dismissNotice = () => update((s) => ({ ...s, notice: null }));
export const dismissJob = (id: number) => update((s) => ({ ...s, jobs: s.jobs.filter((j) => j.id !== id) }));
export const cancelJob = (id: number) => state.jobs.find((j) => j.id === id)?.abort.abort();

let nextId = 1;

type DirHandle = FileSystemDirectoryHandle;
interface PickerWindow {
  showDirectoryPicker: (o?: { mode?: 'read' | 'readwrite'; id?: string }) => Promise<DirHandle>;
}

async function exists(dir: DirHandle, name: string) {
  for (const kind of ['getDirectoryHandle', 'getFileHandle'] as const) {
    try {
      await (dir[kind] as (n: string) => Promise<unknown>)(name);
      return true;
    } catch {
      /* not there */
    }
  }
  return false;
}

/** "Photos" -> "Photos (2)" if Photos is already in the destination. */
async function freeName(dir: DirHandle, name: string) {
  if (!(await exists(dir, name))) return name;
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 2; n < 1000; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!(await exists(dir, candidate))) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`;
}

async function dirFor(root: DirHandle, path: string[]) {
  let d = root;
  for (const part of path) d = await d.getDirectoryHandle(part, { create: true });
  return d;
}

/**
 * Saves the selection as normal files and folders into a folder the user
 * picks. Returns false if the browser can't (the caller shows why).
 */
export async function saveAsFolder(sel: DownloadSelection, label: string): Promise<boolean> {
  const support = folderSaveSupport();
  if (support !== true) {
    update((s) => ({ ...s, notice: support }));
    return false;
  }
  let root: DirHandle;
  try {
    root = await (window as unknown as PickerWindow).showDirectoryPicker({ mode: 'readwrite', id: 'silo-downloads' });
  } catch {
    return true; // picker closed: nothing to do
  }

  const id = nextId++;
  const abort = new AbortController();
  update((s) => ({
    ...s,
    jobs: [...s.jobs, { id, name: label, doneFiles: 0, totalFiles: 0, doneBytes: 0, totalBytes: 0, state: 'running', failedFiles: [], abort }],
  }));

  try {
    const manifest = await api.getDownloadManifest(sel);
    patchJob(id, { totalFiles: manifest.files.length, totalBytes: manifest.totalBytes });

    // Top-level names that already exist in the destination get " (2)", so
    // nothing already there is overwritten.
    const rename = new Map<string, string>();
    const tops = new Set([...manifest.dirs, ...manifest.files.map((f) => f.path)].map((p) => p.split('/')[0]!));
    for (const t of tops) rename.set(t, await freeName(root, t));
    const mapPath = (p: string) => {
      const parts = p.split('/').filter(Boolean);
      parts[0] = rename.get(parts[0]!) ?? parts[0]!;
      return parts;
    };

    for (const d of manifest.dirs) await dirFor(root, mapPath(d));

    let doneFiles = 0;
    let doneBytes = 0;
    const failed: string[] = [];
    const queue = [...manifest.files];
    const worker = async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        if (abort.signal.aborted) return;
        const parts = mapPath(f.path);
        const name = parts.pop()!;
        try {
          const dir = await dirFor(root, parts);
          const { url } = await api.getDownloadUrl(f.fileId);
          const res = await fetch(url, { signal: abort.signal });
          if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
          const handle = await dir.getFileHandle(name, { create: true });
          const out = await handle.createWritable();
          let last = 0;
          const counter = new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, ctl) {
              doneBytes += chunk.byteLength;
              last += chunk.byteLength;
              ctl.enqueue(chunk);
            },
          });
          try {
            await res.body.pipeThrough(counter).pipeTo(out, { signal: abort.signal });
          } catch (e) {
            doneBytes -= last;
            throw e;
          }
          doneFiles++;
        } catch (e) {
          if (abort.signal.aborted) return;
          failed.push(f.path);
          console.warn('download failed', f.path, e);
        }
        patchJob(id, { doneFiles, doneBytes, failedFiles: [...failed] });
      }
    };
    // Progress ticks between files too, for big ones.
    const tick = setInterval(() => patchJob(id, { doneBytes }), 500);
    try {
      await Promise.all([worker(), worker(), worker()]);
    } finally {
      clearInterval(tick);
    }
    if (abort.signal.aborted) patchJob(id, { state: 'cancelled', doneFiles, doneBytes });
    else patchJob(id, { state: failed.length ? 'failed' : 'done', doneFiles, doneBytes, failedFiles: failed, error: failed.length ? `${failed.length} file(s) couldn't be saved` : undefined });
  } catch (e) {
    patchJob(id, { state: 'failed', error: e instanceof ApiError ? e.message : 'Download failed' });
  }
  return true;
}

/** Selection + a label from file-browser entries. */
export function selectionOf(entries: { kind: 'folder' | 'file'; item: { id: string; name: string; isRoot?: boolean } }[]) {
  const sel: DownloadSelection = {
    folderIds: entries.filter((e) => e.kind === 'folder').map((e) => e.item.id),
    fileIds: entries.filter((e) => e.kind === 'file').map((e) => e.item.id),
  };
  const [first] = entries;
  const label = entries.length === 1 && first ? (first.item.isRoot ? 'My Drive' : first.item.name) : `${entries.length} items`;
  return { sel, label };
}
