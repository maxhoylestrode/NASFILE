import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Laptop, Monitor, LogOut } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { Device } from '../api/types';
import { formatDate } from '../lib/format';
import { ConfirmDialog } from './ConfirmDialog';
import { Alert, Button } from './ui';

function platformLabel(p: string) {
  const known: Record<string, string> = { windows: 'Windows', macos: 'macOS', linux: 'Linux' };
  return known[p] ?? (p === 'unknown' ? 'Unknown system' : p);
}

/** Settings > Devices: desktop apps signed in to this drive. */
export function DevicesSection() {
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState<Device | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data, isLoading } = useQuery({ queryKey: ['devices'], queryFn: () => api.getDevices() });
  const devices = data?.devices ?? [];

  return (
    <>
      {error && (
        <div className="px-5 pt-4">
          <Alert onDismiss={() => setError(null)}>{error}</Alert>
        </div>
      )}
      {isLoading ? (
        <div className="h-16 animate-pulse bg-subtle/50" />
      ) : devices.length === 0 ? (
        <div className="px-5 py-5 text-sm text-fg-subtle">
          No devices yet. When a desktop app signs in to your drive, it shows up here, and you can sign it out at any time.
        </div>
      ) : (
        devices.map((d) => {
          const Icon = d.platform === 'windows' || d.platform === 'linux' ? Monitor : Laptop;
          return (
            <div key={d.id} className="flex items-center gap-4 px-5 py-4">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line bg-subtle">
                <Icon className="h-4 w-4 text-fg-muted" strokeWidth={1.75} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-fg">{d.name}</div>
                <div className="text-[0.8125rem] text-fg-subtle">
                  {platformLabel(d.platform)} · {d.lastSeenAt ? `last seen ${formatDate(d.lastSeenAt, 'relative')}` : 'never connected'}
                </div>
              </div>
              <Button variant="danger-ghost" icon={LogOut} onClick={() => setConfirm(d)} aria-label={`Sign out ${d.name}`}>
                Sign out device
              </Button>
            </div>
          );
        })
      )}

      {confirm && (
        <ConfirmDialog
          title={`Sign out ${confirm.name}?`}
          message="It stops syncing straight away and will need to be approved again to reconnect. Files it already uploaded stay in your drive."
          confirmLabel="Sign out device"
          danger
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            try {
              await api.revokeDevice(confirm.id);
              await queryClient.invalidateQueries({ queryKey: ['devices'] });
            } catch (err) {
              setError(err instanceof ApiError ? err.message : "Couldn't sign it out");
              throw err;
            }
          }}
        />
      )}
    </>
  );
}
