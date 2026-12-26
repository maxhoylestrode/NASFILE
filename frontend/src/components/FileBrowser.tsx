import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Search,
  List,
  LayoutGrid,
  Columns3,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  MoreHorizontal,
  Download,
  FileArchive,
  FolderDown,
  Share2,
  Pencil,
  Palette,
  FolderInput,
  Trash2,
  FolderOpen,
  Eye,
  Plus,
  Upload,
  X,
  SearchX,
  Check,
  Users,
  Globe,
} from 'lucide-react';
import type { DriveFile, Folder } from '../api/types';
import { useSettings } from '../settings/SettingsContext';
import type { ColumnKey, SortKey } from '../settings/settings';
import { displayName, formatBytes, formatDate, formatDateTitle, plural } from '../lib/format';
import { getFileInfo, typeLabel, type FileCategory } from '../lib/fileIcons';
import { getPreviewKind } from '../lib/mediaType';
import { ItemIcon, CardPreview } from './FileThumbnail';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { draggedItems, endItemDrag, isFileDrag, isItemDrag, startItemDrag, useDropTarget } from '../lib/dragItems';
import { collectDroppedFiles, type PendingUpload } from '../lib/folderUpload';
import {
  Button,
  Checkbox,
  Chip,
  Dropdown,
  IconButton,
  Kbd,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  Pill,
  Segmented,
  SkeletonRows,
  Switch,
  cn,
  EmptyState,
} from './ui';

type WithOwner<T> = T & { ownerEmail?: string };

export type Entry =
  | { kind: 'folder'; key: string; item: WithOwner<Folder> }
  | { kind: 'file'; key: string; item: WithOwner<DriveFile> };

type FilterKey = 'folder' | 'image' | 'video' | 'audio' | 'docs' | 'archive' | 'other';

const FILTERS: { key: FilterKey; label: string; dot: string }[] = [
  { key: 'folder', label: 'Folders', dot: 'bg-fg-subtle' },
  { key: 'image', label: 'Images', dot: 'bg-emerald-500' },
  { key: 'video', label: 'Videos', dot: 'bg-rose-500' },
  { key: 'audio', label: 'Audio', dot: 'bg-purple-500' },
  { key: 'docs', label: 'Documents', dot: 'bg-blue-500' },
  { key: 'archive', label: 'Archives', dot: 'bg-amber-500' },
  { key: 'other', label: 'Other', dot: 'bg-sky-500' },
];

function filterKeyOf(e: Entry): FilterKey {
  if (e.kind === 'folder') return 'folder';
  const cat: FileCategory = getFileInfo(e.item.name).key;
  if (cat === 'image' || cat === 'video' || cat === 'audio' || cat === 'archive') return cat;
  if (cat === 'document' || cat === 'pdf' || cat === 'sheet') return 'docs';
  return 'other';
}

const COLUMN_LABELS: Record<ColumnKey, string> = {
  type: 'Type',
  size: 'Size',
  modified: 'Modified',
  created: 'Created',
};

export interface FileBrowserProps {
  folders: WithOwner<Folder>[];
  files: WithOwner<DriveFile>[];
  isLoading?: boolean;
  error?: ReactNode;
  /** Changes when the user navigates: clears search, filters and selection. */
  resetKey: string;
  readOnly?: boolean;
  showOwner?: boolean;
  empty: ReactNode;
  onOpenFolder: (folder: Folder) => void;
  onOpenFile: (file: DriveFile) => void;
  onDownload: (file: DriveFile) => void;
  /** Folders, or several items: as one .zip / into a folder the user picks. */
  onDownloadZip?: (entries: Entry[]) => void;
  onSaveAsFolder?: (entries: Entry[]) => void;
  onShare?: (entry: Entry) => void;
  onRename?: (entry: Entry) => void;
  onMove?: (entries: Entry[]) => void;
  onDelete?: (entries: Entry[]) => void;
  onCreateFolder?: (name: string) => Promise<unknown>;
  onUpload?: () => void;
  /** Folders only: pick a custom icon/colour. */
  onCustomize?: (folder: Folder) => void;
  /** Drag-and-drop move: items dropped onto a folder in this list. */
  onMoveInto?: (entries: Entry[], target: DropFolder) => void;
  /** Files/folders dragged in from the computer and dropped onto a folder row. */
  onUploadInto?: (pending: Promise<PendingUpload[]>, target: DropFolder) => void;
}

