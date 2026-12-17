import { useEffect, useState, type FormEvent } from 'react';
import { X, Copy, Check, Code, Globe, Lock, RefreshCw, Download, Clock, ExternalLink, AlertTriangle } from 'lucide-react';
import { Modal } from './Modal';
import { api, ApiError } from '../api/client';
import { buildEmbedCode } from '../lib/embedCode';
import { formatDate, plural } from '../lib/format';
import type { ListSharesResponse, ShareLink } from '../api/types';
import { Alert, Button, IconButton, Input, cn } from './ui';

interface ShareModalProps {
  resourceType: 'folder' | 'file';
  resourceId: string;
  resourceName: string;
  onClose: () => void;
  /** Called after anything changes, so the listing's share badges refresh. */
  onChanged?: () => void;
}

type CopyTarget = 'link' | 'embed' | null;

const EXPIRY_OPTIONS: { label: string; days: number | null }[] = [
  { label: 'Never', days: null },
  { label: '1 day', days: 1 },
  { label: '7 days', days: 7 },
  { label: '30 days', days: 30 },
];

/**
 * Share dialog, modelled on OneDrive/Google Drive:
 *  - General access: "Only people added" vs "Anyone with the link".
 *  - People with access: specific accounts on this drive.
 * The link stays copyable for as long as it exists.
 */
