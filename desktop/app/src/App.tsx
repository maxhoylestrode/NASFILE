import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { listen } from '@tauri-apps/api/event';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import {
  Server,
  CheckCircle2,
  RefreshCw,
  Pause,
  Play,
  WifiOff,
  AlertTriangle,
  FolderOpen,
  Plus,
  X,
  ExternalLink,
  LogOut,
  Loader2,
  Check,
} from 'lucide-react';
import { ago, api, folderName, formatBytes, type Config, type Snapshot, type Status, type SuggestedFolder } from './api';

const cn = (...p: (string | false | null | undefined)[]) => p.filter(Boolean).join(' ');

function Button({
  children,
  onClick,
  variant = 'secondary',
  disabled,
  icon: Icon,
  className,
  type = 'button',
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  disabled?: boolean;
  icon?: typeof Server;
  className?: string;
  type?: 'button' | 'submit';
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'inline-flex h-9 items-center justify-center gap-2 rounded-lg px-3.5 text-[13px] font-medium transition-all active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50',
        variant === 'primary' && 'bg-accent text-accent-fg hover:opacity-90',
        variant === 'secondary' && 'border border-line bg-surface hover:border-line-strong hover:bg-hover',
        variant === 'ghost' && 'text-fg-muted hover:bg-hover hover:text-fg',
        variant === 'danger' && 'text-danger hover:bg-danger/10',
        className,
      )}
    >
      {Icon && <Icon className="h-4 w-4" />}
      {children}
    </button>
  );
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={cn('relative h-5 w-9 shrink-0 rounded-full border transition-colors', on ? 'border-accent bg-accent' : 'border-line-strong bg-subtle')}
    >
      <span className={cn('absolute left-0 top-[2px] h-3.5 w-3.5 rounded-full transition-transform', on ? 'translate-x-[1.1rem] bg-accent-fg' : 'translate-x-[3px] bg-fg-subtle')} />
    </button>
  );
}

function Logo({ size = 'md' }: { size?: 'md' | 'lg' }) {
  return (
    <div className={cn('flex shrink-0 items-center justify-center rounded-xl bg-[#111113] text-zinc-100 shadow-sm ring-1 ring-white/10', size === 'lg' ? 'h-14 w-14' : 'h-9 w-9 rounded-lg')}>
      <Server className={size === 'lg' ? 'h-7 w-7' : 'h-4.5 w-4.5'} strokeWidth={1.75} />
    </div>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return <div className="flex h-full flex-col overflow-y-auto px-6 py-6">{children}</div>;
}

// ---------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------
function SignIn({ snap, onDone }: { snap: Snapshot; onDone: (c: Config) => void }) {
  const [server, setServer] = useState(snap.config.serverUrl ?? '');
  const [name, setName] = useState(snap.config.deviceName ?? snap.defaultDeviceName);
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(snap.status.phase === 'signedOut' ? snap.status.message : null);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const link = await api.signInStart(server, name);
      setCode(link.code);
      const cfg = await api.signInWait();
      onDone(cfg);
    } catch (e) {
      setError(String(e));
      setCode(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell>
      <div className="fade-up flex flex-1 flex-col items-center justify-center text-center">
        <Logo size="lg" />
        <h1 className="mt-5 text-xl font-semibold tracking-tight">{code ? 'Approve in your browser' : 'Welcome to RackNAS'}</h1>
        <p className="mt-1.5 max-w-xs text-[13px] text-fg-muted">
          {code
            ? 'Your browser opened your drive. Check it shows this code, then click Allow.'
            : 'Back up folders on this computer to your own NAS. Sign in with your drive; your password never touches this app.'}
        </p>

        {code ? (
          <div className="mt-8 flex flex-col items-center gap-5">
            <div className="num rounded-2xl border border-line bg-surface px-7 py-4 text-3xl font-semibold tracking-[0.2em] shadow-sm">{code}</div>
            <div className="flex items-center gap-2 text-[13px] text-fg-muted">
              <Loader2 className="h-4 w-4 animate-spin" /> Waiting for approval...
            </div>
          </div>
        ) : (
          <form
            className="mt-8 w-full max-w-xs space-y-3 text-left"
            onSubmit={(e) => {
              e.preventDefault();
              void start();
            }}
          >
            <label className="block">
              <span className="mb-1.5 block text-[13px] font-medium">Your drive's address</span>
              <input
                autoFocus
                required
                value={server}
                onChange={(e) => setServer(e.target.value)}
                placeholder="drive.example.com"
                className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px] outline-none placeholder:text-fg-subtle focus:border-fg-subtle"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[13px] font-medium">Name for this computer</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px] outline-none focus:border-fg-subtle"
              />
              <span className="mt-1 block text-xs text-fg-subtle">Shown in Computers on your drive.</span>
            </label>
            {error && <p className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-[13px] text-danger">{error}</p>}
            <Button type="submit" variant="primary" className="w-full" disabled={busy || !server.trim()}>
              {busy ? 'Connecting...' : 'Sign in'}
            </Button>
          </form>
        )}
      </div>
      <p className="text-center text-[11px] text-fg-subtle">RackNAS {snap.version}</p>
    </Shell>
  );
}

