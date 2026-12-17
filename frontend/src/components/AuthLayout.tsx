import type { ReactNode } from 'react';
import { useSettings } from '../settings/SettingsContext';
import { BrandMark } from './Brand';
import { ThemeToggle } from './ThemeToggle';

/** Centered card used by the signed-out screens (login, accept invite). */
export function AuthLayout({ title, subtitle, children }: { title?: string; subtitle?: string; children: ReactNode }) {
  const { settings } = useSettings();
  const name = settings.appName.trim() || 'Silo';
  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-canvas px-4 py-10">
      {/* Subtle dotted backdrop */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-60 [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_70%)]"
        style={{ backgroundImage: 'radial-gradient(var(--line-strong) 1px, transparent 1px)', backgroundSize: '22px 22px' }}
      />
      <div className="fixed right-4 top-4 z-10">
        <ThemeToggle />
      </div>
      <div className="relative w-full max-w-sm animate-slide-up">
        <div className="mb-7 flex flex-col items-center text-center">
          <BrandMark size="lg" />
          <h1 className="mt-4 text-xl font-semibold tracking-tight text-fg">{title ?? name}</h1>
          {subtitle && <p className="mt-1 text-sm text-fg-muted">{subtitle}</p>}
        </div>
        <div className="shadow-pop rounded-2xl bg-raised p-6">{children}</div>
        <p className="mt-6 text-center text-xs text-fg-subtle">{settings.tagline || name}</p>
      </div>
    </div>
  );
}