export interface DropFolder {
  id: string;
  name: string;
}

/** What a row/card needs to be dragged and to accept drops. */
interface DndBindings {
  draggable: boolean;
  dragging: boolean;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  accepts: (e: React.DragEvent) => boolean;
  onDrop: (e: React.DragEvent) => void;
}

export function FileBrowser(props: FileBrowserProps) {
  const { folders, files, isLoading, error, resetKey, readOnly, showOwner, empty } = props;
  const { settings, update } = useSettings();
  const { view, sortKey, sortDir, foldersFirst, columns, showExtensions, dateFormat } = settings;

  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Set<FilterKey>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; entries: Entry[] } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Navigating somewhere else resets the view state (derived reset, done
  // during render instead of in an effect).
  const [lastResetKey, setLastResetKey] = useState(resetKey);
  if (resetKey !== lastResetKey) {
    setLastResetKey(resetKey);
    setQuery('');
    setFilters(new Set());
    setSelected(new Set());
    setAnchor(null);
  }

  const canSelect = !readOnly && !!(props.onMove || props.onDelete);

  const all: Entry[] = useMemo(
    () => [
      ...folders.map((item): Entry => ({ kind: 'folder', key: `d:${item.id}`, item })),
      ...files.map((item): Entry => ({ kind: 'file', key: `f:${item.id}`, item })),
    ],
    [folders, files],
  );

  const counts = useMemo(() => {
    const c = new Map<FilterKey, number>();
    for (const e of all) c.set(filterKeyOf(e), (c.get(filterKeyOf(e)) ?? 0) + 1);
    return c;
  }, [all]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = all.filter((e) => {
      if (q && !e.item.name.toLowerCase().includes(q)) return false;
      if (filters.size > 0 && !filters.has(filterKeyOf(e))) return false;
      return true;
    });
    const dir = sortDir === 'asc' ? 1 : -1;
    const byName = (a: Entry, b: Entry) => a.item.name.localeCompare(b.item.name, undefined, { numeric: true, sensitivity: 'base' });
    const cmp = (a: Entry, b: Entry): number => {
      switch (sortKey) {
        case 'size': {
          const sa = a.kind === 'file' ? a.item.sizeBytes : -1;
          const sb = b.kind === 'file' ? b.item.sizeBytes : -1;
          return sa - sb || byName(a, b);
        }
        case 'modified':
          return a.item.updatedAt.localeCompare(b.item.updatedAt) || byName(a, b);
        case 'type': {
          const ta = a.kind === 'folder' ? '' : typeLabel(a.item.name);
          const tb = b.kind === 'folder' ? '' : typeLabel(b.item.name);
          return ta.localeCompare(tb) || byName(a, b);
        }
        default:
          return byName(a, b);
      }
    };
    return list.sort((a, b) => {
      if (foldersFirst && a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      return cmp(a, b) * dir;
    });
  }, [all, query, filters, sortKey, sortDir, foldersFirst]);

  const selectedEntries = visible.filter((e) => selected.has(e.key));
  const allSelected = visible.length > 0 && selectedEntries.length === visible.length;

  // Keyboard: "/" to search, Esc clears, Ctrl/Cmd+A selects all, Delete bins.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
      if (document.querySelector('[role="dialog"]')) return;
      if (e.key === '/' && !typing) {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === 'Escape' && !typing && selected.size > 0) {
        setSelected(new Set());
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a' && !typing && canSelect) {
        e.preventDefault();
        setSelected(new Set(visible.map((v) => v.key)));
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && !typing && selectedEntries.length > 0 && props.onDelete) {
        e.preventDefault();
        props.onDelete(selectedEntries);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selected, visible, selectedEntries, canSelect, props]);

  const toggleOne = (key: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const handleSelectClick = (entry: Entry, e: React.MouseEvent) => {
    if (e.shiftKey && anchor) {
      const a = visible.findIndex((v) => v.key === anchor);
      const b = visible.findIndex((v) => v.key === entry.key);
      if (a !== -1 && b !== -1) {
        const [from, to] = a < b ? [a, b] : [b, a];
        setSelected((s) => new Set([...s, ...visible.slice(from, to + 1).map((v) => v.key)]));
        return;
      }
    }
    toggleOne(entry.key);
    setAnchor(entry.key);
  };

  const open = (entry: Entry, e?: React.MouseEvent) => {
    if (e && canSelect && (e.metaKey || e.ctrlKey || e.shiftKey)) {
      handleSelectClick(entry, e);
      return;
    }
    if (entry.kind === 'folder') props.onOpenFolder(entry.item);
    else if (entry.item.status === 'complete') props.onOpenFile(entry.item);
  };

  const openMenu = (entry: Entry, x: number, y: number) => {
    const entries = selected.has(entry.key) && selected.size > 1 ? selectedEntries : [entry];
    setMenu({ x, y, entries });
  };

  const menuItems = (entries: Entry[]): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [];
    const downloadItems = (list: Entry[]) => {
      if (props.onDownloadZip) items.push({ label: 'Download as .zip', icon: FileArchive, onClick: () => props.onDownloadZip!(list) });
      if (props.onSaveAsFolder) items.push({ label: 'Download as folder', icon: FolderDown, onClick: () => props.onSaveAsFolder!(list) });
    };
    if (entries.length > 1) {
      if (!entries.some((e) => e.kind === 'file' && e.item.status !== 'complete')) downloadItems(entries);
      if (props.onMove)
        items.push({ label: `Move ${entries.length} items`, icon: FolderInput, separatorBefore: items.length > 0, onClick: () => props.onMove!(entries) });
      if (props.onDelete)
        items.push({ label: `Move ${entries.length} to Bin`, icon: Trash2, danger: true, separatorBefore: true, onClick: () => props.onDelete!(entries) });
      return items;
    }
    const [entry] = entries;
    const manageable = !readOnly && !(entry.kind === 'folder' && (entry.item.isRoot || entry.item.system === 'computers'));
    if (entry.kind === 'folder') {
      items.push({ label: 'Open', icon: FolderOpen, onClick: () => props.onOpenFolder(entry.item) });
      downloadItems([entry]);
    } else if (entry.item.status === 'complete') {
      if (getPreviewKind(entry.item.name)) items.push({ label: 'Preview', icon: Eye, onClick: () => props.onOpenFile(entry.item) });
      items.push({ label: 'Download', icon: Download, onClick: () => props.onDownload(entry.item) });
    }
    if (manageable) {
      if (props.onShare) items.push({ label: 'Share', icon: Share2, onClick: () => props.onShare!(entry), separatorBefore: items.length > 0 });
      if (props.onRename) items.push({ label: 'Rename', icon: Pencil, onClick: () => props.onRename!(entry) });
      if (props.onCustomize && entry.kind === 'folder')
        items.push({ label: 'Customise', icon: Palette, onClick: () => props.onCustomize!(entry.item) });
      if (props.onMove) items.push({ label: 'Move', icon: FolderInput, onClick: () => props.onMove!([entry]) });
      if (props.onDelete) items.push({ label: 'Move to Bin', icon: Trash2, danger: true, separatorBefore: true, onClick: () => props.onDelete!([entry]) });
    }
    return items;
  };

  // ---- Drag and drop -------------------------------------------------
  const [draggingKeys, setDraggingKeys] = useState<Set<string>>(new Set());

  const dndFor = (entry: Entry): DndBindings => ({
    draggable: canSelect && !!props.onMoveInto && !(entry.kind === 'file' && entry.item.status === 'pending'),
    dragging: draggingKeys.has(entry.key),
    onDragStart: (e) => {
      // Dragging a selected item drags the whole selection.
      const entries = selected.has(entry.key) && selectedEntries.length > 1 ? selectedEntries : [entry];
      startItemDrag(e, entries);
      setDraggingKeys(new Set(entries.map((x) => x.key)));
    },
    onDragEnd: () => {
      endItemDrag();
      setDraggingKeys(new Set());
    },
    accepts: (e) => {
      if (entry.kind !== 'folder' || readOnly) return false;
      if (isItemDrag(e)) {
        const items = draggedItems();
        return !!props.onMoveInto && !!items && !items.some((x) => x.key === entry.key);
      }
      return isFileDrag(e) && !!props.onUploadInto;
    },
    onDrop: (e) => {
      const target = { id: entry.item.id, name: entry.item.name };
      if (isItemDrag(e)) {
        const items = draggedItems() as Entry[] | null;
        endItemDrag();
        setDraggingKeys(new Set());
        if (items) props.onMoveInto!(items, target);
      } else {
        // Must run synchronously in the handler, see collectDroppedFiles.
        props.onUploadInto!(collectDroppedFiles(e.dataTransfer), target);
      }
    },
  });

  const setSort = (key: SortKey) => {
    if (sortKey === key) update({ sortDir: sortDir === 'asc' ? 'desc' : 'asc' });
    else update({ sortKey: key, sortDir: key === 'name' || key === 'type' ? 'asc' : 'desc' });
  };

  const hasItems = all.length > 0;
  const filtering = query.trim() !== '' || filters.size > 0;
  const presentFilters = FILTERS.filter((f) => (counts.get(f.key) ?? 0) > 0);

  return (
    <div className="space-y-3">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setQuery('');
                e.currentTarget.blur();
              }
            }}
            placeholder="Search this folder"
            className="h-9 w-full rounded-lg border border-line bg-surface pl-9 pr-9 text-sm text-fg shadow-soft transition-colors placeholder:text-fg-subtle hover:border-line-strong focus:border-fg-subtle focus:outline-none"
          />
          <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2">
            {query ? null : <Kbd>/</Kbd>}
          </span>
          {query && (
            <button
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-fg-subtle hover:text-fg"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <Segmented
          value={view}
          onChange={(v) => update({ view: v })}
          options={[
            { value: 'list', label: 'List', icon: List, title: 'List view' },
            { value: 'grid', label: 'Grid', icon: LayoutGrid, title: 'Grid view' },
          ]}
        />

        <div className="ml-auto flex items-center gap-1">
          <span className="num mr-2 hidden text-xs text-fg-subtle sm:inline">
            {filtering ? `${visible.length} of ${all.length}` : plural(all.length, 'item')}
          </span>
          <Dropdown
            width="w-52"
            trigger={({ toggle }) => (
              <Button size="sm" variant="ghost" icon={ArrowUpDown} onClick={toggle}>
                <span className="hidden sm:inline">Sort</span>
              </Button>
            )}
          >
            {(close) => (
              <>
                <MenuLabel>Sort by</MenuLabel>
                {(['name', 'modified', 'size', 'type'] as SortKey[]).map((k) => (
                  <MenuItem
                    key={k}
                    onClick={() => {
                      setSort(k);
                      close();
                    }}
                    right={sortKey === k ? (sortDir === 'asc' ? <ArrowUp className="h-3.5 w-3.5 text-fg-subtle" /> : <ArrowDown className="h-3.5 w-3.5 text-fg-subtle" />) : null}
                  >
                    {k === 'name' ? 'Name' : k === 'modified' ? 'Last modified' : k === 'size' ? 'Size' : 'Type'}
                  </MenuItem>
                ))}
                <MenuSeparator />
                <MenuItem onClick={() => update({ foldersFirst: !foldersFirst })} right={<Switch checked={foldersFirst} onChange={() => update({ foldersFirst: !foldersFirst })} label="Folders first" />}>
                  Folders first
                </MenuItem>
              </>
            )}
          </Dropdown>
          {view === 'list' && (
            <Dropdown
              width="w-52"
              trigger={({ toggle }) => (
                <Button size="sm" variant="ghost" icon={Columns3} onClick={toggle}>
                  <span className="hidden sm:inline">Columns</span>
                </Button>
              )}
            >
              {() => (
                <>
                  <MenuLabel>Visible columns</MenuLabel>
                  {(Object.keys(COLUMN_LABELS) as ColumnKey[]).map((k) => (
                    <MenuItem
                      key={k}
                      onClick={() => update({ columns: { ...columns, [k]: !columns[k] } })}
                      right={columns[k] ? <Check className="h-3.5 w-3.5 text-fg" /> : null}
                    >
                      {COLUMN_LABELS[k]}
                    </MenuItem>
                  ))}
                </>
              )}
            </Dropdown>
          )}
        </div>
      </div>

      {/* Filters */}
      {presentFilters.length > 1 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-0.5 [scrollbar-width:none]">
          <span className="mr-1 shrink-0 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-fg-subtle">Filters</span>
          {presentFilters.map((f) => (
            <Chip
              key={f.key}
              dot={f.dot}
              active={filters.has(f.key)}
              onClick={() =>
                setFilters((s) => {
                  const next = new Set(s);
                  if (next.has(f.key)) next.delete(f.key);
                  else next.add(f.key);
                  return next;
                })
              }
            >
              {f.label}
              <span className="num opacity-60">{counts.get(f.key)}</span>
            </Chip>
          ))}
          {filters.size > 0 && (
            <button onClick={() => setFilters(new Set())} className="ml-1 shrink-0 text-xs font-medium text-fg-muted hover:text-fg">
              Clear
            </button>
          )}
        </div>
      )}

      {/* Main panel */}
      <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-soft transition-colors duration-200">
        {(props.onCreateFolder || props.onUpload) && <QuickAdd onCreateFolder={props.onCreateFolder} onUpload={props.onUpload} />}

        {isLoading && <SkeletonRows />}
        {error && !isLoading && <div className="p-10 text-center text-sm text-danger">{error}</div>}
        {!isLoading && !error && !hasItems && empty}
        {!isLoading && !error && hasItems && visible.length === 0 && (
          <EmptyState icon={SearchX} title="Nothing matches">
            <button
              onClick={() => {
                setQuery('');
                setFilters(new Set());
              }}
              className="font-medium text-fg underline-offset-2 hover:underline"
            >
              Clear search and filters
            </button>
          </EmptyState>
        )}

        {!isLoading && !error && visible.length > 0 && view === 'list' && (
          <div role="table" aria-label="Files">
            <div
              role="row"
              className="flex h-10 items-center gap-3 border-b border-line bg-subtle/60 px-4 text-[0.6875rem] font-semibold uppercase tracking-[0.06em] text-fg-subtle"
            >
              {canSelect && (
                <div className="hidden w-4 sm:block">
                  <Checkbox
                    label="Select all"
                    checked={allSelected}
                    indeterminate={!allSelected && selectedEntries.length > 0}
                    onChange={() => setSelected(allSelected ? new Set() : new Set(visible.map((v) => v.key)))}
                  />
                </div>
              )}
              <SortHeader label="Name" k="name" sortKey={sortKey} sortDir={sortDir} onSort={setSort} className="min-w-0 flex-1" />
              {showOwner && <div className="hidden w-52 lg:block">Owner</div>}
              {columns.type && <SortHeader label="Type" k="type" sortKey={sortKey} sortDir={sortDir} onSort={setSort} className="hidden w-36 lg:flex" />}
              {columns.size && <SortHeader label="Size" k="size" sortKey={sortKey} sortDir={sortDir} onSort={setSort} className="hidden w-24 sm:flex" />}
              {columns.modified && <SortHeader label="Modified" k="modified" sortKey={sortKey} sortDir={sortDir} onSort={setSort} className="hidden w-32 md:flex" />}
              {columns.created && <div className="hidden w-32 xl:block">Created</div>}
              <div className="w-8 md:w-[7.5rem]" />
            </div>

            <div className="divide-y divide-line">
              {visible.map((entry) => (
                <Row
                  key={entry.key}
                  entry={entry}
                  selected={selected.has(entry.key)}
                  canSelect={canSelect}
                  readOnly={readOnly}
                  showOwner={showOwner}
                  columns={columns}
                  showExtensions={showExtensions}
                  dateFormat={dateFormat}
                  onSelect={(e) => handleSelectClick(entry, e)}
                  onOpen={(e) => open(entry, e)}
                  onMenu={(x, y) => openMenu(entry, x, y)}
                  onDownload={props.onDownload}
                  onShare={props.onShare}
                  onRename={props.onRename}
                  dnd={dndFor(entry)}
                />
              ))}
            </div>
          </div>
        )}

        {!isLoading && !error && visible.length > 0 && view === 'grid' && (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(var(--card-min),1fr))] gap-3 p-3 sm:gap-4 sm:p-4">
            {visible.map((entry) => (
              <Card
                key={entry.key}
                entry={entry}
                selected={selected.has(entry.key)}
                anySelected={selected.size > 0}
                canSelect={canSelect}
                showOwner={showOwner}
                showExtensions={showExtensions}
                dateFormat={dateFormat}
                onSelect={(e) => handleSelectClick(entry, e)}
                onOpen={(e) => open(entry, e)}
                onMenu={(x, y) => openMenu(entry, x, y)}
                dnd={dndFor(entry)}
              />
            ))}
          </div>
        )}
      </div>

      {/* Bulk action bar */}
      {canSelect && selectedEntries.length > 0 && (
        <div className="pointer-events-none fixed inset-x-0 bottom-6 z-30 flex justify-center px-4">
          <div className="shadow-pop pointer-events-auto flex animate-slide-up items-center gap-1 rounded-xl bg-raised p-1.5 pl-3.5">
            <span className="num mr-2 text-[0.8125rem] font-medium text-fg">{selectedEntries.length} selected</span>
            {props.onDownloadZip && !selectedEntries.some((e) => e.kind === 'file' && e.item.status !== 'complete') && (
              <>
                <Button size="sm" variant="ghost" icon={FileArchive} onClick={() => props.onDownloadZip!(selectedEntries)}>
                  Download .zip
                </Button>
                {props.onSaveAsFolder && (
                  <Button size="sm" variant="ghost" icon={FolderDown} onClick={() => props.onSaveAsFolder!(selectedEntries)}>
                    As folder
                  </Button>
                )}
              </>
            )}
            {props.onMove && (
              <Button size="sm" variant="ghost" icon={FolderInput} onClick={() => props.onMove!(selectedEntries)}>
                Move
              </Button>
            )}
            {props.onDelete && (
              <Button size="sm" variant="danger-ghost" icon={Trash2} onClick={() => props.onDelete!(selectedEntries)}>
                Move to Bin
              </Button>
            )}
            <div className="mx-1 h-5 w-px bg-line" />
            <IconButton icon={X} label="Clear selection (Esc)" size="sm" onClick={() => setSelected(new Set())} />
          </div>
        </div>
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          title={menu.entries.length === 1 ? menu.entries[0].item.name : undefined}
          items={menuItems(menu.entries)}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

function SortHeader({
  label,
  k,
  sortKey,
  sortDir,
  onSort,
  className,
}: {
  label: string;
  k: SortKey;
  sortKey: SortKey;
  sortDir: 'asc' | 'desc';
  onSort: (k: SortKey) => void;
  className?: string;
}) {
  const active = sortKey === k;
  const Arrow = sortDir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <div role="columnheader" aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'} className={cn('items-center', className)}>
      <button
        onClick={() => onSort(k)}
        className={cn('group inline-flex items-center gap-1 uppercase tracking-[0.06em] transition-colors hover:text-fg', active && 'text-fg-muted')}
      >
        {label}
        <Arrow className={cn('h-3 w-3 transition-opacity', active ? 'opacity-100' : 'opacity-0 group-hover:opacity-50')} />
      </button>
    </div>
  );
}

function QuickAdd({ onCreateFolder, onUpload }: { onCreateFolder?: (name: string) => Promise<unknown>; onUpload?: () => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    if (!onCreateFolder || !name.trim() || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await onCreateFolder(name.trim());
      setName('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not create folder');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-2 border-b border-line px-3 py-2">
      {onCreateFolder && (
        <>
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-dashed border-line-strong text-fg-subtle">
            <Plus className="h-3.5 w-3.5" />
          </div>
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setErr(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit();
              if (e.key === 'Escape') {
                setName('');
                e.currentTarget.blur();
              }
            }}
            disabled={busy}
            placeholder="New folder: type a name, press Enter"
            aria-label="New folder name"
            className="h-8 min-w-0 flex-1 bg-transparent text-sm text-fg placeholder:text-fg-subtle focus:outline-none"
          />
          {err && <span className="hidden truncate text-xs text-danger sm:inline">{err}</span>}
          {name.trim() && (
            <Button size="sm" variant="secondary" onClick={() => void submit()} disabled={busy}>
              {busy ? 'Creating...' : 'Create'}
            </Button>
          )}
        </>
      )}
      {onUpload && (
        <Button size="sm" variant="secondary" icon={Upload} onClick={onUpload} className={cn(!onCreateFolder && 'ml-auto')}>
          Upload
        </Button>
      )}
    </div>
  );
}

interface ItemViewProps {
  entry: Entry;
  selected: boolean;
  canSelect: boolean;
  showOwner?: boolean;
  showExtensions: boolean;
  dateFormat: 'relative' | 'short' | 'iso';
  onSelect: (e: React.MouseEvent) => void;
  onOpen: (e: React.MouseEvent) => void;
  onMenu: (x: number, y: number) => void;
}

/** True while one of our own items (not OS files) is being dragged. */
function isItemDrag2() {
  return draggedItems() !== null;
}

function DropHint({ label }: { label: string }) {
  return (
    <span className="pointer-events-none absolute right-3 top-1/2 z-10 -translate-y-1/2 animate-scale-in rounded-full bg-accent px-2.5 py-1 text-xs font-semibold text-accent-fg shadow-soft">
      {label}
    </span>
  );
}

/** Small icons next to a name: globe = anyone with the link, people = shared with N accounts. */
function SharingBadge({ entry }: { entry: Entry }) {
  const sharing = entry.item.sharing;
  if (!sharing || (!sharing.link && sharing.people === 0)) return null;
  const parts = [sharing.link && 'Anyone with the link', sharing.people > 0 && `Shared with ${plural(sharing.people, 'person', 'people')}`].filter(Boolean);
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-fg-subtle" title={parts.join(' · ')} aria-label={parts.join(', ')}>
      {sharing.link && <Globe className="h-3.5 w-3.5" strokeWidth={1.75} />}
      {sharing.people > 0 && <Users className="h-3.5 w-3.5" strokeWidth={1.75} />}
    </span>
  );
}

