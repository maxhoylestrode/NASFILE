import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { IconButton } from './ui';

export function Modal({
  title,
  description,
  onClose,
  children,
  width = 'max-w-md',
}: {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  width?: string;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Portalled to <body>: a modal opened from inside something with a
  // backdrop-filter or transform (the sticky header, say) would otherwise
  // be positioned relative to that, not the window.
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex animate-fade-in items-end justify-center bg-black/50 p-0 backdrop-blur-[3px] sm:items-center sm:p-4"
      onMouseDown={onClose}
      role="presentation"
    >
      <div
        className={`shadow-pop w-full ${width} max-h-[90dvh] animate-slide-up overflow-y-auto rounded-t-2xl bg-raised sm:animate-scale-in sm:rounded-2xl`}
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="flex items-start justify-between gap-3 px-5 pb-1 pt-5">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold tracking-tight text-fg">{title}</h2>
            {description && <p className="mt-1 text-sm text-fg-muted">{description}</p>}
          </div>
          <IconButton icon={X} label="Close" size="sm" className="-mr-1.5 -mt-1" onClick={onClose} />
        </div>
        <div className="px-5 pb-5 pt-3">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export function ModalFooter({ children }: { children: ReactNode }) {
  return <div className="-mx-5 -mb-5 mt-5 flex justify-end gap-2 border-t border-line bg-subtle/50 px-5 py-3">{children}</div>;
}
