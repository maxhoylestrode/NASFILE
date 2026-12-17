import { useEffect, useState } from 'react';
import { Monitor, MonitorSmartphone } from 'lucide-react';
import { api } from '../api/client';
import { getFileInfo } from '../lib/fileIcons';
import { getPreviewKind } from '../lib/mediaType';
import { useSettings } from '../settings/SettingsContext';
import { cn } from './ui';
import { DefaultFolderIcon, FOLDER_ICON_BY_KEY, folderColorStyle } from '../lib/folderStyles';
import type { DriveFile } from '../api/types';

/**
 * Renders a real server-generated thumbnail for images/videos once one
 * is ready, falling back to the file-type icon otherwise (still loading,
 * not an image/video, generation failed server-side, or thumbnails
 * turned off in Settings). One request per mount; the backend caches
 * (GET /files/:id/thumbnail-url only generates once per file, ever).
 */
function useThumbnail(file: DriveFile, enabled: boolean) {
  const [url, setUrl] = useState<string | null>(null);
  const kind = getPreviewKind(file.name);

  useEffect(() => {
    if (!enabled || !kind || file.status !== 'complete') return;
    let cancelled = false;
    api
      .getThumbnailUrl(file.id)
      .then((res) => {
        if (!cancelled && res.status === 'ready' && res.url) setUrl(res.url);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [file.id, file.status, kind, enabled]);

  return enabled ? url : null;
}

export interface FolderLook {
  icon?: string | null;
  color?: string | null;
  /** My Computers: the Computers folder itself, and each device's folder. */
  system?: 'computers' | null;
  deviceId?: string | null;
}

/**
 * A folder's tile with its custom icon/colour (or the plain default).
 * `size` = 'row' (32px list tile), 'sm' (24px), or 'card' (fills a grid
 * card's preview area).
 */
export function FolderTile({ look, size = 'row', className }: { look?: FolderLook; size?: 'row' | 'sm' | 'card'; className?: string }) {
  const Icon =
    (look?.icon && FOLDER_ICON_BY_KEY[look.icon]) ||
    (look?.system === 'computers' ? MonitorSmartphone : look?.deviceId ? Monitor : DefaultFolderIcon);
  const style = folderColorStyle(look?.color);
  const tinted = !!style;
  if (size === 'card') {
    return (
      <div className={cn('flex h-full w-full items-center justify-center', tinted ? 'folder-tinted' : 'bg-subtle text-fg-muted', className)} style={style}>
        <Icon className="h-10 w-10" strokeWidth={1.25} fill="currentColor" fillOpacity={0.1} />
      </div>
    );
  }
  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-center rounded-md border',
        size === 'sm' ? 'h-6 w-6' : 'h-8 w-8',
        tinted ? 'folder-tinted' : 'border-line bg-subtle text-fg-muted',
        className,
      )}
      style={style}
    >
      <Icon className={size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4'} strokeWidth={1.75} fill="currentColor" fillOpacity={0.12} />
    </div>
  );
}

/** 32px rounded tile used in list rows. */
export function ItemIcon({ file, folder }: { file?: DriveFile; folder?: boolean | FolderLook }) {
  if (folder || !file) {
    return <FolderTile look={typeof folder === 'object' ? folder : undefined} />;
  }
  return <FileTile file={file} />;
}

function FileTile({ file }: { file: DriveFile }) {
  const { settings } = useSettings();
  const url = useThumbnail(file, settings.showThumbnails);
  const { icon: Icon, color } = getFileInfo(file.name);
  return (
    <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-md border border-line bg-subtle">
      {url ? (
        <img src={url} alt="" loading="lazy" className="h-full w-full animate-fade-in object-cover" />
      ) : (
        <Icon className={cn('h-4 w-4', color)} strokeWidth={1.75} />
      )}
    </div>
  );
}

/** Full-bleed preview area at the top of a grid card. */
export function CardPreview({ file, folder }: { file?: DriveFile; folder?: boolean | FolderLook }) {
  if (folder || !file) {
    return <FolderTile size="card" look={typeof folder === 'object' ? folder : undefined} />;
  }
  return <CardFilePreview file={file} />;
}

function CardFilePreview({ file }: { file: DriveFile }) {
  const { settings } = useSettings();
  const url = useThumbnail(file, settings.showThumbnails);
  const { icon: Icon, color, ext } = getFileInfo(file.name);
  if (url) {
    return <img src={url} alt="" loading="lazy" className="h-full w-full animate-fade-in object-cover" />;
  }
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-subtle">
      <Icon className={cn('h-9 w-9', color)} strokeWidth={1.25} />
      {ext && <span className="num text-[0.625rem] font-medium uppercase tracking-wider text-fg-subtle">{ext}</span>}
    </div>
  );
}
