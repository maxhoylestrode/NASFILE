import { useState, type DragEvent } from 'react';
import type { DriveFile, Folder } from '../api/types';

/**
 * In-app drag and drop of files/folders (move by dropping on a folder,
 * a breadcrumb, or the Bin). The dragged entries live in module state
 * rather than in dataTransfer, because dataTransfer can't be read during
 * dragover (only on drop) and we need to know what's being dragged to
 * decide whether a target lights up. A custom MIME type marks the drag
 * as ours, so it's never confused with files dragged in from the OS.
 */
export type DragEntry = { kind: 'folder'; key: string; item: Folder } | { kind: 'file'; key: string; item: DriveFile };

export const ITEM_DRAG_TYPE = 'application/x-silo-items';

let dragged: DragEntry[] | null = null;

export function isItemDrag(e: DragEvent | globalThis.DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes(ITEM_DRAG_TYPE);
}

export function isFileDrag(e: DragEvent | globalThis.DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files');
}

export function draggedItems(): DragEntry[] | null {
  return dragged;
}

/** Marks a native drop as consumed, so the page-wide "drop to upload" handler skips it. */
export function markHandled(e: DragEvent) {
  (e.nativeEvent as globalThis.DragEvent & { siloHandled?: boolean }).siloHandled = true;
}

export function wasHandled(e: globalThis.DragEvent): boolean {
  return !!(e as globalThis.DragEvent & { siloHandled?: boolean }).siloHandled;
}

export function startItemDrag(e: DragEvent, entries: DragEntry[]) {
  dragged = entries;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData(ITEM_DRAG_TYPE, entries.map((x) => x.key).join(','));
  // Plain-text fallback keeps some browsers from cancelling the drag.
  e.dataTransfer.setData('text/plain', entries.map((x) => x.item.name).join('\n'));

  // Compact "ghost" under the cursor instead of a screenshot of the row.
  const ghost = document.createElement('div');
  ghost.textContent = entries.length === 1 ? entries[0].item.name : `${entries.length} items`;
  Object.assign(ghost.style, {
    position: 'fixed',
    top: '-1000px',
    left: '-1000px',
    padding: '6px 12px',
    borderRadius: '999px',
    font: '500 13px var(--font-sans)',
    background: 'var(--fg)',
    color: 'var(--canvas)',
    maxWidth: '260px',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    boxShadow: '0 8px 24px rgba(0,0,0,.25)',
  });
  document.body.appendChild(ghost);
  e.dataTransfer.setDragImage(ghost, 14, 14);
  setTimeout(() => ghost.remove(), 0);
}

export function endItemDrag() {
  dragged = null;
}

/**
 * Turns an element into a drop target. `accepts` decides per drag event
 * whether to light up and take the drop. Highlight state ignores the
 * dragenter/dragleave noise from child elements.
 */
export function useDropTarget(accepts: (e: DragEvent) => boolean, onDrop: (e: DragEvent) => void) {
  const [over, setOver] = useState(false);
  const props = {
    onDragEnter: (e: DragEvent) => {
      if (!accepts(e)) return;
      e.preventDefault();
      setOver(true);
    },
    onDragOver: (e: DragEvent) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = isItemDrag(e) ? 'move' : 'copy';
      if (!over) setOver(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      setOver(false);
    },
    onDrop: (e: DragEvent) => {
      setOver(false);
      if (!accepts(e)) return;
      e.preventDefault();
      markHandled(e);
      onDrop(e);
    },
  };
  return { over, props };
}
