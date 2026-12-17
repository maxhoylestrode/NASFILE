import { useState } from 'react';
import { MonitorDown, Share, SquarePlus, Check } from 'lucide-react';
import { promptInstall, useInstallState } from '../lib/installPrompt';
import { useSettings } from '../settings/SettingsContext';
import { Modal } from './Modal';
import { Button } from './ui';

function IosSteps({ onClose }: { onClose: () => void }) {
  const { settings } = useSettings();
  const name = settings.appName.trim() || 'Silo';
  return (
    <Modal title={`Install ${name}`} description="Safari doesn't have an install button, but it takes two taps." onClose={onClose}>
      <ol className="space-y-3 text-sm text-fg">
        <li className="flex items-center gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-subtle">
            <Share className="h-4 w-4" />
          </span>
          Tap the Share button in Safari's toolbar.
        </li>
        <li className="flex items-center gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-subtle">
            <SquarePlus className="h-4 w-4" />
          </span>
          Choose <strong className="font-semibold">Add to Home Screen</strong>, then Add.
        </li>
      </ol>
    </Modal>
  );
}

/** Compact sidebar card. Renders nothing once installed or where installing isn't possible. */
export function InstallAppCard() {
  const state = useInstallState();
  const { settings } = useSettings();
  const [ios, setIos] = useState(false);
  if (state.kind !== 'available' && state.kind !== 'ios') return null;
  const name = settings.appName.trim() || 'Silo';
  return (
    <>
      <button
        onClick={() => (state.kind === 'ios' ? setIos(true) : void promptInstall())}
        className="flex w-full items-center gap-3 rounded-xl border border-dashed border-line-strong px-3 py-2.5 text-left transition-colors hover:border-fg-subtle hover:bg-hover"
      >
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-fg">
          <MonitorDown className="h-4 w-4" strokeWidth={1.75} />
        </div>
        <div className="min-w-0 leading-tight">
          <div className="truncate text-[0.8125rem] font-medium text-fg">Install {name}</div>
          <div className="truncate text-xs text-fg-subtle">Open it like a normal app</div>
        </div>
      </button>
      {ios && <IosSteps onClose={() => setIos(false)} />}
    </>
  );
}

/** Settings row control: install button, iPhone steps, or a status line. */
export function InstallAppControl() {
  const state = useInstallState();
  const [ios, setIos] = useState(false);
  if (state.kind === 'installed')
    return (
      <span className="inline-flex items-center gap-1.5 text-sm font-medium text-ok">
        <Check className="h-4 w-4" /> Installed
      </span>
    );
  if (state.kind === 'available')
    return (
      <Button variant="primary" icon={MonitorDown} onClick={() => void promptInstall()}>
        Install app
      </Button>
    );
  if (state.kind === 'ios')
    return (
      <>
        <Button icon={MonitorDown} onClick={() => setIos(true)}>
          How to install
        </Button>
        {ios && <IosSteps onClose={() => setIos(false)} />}
      </>
    );
  return <span className="text-sm text-fg-subtle">Open this page in Chrome or Edge to install it.</span>;
}
