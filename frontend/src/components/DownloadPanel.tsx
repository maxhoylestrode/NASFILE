import { CheckCircle2, FolderDown, Loader2, AlertTriangle, X } from 'lucide-react';
import { cancelJob, dismissJob, dismissNotice, useDownloads } from '../lib/downloads';
import { formatBytes } from '../lib/format';
import { Modal, ModalFooter } from './Modal';
import { Button, IconButton } from './ui';

/** Progress for "Download as folder", plus the "your browser can't" explainer. */
export function DownloadPanel() {
  const { jobs, notice } = useDownloads();
  return (
    <>
      {jobs.length > 0 && (
        <div className="fixed bottom-4 left-4 right-4 z-40 space-y-2 sm:right-auto sm:w-80 lg:left-[17rem]">
          {jobs.map((j) => {
            const pct = j.totalBytes ? Math.min(100, Math.round((j.doneBytes / j.totalBytes) * 100)) : j.state === 'done' ? 100 : 0;
            return (
              <div key={j.id} role="status" className="shadow-pop animate-slide-up rounded-2xl bg-raised p-3.5">
                <div className="flex items-center gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-subtle text-fg-muted">
                    {j.state === 'running' ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : j.state === 'done' ? (
                      <CheckCircle2 className="h-4 w-4 text-ok" />
                    ) : j.state === 'failed' ? (
                      <AlertTriangle className="h-4 w-4 text-warn" />
                    ) : (
                      <FolderDown className="h-4 w-4" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 leading-tight">
                    <div className="truncate text-[0.8125rem] font-medium text-fg">
                      {j.state === 'done' ? 'Saved ' : j.state === 'cancelled' ? 'Stopped ' : 'Saving '}
                      {j.name}
                    </div>
                    <div className="num truncate text-xs text-fg-subtle">
                      {!j.totalFiles
                        ? j.state === 'running'
                          ? 'Listing files...'
                          : 'Nothing to save'
                        : j.state === 'done'
                          ? `${j.totalFiles} ${j.totalFiles === 1 ? 'file' : 'files'} · ${formatBytes(j.totalBytes)}`
                          : `${j.doneFiles} of ${j.totalFiles} files · ${formatBytes(j.doneBytes)} of ${formatBytes(j.totalBytes)}`}
                    </div>
                  </div>
                  {j.state === 'running' ? (
                    <Button size="sm" variant="ghost" onClick={() => cancelJob(j.id)}>
                      Stop
                    </Button>
                  ) : (
                    <IconButton icon={X} label="Dismiss" size="sm" onClick={() => dismissJob(j.id)} />
                  )}
                </div>
                {j.state === 'running' && (
                  <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-subtle">
                    <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${pct}%` }} />
                  </div>
                )}
                {j.error && (
                  <details className="mt-2 text-xs text-warn">
                    <summary className="cursor-pointer">{j.error}</summary>
                    <ul className="mt-1 max-h-32 overflow-y-auto text-fg-muted">
                      {j.failedFiles.slice(0, 50).map((f) => (
                        <li key={f} className="truncate">
                          {f}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            );
          })}
        </div>
      )}

      {notice && (
        <Modal
          title="This browser can't save folders"
          description="Saving straight into a folder only works in browsers that let websites write to a folder you pick."
          onClose={dismissNotice}
        >
          <div className="space-y-3 text-sm text-fg-muted">
            {notice === 'brave' ? (
              <p>
                Brave has this switched off by default. To turn it on, open <span className="num rounded bg-subtle px-1 text-fg">brave://flags</span>, search for{' '}
                <span className="font-medium text-fg">File System Access API</span>, set it to Enabled and restart Brave.
              </p>
            ) : (
              <p>Chrome and Edge can do it; Firefox and Safari can't yet.</p>
            )}
            <p>
              Meanwhile, <span className="font-medium text-fg">Download as .zip</span> gets you the same files and folders in one file. To keep a folder on your
              computer as a normal folder that stays up to date, use RackNAS's <span className="font-medium text-fg">Sync a folder from your drive</span>.
            </p>
          </div>
          <ModalFooter>
            <Button variant="primary" onClick={dismissNotice}>
              OK
            </Button>
          </ModalFooter>
        </Modal>
      )}
    </>
  );
}
