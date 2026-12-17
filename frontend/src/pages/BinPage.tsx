import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw, Trash2 } from 'lucide-react';
import { api, ApiError } from '../api/client';
import { AppShell, PageHeader } from '../components/AppShell';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ItemIcon } from '../components/FileThumbnail';
import { Alert, Button, EmptyState, IconButton, SkeletonRows } from '../components/ui';
import { formatBytes, formatDate, formatDateTitle, plural } from '../lib/format';
import { typeLabel } from '../lib/fileIcons';
import { useSettings } from '../settings/SettingsContext';
import type { DriveFile, Folder } from '../api/types';

type BinEntry = { kind: 'folder'; item: Folder } | { kind: 'file'; item: DriveFile };

export function BinPage() {
  const queryClient = useQueryClient();
  const { settings } = useSettings();
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<BinEntry[] | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['trash'],
    queryFn: () => api.getTrash(),
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['trash'] });
    queryClient.invalidateQueries({ queryKey: ['folder'] });
    queryClient.invalidateQueries({ queryKey: ['storage'] });
  };

  const entries: BinEntry[] = [
    ...(data?.folders ?? []).map((item): BinEntry => ({ kind: 'folder', item })),
    ...(data?.files ?? []).map((item): BinEntry => ({ kind: 'file', item })),
  ].sort((a, b) => (b.item.deletedAt ?? '').localeCompare(a.item.deletedAt ?? ''));

  const restore = async (entry: BinEntry) => {
    setError(null);
    try {
      if (entry.kind === 'folder') await api.restoreFolder(entry.item.id);
      else await api.restoreFile(entry.item.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Restore failed');
    } finally {
      invalidate();
    }
  };

  const permanentlyDelete = async (targets: BinEntry[]) => {
    const results = await Promise.allSettled(
      targets.map((t) => (t.kind === 'folder' ? api.permanentlyDeleteFolder(t.item.id) : api.permanentlyDeleteFile(t.item.id))),
    );
    invalidate();
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length > 0) throw new Error(`Couldn't delete ${failed.length} of ${targets.length} items.`);
  };

  const totalBytes = (data?.files ?? []).reduce((sum, f) => sum + f.sizeBytes, 0);

  return (
    <>
      <AppShell crumbs={[{ label: 'Bin' }]}>
        <PageHeader
          title="Bin"
          description={
            data ? (
              <>
                {plural(entries.length, 'item')}
                {totalBytes > 0 && <> · {formatBytes(totalBytes)}</>}. Restore anything, or delete it for good.
              </>
            ) : (
              'Loading...'
            )
          }
          actions={
            entries.length > 0 && (
              <Button variant="danger-ghost" icon={Trash2} onClick={() => setConfirmDelete(entries)}>
                Empty Bin
              </Button>
            )
          }
        />

        {error && (
          <div className="mb-4">
            <Alert onDismiss={() => setError(null)}>{error}</Alert>
          </div>
        )}

        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-soft">
          {isLoading && <SkeletonRows rows={4} />}
          {data && entries.length === 0 && (
            <EmptyState icon={Trash2} title="The Bin is empty">
              Things you move to the Bin show up here until they're deleted for good.
            </EmptyState>
          )}
          {entries.length > 0 && (
            <div role="table" aria-label="Bin">
              <div
                role="row"
                className="flex h-10 items-center gap-3 border-b border-line bg-subtle/60 px-4 text-[0.6875rem] font-semibold uppercase tracking-[0.06em] text-fg-subtle"
              >
                <div className="min-w-0 flex-1">Name</div>
                <div className="hidden w-36 lg:block">Type</div>
                <div className="hidden w-24 sm:block">Size</div>
                <div className="hidden w-32 md:block">Deleted</div>
                <div className="w-[4.5rem]" />
              </div>
              <div className="divide-y divide-line">
                {entries.map((entry) => (
                  <div key={`${entry.kind}:${entry.item.id}`} role="row" className="group flex h-[var(--row-h)] items-center gap-3 px-4 transition-colors hover:bg-hover/70">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <ItemIcon file={entry.kind === 'file' ? entry.item : undefined} folder={entry.kind === 'folder' ? entry.item : undefined} />
                      <div className="min-w-0 leading-tight">
                        <div className="truncate text-sm font-medium text-fg">{entry.item.name}</div>
                        <div className="mt-0.5 truncate text-xs text-fg-subtle">
                          {entry.kind === 'folder' ? 'Folder and its contents' : typeLabel(entry.item.name)}
                        </div>
                      </div>
                    </div>
                    <div className="hidden w-36 truncate text-[0.8125rem] text-fg-muted lg:block">
                      {entry.kind === 'folder' ? 'Folder' : typeLabel(entry.item.name)}
                    </div>
                    <div className="num hidden w-24 text-[0.8125rem] text-fg-muted sm:block">
                      {entry.kind === 'file' ? formatBytes(entry.item.sizeBytes) : '–'}
                    </div>
                    <div className="num hidden w-32 text-[0.8125rem] text-fg-muted md:block" title={formatDateTitle(entry.item.deletedAt!)}>
                      {formatDate(entry.item.deletedAt!, settings.dateFormat)}
                    </div>
                    <div className="flex w-[4.5rem] justify-end gap-0.5">
                      <IconButton icon={RotateCcw} label="Restore" size="sm" onClick={() => restore(entry)} />
                      <IconButton icon={Trash2} label="Delete forever" size="sm" tone="danger" onClick={() => setConfirmDelete([entry])} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </AppShell>

      {confirmDelete && (
        <ConfirmDialog
          title={confirmDelete.length === 1 ? 'Delete forever' : 'Empty Bin'}
          message={
            confirmDelete.length === 1
              ? `Permanently delete "${confirmDelete[0].item.name}"? This cannot be undone.`
              : `Permanently delete all ${confirmDelete.length} items in the Bin? This cannot be undone.`
          }
          confirmLabel="Delete forever"
          danger
          onClose={() => setConfirmDelete(null)}
          onConfirm={() => permanentlyDelete(confirmDelete)}
        />
      )}
    </>
  );
}
