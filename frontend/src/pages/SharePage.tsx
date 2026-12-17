import { useEffect, type CSSProperties } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Download, Folder as FolderIcon, ChevronRight, Link2Off, Clock, FileArchive, HardDrive } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { PublicFileInfo, PublicLinkInfo } from '../api/types';
import { LOGOS } from '../settings/logos';
import { contrastText, type LogoKey } from '../settings/settings';
import { getFileInfo, typeLabel } from '../lib/fileIcons';
import { getPreviewKind } from '../lib/mediaType';
import { formatBytes, formatDate, plural } from '../lib/format';
import { ThemeToggle } from '../components/ThemeToggle';
import { cn } from '../components/ui';

/**
 * Public download page for an "anyone with the link" share: /s/:token.
 * No sign-in. Branded with the owner's drive name, logo and accent (not
 * the visitor's own settings), and the server adds OpenGraph tags to
 * this URL so it unfurls into a preview card in Discord etc.
 */
export function SharePage() {
  const { token = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const folderId = params.get('folder') ?? undefined;

  const { data, error, isLoading } = useQuery({
    queryKey: ['public-link', token, folderId],
    queryFn: () => api.getPublicLink(token, folderId),
    placeholderData: (prev) => prev,
  });

  const brand = data?.brand;
  const title = data ? (data.kind === 'file' ? data.file.name : data.folder.name) : null;

  useEffect(() => {
    if (title && brand) document.title = `${title} · ${brand.appName}`;
  }, [title, brand]);

  const accentStyle = brand?.accent
    ? ({ '--accent': brand.accent, '--accent-fg': contrastText(brand.accent) } as CSSProperties)
    : undefined;
  const Logo = (brand?.logo && LOGOS[brand.logo as LogoKey]) || HardDrive;

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-fg" style={accentStyle}>
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-4 sm:px-6">
        {brand ? (
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface shadow-soft">
              <Logo className="h-4 w-4" strokeWidth={1.75} style={brand.accent ? { color: brand.accent } : undefined} />
            </div>
            <div className="min-w-0 leading-tight">
              <div className="truncate text-[0.9375rem] font-semibold tracking-tight">{brand.appName}</div>
              {brand.tagline && <div className="truncate text-xs text-fg-subtle">{brand.tagline}</div>}
            </div>
          </div>
        ) : (
          <div className="h-8 w-32 animate-pulse rounded-lg bg-subtle" />
        )}
        <span className="flex-1" />
        <ThemeToggle />
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-10 sm:px-6 sm:py-16">
        {isLoading && <div className="h-72 animate-pulse rounded-2xl border border-line bg-surface" />}
        {error && !data && <LinkError error={error} />}
        {data?.kind === 'file' && <FileView token={token} info={data} />}
        {data?.kind === 'folder' && (
          <FolderView
            token={token}
            info={data}
            onOpen={(id) => setParams(id === data.folder.path[0]?.id ? {} : { folder: id })}
          />
        )}
      </main>

      <footer className="pb-8 text-center text-xs text-fg-subtle">
        Shared from {brand?.appName ?? 'Silo'}. Anyone with this link can view and download.
      </footer>
    </div>
  );
}

function LinkError({ error }: { error: unknown }) {
  const expired = error instanceof ApiError && error.status === 410;
  return (
    <div className="flex animate-fade-in flex-col items-center rounded-2xl border border-line bg-surface px-6 py-16 text-center shadow-soft">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-line bg-subtle text-fg-subtle">
        {expired ? <Clock className="h-5 w-5" /> : <Link2Off className="h-5 w-5" />}
      </div>
      <h1 className="text-lg font-semibold tracking-tight">{expired ? 'This link has expired' : "This link doesn't work"}</h1>
      <p className="mt-1 max-w-sm text-sm text-fg-muted">
        {expired
          ? 'Ask whoever shared it for a new one.'
          : "It may have been turned off, or the file was moved to the Bin. Ask whoever shared it for a new link."}
      </p>
    </div>
  );
}

function LinkMeta({ link }: { link: PublicLinkInfo['link'] }) {
  return (
    <p className="num mt-4 text-xs text-fg-subtle">
      {plural(link.downloadCount, 'download')}
      {link.expiresAt && <> · link expires {formatDate(link.expiresAt)}</>}
    </p>
  );
}

const primaryBtn =
  'inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-accent px-6 text-sm font-semibold text-accent-fg shadow-soft transition-all duration-150 hover:opacity-90 active:scale-[0.98]';

