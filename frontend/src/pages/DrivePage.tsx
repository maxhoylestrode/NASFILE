import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { ChevronDown, FolderPlus, FolderUp, Plus, Upload, UploadCloud, HardDrive, FolderX, Undo2, X } from 'lucide-react';
import { api, ApiError } from '../api/client';
import { downloadZip, saveAsFolder, selectionOf } from '../lib/downloads';
import { useAuth } from '../auth/AuthContext';
import { useSettings } from '../settings/SettingsContext';
import { AppShell, PageHeader } from '../components/AppShell';
import { OfflineNotice } from '../components/OfflineNotice';
import { AddComputerButton } from '../components/GetRackNas';
import { FileBrowser, type Entry } from '../components/FileBrowser';
import { PromptModal } from '../components/PromptModal';
import { MoveModal } from '../components/MoveModal';
import { ShareModal } from '../components/ShareModal';
import { PreviewModal } from '../components/PreviewModal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Alert, Button, Dropdown, EmptyState, MenuItem } from '../components/ui';
import { formatBytes, plural } from '../lib/format';
import { useOnline } from '../lib/useOnline';
import { getPreviewKind, type PreviewKind } from '../lib/mediaType';
import { enqueueUpload } from '../upload/uploadManager';
import { collectDroppedFiles, filesFromPicker, uploadTree, type PendingUpload } from '../lib/folderUpload';
import { draggedItems, endItemDrag, wasHandled } from '../lib/dragItems';
import { FolderStyleModal } from '../components/FolderStyleModal';
import type { ShellDropTarget } from '../components/AppShell';
import type { DriveFile, Folder } from '../api/types';

type Crumb = { id: string; name: string };

/** URL for a folder: the root lives at /, everything else at /drive/:id. */
function driveUrl(folderId: string, rootFolderId: string | null) {
  return folderId === rootFolderId ? '/' : `/drive/${folderId}`;
}

type ModalState =
  | { type: 'new-folder' }
  | { type: 'rename'; entry: Entry }
  | { type: 'move'; entries: Entry[] }
  | { type: 'share'; entry: Entry }
  | { type: 'delete'; entries: Entry[] }
  | { type: 'customize'; folder: Folder }
  | null;

const deleteEntry = (e: Entry) => (e.kind === 'folder' ? api.deleteFolder(e.item.id) : api.deleteFile(e.item.id));

