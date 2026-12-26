import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Users } from 'lucide-react';
import { api, ApiError } from '../api/client';
import { downloadZip, saveAsFolder, selectionOf } from '../lib/downloads';
import { AppShell, PageHeader } from '../components/AppShell';
import { OfflineNotice } from '../components/OfflineNotice';
import { FileBrowser } from '../components/FileBrowser';
import { PreviewModal } from '../components/PreviewModal';
import { Alert, EmptyState } from '../components/ui';
import { useOnline } from '../lib/useOnline';
import { getPreviewKind, type PreviewKind } from '../lib/mediaType';
import { plural } from '../lib/format';
import type { DriveFile, Folder } from '../api/types';

type MediaItem = { file: DriveFile; kind: PreviewKind };

function toMediaItems(files: DriveFile[] | undefined): MediaItem[] {
  return (files ?? [])
    .filter((f) => f.status === 'complete')
    .map((file) => {
      const kind = getPreviewKind(file.name);
      return kind ? { file, kind } : null;
    })
    .filter((x): x is MediaItem => x !== null);
}

type Crumb = { id: string; name: string };

export function SharedWithMePage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { folderId } = useParams();
  const [actionError, setActionError] = useState<string | null>(null);
  const [previewStart, setPreviewStart] = useState<DriveFile | null>(null);
  // URL is the source of truth: /shared is the top-level list, /shared/:id a folder inside a share.
  const insideSharedFolder = !!folderId;
  const currentId = folderId ?? null;

  const topLevel = useQuery({
    queryKey: ['shared-with-me'],
    queryFn: () => api.getSharedWithMe(),
    enabled: !insideSharedFolder,
  });

  const nested = useQuery({
    queryKey: ['folder', currentId],
    queryFn: () => api.getFolder(currentId!),
    enabled: insideSharedFolder,
  });

  const folders = insideSharedFolder ? (nested.data?.subfolders ?? []) : (topLevel.data?.folders ?? []);
  const files = insideSharedFolder ? (nested.data?.files ?? []) : (topLevel.data?.files ?? []);
  const online = useOnline();
  const current = insideSharedFolder ? nested : topLevel;
  const offline = !current.data && (!online || (!!current.error && !(current.error instanceof ApiError)));
  const loading = !offline && current.isLoading;
  const failed = insideSharedFolder ? nested.error : topLevel.error;
  const mediaItems = toMediaItems(files);

  // Server returns the chain cut at the folder that was shared with you.
  const stateCrumbs = (location.state as { crumbs?: Crumb[] } | null)?.crumbs;
  const path: Crumb[] = !insideSharedFolder
    ? []
    : nested.data?.ancestors
      ? nested.data.ancestors.map((a) => ({ id: a.id, name: a.name }))
      : stateCrumbs && stateCrumbs[stateCrumbs.length - 1]?.id === currentId
        ? stateCrumbs
        : [{ id: currentId!, name: nested.data?.folder.name ?? '...' }];

  const goTo = (crumbs: Crumb[]) =>
    navigate(crumbs.length === 0 ? '/shared' : `/shared/${crumbs[crumbs.length - 1].id}`, { state: { crumbs } });

  const handleDownload = async (file: DriveFile) => {
    try {
      const { url } = await api.getDownloadUrl(file.id);
      window.location.href = url;
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Download failed');
    }
  };

  const title = insideSharedFolder ? path[path.length - 1].name : 'Shared with me';

  return (
    <>
      <AppShell
        crumbs={[
          { label: 'Shared with me', onClick: () => goTo([]) },
          ...path.map((c, i) => ({ label: c.name, onClick: () => goTo(path.slice(0, i + 1)) })),
        ]}
      >
        <PageHeader
          title={title}
          description={
            loading
              ? 'Loading...'
              : `${plural(folders.length, 'folder')}, ${plural(files.length, 'file')}. View and download only.`
          }
        />

        {actionError && (
          <div className="mb-4">
            <Alert onDismiss={() => setActionError(null)}>{actionError}</Alert>
          </div>
        )}

        <FileBrowser
          resetKey={currentId ?? 'root'}
          readOnly
          showOwner={!insideSharedFolder}
          folders={folders}
          files={files}
          isLoading={loading}
          error={offline ? <OfflineNotice online={online} /> : failed ? (insideSharedFolder ? 'Failed to load. Access may have been revoked.' : 'Failed to load.') : undefined}
          empty={
            <EmptyState icon={Users} title={insideSharedFolder ? 'This folder is empty' : "Nothing's been shared with you yet"}>
              {!insideSharedFolder && 'When someone shares a folder or file with you, it shows up here.'}
            </EmptyState>
          }
          onOpenFolder={(folder: Folder) => goTo([...path, { id: folder.id, name: folder.name }])}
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
        />
      </AppShell>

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
    </>
  );
}
