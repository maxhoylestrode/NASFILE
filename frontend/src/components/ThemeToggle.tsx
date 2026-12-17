import { Moon, Sun } from 'lucide-react';
import { useSettings } from '../settings/SettingsContext';
import { IconButton } from './ui';

/** Quick light/dark flip. "Follow system" lives on the Settings page. */
export function ThemeToggle() {
  const { isDark, update } = useSettings();
  return (
    <span key={isDark ? 'dark' : 'light'} className="inline-flex animate-scale-in">
      <IconButton
        icon={isDark ? Sun : Moon}
        label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
        onClick={() => update({ theme: isDark ? 'light' : 'dark' })}
      />
    </span>
  );
}