// ---------------------------------------------------------------------
// Choose folders
// ---------------------------------------------------------------------
function ChooseFolders({ snap, onDone, onCancel }: { snap: Snapshot; onDone: (c: Config) => void; onCancel?: () => void }) {
  const [suggested, setSuggested] = useState<SuggestedFolder[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [extra, setExtra] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const existing = new Set(snap.config.backups.map((b) => b.localPath));

  useEffect(() => {
    api.suggestedFolders().then((s) => {
      const fresh = s.filter((f) => !existing.has(f.path));
      setSuggested(fresh);
      setPicked(new Set(snap.config.backups.length === 0 ? fresh.filter((f) => f.defaultOn).map((f) => f.path) : []));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const browse = async () => {
    const chosen = await openDialog({ directory: true, multiple: true, title: 'Choose folders to back up' });
    const list = Array.isArray(chosen) ? chosen : chosen ? [chosen] : [];
    setExtra((x) => [...new Set([...x, ...list])]);
  };

  const save = async () => {
    setError(null);
    try {
      onDone(await api.addFolders([...picked, ...extra]));
    } catch (e) {
      setError(String(e));
    }
  };

  const count = picked.size + extra.length;
  return (
    <Shell>
      <div className="fade-up">
        <h1 className="text-lg font-semibold tracking-tight">Choose what to back up</h1>
        <p className="mt-1 text-[13px] text-fg-muted">
          They'll appear on your drive under <span className="font-medium text-fg">Computers / {snap.config.deviceName}</span>, and stay up to date as you work.
        </p>
        <div className="mt-5 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {suggested.map((f) => {
            const on = picked.has(f.path);
            return (
              <button
                key={f.path}
                onClick={() =>
                  setPicked((p) => {
                    const n = new Set(p);
                    if (n.has(f.path)) n.delete(f.path);
                    else n.add(f.path);
                    return n;
                  })
                }
                className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover"
              >
                <span className={cn('flex h-4 w-4 items-center justify-center rounded border', on ? 'border-accent bg-accent text-accent-fg' : 'border-line-strong')}>
                  {on && <Check className="h-3 w-3" strokeWidth={3} />}
                </span>
                <FolderOpen className="h-4 w-4 text-fg-subtle" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium">{f.label}</span>
                  <span className="block truncate text-xs text-fg-subtle">{f.path}</span>
                </span>
              </button>
            );
          })}
          {extra.map((p) => (
            <div key={p} className="flex items-center gap-3 px-4 py-3">
              <span className="flex h-4 w-4 items-center justify-center rounded border border-accent bg-accent text-accent-fg">
                <Check className="h-3 w-3" strokeWidth={3} />
              </span>
              <FolderOpen className="h-4 w-4 text-fg-subtle" />
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium">{folderName(p)}</span>
                <span className="block truncate text-xs text-fg-subtle">{p}</span>
              </span>
              <button aria-label={`Remove ${p}`} onClick={() => setExtra((x) => x.filter((y) => y !== p))} className="rounded p-1 text-fg-subtle hover:text-fg">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
          <button onClick={browse} className="flex w-full items-center gap-3 px-4 py-3 text-left text-[13px] font-medium text-fg-muted hover:bg-hover hover:text-fg">
            <Plus className="h-4 w-4" /> Choose another folder...
          </button>
        </div>
        <p className="mt-3 text-xs text-fg-subtle">Skipped automatically: temporary files, system clutter and node_modules folders.</p>
        {error && <p className="mt-3 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-[13px] text-danger">{error}</p>}
      </div>
      <div className="mt-auto flex gap-2 pt-6">
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button variant="primary" className="flex-1" disabled={count === 0} onClick={save}>
          {count === 0 ? 'Pick at least one folder' : `Back up ${count} folder${count === 1 ? '' : 's'}`}
        </Button>
      </div>
    </Shell>
  );
}

// ---------------------------------------------------------------------
// Home: status + folders
// ---------------------------------------------------------------------
function StatusCard({ status }: { status: Status }) {
  const p = status.phase;
  const up = status.current?.kind === 'uploading' ? status.current : null;
  const look = {
    idle: { icon: CheckCircle2, title: 'Up to date', tone: 'text-ok' },
    syncing: { icon: RefreshCw, title: up ? `Backing up ${up.index} of ${up.total}` : 'Checking for changes', tone: 'text-fg' },
    paused: { icon: Pause, title: 'Paused', tone: 'text-fg-muted' },
    offline: { icon: WifiOff, title: "Can't reach your NAS", tone: 'text-warn' },
    error: { icon: AlertTriangle, title: 'Something needs attention', tone: 'text-danger' },
    signedOut: { icon: AlertTriangle, title: 'Signed out', tone: 'text-danger' },
  }[p];
  return (
    <div className="flex items-center gap-4 rounded-2xl border border-line bg-surface p-4 shadow-sm">
      <div className={cn('flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-subtle', look.tone)}>
        <look.icon className={cn('h-5 w-5', p === 'syncing' && 'animate-spin [animation-duration:2s]')} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-semibold tracking-tight">{look.title}</div>
        <div className="truncate text-xs text-fg-subtle">
          {up ? (
            <span title={up.path}>
              {up.path} · {formatBytes(up.size)}
            </span>
          ) : (
            (status.message ?? `Last backed up ${ago(status.lastSync)}`)
          )}
        </div>
      </div>
    </div>
  );
}

function Home({ snap, status, setConfig, onAdd }: { snap: Snapshot; status: Status; setConfig: (c: Config) => void; onAdd: () => void }) {
  const cfg = snap.config;
  const [autostart, setAutostartState] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  useEffect(() => {
    api.getAutostart().then(setAutostartState).catch(() => undefined);
  }, []);

  return (
    <Shell>
      <header className="flex items-center gap-3">
        <Logo />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="font-semibold tracking-tight">RackNAS</div>
          <div className="truncate text-xs text-fg-subtle">
            {cfg.deviceName} · {cfg.serverUrl?.replace(/^https?:\/\//, '')}
          </div>
        </div>
        <button onClick={() => api.openInBrowser()} title="Open your drive" className="rounded-lg p-2 text-fg-subtle hover:bg-hover hover:text-fg">
          <ExternalLink className="h-4 w-4" />
        </button>
      </header>

      <div className="mt-5 fade-up">
        <StatusCard status={status} />
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button icon={RefreshCw} onClick={() => api.syncNow()} disabled={status.phase === 'syncing' || status.phase === 'paused'}>
            Back up now
          </Button>
          <Button icon={status.phase === 'paused' ? Play : Pause} onClick={() => api.setPaused(status.phase !== 'paused')}>
            {status.phase === 'paused' ? 'Resume' : 'Pause'}
          </Button>
        </div>
      </div>

      <section className="mt-6">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-fg-subtle">Backed-up folders</h2>
          <button onClick={onAdd} className="inline-flex items-center gap-1 text-xs font-medium text-fg-muted hover:text-fg">
            <Plus className="h-3.5 w-3.5" /> Add
          </button>
        </div>
        <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {cfg.backups.map((b) => {
            const st = status.backups.find((x) => x.id === b.id);
            const problems = (st?.lastReport?.errors.length ?? 0) + (st?.error ? 1 : 0);
            return (
              <div key={b.id} className="group px-4 py-3">
                <div className="flex items-center gap-3">
                  <FolderOpen className="h-4 w-4 shrink-0 text-fg-subtle" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium">{folderName(b.localPath)}</div>
                    <div className="num truncate text-[11px] text-fg-subtle" title={b.localPath}>
                      {st ? `${st.files.toLocaleString()} ${st.files === 1 ? 'file' : 'files'} · ${formatBytes(st.bytes)}` : b.localPath}
                    </div>
                  </div>
                  {confirmRemove === b.id ? (
                    <span className="flex items-center gap-1">
                      <Button variant="danger" className="h-7 px-2 text-xs" onClick={async () => setConfig(await api.removeFolder(b.id))}>
                        Stop
                      </Button>
                      <Button variant="ghost" className="h-7 px-2 text-xs" onClick={() => setConfirmRemove(null)}>
                        Keep
                      </Button>
                    </span>
                  ) : (
                    <button
                      onClick={() => setConfirmRemove(b.id)}
                      aria-label={`Stop backing up ${folderName(b.localPath)}`}
                      className="rounded p-1 text-fg-subtle opacity-0 hover:text-fg group-hover:opacity-100"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                {confirmRemove === b.id && <p className="mt-2 text-xs text-fg-subtle">Stops backing up. Copies already on your drive are kept.</p>}
                {(st?.error || st?.lastReport?.warning) && <p className="mt-2 text-xs text-warn">{st?.error ?? st?.lastReport?.warning}</p>}
                {problems > 0 && !st?.error && (
                  <details className="mt-2 text-xs text-fg-muted">
                    <summary className="cursor-pointer text-warn">{problems} file{problems === 1 ? '' : 's'} couldn't be backed up</summary>
                    <ul className="mt-1 space-y-0.5">
                      {st?.lastReport?.errors.slice(0, 20).map((e) => (
                        <li key={e.path} className="truncate" title={e.message}>
                          {e.path}: {e.message}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="mt-6 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
        <div className="flex items-center gap-4 px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium">Start when I log in</div>
            <div className="text-xs text-fg-subtle">Runs quietly in the tray.</div>
          </div>
          <Toggle label="Start when I log in" on={autostart} onChange={async (v) => setAutostartState(await api.setAutostart(v))} />
        </div>
        <div className="flex items-center gap-4 px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium">Mirror deletions</div>
            <div className="text-xs text-fg-subtle">Deleting a file here moves the backup copy to your drive's Bin (kept 30 days).</div>
          </div>
          <Toggle label="Mirror deletions" on={cfg.mirrorDeletes} onChange={async (v) => setConfig(await api.setMirrorDeletes(v))} />
        </div>
      </section>

      <div className="mt-auto flex items-center justify-between pt-6 text-xs text-fg-subtle">
        <span>RackNAS {snap.version}</span>
        <button onClick={async () => setConfig(await api.signOut())} className="inline-flex items-center gap-1 hover:text-danger">
          <LogOut className="h-3.5 w-3.5" /> Sign out this computer
        </button>
      </div>
    </Shell>
  );
}

// ---------------------------------------------------------------------
export function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [adding, setAdding] = useState(false);

  const refresh = useCallback(async () => {
    const s = await api.snapshot();
    setSnap(s);
    setStatus(s.status);
  }, []);

  useEffect(() => {
    void refresh();
    const un = listen<Status>('status', (e) => setStatus(e.payload));
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      void un.then((f) => f());
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  if (!snap || !status) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-fg-subtle" />
      </div>
    );
  }

  const setConfig = (config: Config) => {
    setSnap((s) => (s ? { ...s, config } : s));
    void refresh();
  };
  const signedIn = !!snap.config.deviceId && status.phase !== 'signedOut';

  if (!signedIn) return <SignIn snap={snap} onDone={setConfig} />;
  if (snap.config.backups.length === 0 || adding) {
    return (
      <ChooseFolders
        snap={snap}
        onDone={(c) => {
          setAdding(false);
          setConfig(c);
        }}
        onCancel={snap.config.backups.length > 0 ? () => setAdding(false) : undefined}
      />
    );
  }
  return <Home snap={snap} status={status} setConfig={setConfig} onAdd={() => setAdding(true)} />;
}