function FileView({ token, info }: { token: string; info: Extract<PublicLinkInfo, { kind: 'file' }> }) {
  const { file } = info;
  const preview = getPreviewKind(file.name);
  const { icon: Icon, color, ext } = getFileInfo(file.name);
  const raw = `/public/${encodeURIComponent(token)}`;

  return (
    <div className="shadow-pop animate-slide-up overflow-hidden rounded-2xl bg-raised">
      {preview === 'image' && (
        <div className="flex max-h-[60vh] items-center justify-center border-b border-line bg-subtle">
          <img src={raw} alt={file.name} className="max-h-[60vh] w-auto object-contain" />
        </div>
      )}
      {preview === 'video' && (
        <div className="border-b border-line bg-black">
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <video src={raw} controls preload="metadata" className="max-h-[60vh] w-full" />
        </div>
      )}
      <div className="flex flex-col items-center px-6 py-10 text-center sm:px-10">
        {!preview && (
          <div className="mb-5 flex h-16 w-16 flex-col items-center justify-center gap-0.5 rounded-2xl border border-line bg-subtle">
            <Icon className={cn('h-7 w-7', color)} strokeWidth={1.5} />
            {ext && <span className="num text-[0.5625rem] font-semibold uppercase tracking-wider text-fg-subtle">{ext}</span>}
          </div>
        )}
        <h1 className="max-w-full break-words text-xl font-semibold tracking-tight sm:text-2xl">{file.name}</h1>
        <p className="num mt-1.5 text-sm text-fg-muted">
          {formatBytes(file.sizeBytes)} · {typeLabel(file.name)}
        </p>
        <a href={`${raw}/download`} className={cn(primaryBtn, 'mt-7')}>
          <Download className="h-4 w-4" /> Download
        </a>
        <LinkMeta link={info.link} />
      </div>
    </div>
  );
}

function FolderView({
  token,
  info,
  onOpen,
}: {
  token: string;
  info: Extract<PublicLinkInfo, { kind: 'folder' }>;
  onOpen: (folderId: string) => void;
}) {
  const { folder } = info;
  const base = `/public/${encodeURIComponent(token)}`;
  const isRoot = folder.path.length <= 1;
  const zipHref = `${base}/zip${isRoot ? '' : `?folder=${folder.id}`}`;
  const empty = folder.subfolders.length === 0 && folder.files.length === 0;

  return (
    <div className="animate-slide-up space-y-5">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          {folder.path.length > 1 && (
            <nav aria-label="Folder path" className="mb-2 flex flex-wrap items-center gap-0.5 text-[0.8125rem] text-fg-muted">
              {folder.path.map((p, i) => (
                <span key={p.id} className="flex items-center gap-0.5">
                  {i > 0 && <ChevronRight className="h-3.5 w-3.5 text-fg-subtle" />}
                  {i < folder.path.length - 1 ? (
                    <button onClick={() => onOpen(p.id)} className="rounded px-1 hover:text-fg">
                      {p.name}
                    </button>
                  ) : (
                    <span className="px-1 font-medium text-fg">{p.name}</span>
                  )}
                </span>
              ))}
            </nav>
          )}
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-surface text-fg-muted shadow-soft">
              <FolderIcon className="h-5 w-5" strokeWidth={1.5} fill="currentColor" fillOpacity={0.1} />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-xl font-semibold tracking-tight sm:text-2xl">{folder.name}</h1>
              <p className="num text-sm text-fg-muted">
                {plural(folder.totalFiles, 'file')} · {formatBytes(folder.totalBytes)}
              </p>
            </div>
          </div>
        </div>
        {folder.totalFiles > 0 && (
          <a href={zipHref} className={primaryBtn}>
            <FileArchive className="h-4 w-4" /> Download all (.zip)
          </a>
        )}
      </div>

      <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-soft">
        {empty ? (
          <p className="px-6 py-14 text-center text-sm text-fg-subtle">This folder is empty.</p>
        ) : (
          <div className="divide-y divide-line">
            {folder.subfolders.map((sf) => (
              <button
                key={sf.id}
                onClick={() => onOpen(sf.id)}
                className="group flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-hover/70"
              >
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line bg-subtle text-fg-muted">
                  <FolderIcon className="h-4 w-4" strokeWidth={1.75} fill="currentColor" fillOpacity={0.12} />
                </div>
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{sf.name}</span>
                <ChevronRight className="h-4 w-4 text-fg-subtle transition-transform group-hover:translate-x-0.5" />
              </button>
            ))}
            {folder.files.map((f) => (
              <FileRow key={f.id} file={f} href={`${base}/download?file=${f.id}`} />
            ))}
          </div>
        )}
      </div>
      <LinkMeta link={info.link} />
    </div>
  );
}

function FileRow({ file, href }: { file: PublicFileInfo; href: string }) {
  const { icon: Icon, color } = getFileInfo(file.name);
  return (
    <a href={href} className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-hover/70" title={`Download ${file.name}`}>
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line bg-subtle">
        <Icon className={cn('h-4 w-4', color)} strokeWidth={1.75} />
      </div>
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-sm font-medium">{file.name}</span>
        <span className="num mt-0.5 block text-xs text-fg-subtle">
          {formatBytes(file.sizeBytes)} · {typeLabel(file.name)}
        </span>
      </span>
      <span className="flex h-8 w-8 items-center justify-center rounded-md text-fg-subtle transition-colors group-hover:bg-hover group-hover:text-fg">
        <Download className="h-4 w-4" />
      </span>
    </a>
  );
}
