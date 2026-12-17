import { WifiOff, ServerCrash } from 'lucide-react';

/** Shown instead of the file list when the server can't be reached. */
export function OfflineNotice({ online }: { online: boolean }) {
  const Icon = online ? ServerCrash : WifiOff;
  return (
    <div className="flex flex-col items-center gap-2 text-fg-muted">
      <Icon className="h-6 w-6 text-fg-subtle" strokeWidth={1.5} />
      <span className="font-medium text-fg">{online ? "Can't reach your server" : "You're offline"}</span>
      <span className="text-sm">Your files will show up as soon as the connection is back.</span>
    </div>
  );
}