export function DrivePage() {
  const { rootFolderId } = useAuth();
  const { settings } = useSettings();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const navigate = useNavigate();
  const location = useLocation();
  const { folderId } = useParams();
  // The URL is the source of truth for where you are, so a refresh, a
  // pasted link or the back button all land in the right folder.
  const currentId = folderId ?? rootFolderId!;
  const [modal, setModal] = useState<ModalState>(null);
  const [previewStart, setPreviewStart] = useState<DriveFile | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ['folder', currentId],
    queryFn: () => api.getFolder(currentId),
  });
  const online = useOnline();
  // "Computers" only holds one folder per device: nothing gets created or
  // uploaded directly into it (the server refuses too).
  const inComputersRoot = data?.folder.system === 'computers';
  // "Can't reach the server" covers both real offline and the NAS being
  // unreachable while the internet is fine: a failed fetch, not an HTTP
  // error, is what tells us (navigator.onLine alone isn't reliable).
  const unreachable = !data && (!online || (!!error && !(error instanceof ApiError)));

  // Breadcrumbs: the server's ancestor chain once loaded. Until then, use
  // the trail handed over in history state when we navigated here by
  // clicking (no flash of an empty breadcrumb), else just the root.
  const stateCrumbs = (location.state as { crumbs?: Crumb[] } | null)?.crumbs;
  const path: Crumb[] = data?.ancestors
    ? data.ancestors.map((a) => ({ id: a.id, name: a.isRoot ? 'My Drive' : a.name }))
    : stateCrumbs && stateCrumbs[stateCrumbs.length - 1]?.id === currentId
      ? stateCrumbs
      : currentId === rootFolderId
        ? [{ id: currentId, name: 'My Drive' }]
        : [{ id: rootFolderId!, name: 'My Drive' }, { id: currentId, name: data?.folder.name ?? '...' }];

  const goTo = (id: string, crumbs?: Crumb[]) => navigate(driveUrl(id, rootFolderId), { state: { crumbs } });

  const invalidate = useCallback(() => {
    // All folders, not just this one: drops and uploads can land in a
    // subfolder or a parent shown in another tab/history entry.
    queryClient.invalidateQueries({ queryKey: ['folder'] });
    queryClient.invalidateQueries({ queryKey: ['storage'] });
    queryClient.invalidateQueries({ queryKey: ['trash'] });
  }, [queryClient]);

  const mediaItems: { file: DriveFile; kind: PreviewKind }[] = (data?.files ?? [])
    .filter((f) => f.status === 'complete')
    .map((file) => {
      const kind = getPreviewKind(file.name);
      return kind ? { file, kind } : null;
    })
    .filter((x): x is { file: DriveFile; kind: PreviewKind } => x !== null);

  const navigateTo = (id: string) => goTo(id, path.slice(0, path.findIndex((c) => c.id === id) + 1));

  /**
   * Uploads files (and recreates any folder structure they came with)
   * into `folderId`, through the 3-at-a-time upload queue.
   */
  const uploadItems = useCallback(
    async (pending: Promise<PendingUpload[]> | PendingUpload[], folderId: string, folderName: string) => {
      setActionError(null);
      try {
        const items = await pending;
        if (items.length === 0) return;
        const jobs: Promise<void>[] = [];
        const { folders } = await uploadTree(items, folderId, (file, target) => {
          const job = enqueueUpload({ file, folderId: target }).finally(invalidate);
          // Handled now (reported below once all settle); without this an
          // early failure counts as "unhandled" while folders are still
          // being created and allSettled isn't attached yet.
          job.catch(() => undefined);
          jobs.push(job);
        });
        // Report failures once everything has settled, instead of letting
        // them vanish (e.g. a file with that name already exists there).
        void Promise.allSettled(jobs).then((results) => {
          const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
          if (failed.length === 0) return;
          const conflicts = failed.filter((r) => r.reason instanceof ApiError && r.reason.status === 409).length;
          const other = failed.length - conflicts;
          const parts = [
            conflicts > 0 && `${plural(conflicts, 'file')} skipped because a file with that name is already there`,
            other > 0 && `${plural(other, 'file')} failed: ${(failed.find((r) => !(r.reason instanceof ApiError && r.reason.status === 409))?.reason as Error)?.message ?? 'unknown error'}`,
          ].filter(Boolean);
          setActionError(`${parts.join('. ')}.`);
        });
        setTimeout(invalidate, 800); // pick up new folders and 'pending' rows straight away
        if (folderId !== currentId || folders > 0) {
          setToast({
            text: `Uploading ${plural(items.length, 'file')}${folders > 0 ? ` and ${plural(folders, 'folder')}` : ''} to ${folderName}`,
          });
        }
      } catch (err) {
        setActionError(err instanceof ApiError ? err.message : "Couldn't read what you dropped");
        invalidate();
      }
    },
    [currentId, invalidate],
  );

  // Drag files or whole folders from the computer anywhere on the page
  // to upload into the current folder. A drop onto a folder row is
  // handled by that row instead (it marks the event; see wasHandled).
  // dragenter/leave fire for every child element, so count depth.
  const currentNameRef = useRef('');
  const computersRootRef = useRef(false);
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDragOver(true);
    };
    const onOver = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragOver(false);
    };
    // Capture phase: always clear the overlay, even if a row takes the drop.
    const onDropCapture = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = 0;
      setDragOver(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e) || wasHandled(e) || computersRootRef.current) return;
      e.preventDefault();
      if (e.dataTransfer) void uploadItems(collectDroppedFiles(e.dataTransfer), currentId, currentNameRef.current);
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDropCapture, true);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDropCapture, true);
      window.removeEventListener('drop', onDrop);
    };
  }, [uploadItems, currentId]);

  const handleDownload = async (file: DriveFile) => {
    try {
      const { url } = await api.getDownloadUrl(file.id);
      window.location.href = url;
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Download failed');
    }
  };

  const runAction = async (fn: () => Promise<unknown>) => {
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Something went wrong');
      throw err;
    } finally {
      invalidate();
    }
  };

  /** Runs one request per entry; reports how many failed instead of stopping at the first. */
  const runForEach = async (entries: Entry[], fn: (e: Entry) => Promise<unknown>, verb: string) => {
    const results = await Promise.allSettled(entries.map(fn));
    invalidate();
    const failed = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    if (failed.length > 0) {
      const first = failed[0].reason;
      const msg = first instanceof ApiError ? first.message : 'Something went wrong';
      throw new Error(entries.length === 1 ? msg : `Couldn't ${verb} ${failed.length} of ${entries.length} items: ${msg}`);
    }
  };

  const moveEntry = (e: Entry, destId: string) =>
    e.kind === 'folder' ? api.moveFolder(e.item.id, destId) : api.moveFile(e.item.id, destId);

  /** Drag-and-drop move, with an Undo that puts them back where they were. */
  const dropMove = (entries: Entry[], target: { id: string; name: string }) => {
    const from = currentId;
    const movable = entries.filter((e) => !(e.kind === 'folder' && e.item.id === target.id));
    if (movable.length === 0 || target.id === from) return;
    runForEach(movable, (e) => moveEntry(e, target.id), 'move')
      .then(() =>
        setToast({
          text: `Moved ${movable.length === 1 ? `"${movable[0].item.name}"` : plural(movable.length, 'item')} to ${target.name}`,
          undo: () => {
            setToast(null);
            runForEach(movable, (e) => moveEntry(e, from), 'move').catch((err: Error) => setActionError(err.message));
          },
        }),
      )
      .catch((err: Error) => setActionError(err.message));
  };

  const shellDrop = (target: ShellDropTarget) => {
    const items = draggedItems() as Entry[] | null;
    endItemDrag();
    if (!items) return;
    if (target.kind === 'bin') requestDelete(items);
    else dropMove(items, target);
  };

  const requestDelete = (entries: Entry[]) => {
    if (settings.confirmBin) {
      setModal({ type: 'delete', entries });
      return;
    }
    runForEach(entries, deleteEntry, 'move').catch((err: Error) => setActionError(err.message));
  };

  const folderCount = data?.subfolders.length ?? 0;
  const fileCount = data?.files.length ?? 0;
  const totalBytes = (data?.files ?? []).reduce((sum, f) => sum + (f.status === 'complete' ? f.sizeBytes : 0), 0);
  const currentName =
    error instanceof ApiError && error.status === 404 ? 'Folder not found' : path[path.length - 1].name;
  useEffect(() => {
    currentNameRef.current = currentName;
    computersRootRef.current = inComputersRoot;
  }, [currentName, inComputersRoot]);

  // Toasts fade on their own after a few seconds.
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.undo ? 6000 : 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const newMenu = (
    <Dropdown
      width="w-48"
      trigger={({ toggle }) => (
        <Button variant="primary" size="sm" icon={Plus} onClick={toggle}>
          New
          <ChevronDown className="-mr-0.5 h-3.5 w-3.5 opacity-60" />
        </Button>
      )}
    >
      {(close) => (
        <>
          <MenuItem
            icon={FolderPlus}
            onClick={() => {
              close();
              setModal({ type: 'new-folder' });
            }}
          >
            New folder
          </MenuItem>
          <MenuItem
            icon={Upload}
            onClick={() => {
              close();
              fileInputRef.current?.click();
            }}
          >
            Upload files
          </MenuItem>
          <MenuItem
            icon={FolderUp}
            onClick={() => {
              close();
              folderInputRef.current?.click();
            }}
          >
            Upload folder
          </MenuItem>
        </>
      )}
    </Dropdown>
  );

  return (
    <>
      <AppShell
        crumbs={path.map((c) => ({ label: c.name, id: c.id, onClick: () => navigateTo(c.id) }))}
        actions={inComputersRoot ? <AddComputerButton /> : newMenu}
        onDropItems={shellDrop}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files) void uploadItems(filesFromPicker(e.target.files), currentId, currentName);
            e.target.value = '';
          }}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          className="hidden"
          // Non-standard but supported by every current browser: pick a whole folder.
          {...({ webkitdirectory: '' } as Record<string, string>)}
          onChange={(e) => {
            if (e.target.files) void uploadItems(filesFromPicker(e.target.files), currentId, currentName);
            e.target.value = '';
          }}
        />

        <PageHeader
          title={currentName}
          description={
            error || unreachable ? undefined : data ? (
              <>
                {plural(folderCount, 'folder')}, {plural(fileCount, 'file')}
                {totalBytes > 0 && <> · {formatBytes(totalBytes)}</>}.{' '}
                {inComputersRoot ? 'One folder for each computer signed in to your drive.' : 'Drag files anywhere to upload.'}
              </>
            ) : (
              'Loading...'
            )
          }
        />

        {actionError && (
          <div className="mb-4">
            <Alert onDismiss={() => setActionError(null)}>{actionError}</Alert>
          </div>
        )}

        <FileBrowser
          resetKey={currentId}
          folders={data?.subfolders ?? []}
          files={data?.files ?? []}
          isLoading={isLoading && !unreachable}
          error={
            unreachable ? (
              <OfflineNotice online={online} />
            ) : error ? (
              <div className="flex flex-col items-center gap-3 text-fg-muted">
                <FolderX className="h-6 w-6 text-fg-subtle" strokeWidth={1.5} />
                <span>{error instanceof ApiError && error.status === 404 ? "This folder doesn't exist anymore, or it's in the Bin." : 'Failed to load this folder.'}</span>
                <Button size="sm" onClick={() => goTo(rootFolderId!)}>
                  Back to My Drive
                </Button>
              </div>
            ) : undefined
          }
          empty={
            <EmptyState icon={path.length === 1 ? HardDrive : UploadCloud} title="This folder is empty">
              Drag files in, or type a name above to make a folder.
            </EmptyState>
          }
          onOpenFolder={(folder) => goTo(folder.id, [...path, { id: folder.id, name: folder.name }])}
          onOpenFile={(file) => (getPreviewKind(file.name) ? setPreviewStart(file) : handleDownload(file))}
          onDownload={handleDownload}
          onDownloadZip={(entries) => {
            setActionError(null);
            downloadZip(selectionOf(entries).sel).catch((err) => setActionError(err instanceof ApiError ? err.message : 'Download failed'));
          }}
          onSaveAsFolder={(entries) => {
            const { sel, label } = selectionOf(entries);
            void saveAsFolder(sel, label);
          }}
          onShare={(entry) => setModal({ type: 'share', entry })}
          onRename={(entry) => setModal({ type: 'rename', entry })}
          onMove={(entries) => setModal({ type: 'move', entries })}
          onDelete={requestDelete}
          onCreateFolder={inComputersRoot ? undefined : (name) => runAction(() => api.createFolder(name, currentId))}
          onUpload={inComputersRoot ? undefined : () => fileInputRef.current?.click()}
          onCustomize={(folder) => setModal({ type: 'customize', folder })}
          onMoveInto={dropMove}
          onUploadInto={(pending, target) => void uploadItems(pending, target.id, target.name)}
        />
      </AppShell>

      {dragOver && !inComputersRoot && (
        <div className="pointer-events-none fixed inset-0 z-40 animate-fade-in">
          <div className="absolute inset-2 rounded-2xl border-2 border-dashed border-accent/60 bg-accent/[0.03]" />
          <div className="absolute bottom-8 left-1/2 flex -translate-x-1/2 animate-slide-up items-center gap-2.5 rounded-full bg-fg px-4 py-2.5 text-sm font-medium text-canvas shadow-lg">
            <UploadCloud className="h-4 w-4" />
            Drop to upload to {currentName}, or onto a folder
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 animate-slide-up items-center gap-3 rounded-xl bg-fg py-2 pl-4 pr-2 text-sm text-canvas shadow-lg" role="status">
          <span className="max-w-[60vw] truncate">{toast.text}</span>
          {toast.undo && (
            <button onClick={toast.undo} className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold hover:bg-canvas/15">
              <Undo2 className="h-3.5 w-3.5" /> Undo
            </button>
          )}
          <button onClick={() => setToast(null)} aria-label="Dismiss" className="rounded-md p-1 opacity-70 hover:bg-canvas/15 hover:opacity-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {previewStart && (
        <PreviewModal
          items={mediaItems}
          startIndex={Math.max(
            0,
            mediaItems.findIndex((m) => m.file.id === previewStart.id),
          )}
          onClose={() => setPreviewStart(null)}
        />
      )}

      {modal?.type === 'new-folder' && (
        <PromptModal
          title="New folder"
          label="Folder name"
          confirmLabel="Create"
          onClose={() => setModal(null)}
          onSubmit={(name) => runAction(() => api.createFolder(name, currentId))}
        />
      )}
      {modal?.type === 'rename' && (
        <PromptModal
          title={modal.entry.kind === 'folder' ? 'Rename folder' : 'Rename file'}
          label="Name"
          initialValue={modal.entry.item.name}
          onClose={() => setModal(null)}
          onSubmit={(name) =>
            runAction(() =>
              modal.entry.kind === 'folder' ? api.renameFolder(modal.entry.item.id, name) : api.renameFile(modal.entry.item.id, name),
            )
          }
        />
      )}
      {modal?.type === 'move' && (
        <MoveModal
          title={modal.entries.length === 1 ? `Move "${modal.entries[0].item.name}"` : `Move ${modal.entries.length} items`}
          rootFolderId={rootFolderId!}
          disabledIds={modal.entries.filter((e) => e.kind === 'folder').map((e) => e.item.id)}
          onClose={() => setModal(null)}
          onMove={(destId) =>
            runForEach(
              modal.entries,
              (e) => (e.kind === 'folder' ? api.moveFolder(e.item.id, destId) : api.moveFile(e.item.id, destId)),
              'move',
            )
          }
        />
      )}
      {modal?.type === 'delete' && (
        <ConfirmDialog
          title="Move to Bin"
          message={
            modal.entries.length === 1
              ? `Move "${modal.entries[0].item.name}" to the Bin? You can restore it from there.`
              : `Move ${modal.entries.length} items to the Bin? You can restore them from there.`
          }
          confirmLabel="Move to Bin"
          danger
          onClose={() => setModal(null)}
          onConfirm={() => runForEach(modal.entries, deleteEntry, 'move')}
        />
      )}
      {modal?.type === 'customize' && (
        <FolderStyleModal
          folder={modal.folder}
          onClose={() => setModal(null)}
          onSave={(look) => runAction(() => api.setFolderAppearance(modal.folder.id, look))}
        />
      )}
      {modal?.type === 'share' && (
        <ShareModal
          resourceType={modal.entry.kind}
          resourceId={modal.entry.item.id}
          resourceName={modal.entry.item.name}
          onClose={() => setModal(null)}
          onChanged={invalidate}
        />
      )}
    </>
  );
}
