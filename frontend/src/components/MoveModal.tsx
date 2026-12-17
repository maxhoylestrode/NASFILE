import { useEffect, useState } from 'react';
import { Folder as FolderIcon, ChevronRight, HardDrive } from 'lucide-react';
import { api } from '../api/client';
import type { Folder } from '../api/types';
import { Modal, ModalFooter } from './Modal';
import { Alert, Button, cn } from './ui';

interface MoveModalProps {
  title: string;
  rootFolderId: string;
  /** Folder ids that shouldn't be selectable (e.g. the item's own id, to block moving a folder into itself). */
  disabledIds?: string[];
  onMove: (destinationFolderId: string) => Promise<unknown>;
  onClose: () => void;
}

export function MoveModal({ title, rootFolderId, disabledIds = [], onMove, onClose }: MoveModalProps) {
  const [path, setPath] = useState<{ id: string; name: string }[]>([{ id: rootFolderId, name: 'My Drive' }]);
  const currentId = path[path.length - 1].id;
  const [subfolders, setSubfolders] = useState<Folder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .getFolder(currentId)
      .then((res) => {
        if (!cancelled) setSubfolders(res.subfolders);
      })
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : 'Failed to load'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [currentId]);

  const handleMoveHere = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await onMove(currentId);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Move failed');
      setSubmitting(false);
    }
  };

  return (
    <Modal title={title} description="Pick a destination folder." onClose={onClose}>
      <nav className="mb-2 flex flex-wrap items-center gap-0.5 text-xs text-fg-muted">
        {path.map((crumb, i) => (
          <span key={crumb.id} className="flex items-center gap-0.5">
            {i > 0 && <ChevronRight className="h-3 w-3 text-fg-subtle" />}
            <button
              onClick={() => setPath((p) => p.slice(0, i + 1))}
              className={cn('rounded px-1.5 py-0.5 hover:bg-hover', i === path.length - 1 && 'font-medium text-fg')}
            >
              {crumb.name}
            </button>
          </span>
        ))}
      </nav>

      <div className="scrollbar-thin h-60 overflow-y-auto rounded-lg border border-line bg-surface p-1">
        {loading ? (
          <div className="space-y-1 p-1">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-8 animate-pulse rounded-md bg-subtle" />
            ))}
          </div>
        ) : subfolders.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-fg-subtle">
            <HardDrive className="h-5 w-5" strokeWidth={1.5} />
            No subfolders here
          </div>
        ) : (
          subfolders.map((f) => {
            const disabled = disabledIds.includes(f.id);
            return (
              <button
                key={f.id}
                onClick={() => !disabled && setPath((p) => [...p, { id: f.id, name: f.name }])}
                disabled={disabled}
                className="group flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-fg hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
              >
                <FolderIcon className="h-4 w-4 text-fg-subtle" strokeWidth={1.75} />
                <span className="flex-1 truncate">{f.name}</span>
                <ChevronRight className="h-3.5 w-3.5 text-fg-subtle opacity-0 group-hover:opacity-100" />
              </button>
            );
          })
        )}
      </div>

      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}

      <ModalFooter>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" onClick={handleMoveHere} disabled={submitting || disabledIds.includes(currentId)}>
          {submitting ? 'Moving...' : `Move to ${path[path.length - 1].name}`}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
