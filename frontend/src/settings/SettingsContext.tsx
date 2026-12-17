import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import {
  DEFAULT_SETTINGS,
  applySettingsToDocument,
  loadLocalSettings,
  sanitize,
  saveLocalSettings,
  type Settings,
} from './settings';

type SyncState = 'idle' | 'saving' | 'saved' | 'error' | 'offline';

interface SettingsCtx {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
  reset: () => void;
  /** Replace wholesale without pushing to the server (used by the server pull). */
  hydrate: (s: Settings) => void;
  isDark: boolean;
  sync: SyncState;
  setSync: (s: SyncState) => void;
  /** Bumps on every local change, so the sync layer knows what to push. */
  revision: number;
}

const Ctx = createContext<SettingsCtx | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(loadLocalSettings);
  const [revision, setRevision] = useState(0);
  const [sync, setSync] = useState<SyncState>('idle');
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);

  useEffect(() => {
    applySettingsToDocument(settings);
    saveLocalSettings(settings);
  }, [settings, systemDark]);

  // 'system' theme follows the OS live, not just at load.
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((s) => sanitize({ ...s, ...patch }));
    setRevision((r) => r + 1);
  }, []);

  const reset = useCallback(() => {
    setSettings(DEFAULT_SETTINGS);
    setRevision((r) => r + 1);
  }, []);

  const hydrate = useCallback((s: Settings) => setSettings(s), []);

  const isDark = settings.theme === 'system' ? systemDark : settings.theme === 'dark';

  return (
    <Ctx.Provider value={{ settings, update, reset, hydrate, isDark, sync, setSync, revision }}>
      {children}
    </Ctx.Provider>
  );
}

export function useSettings() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useSettings must be used within SettingsProvider');
  return ctx;
}

/**
 * Keeps settings in step with the server for the signed-in account.
 * On sign-in: pull once. If the server has a saved blob it wins (that's
 * what makes settings follow you to a new device); if it has nothing
 * yet, push whatever this device already has. After that, every local
 * change is pushed, debounced so dragging through options doesn't spam
 * PUTs. Renders nothing.
 */
export function SettingsSync() {
  const { user } = useAuth();
  const { settings, hydrate, revision, setSync } = useSettings();
  const pulledFor = useRef<string | null>(null);
  const lastPushedRevision = useRef(0);
  const [ready, setReady] = useState(false);

  const userId = user?.id ?? null;

  useEffect(() => {
    if (!userId) {
      pulledFor.current = null;
      setReady(false);
      return;
    }
    if (pulledFor.current === userId) return;
    pulledFor.current = userId;
    let cancelled = false;
    api
      .getPreferences()
      .then((res) => {
        if (cancelled) return;
        if (res.preferences) {
          hydrate(sanitize(res.preferences));
          lastPushedRevision.current = revision;
        } else {
          // Nothing saved yet: force one push of the local settings.
          lastPushedRevision.current = -1;
        }
        setSync('saved');
        setReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        // Older server without /me, or offline: stay local-only, quietly.
        setSync('offline');
        pulledFor.current = null;
      });
    return () => {
      cancelled = true;
    };
    // revision deliberately excluded: this is a once-per-sign-in pull.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, hydrate, setSync]);

  useEffect(() => {
    if (!ready || !userId) return;
    if (revision === lastPushedRevision.current) return;
    setSync('saving');
    const t = setTimeout(() => {
      const rev = revision;
      api
        .putPreferences(settings as unknown as Record<string, unknown>)
        .then(() => {
          lastPushedRevision.current = rev;
          setSync('saved');
        })
        .catch(() => setSync('error'));
    }, 600);
    return () => clearTimeout(t);
  }, [ready, userId, revision, settings, setSync]);

  return null;
}
