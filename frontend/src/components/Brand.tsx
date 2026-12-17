import { LOGOS } from '../settings/logos';
import { useSettings } from '../settings/SettingsContext';
import { cn } from './ui';

export function BrandMark({ size = 'md' }: { size?: 'md' | 'lg' }) {
  const { settings } = useSettings();
  const Logo = LOGOS[settings.logo];
  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-fg shadow-soft',
        size === 'lg' ? 'h-11 w-11 rounded-xl' : 'h-8 w-8',
      )}
    >
      <Logo className={size === 'lg' ? 'h-5 w-5' : 'h-4 w-4'} strokeWidth={1.75} style={settings.accent !== 'mono' ? { color: 'var(--accent)' } : undefined} />
    </div>
  );
}

export function Brand() {
  const { settings } = useSettings();
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <BrandMark />
      <div className="min-w-0 leading-tight">
        <div className="truncate text-[0.9375rem] font-semibold tracking-tight text-fg">{settings.appName || 'Silo'}</div>
        {settings.tagline && <div className="truncate text-xs text-fg-subtle">{settings.tagline}</div>}
      </div>
    </div>
  );
}
