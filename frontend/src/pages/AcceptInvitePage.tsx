import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { AuthLayout } from '../components/AuthLayout';
import { Alert, Button, Field, Input } from '../components/ui';

export function AcceptInvitePage() {
  const [params] = useSearchParams();
  const tokenFromUrl = params.get('token') ?? '';
  const emailFromUrl = params.get('email') ?? '';
  const { loginWithSession } = useAuth();
  const navigate = useNavigate();

  const [token, setToken] = useState(tokenFromUrl);
  const [email, setEmail] = useState(emailFromUrl);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.acceptInvite(token, email, password);
      loginWithSession(res);
      navigate('/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not accept invite');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout title="Accept your invite" subtitle="Create your account to get started">
      <form onSubmit={handleSubmit} className="space-y-4">
        {!tokenFromUrl && (
          <Field label="Invite token">
            <Input required value={token} onChange={(e) => setToken(e.target.value)} className="num text-xs" />
          </Field>
        )}
        <Field label="Email">
          <Input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Choose a password" hint="At least 10 characters.">
          <Input
            type="password"
            required
            minLength={10}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        {error && <Alert>{error}</Alert>}
        <Button type="submit" variant="primary" disabled={submitting} className="w-full">
          {submitting ? 'Creating account...' : 'Create account'}
        </Button>
      </form>
    </AuthLayout>
  );
}