function subline(entry: Entry): string {
  if (entry.kind === 'folder') return 'Folder';
  if (entry.item.status === 'pending') return typeLabel(entry.item.name);
  return `${typeLabel(entry.item.name)} · ${formatBytes(entry.item.sizeBytes)}`;
}

function Row({
  entry,
  selected,
  canSelect,
  readOnly,
  showOwner,
  columns,
  showExtensions,
  dateFormat,
  onSelect,
  onOpen,
  onMenu,
  onDownload,
  onShare,
  onRename,
  dnd,
}: ItemViewProps & {
  dnd: DndBindings;
  readOnly?: boolean;
  columns: Record<ColumnKey, boolean>;
  onDownload: (f: DriveFile) => void;
  onShare?: (e: Entry) => void;
  onRename?: (e: Entry) => void;
}) {
  const isFile = entry.kind === 'file';
  const pending = isFile && entry.item.status === 'pending';
  const manageable = !readOnly && !(entry.kind === 'folder' && (entry.item.isRoot || entry.item.system === 'computers'));
  const drop = useDropTarget(dnd.accepts, dnd.onDrop);

  return (
    <div
      role="row"
      aria-selected={selected}
      draggable={dnd.draggable}
      onDragStart={dnd.onDragStart}
      onDragEnd={dnd.onDragEnd}
      {...drop.props}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
      className={cn(
        'group relative flex h-[var(--row-h)] items-center gap-3 px-4 transition-colors duration-100',
        drop.over ? 'bg-accent/[0.1] ring-2 ring-inset ring-accent' : selected ? 'bg-accent/[0.06]' : 'hover:bg-hover/70',
        dnd.dragging && 'opacity-40',
      )}
    >
      {drop.over && <DropHint label={isItemDrag2() ? 'Move here' : 'Upload here'} />}
      {selected && <span className="absolute inset-y-0 left-0 w-0.5 bg-accent" />}
      {canSelect && (
        <div className="hidden w-4 sm:block">
          <Checkbox label={`Select ${entry.item.name}`} checked={selected} onChange={(_, e) => onSelect(e)} />
        </div>
      )}

      <button
        role="cell"
        onClick={onOpen}
        disabled={pending}
        className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-default"
      >
        <ItemIcon file={isFile ? entry.item : undefined} folder={entry.kind === 'folder' ? entry.item : undefined} />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-medium text-fg" title={entry.item.name}>
              {entry.kind === 'file' ? displayName(entry.item.name, showExtensions) : entry.item.name}
            </span>
            {pending && (
              <Pill tone="warn" pulse>
                Uploading
              </Pill>
            )}
            <SharingBadge entry={entry} />
          </span>
          {showOwner && entry.item.ownerEmail ? (
            <>
              <span className="mt-0.5 block truncate text-xs text-fg-subtle lg:hidden">{entry.item.ownerEmail}</span>
              <span className="mt-0.5 hidden truncate text-xs text-fg-subtle lg:block">{subline(entry)}</span>
            </>
          ) : (
            <span className="mt-0.5 block truncate text-xs text-fg-subtle">{subline(entry)}</span>
          )}
        </span>
      </button>

      {showOwner && (
        <div role="cell" className="hidden w-52 items-center gap-1.5 truncate text-[0.8125rem] text-fg-muted lg:flex">
          <Users className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
          <span className="truncate">{entry.item.ownerEmail ?? 'You'}</span>
        </div>
      )}
      {columns.type && (
        <div role="cell" className="hidden w-36 truncate text-[0.8125rem] text-fg-muted lg:block">
          {isFile ? typeLabel(entry.item.name) : 'Folder'}
        </div>
      )}
      {columns.size && (
        <div role="cell" className="num hidden w-24 text-[0.8125rem] text-fg-muted sm:block">
          {isFile && !pending ? formatBytes(entry.item.sizeBytes) : '–'}
        </div>
      )}
      {columns.modified && (
        <div role="cell" className="num hidden w-32 truncate text-[0.8125rem] text-fg-muted md:block" title={formatDateTitle(entry.item.updatedAt)}>
          {formatDate(entry.item.updatedAt, dateFormat)}
        </div>
      )}
      {columns.created && (
        <div role="cell" className="num hidden w-32 truncate text-[0.8125rem] text-fg-muted xl:block" title={formatDateTitle(entry.item.createdAt)}>
          {formatDate(entry.item.createdAt, dateFormat)}
        </div>
      )}

      <div role="cell" className="flex w-8 items-center justify-end gap-0.5 md:w-[7.5rem]">
        <div className="hidden items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 md:flex">
          {isFile && entry.item.status === 'complete' && (
            <IconButton icon={Download} label="Download" size="sm" onClick={() => onDownload(entry.item as DriveFile)} />
          )}
          {manageable && onShare && <IconButton icon={Share2} label="Share" size="sm" onClick={() => onShare(entry)} />}
          {manageable && onRename && <IconButton icon={Pencil} label="Rename" size="sm" onClick={() => onRename(entry)} />}
        </div>
        <IconButton
          icon={MoreHorizontal}
          label="More actions"
          size="sm"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onMenu(r.right - 200, r.bottom + 4);
          }}
        />
      </div>
    </div>
  );
}

