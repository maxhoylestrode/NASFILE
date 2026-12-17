import { useState } from 'react';
import { Check, RotateCcw } from 'lucide-react';
import type { Folder } from '../api/types';
import { FOLDER_COLORS, FOLDER_ICONS } from '../lib/folderStyles';
import { useSettings } from '../settings/SettingsContext';
import { FolderTile } from './FileThumbnail';
import { Modal, ModalFooter } from './Modal';
import { Alert, Button, cn } from './ui';

interface Props {
  folder: Folder;
  onSave: (look: { icon: string | null; color: string | null }) => Promise<unknown>;
  onClose: () => void;
}

/** Pick a custom icon and colour for one folder, with a live preview. */
export function FolderStyleModal({ folder, onSave, onClose }: Props) {
  const { isDark } = useSettings();
  const [icon, setIcon] = useState<string | null>(folder.icon ?? null);
  const [color, setColor] = useState<string | null>(folder.color ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      // 'folder' is the default icon: store it as null, not a key.
      await onSave({ icon: icon === 'folder' ? null : icon, color });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save");
      setSaving(false);
    }
  };

  const look = { icon, color };
  const changed = (icon ?? null) !== (folder.icon ?? null) || (color ?? null) !== (folder.color ?? null);

  return (
    <Modal title="Customise folder" description="Give it an icon and colour so it stands out." onClose={onClose} width="max-w-lg">
      <div className="mb-5 flex items-center gap-4 rounded-xl border border-line bg-subtle/50 p-4">
        <div className="h-20 w-24 overflow-hidden rounded-lg border border-line">
          <FolderTile look={look} size="card" />
        </div>
        <div className="flex min-w-0 items-center gap-3">
          <FolderTile look={look} />
          <span className="truncate text-sm font-medium text-fg">{folder.name}</span>
        </div>
      </div>

      <h3 className="mb-2 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-fg-subtle">Colour</h3>
      <div className="mb-5 flex flex-wrap gap-2" role="radiogroup" aria-label="Folder colour">
        <button
          role="radio"
          aria-checked={color === null}
          aria-label="Default colour"
          title="Default"
          onClick={() => setColor(null)}
          className={cn(
            'flex h-8 w-8 items-center justify-center rounded-full border border-line-strong bg-subtle transition-transform hover:scale-110',
            color === null && 'ring-2 ring-fg/25 ring-offset-2 ring-offset-raised',
          )}
        >
          {color === null && <Check className="h-3.5 w-3.5 text-fg" strokeWidth={3} />}
        </button>
        {FOLDER_COLORS.map((c) => (
          <button
            key={c.key}
            role="radio"
            aria-checked={color === c.key}
            aria-label={c.label}
            title={c.label}
            onClick={() => setColor(c.key)}
            className={cn(
              'flex h-8 w-8 items-center justify-center rounded-full transition-transform hover:scale-110',
              color === c.key && 'ring-2 ring-fg/25 ring-offset-2 ring-offset-raised',
            )}
            style={{ background: isDark ? c.dark : c.light }}
          >
            {color === c.key && <Check className="h-3.5 w-3.5 text-white" strokeWidth={3} />}
          </button>
        ))}
      </div>

      <h3 className="mb-2 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-fg-subtle">Icon</h3>
      <div className="grid grid-cols-7 gap-1.5 sm:grid-cols-9" role="radiogroup" aria-label="Folder icon">
        {FOLDER_ICONS.map((i) => {
          const active = (icon ?? 'folder') === i.key;
          return (
            <button
              key={i.key}
              role="radio"
              aria-checked={active}
              aria-label={i.label}
              title={i.label}
              onClick={() => setIcon(i.key)}
              className={cn(
                'flex aspect-square items-center justify-center rounded-lg border transition-all duration-150',
                active ? 'border-accent bg-accent text-accent-fg shadow-soft' : 'border-line bg-surface text-fg-muted hover:border-line-strong hover:text-fg',
              )}
            >
              <i.icon className="h-4 w-4" strokeWidth={1.75} />
            </button>
          );
        })}
      </div>

      {error && (
        <div className="mt-4">
          <Alert>{error}</Alert>
        </div>
      )}

      <ModalFooter>
        <Button
          variant="ghost"
          icon={RotateCcw}
          className="mr-auto"
          onClick={() => {
            setIcon(null);
            setColor(null);
          }}
          disabled={icon === null && color === null}
        >
          Reset
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" onClick={save} disabled={saving || !changed}>
          {saving ? 'Saving...' : 'Save'}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
