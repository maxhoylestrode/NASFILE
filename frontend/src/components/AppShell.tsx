import { Fragment, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Menu } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { useSettings } from '../settings/SettingsContext';
import { Sidebar } from './Sidebar';
import { UploadPanel } from './UploadPanel';
import { DownloadPanel } from './DownloadPanel';
import { ThemeToggle } from './ThemeToggle';
import { cn, IconButton, Pill } from './ui';
import { isItemDrag, useDropTarget } from '../lib/dragItems';

export interface Crumb {
  label: string;
  onClick?: () => void;
  /** Folder id: makes the crumb a drop target for dragged items. */
  id?: string;
}

/** Where dragged items were dropped outside the file list. */
export type ShellDropTarget = { kind: 'folder'; id: string; name: string } | { kind: 'bin' };

interface AppShellProps {
  children: ReactNode;
  /** Trail shown in the header after the app name, e.g. ["Drive", "My Drive", "Photos"]. */
  crumbs?: Crumb[];
  /** Right-hand side of the header, e.g. the primary "New" button. */
  actions?: ReactNode;
  /** Enables dropping dragged items on breadcrumbs (move up) and Bin (delete). */
  onDropItems?: (target: ShellDropTarget) => void;
}

/** Live "is the NAS answering" indicator, from /healthz. */
function ServerStatus() {
  const { isError, isSuccess } = useQuery({
    queryKey: ['healthz'],
    queryFn: async () => {
      const res = await fetch('/healthz', { cache: 'no-store' });
      if (!res.ok) throw new Error('unhealthy');
      return true;
    },
    refetchInterval: 30_000,
    retry: 0,
  });
  if (isError) return <Pill tone="danger">Offline</Pill>;
  if (isSuccess) return <Pill tone="ok">Online</Pill>;
  return <Pill>Connecting</Pill>;
}

/**
 * Shared page shell (Sidebar + header + scrollable main + UploadPanel)
 * used by every authenticated page. Below md the sidebar becomes an
 * off-canvas drawer toggled from the header.
 */
export function AppShell({ children, crumbs = [], actions, onDropItems }: AppShellProps) {
  const { user, logout } = useAuth();
  const { settings } = useSettings();
  const [navOpen, setNavOpen] = useState(false);
  const location = useLocation();

  // Any route change closes the drawer. Adjusted during render rather
  // than in an effect so it's not an extra commit for a derived reset.
  const [lastPathname, setLastPathname] = useState(location.pathname);
  if (location.pathname !== lastPathname) {
    setLastPathname(location.pathname);
    setNavOpen(false);
  }

  const appName = settings.appName.trim() || 'Silo';

  return (
    <div className="flex h-dvh bg-canvas text-fg transition-colors duration-200">
      {navOpen && (
        <div
          className="fixed inset-0 z-30 animate-fade-in bg-black/40 backdrop-blur-[2px] md:hidden"
          onClick={() => setNavOpen(false)}
          role="presentation"
        />
      )}

      <div
        className={cn(
          'fixed inset-y-0 left-0 z-40 transition-transform duration-200 md:static md:z-auto md:translate-x-0',
          navOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <Sidebar
          isAdmin={user?.isAdmin}
          email={user?.email}
          onLogout={logout}
          onNavigate={() => setNavOpen(false)}
          onDropToBin={onDropItems ? () => onDropItems({ kind: 'bin' }) : undefined}
        />
      </div>

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-canvas/80 px-4 backdrop-blur sm:px-6 lg:px-8">
          <IconButton icon={Menu} label="Menu" className="-ml-1 md:hidden" onClick={() => setNavOpen(true)} />
          <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1 text-[0.8125rem]">
            <Link to="/" className="hidden shrink-0 rounded px-1 text-fg-muted transition-colors hover:text-fg sm:inline">
              {appName}
            </Link>
            {crumbs.map((c, i) => {
              const last = i === crumbs.length - 1;
              return (
                <Fragment key={`${c.label}-${i}`}>
                  <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 text-fg-subtle', i === 0 && 'hidden sm:block')} />
                  {c.onClick && !last ? (
                    <CrumbButton crumb={c} onDropItems={onDropItems} />
                  ) : (
                    <span className={cn('min-w-0 truncate px-1', last ? 'font-medium text-fg' : 'text-fg-muted')}>{c.label}</span>
                  )}
                </Fragment>
              );
            })}
          </nav>
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <span className="hidden sm:inline-flex">
              <ServerStatus />
            </span>
            <ThemeToggle />
            {actions}
          </div>
        </header>

        <main className="scrollbar-thin flex-1 overflow-y-auto">
          <div
            className={cn(
              'px-4 pb-24 pt-6 sm:px-6 lg:px-8 lg:pt-8',
              settings.contentWidth === 'contained' ? 'mx-auto max-w-6xl' : 'w-full',
            )}
          >
            {children}
          </div>
        </main>
      </div>

      <UploadPanel />
      <DownloadPanel />
    </div>
  );
}

/** A breadcrumb that also accepts dragged items ("move up to here"). */
function CrumbButton({ crumb, onDropItems }: { crumb: Crumb; onDropItems?: (t: ShellDropTarget) => void }) {
  const drop = useDropTarget(
    (e) => !!onDropItems && !!crumb.id && isItemDrag(e),
    () => onDropItems?.({ kind: 'folder', id: crumb.id!, name: crumb.label }),
  );
  return (
    <button
      onClick={crumb.onClick}
      {...drop.props}
      className={cn(
        'min-w-0 truncate rounded px-1 transition-all',
        drop.over ? 'bg-accent px-2 py-0.5 text-accent-fg' : 'text-fg-muted hover:text-fg',
      )}
    >
      {crumb.label}
    </button>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="truncate text-2xl font-semibold tracking-tight text-fg sm:text-[1.75rem]">{title}</h1>
        {description && <p className="mt-1 text-sm text-fg-muted">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}
