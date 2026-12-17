import { useQuery } from '@tanstack/react-query';
import { HardDrive, MonitorSmartphone, Users, Trash2, Settings as SettingsIcon, UserPlus, LogOut, Database, type LucideIcon } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { api } from '../api/client';
import { formatBytes } from '../lib/format';
import { useSettings } from '../settings/SettingsContext';
import { Brand } from './Brand';
import { InstallAppCard } from './InstallApp';
import { cn, IconButton } from './ui';
import { isItemDrag, useDropTarget } from '../lib/dragItems';

interface SidebarProps {
  isAdmin?: boolean;
  email?: string;
  onLogout: () => void;
  /** Called whenever a nav destination is picked: lets the mobile drawer close itself. */
  onNavigate?: () => void;
  /** When set, dragged items can be dropped on Bin to delete them. */
  onDropToBin?: () => void;
}

function NavItem({
  to,
  icon: Icon,
  label,
  count,
  onNavigate,
  onDropItems,
  active: forcedActive,
}: {
  to: string;
  icon: LucideIcon;
  label: string;
  count?: number;
  onNavigate?: () => void;
  onDropItems?: () => void;
  /** Overrides the URL-based guess (e.g. Computers vs My Drive, which share /drive/:id). */
  active?: boolean;
}) {
  const { pathname } = useLocation();
  const drop = useDropTarget((e) => !!onDropItems && isItemDrag(e), () => onDropItems?.());
  // Nested folder URLs (/drive/:id, /shared/:id) keep their section lit.
  const active =
    forcedActive ??
    (pathname === to || (to === '/' && pathname.startsWith('/drive/')) || (to !== '/' && pathname.startsWith(`${to}/`)));
  return (
    <Link
      to={to}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      {...drop.props}
      className={cn(
        'group relative flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[0.8125rem] font-medium transition-colors duration-150',
        drop.over
          ? 'bg-danger text-white ring-2 ring-danger/30'
          : active
            ? 'bg-surface text-fg shadow-soft ring-1 ring-line'
            : 'text-fg-muted hover:bg-hover hover:text-fg',
      )}
    >
      <Icon className={cn('h-4 w-4 shrink-0', active ? 'text-fg' : 'text-fg-subtle group-hover:text-fg-muted')} strokeWidth={1.75} />
      <span className="flex-1 truncate">{label}</span>
      {count !== undefined && count > 0 && <span className="num text-[0.6875rem] text-fg-subtle">{count}</span>}
    </Link>
  );
}

function SectionLabel({ children }: { children: string }) {
  return <div className="mb-1.5 mt-5 px-2.5 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-fg-subtle">{children}</div>;
}

export function Sidebar({ isAdmin, email, onLogout, onNavigate, onDropToBin }: SidebarProps) {
  const { settings } = useSettings();

  const { data: storage } = useQuery({
    queryKey: ['storage'],
    queryFn: () => api.getStorageUsage(),
    staleTime: 30_000,
  });
  // "Computers" is always there: the folder once a desktop app has
  // created it, otherwise a page to get the app.
  const { data: computers } = useQuery({
    queryKey: ['computers-folder'],
    queryFn: () => api.getComputersFolder(),
    staleTime: 60_000,
  });
  // Device folders live under Computers but share My Drive's /drive/:id
  // URLs: light the right one from the open folder's breadcrumb trail.
  const { pathname } = useLocation();
  const openFolderId = pathname.match(/^\/drive\/([^/]+)/)?.[1];
  const { data: openFolder } = useQuery({
    queryKey: ['folder', openFolderId],
    queryFn: () => api.getFolder(openFolderId!),
    enabled: !!openFolderId,
  });
  const inComputers =
    pathname === '/computers' ||
    (!!openFolderId && !!computers?.folderId && (openFolderId === computers.folderId || openFolder?.ancestors?.[0]?.id === computers.folderId));
  const { data: trash } = useQuery({
    queryKey: ['trash'],
    queryFn: () => api.getTrash(),
    staleTime: 30_000,
  });
  const binCount = trash ? trash.folders.length + trash.files.length : undefined;

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-line bg-sidebar transition-colors duration-200">
      <div className="flex h-14 shrink-0 items-center px-3.5">
        {settings.showBrand ? (
          <Link to="/" onClick={onNavigate} className="min-w-0 rounded-lg outline-offset-4">
            <Brand />
          </Link>
        ) : null}
      </div>

      <nav className="scrollbar-thin flex-1 overflow-y-auto px-2.5 pb-4">
        <SectionLabel>Drive</SectionLabel>
        <div className="flex flex-col gap-0.5">
          <NavItem to="/" icon={HardDrive} label="My Drive" onNavigate={onNavigate} active={inComputers ? false : undefined} />
          <NavItem to="/shared" icon={Users} label="Shared with me" onNavigate={onNavigate} />
          <NavItem
            to={computers?.folderId ? `/drive/${computers.folderId}` : '/computers'}
            icon={MonitorSmartphone}
            label="Computers"
            onNavigate={onNavigate}
            active={inComputers}
          />
          <NavItem to="/bin" icon={Trash2} label="Bin" count={binCount} onNavigate={onNavigate} onDropItems={onDropToBin} />
        </div>

        <SectionLabel>Controls</SectionLabel>
        <div className="flex flex-col gap-0.5">
          <NavItem to="/settings" icon={SettingsIcon} label="Settings" onNavigate={onNavigate} />
          {isAdmin && <NavItem to="/admin/invites" icon={UserPlus} label="Invites" onNavigate={onNavigate} />}
        </div>
      </nav>

      <div className="shrink-0 space-y-2 p-2.5">
        <InstallAppCard />
        {settings.showStorageCard && (
          <div className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 shadow-soft">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-subtle text-fg-muted">
              <Database className="h-4 w-4" strokeWidth={1.75} />
            </div>
            <div className="min-w-0 leading-tight">
              <div className="num truncate text-[0.8125rem] font-medium text-fg">
                {storage ? formatBytes(storage.usedBytes) : '...'}
              </div>
              <div className="truncate text-xs text-fg-subtle">Storage used</div>
            </div>
          </div>
        )}
        <div className="flex items-center gap-2.5 rounded-xl px-2 py-1.5">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-fg text-[0.6875rem] font-semibold uppercase text-canvas">
            {email?.[0] ?? '?'}
          </div>
          <span className="min-w-0 flex-1 truncate text-xs text-fg-muted" title={email}>
            {email}
          </span>
          <IconButton icon={LogOut} label="Sign out" size="sm" onClick={onLogout} />
        </div>
      </div>
    </aside>
  );
}
