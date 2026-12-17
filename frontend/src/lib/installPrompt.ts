import { useSyncExternalStore } from 'react';

/**
 * "Install app" support. Chrome/Edge fire `beforeinstallprompt` once,
 * early, often before React has mounted, so this module listens from the
 * moment it's imported (main.tsx imports it first) and keeps the event
 * until the user clicks Install. iPhone/iPad Safari has no such event:
 * there it's Share > Add to Home Screen, so the UI shows instructions.
 */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type InstallState =
  | { kind: 'installed' } // running as the installed app
  | { kind: 'available' } // browser can show its install prompt
  | { kind: 'ios' } // Safari on iPhone/iPad: manual steps
  | { kind: 'unsupported' }; // e.g. Firefox desktop

let deferred: BeforeInstallPromptEvent | null = null;
let justInstalled = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function isStandalone() {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function isIos() {
  const ua = navigator.userAgent;
  return /iphone|ipad|ipod/i.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // we show our own button instead of the mini-infobar
    deferred = e as BeforeInstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    justInstalled = true;
    emit();
  });
}

let snapshot: InstallState = { kind: 'unsupported' };
function compute(): InstallState {
  if (justInstalled || isStandalone()) return { kind: 'installed' };
  if (deferred) return { kind: 'available' };
  if (isIos()) return { kind: 'ios' };
  return { kind: 'unsupported' };
}
function getSnapshot() {
  const next = compute();
  if (next.kind !== snapshot.kind) snapshot = next;
  return snapshot;
}

export function useInstallState(): InstallState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getSnapshot,
    getSnapshot,
  );
}

/** Shows the browser's own install dialog. Resolves true if accepted. */
export async function promptInstall(): Promise<boolean> {
  if (!deferred) return false;
  const e = deferred;
  deferred = null; // the event can only be used once
  emit();
  await e.prompt();
  const { outcome } = await e.userChoice;
  return outcome === 'accepted';
}

/** Registers the service worker (production builds only: in dev it would cache Vite's modules). */
export function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}