export function ShareModal({ resourceType, resourceId, resourceName, onClose, onChanged }: ShareModalProps) {
  const [shares, setShares] = useState<ListSharesResponse | null>(null);
  const [link, setLink] = useState<ShareLink | null>(null);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [copied, setCopied] = useState<CopyTarget>(null);

  const load = () => {
    setLoading(true);
    api
      .listShares(resourceType, resourceId)
      .then((res) => {
        setShares(res);
        setLink(res.publicLink);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load'))
      .finally(() => setLoading(false));
  };

  useEffect(load, [resourceType, resourceId]);

  const fail = (err: unknown, fallback: string) => setError(err instanceof ApiError ? err.message : fallback);

  const copy = async (text: string, target: CopyTarget) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(target);
      setTimeout(() => setCopied(null), 1600);
    } catch {
      setError("Couldn't copy automatically. Select the link and copy it by hand.");
    }
  };

  const handleAddShare = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.createShare(resourceType, resourceId, email.trim());
      setEmail('');
      load();
      onChanged?.();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setError("There's no account with that email. They need an invite first, or share a link instead.");
      } else fail(err, 'Failed to share');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (shareId: string) => {
    setError(null);
    try {
      await api.deleteShare(shareId);
      load();
      onChanged?.();
    } catch (err) {
      fail(err, 'Failed to remove access');
    }
  };

  const linkAction = async (fn: () => Promise<ShareLink | void>, fallback: string, copyAfter = false) => {
    setLinkBusy(true);
    setError(null);
    try {
      const res = await fn();
      setLink(res ?? null);
      onChanged?.();
      if (copyAfter && res?.url) await copy(res.url, 'link');
    } catch (err) {
      fail(err, fallback);
    } finally {
      setLinkBusy(false);
      setConfirmOff(false);
    }
  };

  const turnOn = () => linkAction(() => api.upsertLink(resourceType, resourceId), 'Failed to create link', true);
  const turnOff = () => linkAction(() => api.deleteLink(resourceType, resourceId), 'Failed to turn off link');
  const reset = () => linkAction(() => api.resetLink(resourceType, resourceId), 'Failed to reset link', true);
  const setExpiry = (days: number | null) =>
    linkAction(
      () =>
        api.upsertLink(
          resourceType,
          resourceId,
          days === null ? null : new Date(Date.now() + days * 86_400_000).toISOString(),
        ),
      'Failed to update expiry',
    );

  const anyone = !!link;
  const embed = link?.rawUrl && resourceType === 'file' ? buildEmbedCode(link.rawUrl, resourceName) : null;

  return (
    <Modal title={`Share "${resourceName}"`} onClose={onClose} width="max-w-lg">
      {error && (
        <div className="mb-4">
          <Alert onDismiss={() => setError(null)}>{error}</Alert>
        </div>
      )}

      {/* General access */}
      <section>
        <h3 className="mb-2 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-fg-subtle">General access</h3>
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="General access">
          <AccessOption
            active={!anyone}
            disabled={loading || linkBusy}
            icon={Lock}
            title="Only people added"
            body="Signed-in people you add below."
            onClick={() => anyone && setConfirmOff(true)}
          />
          <AccessOption
            active={anyone}
            disabled={loading || linkBusy}
            icon={Globe}
            title="Anyone with the link"
            body="No account needed. View and download."
            onClick={() => !anyone && turnOn()}
          />
        </div>

        {confirmOff && (
          <div className="mt-3 flex animate-slide-down flex-wrap items-center gap-2 rounded-lg border border-warn/30 bg-warn/[0.07] px-3 py-2.5 text-sm text-fg">
            <AlertTriangle className="h-4 w-4 shrink-0 text-warn" />
            <span className="min-w-0 flex-1">The link stops working for everyone who has it.</span>
            <Button size="sm" variant="ghost" onClick={() => setConfirmOff(false)}>
              Keep it
            </Button>
            <Button size="sm" variant="danger" onClick={turnOff} disabled={linkBusy}>
              Turn off link
            </Button>
          </div>
        )}

        {link && !confirmOff && (
          <div className="mt-3 animate-fade-in space-y-3 rounded-xl border border-line bg-subtle/50 p-3">
            {link.copyable && link.url ? (
              <div className="flex items-center gap-2">
                <Input readOnly value={link.url} className="num text-xs" onFocus={(e) => e.currentTarget.select()} aria-label="Share link" />
                <Button variant="primary" icon={copied === 'link' ? Check : Copy} onClick={() => copy(link.url!, 'link')}>
                  {copied === 'link' ? 'Copied' : 'Copy'}
                </Button>
              </div>
            ) : (
              <div className="flex items-start gap-2.5 text-sm text-fg-muted">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
                <span>
                  This link was made before links could be copied again, so it can't be shown. It still works for anyone who has it.
                  Reset it to get a link you can copy.
                </span>
              </div>
            )}

            {link.expired && <p className="text-xs font-medium text-danger">This link has expired. Change the expiry to bring it back.</p>}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-fg-muted">
              <label className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-fg-subtle" />
                Expires
                <select
                  className="h-7 rounded-md border border-line bg-surface px-1.5 text-xs text-fg focus:outline-none"
                  value=""
                  onChange={(e) => {
                    const opt = EXPIRY_OPTIONS[Number(e.target.value)];
                    if (opt) setExpiry(opt.days);
                  }}
                  disabled={linkBusy}
                  aria-label="Link expiry"
                >
                  <option value="" disabled>
                    {link.expiresAt ? formatDate(link.expiresAt) : 'Never'}
                  </option>
                  {EXPIRY_OPTIONS.map((o, i) => (
                    <option key={o.label} value={i}>
                      {o.days === null ? 'Never' : `In ${o.label}`}
                    </option>
                  ))}
                </select>
              </label>
              <span className="inline-flex items-center gap-1.5">
                <Download className="h-3.5 w-3.5 text-fg-subtle" />
                <span className="num">{plural(link.downloadCount, 'download')}</span>
              </span>
              <span className="ml-auto flex items-center gap-1">
                {link.url && (
                  <a
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-7 items-center gap-1 rounded-md px-2 font-medium text-fg-muted hover:bg-hover hover:text-fg"
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> Open
                  </a>
                )}
                <button
                  onClick={reset}
                  disabled={linkBusy}
                  title="Make a new link. The current one stops working."
                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 font-medium text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-50"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', linkBusy && 'animate-spin')} /> Reset
                </button>
              </span>
            </div>

            {embed && (
              <div className="border-t border-line pt-3">
                <Button size="sm" variant="secondary" icon={copied === 'embed' ? Check : Code} onClick={() => copy(embed.code, 'embed')}>
                  {copied === 'embed' ? 'Copied embed code' : 'Copy embed code'}
                </Button>
                {!embed.embeddable && (
                  <p className="mt-1.5 text-xs text-fg-subtle">This file type can't display inline, so the snippet is a plain link.</p>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Specific people */}
      <section className="mt-6">
        <h3 className="mb-2 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-fg-subtle">People with access</h3>
        <form onSubmit={handleAddShare} className="mb-3 flex gap-2">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Add people by email" aria-label="Email to share with" />
          <Button type="submit" variant="secondary" disabled={submitting || !email.trim()}>
            Add
          </Button>
        </form>
        <div className="overflow-hidden rounded-lg border border-line">
          {loading ? (
            <div className="h-11 animate-pulse bg-subtle" />
          ) : shares?.userShares.length === 0 ? (
            <p className="px-3 py-3 text-sm text-fg-subtle">Nobody yet. Only you can see this{anyone ? ', plus anyone with the link' : ''}.</p>
          ) : (
            <div className="divide-y divide-line">
              {shares?.userShares.map((s) => (
                <div key={s.id} className="flex items-center gap-3 px-3 py-2">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-subtle text-[0.6875rem] font-semibold uppercase text-fg-muted">
                    {s.email[0]}
                  </div>
                  <span className="min-w-0 flex-1 truncate text-sm text-fg">{s.email}</span>
                  <span className="text-xs text-fg-subtle">Can view</span>
                  <IconButton icon={X} label="Remove access" size="sm" tone="danger" onClick={() => handleRevoke(s.id)} />
                </div>
              ))}
            </div>
          )}
        </div>
        <p className="mt-2 text-xs text-fg-subtle">People need an account on this drive. Nobody you share with can change or delete anything.</p>
      </section>
    </Modal>
  );
}

function AccessOption({
  active,
  disabled,
  icon: Icon,
  title,
  body,
  onClick,
}: {
  active: boolean;
  disabled: boolean;
  icon: typeof Globe;
  title: string;
  body: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex flex-col items-start gap-1.5 rounded-xl border p-3 text-left transition-all duration-150 disabled:opacity-60',
        active ? 'border-accent bg-accent/[0.06] ring-1 ring-accent/40' : 'border-line bg-surface hover:border-line-strong',
      )}
    >
      <span className={cn('flex h-7 w-7 items-center justify-center rounded-lg', active ? 'bg-accent text-accent-fg' : 'bg-subtle text-fg-muted')}>
        <Icon className="h-3.5 w-3.5" />
      </span>
      <span className="text-sm font-medium text-fg">{title}</span>
      <span className="text-xs text-fg-subtle">{body}</span>
    </button>
  );
}
