import { useEffect, useState, type FormEvent } from 'react';
import { X, Link as LinkIcon, Copy, Check, Code, Globe } from 'lucide-react';
import { Modal } from './Modal';
import { Alert, Button, IconButton, Input } from './ui';
import { api, ApiError } from '../api/client';
import { buildEmbedCode } from '../lib/embedCode';
import type { ListSharesResponse } from '../api/types';

interface ShareModalProps {
  resourceType: 'folder' | 'file';
  resourceId: string;
  resourceName: string;
  onClose: () => void;
}

type CopyTarget = 'link' | 'embed' | null;

export function ShareModal({ resourceType, resourceId, resourceName, onClose }: ShareModalProps) {
  const [shares, setShares] = useState<ListSharesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // The raw token/url only ever exist right after creation — the server
  // never stores or returns the plaintext token again after that.
  const [freshLink, setFreshLink] = useState<{ token: string; url: string } | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [copied, setCopied] = useState<CopyTarget>(null);

  const load = () => {
    setLoading(true);
    api
      .listShares(resourceType, resourceId)
      .then(setShares)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load'))
      .finally(() => setLoading(false));
  };

  useEffect(load, [resourceType, resourceId]);

  const handleAddShare = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.createShare(resourceType, resourceId, email.trim());
      setEmail('');
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to share');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (shareId: string) => {
    setError(null);
    try {
      await api.deleteShare(shareId);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke');
    }
  };

  const handleCreateLink = async () => {
    setLinkBusy(true);
    setError(null);
    try {
      const res = await api.createPublicLink(resourceId);
      if (res.created && res.token && res.url) {
        setFreshLink({ token: res.token, url: res.url });
      }
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create link');
    } finally {
      setLinkBusy(false);
    }
  };

  const handleRevokeLink = async () => {
    setLinkBusy(true);
    setError(null);
    try {
      await api.deletePublicLink(resourceId);
      setFreshLink(null);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke link');
    } finally {
      setLinkBusy(false);
    }
  };

  const copy = async (text: string, target: CopyTarget) => {
    await navigator.clipboard.writeText(text);
    setCopied(target);
    setTimeout(() => setCopied(null), 1500);
  };

  const embed = freshLink ? buildEmbedCode(freshLink.url, resourceName) : null;

  return (
    <Modal title={`Share "${resourceName}"`} description="View and download only. Nobody you share with can change anything." onClose={onClose} width="max-w-lg">
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}

      <section>
        <h3 className="mb-2 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-fg-subtle">People with access</h3>
        <form onSubmit={handleAddShare} className="mb-3 flex gap-2">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="someone@example.com" />
          <Button type="submit" variant="primary" disabled={submitting || !email.trim()}>
            Share
          </Button>
        </form>
        <div className="overflow-hidden rounded-lg border border-line">
          {loading ? (
            <div className="h-11 animate-pulse bg-subtle" />
          ) : shares?.userShares.length === 0 ? (
            <p className="px-3 py-3 text-sm text-fg-subtle">Only you.</p>
          ) : (
            <div className="divide-y divide-line">
              {shares?.userShares.map((s) => (
                <div key={s.id} className="flex items-center gap-3 px-3 py-2">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-subtle text-[0.6875rem] font-semibold uppercase text-fg-muted">
                    {s.email[0]}
                  </div>
                  <span className="min-w-0 flex-1 truncate text-sm text-fg">{s.email}</span>
                  <IconButton icon={X} label="Remove access" size="sm" tone="danger" onClick={() => handleRevoke(s.id)} />
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {resourceType === 'file' && (
        <section className="mt-6">
          <h3 className="mb-2 flex items-center gap-1.5 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-fg-subtle">
            <Globe className="h-3.5 w-3.5" /> Public link
          </h3>

          {freshLink && embed ? (
            <div className="space-y-2.5 rounded-lg border border-line bg-subtle/50 p-3">
              <div className="flex items-center gap-2">
                <Input readOnly value={freshLink.url} className="num text-xs" onFocus={(e) => e.currentTarget.select()} />
                <IconButton icon={copied === 'link' ? Check : Copy} label="Copy link" onClick={() => copy(freshLink.url, 'link')} />
              </div>
              <Button variant="secondary" icon={copied === 'embed' ? Check : Code} className="w-full" onClick={() => copy(embed.code, 'embed')}>
                {copied === 'embed' ? 'Copied embed code' : 'Copy embed code'}
              </Button>
              {!embed.embeddable && (
                <p className="text-xs text-warn">
                  This file type doesn't render inline in a browser, so the copied snippet is a plain link, not an embed.
                </p>
              )}
              <p className="text-xs text-fg-subtle">Save this now. It won't be shown again; revoke and create a new one if you lose it.</p>
              <Button size="sm" variant="danger-ghost" onClick={handleRevokeLink} disabled={linkBusy}>
                Revoke link
              </Button>
            </div>
          ) : shares?.hasPublicLink ? (
            <div className="space-y-2.5 rounded-lg border border-line bg-subtle/50 p-3">
              <p className="text-sm text-fg-muted">
                A public link is active. It was only shown once, when created; the app never stores it in a way it can show you again.
              </p>
              <Button size="sm" variant="danger-ghost" onClick={handleRevokeLink} disabled={linkBusy}>
                Revoke &amp; create a new one
              </Button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
              <p className="text-sm text-fg-muted">Anyone with the link can view and embed this file.</p>
              <Button size="sm" icon={LinkIcon} onClick={handleCreateLink} disabled={linkBusy}>
                {linkBusy ? 'Creating...' : 'Create link'}
              </Button>
            </div>
          )}
        </section>
      )}
    </Modal>
  );
}
