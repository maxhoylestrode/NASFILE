import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Apple, Check, Copy, Download, ExternalLink, Laptop, MonitorSmartphone, ArrowLeftRight, FolderSync } from 'lucide-react';
import { api } from '../api/client';
import type { DesktopPlatform, DesktopRelease } from '../api/types';
import { formatBytes } from '../lib/format';
import { Button, cn } from './ui';
import { Modal } from './Modal';

const NAMES: Record<DesktopPlatform, string> = { windows: 'Windows', macos: 'macOS', linux: 'Linux' };

/** The computer this page is open on, or null on phones/tablets. */
export function detectPlatform(): DesktopPlatform | null {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string; mobile?: boolean } };
  const ua = navigator.userAgent;
  if (nav.userAgentData?.mobile || /Android|iPhone|iPad|iPod/i.test(ua)) return null;
  // iPadOS pretends to be a Mac; real Macs have no touch points.
  if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return null;
  const p = (nav.userAgentData?.platform || ua).toLowerCase();
  if (p.includes('win')) return 'windows';
  if (p.includes('mac')) return 'macos';
  if (p.includes('linux') || p.includes('x11') || p.includes('cros')) return 'linux';
  return null;
}

export function useDesktopRelease() {
  return useQuery({ queryKey: ['desktop-release'], queryFn: () => api.getDesktopRelease(), staleTime: 60 * 60 * 1000 });
}

