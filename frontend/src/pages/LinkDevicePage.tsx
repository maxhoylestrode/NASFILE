import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams, Link } from 'react-router-dom';
import { Laptop, Monitor, Check, X, ShieldCheck } from 'lucide-react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useSettings } from '../settings/SettingsContext';
import { AuthLayout } from '../components/AuthLayout';
import { Alert, Button } from '../components/ui';

/**
 * Where a desktop app sends you to approve it: /link?code=K7QM-2HXP.
 * You must already be signed in here (RequireAuth sends you to log in
 * and back). Approving hands the app its own revocable token; it never
 * sees your password.
 */
export function LinkDevicePage() {
  const [params] = useSearchParams();
  const code = params.get('code') ?? '';
  const { user } = useAuth();
  const { settings } = useSettings();
  const name = settings.appName.trim() || 'Silo';
  const [result, setResult] = useState<'approved' | 'denied' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data, error: loadError, isLoading } = useQuery({
    queryKey: ['device-link', code],
    queryFn: () => api.getDeviceLink(code),
    enabled: !!code && result === null,
    retry: false,
  });

  const decide = async (decision: 'approve' | 'deny') => {
    setBusy(true);
    setError(null);
    try {
      await api.decideDeviceLink(code, decision);
      setResult(decision === 'approve' ? 'approved' : 'denied');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const Icon = data?.platform === 'macos' || data?.platform === 'windows' || data?.platform === 'linux' ? Monitor : Laptop;

  if (result) {
    return (
      <AuthLayout title={result === 'approved' ? 'Device connected' : 'Request declined'}>
        <div className="flex flex-col items-center gap-3 text-center">
          <div className={`flex h-12 w-12 items-center justify-center rounded-full ${result === 'approved' ? 'bg-ok/15 text-ok' : 'bg-subtle text-fg-muted'}`}>
            {result === 'approved' ? <Check className="h-6 w-6" /> : <X className="h-6 w-6" />}
          </div>
          <p className="text-sm text-fg-muted">
            {result === 'approved'
              ? `${data?.name ?? 'The app'} is signed in. You can close this tab and go back to the app.`
              : "The app wasn't given access. You can close this tab."}
          </p>
          <Link to="/settings#devices" className="text-sm font-medium text-fg underline-offset-2 hover:underline">
            Manage devices
          </Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Connect a device" subtitle={`Signed in as ${user?.email ?? ''}`}>
      {!code && <Alert>This link is missing its code. Start the sign-in again from the app.</Alert>}
      {isLoading && <div className="h-40 animate-pulse rounded-xl bg-subtle" />}
      {loadError && (
        <Alert>{loadError instanceof ApiError ? loadError.message : "Couldn't load this request."}</Alert>
      )}
      {data && (
        <div className="space-y-5">
          <div className="flex items-center gap-3 rounded-xl border border-line bg-subtle/50 p-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-line bg-surface">
              <Icon className="h-5 w-5 text-fg-muted" strokeWidth={1.75} />
            </div>
            <div className="min-w-0">
              <div className="truncate font-medium text-fg">{data.name}</div>
              <div className="text-xs capitalize text-fg-subtle">{data.platform}</div>
            </div>
          </div>
          <div className="text-center">
            <p className="text-sm text-fg">Allow this device to sync with {name}?</p>
            <p className="mt-1 text-xs text-fg-subtle">
              Check the app shows the code <span className="num font-semibold text-fg">{data.code}</span>.
            </p>
          </div>
          <p className="flex items-start gap-2 text-xs text-fg-subtle">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            It gets access to your files, not your password, and you can sign it out any time in Settings.
          </p>
          {error && <Alert>{error}</Alert>}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" onClick={() => decide('deny')} disabled={busy}>
              Deny
            </Button>
            <Button variant="primary" onClick={() => decide('approve')} disabled={busy}>
              Allow
            </Button>
          </div>
        </div>
      )}
    </AuthLayout>
  );
}
