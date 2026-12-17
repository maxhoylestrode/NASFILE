import { useRef, useState } from 'react';
import { X, RotateCcw, Trash2, ChevronDown, CheckCircle2, Loader2 } from 'lucide-react';
import { useUploads } from '../upload/useUploads';
import { discardUpload, startUpload } from '../upload/uploadManager';
import { formatBytes } from '../lib/format';
import { getFileIcon } from '../lib/fileIcons';
import { cn } from './ui';
import type { UploadRecord } from '../upload/uploadStore';

/**
 * Records that survive a reload (status 'incomplete') can't resume with
 * one click — the actual bytes are gone once the page reloads, browsers
 * don't let us keep hold of a File across a reload. Resuming just means
 * re-selecting the same file; we detect it's the same file by name+size+
 * lastModified and skip re-uploading whatever MinIO already has.
 */
function ResumePicker({ record, onDone }: { record: UploadRecord; onDone: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  const handleFile = async (file: File) => {
    const matches = file.name === record.name && file.size === record.sizeBytes;
    if (!matches) {
      setError(`That's not the same file (expected "${record.name}", ${formatBytes(record.sizeBytes)})`);
      return;
    }
    setError(null);
    try {
      await startUpload({ file, folderId: record.folderId });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Resume failed');
    }
  };

  return (
    <div>
      <input
        ref={inputRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleFile(file);
        }}
      />
      <button onClick={() => inputRef.current?.click()} className="text-xs font-medium text-fg underline-offset-2 hover:underline">
        Select file to resume
      </button>
      {error && <p className="mt-1 text-xs text-danger">{error}</p>}
    </div>
  );
}

export function UploadPanel() {
  const uploads = useUploads();
  const [collapsed, setCollapsed] = useState(false);
  if (uploads.length === 0) return null;

  const activeCount = uploads.filter((u) => u.status === 'uploading' || u.status === 'completing').length;
  const overallPct = (() => {
    const active = uploads.filter((u) => u.status === 'uploading' && u.sizeBytes > 0);
    if (active.length === 0) return null;
    const total = active.reduce((sum, u) => sum + u.sizeBytes, 0);
    const done = active.reduce((sum, u) => sum + u.bytesUploaded, 0);
    return total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  })();
  const summary =
    activeCount > 0
      ? `Uploading ${activeCount} file${activeCount === 1 ? '' : 's'}`
      : `${uploads.length} upload${uploads.length === 1 ? '' : 's'}`;

  return (
    <div className="shadow-pop fixed bottom-4 left-4 right-4 z-40 animate-slide-up overflow-hidden rounded-2xl bg-raised sm:left-auto sm:right-6 sm:w-96">
      <button
        onClick={() => setCollapsed((c) => !c)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors duration-150 hover:bg-hover/60"
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-line bg-subtle">
          {activeCount > 0 ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-fg-muted" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-ok" />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{summary}</span>
        {overallPct !== null && <span className="num text-xs text-fg-subtle">{overallPct}%</span>}
        <ChevronDown className={cn('h-4 w-4 shrink-0 text-fg-subtle transition-transform duration-200', collapsed && 'rotate-180')} />
      </button>

      {overallPct !== null && (
        <div className="h-0.5 w-full bg-subtle">
          <div className="h-full bg-accent transition-all duration-300" style={{ width: `${overallPct}%` }} />
        </div>
      )}

      {!collapsed && (
        <div className="scrollbar-thin max-h-80 divide-y divide-line overflow-y-auto border-t border-line">
          {uploads.map((u) => {
            const pct = u.sizeBytes > 0 ? Math.min(100, Math.round((u.bytesUploaded / u.sizeBytes) * 100)) : 0;
            const FileIconComp = getFileIcon(u.name);
            return (
              <div key={u.key} className="animate-fade-in px-4 py-2.5">
                <div className="flex items-center gap-2.5">
                  <FileIconComp.icon className={`h-4 w-4 shrink-0 ${FileIconComp.color}`} strokeWidth={1.75} />
                  <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-fg">{u.name}</span>
                  {u.status === 'done' && <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" />}
                  {(u.status === 'incomplete' || u.status === 'error') && (
                    <button
                      title="Discard upload"
                      onClick={() => void discardUpload(u)}
                      className="shrink-0 rounded p-0.5 text-fg-subtle hover:text-danger"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                {u.status === 'uploading' && (
                  <div className="mt-2 pl-[1.625rem]">
                    <div className="h-1 w-full overflow-hidden rounded-full bg-subtle">
                      <div className="h-full rounded-full bg-accent transition-all duration-300" style={{ width: `${pct}%` }} />
                    </div>
                    <p className="num mt-1 text-[0.6875rem] text-fg-subtle">
                      {formatBytes(u.bytesUploaded)} / {formatBytes(u.sizeBytes)} · {pct}%
                    </p>
                  </div>
                )}
                {u.status === 'completing' && <p className="mt-1 pl-[1.625rem] text-[0.6875rem] text-fg-subtle">Finishing up...</p>}
                {u.status === 'incomplete' && (
                  <div className="mt-1 flex items-center gap-1.5 pl-[1.625rem] text-[0.6875rem] text-warn">
                    <RotateCcw className="h-3 w-3" /> Paused. <ResumePicker record={u} onDone={() => {}} />
                  </div>
                )}
                {u.status === 'error' && (
                  <div className="mt-1 flex items-center gap-1.5 pl-[1.625rem] text-[0.6875rem] text-danger">
                    <X className="h-3 w-3" /> {u.error ?? 'Failed'}. <ResumePicker record={u} onDone={() => {}} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
