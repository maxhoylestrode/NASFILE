import { useState, type FormEvent } from 'react';
import { Copy, Check, Link as LinkIcon } from 'lucide-react';
import { api, ApiError } from '../api/client';
import { AppShell, PageHeader } from '../components/AppShell';
import { Alert, Button, Field, IconButton, Input } from '../components/ui';

export function AdminInvitesPage() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setLink(null);
    try {
      const res = await api.createInvite(email.trim() || undefined);
      const url = new URL('/accept-invite', window.location.origin);
      url.searchParams.set('token', res.token);
      if (res.email) url.searchParams.set('email', res.email);
      setLink(url.toString());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create invite');
    } finally {
      setSubmitting(false);
    }
  };

  const copyLink = async () => {
    if (!link) return;
    await navigator.clipboard.writeText(link);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <AppShell crumbs={[{ label: 'Invites' }]}>
      <PageHeader title="Invites" description="Invite someone to this drive with a single-use link." />

      <div className="max-w-xl overflow-hidden rounded-xl border border-line bg-surface shadow-soft">
        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <Field label="Email" hint="Optional. Restricts the invite to this address.">
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="someone@example.com" />
          </Field>
          {error && <Alert>{error}</Alert>}
          <Button type="submit" variant="primary" icon={LinkIcon} disabled={submitting}>
            {submitting ? 'Creating...' : 'Create invite link'}
          </Button>
        </form>

        {link && (
          <div className="animate-fade-in border-t border-line bg-subtle/50 p-5">
            <p className="mb-1 text-sm font-medium text-fg">Invite created</p>
            <p className="mb-3 text-[0.8125rem] text-fg-subtle">Copy it now. The token is only shown once and can't be recovered.</p>
            <div className="flex items-center gap-2">
              <Input readOnly value={link} className="num text-xs" onFocus={(e) => e.currentTarget.select()} />
              <IconButton icon={copied ? Check : Copy} label="Copy link" onClick={copyLink} />
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
