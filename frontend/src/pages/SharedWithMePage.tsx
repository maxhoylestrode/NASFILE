import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { api, ApiError } from '../api/client';
import { AppShell, PageHeader } from '../components/AppShell';
import { FileBrowser } from '../components/FileBrowser';
import { PreviewModal } from '../components/PreviewModal';
import { Alert, EmptyState } from '../components/ui';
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
  const [path, setPath] = useState<Crumb[]>([]); // empty = top-level "Shared with me" list
  const [actionError, setActionError] = useState<string | null>(null);
  const [previewStart, setPreviewStart] = useState<DriveFile | null>(null);
  const insideSharedFolder = path.length > 0;
  const currentId = insideSharedFolder ? path[path.length - 1].id : null;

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
  const loading = insideSharedFolder ? nested.isLoading : topLevel.isLoading;
  const failed = insideSharedFolder ? nested.error : topLevel.error;
  const mediaItems = toMediaItems(files);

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
          { label: 'Shared with me', onClick: () => setPath([]) },
          ...path.map((c, i) => ({ label: c.name, onClick: () => setPath((p) => p.slice(0, i + 1)) })),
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
          error={failed ? (insideSharedFolder ? 'Failed to load. Access may have been revoked.' : 'Failed to load.') : undefined}
          empty={
            <EmptyState icon={Users} title={insideSharedFolder ? 'This folder is empty' : "Nothing's been shared with you yet"}>
              {!insideSharedFolder && 'When someone shares a folder or file with you, it shows up here.'}
            </EmptyState>
          }
          onOpenFolder={(folder: Folder) => setPath((p) => [...p, { id: folder.id, name: folder.name }])}
          onOpenFile={(file) => (getPreviewKind(file.name) ? setPreviewStart(file) : handleDownload(file))}
          onDownload={handleDownload}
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
