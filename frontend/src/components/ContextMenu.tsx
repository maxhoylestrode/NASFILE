import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from './ui';

export interface ContextMenuItem {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  danger?: boolean;
  /** Draws a divider above this item. */
  separatorBefore?: boolean;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
  title?: string;
}

/** A small positioned menu, opened at a click point (right-click or a "more" button). */
export function ContextMenu({ x, y, items, onClose, title }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: y, left: x });

  useEffect(() => {
    const handlePointer = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const handleScroll = () => onClose();
    document.addEventListener('mousedown', handlePointer);
    document.addEventListener('keydown', handleKey);
    window.addEventListener('resize', handleScroll);
    document.addEventListener('scroll', handleScroll, true);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      document.removeEventListener('keydown', handleKey);
      window.removeEventListener('resize', handleScroll);
      document.removeEventListener('scroll', handleScroll, true);
    };
  }, [onClose]);

  // Measure the real menu and keep it on-screen.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPos({
      top: Math.max(8, Math.min(y, window.innerHeight - height - 8)),
      left: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
    });
  }, [x, y]);

  return (
    <div
      ref={ref}
      role="menu"
      style={{ top: pos.top, left: pos.left }}
      className="shadow-pop fixed z-50 min-w-[200px] max-w-[280px] animate-scale-in rounded-xl bg-raised p-1"
    >
      {title && <div className="truncate px-2.5 pb-1 pt-1.5 text-xs font-medium text-fg-subtle">{title}</div>}
      {items.map((item) => (
        <div key={item.label}>
          {item.separatorBefore && <div className="my-1 h-px bg-line" />}
          <button
            role="menuitem"
            onClick={() => {
              item.onClick();
              onClose();
            }}
            className={cn(
              'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[0.8125rem] transition-colors duration-100',
              item.danger ? 'text-danger hover:bg-danger/10' : 'text-fg hover:bg-hover',
            )}
          >
            <item.icon className={cn('h-4 w-4 shrink-0', !item.danger && 'text-fg-subtle')} strokeWidth={1.75} />
            {item.label}
          </button>
        </div>
      ))}
    </div>
  );
}
