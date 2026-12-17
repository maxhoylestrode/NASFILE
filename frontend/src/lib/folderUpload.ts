import { api, ApiError } from '../api/client';

/** A file to upload plus the folder path (relative to the drop target) it lives in. */
export interface PendingUpload {
  file: File;
  dirs: string[];
}

const JUNK = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

/**
 * Everything dropped from the OS, folders included (walked recursively).
 * MUST be called synchronously inside the drop handler: the browser
 * invalidates DataTransfer items as soon as the event returns, so the
 * entries are grabbed up front and only the walking is async.
 */
export function collectDroppedFiles(dt: DataTransfer): Promise<PendingUpload[]> {
  const entries = Array.from(dt.items ?? [])
    .filter((i) => i.kind === 'file')
    .map((i) => i.webkitGetAsEntry?.() ?? null)
    .filter((e): e is FileSystemEntry => e !== null);
  // Very old browsers without the entries API: flat files only.
  const flat = entries.length === 0 ? Array.from(dt.files) : [];

  return (async () => {
    if (flat.length > 0) return flat.map((file) => ({ file, dirs: [] }));
    const out: PendingUpload[] = [];
    for (const entry of entries) await walk(entry, [], out);
    return out.filter((u) => !JUNK.has(u.file.name));
  })();
}

async function walk(entry: FileSystemEntry, dirs: string[], out: PendingUpload[]) {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    out.push({ file, dirs });
    return;
  }
  if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const path = [...dirs, entry.name];
    // readEntries returns batches (~100 in Chrome) until it returns [].
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (batch.length === 0) break;
      for (const child of batch) await walk(child, path, out);
    }
  }
}

/** Files picked through <input webkitdirectory>, which carry their relative path. */
export function filesFromPicker(list: FileList): PendingUpload[] {
  return Array.from(list)
    .filter((file) => !JUNK.has(file.name))
    .map((file) => {
      const parts = (file.webkitRelativePath || file.name).split('/');
      return { file, dirs: parts.slice(0, -1) };
    });
}

/**
 * Recreates the dropped folder structure under `parentId`, then hands
 * each file to `upload` with the id of the folder it belongs in.
 * Folders that already exist (same name, same place) are reused rather
 * than failing, so dropping an updated copy of a folder merges into it.
 * Folders are created one at a time, in order, so siblings can't race.
 */
export async function uploadTree(
  items: PendingUpload[],
  parentId: string,
  upload: (file: File, folderId: string) => void,
): Promise<{ folders: number }> {
  const ids = new Map<string, string>([['', parentId]]);
  let created = 0;

  const ensure = async (dirs: string[]): Promise<string> => {
    const key = dirs.join('/');
    const known = ids.get(key);
    if (known) return known;
    const parent = await ensure(dirs.slice(0, -1));
    const name = dirs[dirs.length - 1];
    let id: string;
    try {
      id = (await api.createFolder(name, parent)).id;
      created++;
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 409)) throw err;
      const existing = (await api.getFolder(parent)).subfolders.find((f) => f.name === name);
      if (!existing) throw err;
      id = existing.id;
    }
    ids.set(key, id);
    return id;
  };

  for (const item of items) {
    const folderId = await ensure(item.dirs);
    upload(item.file, folderId);
  }
  return { folders: created };
}