function Card({ entry, selected, anySelected, canSelect, showOwner, showExtensions, dateFormat, onSelect, onOpen, onMenu, dnd }: ItemViewProps & { anySelected: boolean; dnd: DndBindings }) {
  const isFile = entry.kind === 'file';
  const pending = isFile && entry.item.status === 'pending';
  const drop = useDropTarget(dnd.accepts, dnd.onDrop);
  return (
    <div
      draggable={dnd.draggable}
      onDragStart={dnd.onDragStart}
      onDragEnd={dnd.onDragEnd}
      {...drop.props}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-xl border bg-surface transition-all duration-150',
        drop.over
          ? 'scale-[1.02] border-accent ring-4 ring-accent/30'
          : selected
            ? 'border-accent ring-2 ring-accent/25'
            : 'border-line hover:-translate-y-px hover:border-line-strong hover:shadow-md',
        dnd.dragging && 'opacity-40',
      )}
    >
      {drop.over && <DropHint label={isItemDrag2() ? 'Move here' : 'Upload here'} />}
      <button onClick={onOpen} disabled={pending} className="relative aspect-[4/3] w-full overflow-hidden border-b border-line disabled:cursor-default">
        <CardPreview file={isFile ? entry.item : undefined} folder={entry.kind === 'folder' ? entry.item : undefined} />
        {pending && (
          <span className="absolute bottom-2 left-2">
            <Pill tone="warn" pulse>
              Uploading
            </Pill>
          </span>
        )}
      </button>
      <button onClick={onOpen} disabled={pending} className="flex min-w-0 flex-col px-3 py-2.5 text-left disabled:cursor-default">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[0.8125rem] font-medium text-fg" title={entry.item.name}>
            {entry.kind === 'file' ? displayName(entry.item.name, showExtensions) : entry.item.name}
          </span>
          <SharingBadge entry={entry} />
        </span>
        <span className="num mt-0.5 truncate text-[0.6875rem] text-fg-subtle">
          {showOwner && entry.item.ownerEmail
            ? entry.item.ownerEmail
            : isFile && !pending
              ? `${formatBytes(entry.item.sizeBytes)} · ${formatDate(entry.item.updatedAt, dateFormat)}`
              : formatDate(entry.item.updatedAt, dateFormat)}
        </span>
      </button>

      {canSelect && (
        <div
          className={cn(
            'absolute left-2 top-2 rounded-md bg-surface/90 p-1 shadow-sm backdrop-blur transition-opacity duration-150',
            selected || anySelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          )}
        >
          <Checkbox label={`Select ${entry.item.name}`} checked={selected} onChange={(_, e) => onSelect(e)} />
        </div>
      )}
      <div className="absolute right-2 top-2 rounded-md bg-surface/90 opacity-0 shadow-sm backdrop-blur transition-opacity duration-150 group-hover:opacity-100 max-md:opacity-100">
        <IconButton
          icon={MoreHorizontal}
          label="More actions"
          size="sm"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onMenu(r.right - 200, r.bottom + 4);
          }}
        />
      </div>
    </div>
  );
}