function CopyAddress() {
  const [copied, setCopied] = useState(false);
  const address = window.location.origin;
  return (
    <button
      onClick={() => {
        void navigator.clipboard?.writeText(address).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className="num inline-flex max-w-full items-center gap-1.5 rounded-md border border-line bg-subtle px-2 py-0.5 text-[0.8125rem] text-fg hover:border-line-strong"
      title="Copy"
    >
      <span className="truncate">{address.replace(/^https?:\/\//, '')}</span>
      {copied ? <Check className="h-3.5 w-3.5 shrink-0 text-ok" /> : <Copy className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />}
    </button>
  );
}

function Downloads({ release, platform }: { release: DesktopRelease; platform: DesktopPlatform | null }) {
  const [showAll, setShowAll] = useState(platform === null);
  const mine = platform ? release.installers[platform] : [];
  const best = mine[0];
  const others = (Object.keys(NAMES) as DesktopPlatform[]).filter((p) => release.installers[p].length > 0);

  return (
    <div>
      {best && (
        <div className="flex flex-wrap items-center gap-3">
          <a
            href={best.url}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-accent px-4 text-sm font-medium text-accent-fg shadow-soft transition-opacity hover:opacity-90"
          >
            <Download className="h-4 w-4" /> Download for {NAMES[platform!]}
          </a>
          <span className="text-xs text-fg-subtle">
            {best.label} · {formatBytes(best.sizeBytes)} · version {release.version}
          </span>
        </div>
      )}
      {platform === null && (
        <p className="mb-3 text-sm text-fg-muted">RackNAS runs on Windows, macOS and Linux. Open this page on the computer you want to add, or pick a download:</p>
      )}
      {best && !showAll && (
        <button onClick={() => setShowAll(true)} className="mt-3 text-xs font-medium text-fg-muted underline-offset-2 hover:text-fg hover:underline">
          Other systems and formats
        </button>
      )}
      {showAll && (
        <div className={cn('grid gap-2 sm:grid-cols-3', best && 'mt-4')}>
          {others.map((p) => (
            <div key={p} className="rounded-lg border border-line bg-surface p-3">
              <div className="mb-1.5 flex items-center gap-1.5 text-[0.8125rem] font-medium text-fg">
                {p === 'macos' ? <Apple className="h-3.5 w-3.5" /> : <Laptop className="h-3.5 w-3.5" />} {NAMES[p]}
              </div>
              <ul className="space-y-1">
                {release.installers[p].map((i) => (
                  <li key={i.name}>
                    <a href={i.url} className="text-xs text-fg-muted hover:text-fg hover:underline">
                      {i.label} <span className="text-fg-subtle">· {formatBytes(i.sizeBytes)}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Everything someone needs to add a computer: download, sign in, pick folders. */
export function GetRackNas({ compact = false }: { compact?: boolean }) {
  const { data: release, isLoading } = useDesktopRelease();
  const platform = detectPlatform();

  return (
    <div className="space-y-6">
      {!compact && (
        <div className="flex items-start gap-4">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-fg shadow-soft">
            <MonitorSmartphone className="h-6 w-6" strokeWidth={1.75} />
          </div>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold tracking-tight text-fg">Back up and sync your computers</h2>
            <p className="mt-1 max-w-xl text-sm text-fg-muted">
              Install <span className="font-medium text-fg">RackNAS</span> on your PC or laptop. Pick folders like Documents and Pictures and they're kept on
              your drive, a few seconds after anything changes. Turn on two-way sync to have the same folder on all your computers.
            </p>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-line bg-surface p-5 shadow-soft">
        {isLoading ? (
          <div className="h-10 w-56 animate-pulse rounded-lg bg-subtle" />
        ) : release?.available ? (
          <Downloads release={release} platform={platform} />
        ) : (
          <div className="text-sm text-fg-muted">
            <p className="font-medium text-fg">No RackNAS download has been published yet.</p>
            <p className="mt-1">
              Whoever runs this drive can publish one (a GitHub release of the desktop app), or build it from source.
              {release?.docsUrl && (
                <>
                  {' '}
                  <a href={release.docsUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-fg hover:underline">
                    How to build it <ExternalLink className="h-3 w-3" />
                  </a>
                </>
              )}
            </p>
          </div>
        )}
      </div>

      <ol className="grid gap-3 sm:grid-cols-3">
        <li className="rounded-xl border border-line bg-surface p-4">
          <div className="mb-2 flex h-7 w-7 items-center justify-center rounded-lg bg-subtle text-xs font-semibold text-fg">1</div>
          <div className="text-sm font-medium text-fg">Install and open it</div>
          <p className="mt-1 text-xs text-fg-subtle">
            It isn't code-signed yet, so the first time choose <span className="text-fg-muted">More info › Run anyway</span> on Windows, or right-click › Open
            on a Mac.
          </p>
        </li>
        <li className="rounded-xl border border-line bg-surface p-4">
          <div className="mb-2 flex h-7 w-7 items-center justify-center rounded-lg bg-subtle text-xs font-semibold text-fg">2</div>
          <div className="text-sm font-medium text-fg">Sign in with this address</div>
          <div className="mt-1.5">
            <CopyAddress />
          </div>
          <p className="mt-1.5 text-xs text-fg-subtle">Your browser opens here: check the code matches and click Allow. No password goes into the app.</p>
        </li>
        <li className="rounded-xl border border-line bg-surface p-4">
          <div className="mb-2 flex h-7 w-7 items-center justify-center rounded-lg bg-subtle text-xs font-semibold text-fg">3</div>
          <div className="text-sm font-medium text-fg">Choose folders</div>
          <p className="mt-1 text-xs text-fg-subtle">
            <FolderSync className="mr-1 inline h-3 w-3" />
            Back up folders from that computer, or <ArrowLeftRight className="mx-0.5 inline h-3 w-3" /> sync a folder from your drive, such as another
            computer's Documents.
          </p>
        </li>
      </ol>
    </div>
  );
}

/** "Add a computer" button for the Computers folder's header. */
export function AddComputerButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button icon={Download} onClick={() => setOpen(true)}>
        Add a computer
      </Button>
      {open && (
        <Modal title="Add a computer" description="Install RackNAS on it and sign in to this drive." onClose={() => setOpen(false)} width="max-w-3xl">
          <GetRackNas compact />
        </Modal>
      )}
    </>
  );
}
