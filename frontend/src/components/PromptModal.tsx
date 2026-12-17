import { useState, type FormEvent } from 'react';
import { Modal, ModalFooter } from './Modal';
import { Alert, Button, Field, Input } from './ui';

interface PromptModalProps {
  title: string;
  label: string;
  initialValue?: string;
  confirmLabel?: string;
  onSubmit: (value: string) => Promise<unknown> | void;
  onClose: () => void;
}

export function PromptModal({ title, label, initialValue = '', confirmLabel = 'Save', onSubmit, onClose }: PromptModalProps) {
  const [value, setValue] = useState(initialValue);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(value.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setSubmitting(false);
    }
  };

  // Select the name without its extension, the way Finder/Explorer do.
  const selectBaseName = (el: HTMLInputElement | null) => {
    if (!el || el.dataset.selected) return;
    el.dataset.selected = '1';
    el.focus();
    const dot = initialValue.lastIndexOf('.');
    el.setSelectionRange(0, dot > 0 ? dot : initialValue.length);
  };

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-3">
        <Field label={label}>
          <Input ref={selectBaseName} value={value} onChange={(e) => setValue(e.target.value)} />
        </Field>
        {error && <Alert>{error}</Alert>}
        <ModalFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={submitting || !value.trim()}>
            {submitting ? 'Saving...' : confirmLabel}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
