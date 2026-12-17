import { useEffect, useState, type ReactNode } from 'react';
import {
  Sun,
  Moon,
  Monitor,
  Check,
  CloudCheck,
  CloudOff,
  Loader2,
  RotateCcw,
  LogOut,
  Palette,
  Type,
  LayoutPanelLeft,
  Files,
  User,
  List,
  LayoutGrid,
  MonitorDown,
  Laptop,
  type LucideIcon,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { useSettings } from '../settings/SettingsContext';
import { ACCENT_PRESETS, HEX_RE, LOGO_KEYS, type ColumnKey } from '../settings/settings';
import { LOGOS } from '../settings/logos';
import { AppShell, PageHeader } from '../components/AppShell';
import { Brand } from '../components/Brand';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Button, Input, Segmented, Switch, cn } from '../components/ui';
import { formatDate } from '../lib/format';
import { InstallAppControl } from '../components/InstallApp';
import { DevicesSection } from '../components/DevicesSection';

const SECTIONS: { id: string; label: string; icon: LucideIcon }[] = [
  { id: 'branding', label: 'Branding', icon: Type },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'layout', label: 'Layout', icon: LayoutPanelLeft },
  { id: 'files', label: 'Files', icon: Files },
  { id: 'app', label: 'App', icon: MonitorDown },
  { id: 'devices', label: 'Devices', icon: Laptop },
  { id: 'account', label: 'Account', icon: User },
];

function Section({ id, title, description, children }: { id: string; title: string; description: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-6">
      <div className="mb-3">
        <h2 className="text-base font-semibold tracking-tight text-fg">{title}</h2>
        <p className="mt-0.5 text-sm text-fg-muted">{description}</p>
      </div>
      <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-soft">{children}</div>
    </section>
  );
}

function Row({ label, description, children, stack }: { label: string; description?: ReactNode; children: ReactNode; stack?: boolean }) {
  return (
    <div className={cn('flex gap-4 px-5 py-4', stack ? 'flex-col' : 'flex-col sm:flex-row sm:items-center sm:justify-between')}>
      <div className="min-w-0 sm:max-w-sm">
        <div className="text-sm font-medium text-fg">{label}</div>
        {description && <div className="mt-0.5 text-[0.8125rem] text-fg-subtle">{description}</div>}
      </div>
      <div className={cn('min-w-0', !stack && 'sm:shrink-0')}>{children}</div>
    </div>
  );
}

function SyncBadge() {
  const { sync } = useSettings();
  const map = {
    idle: { icon: CloudCheck, text: 'Saved', cls: 'text-fg-subtle' },
    saved: { icon: CloudCheck, text: 'Synced to your account', cls: 'text-fg-subtle' },
    saving: { icon: Loader2, text: 'Saving...', cls: 'text-fg-subtle [&_svg]:animate-spin' },
    error: { icon: CloudOff, text: "Couldn't sync, saved on this device", cls: 'text-warn' },
    offline: { icon: CloudOff, text: 'Saved on this device only', cls: 'text-fg-subtle' },
  }[sync];
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs font-medium', map.cls)}>
      <map.icon className="h-3.5 w-3.5" />
      {map.text}
    </span>
  );
}

export function SettingsPage() {
  const { settings: s, update, reset } = useSettings();
  const { user, logout } = useAuth();
  const [confirmReset, setConfirmReset] = useState(false);
  const [hexDraft, setHexDraft] = useState(s.accent === 'mono' ? '' : s.accent);

  // Keep the hex box in step when the accent changes from a swatch.
  const [lastAccent, setLastAccent] = useState(s.accent);
  if (s.accent !== lastAccent) {
    setLastAccent(s.accent);
    setHexDraft(s.accent === 'mono' ? '' : s.accent);
  }

  // /settings#devices etc. scroll to that section on arrival.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id) requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }));
  }, []);
  const [sample] = useState(() => new Date(Date.now() - 3 * 86400_000).toISOString());

  return (
    <AppShell crumbs={[{ label: 'Settings' }]}>
      <PageHeader title="Settings" description="Make it yours. Changes apply instantly and follow you to every device." actions={<SyncBadge />} />

      <div className="grid gap-8 lg:grid-cols-[13rem_minmax(0,1fr)] xl:gap-12">
        <nav className="hidden lg:block">
          <div className="sticky top-0 flex flex-col gap-0.5">
            {SECTIONS.map((sec) => (
              <a
                key={sec.id}
                href={`#${sec.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  document.getElementById(sec.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
                className="flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[0.8125rem] font-medium text-fg-muted transition-colors hover:bg-hover hover:text-fg"
              >
                <sec.icon className="h-4 w-4 text-fg-subtle" strokeWidth={1.75} />
                {sec.label}
              </a>
            ))}
          </div>
        </nav>

        <div className="max-w-4xl space-y-10">
          {/* Branding */}
          <Section id="branding" title="Branding" description="What the app calls itself, in the sidebar, the header and the browser tab.">
            <div className="flex items-center gap-4 bg-subtle/50 px-5 py-4">
              <div className="rounded-xl border border-line bg-sidebar px-3.5 py-3 shadow-soft">
                <Brand />
              </div>
              <span className="text-xs text-fg-subtle">Live preview</span>
            </div>
            <Row label="Name" description="Shown in the sidebar, breadcrumbs, login screen and tab title.">
              <Input value={s.appName} maxLength={40} onChange={(e) => update({ appName: e.target.value })} placeholder="Silo" className="sm:w-64" />
            </Row>
            <Row label="Tagline" description="The small line under the name. Leave empty to hide it.">
              <Input value={s.tagline} maxLength={60} onChange={(e) => update({ tagline: e.target.value })} placeholder="Home NAS" className="sm:w-64" />
            </Row>
            <Row label="Logo" stack>
              <div className="grid grid-cols-8 gap-2 sm:grid-cols-16">
                {LOGO_KEYS.map((key) => {
                  const Icon = LOGOS[key];
                  const active = s.logo === key;
                  return (
                    <button
                      key={key}
                      title={key}
                      aria-pressed={active}
                      onClick={() => update({ logo: key })}
                      className={cn(
                        'flex aspect-square items-center justify-center rounded-lg border transition-all duration-150',
                        active ? 'border-accent bg-accent text-accent-fg shadow-soft' : 'border-line bg-surface text-fg-muted hover:border-line-strong hover:text-fg',
                      )}
                    >
                      <Icon className="h-4 w-4" strokeWidth={1.75} />
                    </button>
                  );
                })}
              </div>
            </Row>
            <Row label="Show brand in sidebar" description="Turn off for a cleaner, nameless sidebar.">
              <Switch label="Show brand in sidebar" checked={s.showBrand} onChange={(v) => update({ showBrand: v })} />
            </Row>
          </Section>

          {/* Appearance */}
          <Section id="appearance" title="Appearance" description="Theme, colour and type.">
            <Row label="Theme" description="System follows your OS light/dark setting live.">
              <Segmented
                value={s.theme}
                onChange={(v) => update({ theme: v })}
                options={[
                  { value: 'light', label: 'Light', icon: Sun },
                  { value: 'dark', label: 'Dark', icon: Moon },
                  { value: 'system', label: 'System', icon: Monitor },
                ]}
              />
            </Row>
            <Row label="Accent colour" description="Used for primary buttons, selection and progress. Mono is clean black/white." stack>
              <div className="flex flex-wrap items-center gap-2">
                {ACCENT_PRESETS.map((p) => {
                  const value = p.hex ?? 'mono';
                  const active = s.accent === value;
                  return (
                    <button
                      key={p.key}
                      title={p.label}
                      aria-label={p.label}
                      aria-pressed={active}
                      onClick={() => update({ accent: value })}
                      className={cn(
                        'relative flex h-8 w-8 items-center justify-center rounded-full border transition-transform duration-150 hover:scale-110',
                        active ? 'border-fg ring-2 ring-fg/20 ring-offset-2 ring-offset-surface' : 'border-black/10 dark:border-white/10',
                      )}
                      style={{ background: p.hex ?? 'linear-gradient(135deg, var(--fg) 50%, var(--canvas) 50%)' }}
                    >
                      {active && <Check className="h-3.5 w-3.5 mix-blend-difference" strokeWidth={3} color="white" />}
                    </button>
                  );
                })}
                <div className="ml-1 flex items-center gap-2">
                  <label
                    className="relative h-8 w-8 cursor-pointer overflow-hidden rounded-full border border-line"
                    title="Pick a custom colour"
                    style={{ background: 'conic-gradient(red, yellow, lime, aqua, blue, magenta, red)' }}
                  >
                    <input
                      type="color"
                      value={s.accent === 'mono' ? '#6366f1' : s.accent}
                      onChange={(e) => update({ accent: e.target.value })}
                      className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                      aria-label="Custom accent colour"
                    />
                  </label>
                  <Input
                    value={hexDraft}
                    placeholder="#hex"
                    onChange={(e) => {
                      const v = e.target.value.trim();
                      setHexDraft(v);
                      const norm = v.startsWith('#') ? v : `#${v}`;
                      if (HEX_RE.test(norm)) update({ accent: norm.toLowerCase() });
                    }}
                    className="num h-8 w-24 text-xs"
                  />
                </div>
              </div>
            </Row>
            <Row label="Font">
              <Segmented
                value={s.font}
                onChange={(v) => update({ font: v })}
                options={[
                  { value: 'inter', label: <span style={{ fontFamily: 'Inter Variable' }}>Inter</span> },
                  { value: 'geist', label: <span style={{ fontFamily: 'Geist Variable' }}>Geist</span> },
                  { value: 'system', label: <span style={{ fontFamily: 'system-ui' }}>System</span> },
                ]}
              />
            </Row>
            <Row label="Interface size" description="Scales text and spacing together.">
              <Segmented
                value={s.scale}
                onChange={(v) => update({ scale: v })}
                options={[
                  { value: 'sm', label: 'Small' },
                  { value: 'md', label: 'Default' },
                  { value: 'lg', label: 'Large' },
                ]}
              />
            </Row>
            <Row label="Corners">
              <Segmented
                value={s.radius}
                onChange={(v) => update({ radius: v })}
                options={[
                  { value: 'sharp', label: 'Sharp' },
                  { value: 'default', label: 'Default' },
                  { value: 'round', label: 'Round' },
                ]}
              />
            </Row>
            <Row label="Monospaced numbers" description="Sizes and dates in a mono font, so columns line up.">
              <Switch label="Monospaced numbers" checked={s.monoNumbers} onChange={(v) => update({ monoNumbers: v })} />
            </Row>
            <Row label="Reduce motion" description="Turns off animations and transitions.">
              <Switch label="Reduce motion" checked={s.reduceMotion} onChange={(v) => update({ reduceMotion: v })} />
            </Row>
          </Section>

          {/* Layout */}
          <Section id="layout" title="Layout" description="How pages use the screen.">
            <Row label="Content width" description="Full uses the whole window on wide screens. Contained caps it for readability.">
              <Segmented
                value={s.contentWidth}
                onChange={(v) => update({ contentWidth: v })}
                options={[
                  { value: 'full', label: 'Full width' },
                  { value: 'contained', label: 'Contained' },
                ]}
              />
            </Row>
            <Row label="Row density" description="Height of rows in file lists.">
              <Segmented
                value={s.density}
                onChange={(v) => update({ density: v })}
                options={[
                  { value: 'compact', label: 'Compact' },
                  { value: 'comfortable', label: 'Comfortable' },
                  { value: 'spacious', label: 'Spacious' },
                ]}
              />
            </Row>
            <Row label="Storage card" description="The usage card at the bottom of the sidebar.">
              <Switch label="Storage card" checked={s.showStorageCard} onChange={(v) => update({ showStorageCard: v })} />
            </Row>
          </Section>

          {/* Files */}
          <Section id="files" title="Files" description="How folders are listed and sorted.">
            <Row label="View">
              <Segmented
                value={s.view}
                onChange={(v) => update({ view: v })}
                options={[
                  { value: 'list', label: 'List', icon: List },
                  { value: 'grid', label: 'Grid', icon: LayoutGrid },
                ]}
              />
            </Row>
            <Row label="Grid card size">
              <Segmented
                value={s.gridSize}
                onChange={(v) => update({ gridSize: v })}
                options={[
                  { value: 'sm', label: 'Small' },
                  { value: 'md', label: 'Medium' },
                  { value: 'lg', label: 'Large' },
                ]}
              />
            </Row>
            <Row label="List columns" description="Narrow windows hide some columns automatically.">
              <div className="flex flex-wrap gap-2">
                {(['type', 'size', 'modified', 'created'] as ColumnKey[]).map((k) => (
                  <button
                    key={k}
                    aria-pressed={s.columns[k]}
                    onClick={() => update({ columns: { ...s.columns, [k]: !s.columns[k] } })}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[0.8125rem] font-medium capitalize transition-colors',
                      s.columns[k] ? 'border-line-strong bg-subtle text-fg' : 'border-line text-fg-subtle hover:text-fg',
                    )}
                  >
                    {s.columns[k] && <Check className="h-3.5 w-3.5" strokeWidth={2.5} />}
                    {k}
                  </button>
                ))}
              </div>
            </Row>
            <Row label="Sort by">
              <div className="flex flex-wrap gap-2">
                <Segmented
                  value={s.sortKey}
                  onChange={(v) => update({ sortKey: v })}
                  options={[
                    { value: 'name', label: 'Name' },
                    { value: 'modified', label: 'Modified' },
                    { value: 'size', label: 'Size' },
                    { value: 'type', label: 'Type' },
                  ]}
                />
                <Segmented
                  value={s.sortDir}
                  onChange={(v) => update({ sortDir: v })}
                  options={[
                    { value: 'asc', label: 'Asc' },
                    { value: 'desc', label: 'Desc' },
                  ]}
                />
              </div>
            </Row>
            <Row label="Date format">
              <Segmented
                value={s.dateFormat}
                onChange={(v) => update({ dateFormat: v })}
                options={[
                  { value: 'relative', label: formatDate(sample, 'relative') },
                  { value: 'short', label: formatDate(sample, 'short') },
                  { value: 'iso', label: <span className="num">{formatDate(sample, 'iso')}</span> },
                ]}
              />
            </Row>
            <Row label="Folders first" description="Keep folders above files whatever the sort.">
              <Switch label="Folders first" checked={s.foldersFirst} onChange={(v) => update({ foldersFirst: v })} />
            </Row>
            <Row label="Show file extensions">
              <Switch label="Show file extensions" checked={s.showExtensions} onChange={(v) => update({ showExtensions: v })} />
            </Row>
            <Row label="Thumbnails" description="Real previews for photos and videos. Off saves a request per file.">
              <Switch label="Thumbnails" checked={s.showThumbnails} onChange={(v) => update({ showThumbnails: v })} />
            </Row>
            <Row label="Confirm before moving to Bin">
              <Switch label="Confirm before moving to Bin" checked={s.confirmBin} onChange={(v) => update({ confirmBin: v })} />
            </Row>
          </Section>

          {/* App */}
          <Section id="app" title="App" description="Install it so it opens in its own window, with an icon on your taskbar, Dock or home screen.">
            <Row
              label="Install as an app"
              description="Works in Chrome and Edge on Windows, Mac, Linux and Android, and Safari on iPhone. Uses your name, logo and accent colour."
            >
              <InstallAppControl />
            </Row>
          </Section>

          {/* Devices */}
          <Section id="devices" title="Devices" description="Desktop apps signed in to your drive. Signing one out stops it syncing immediately.">
            <DevicesSection />
          </Section>

          {/* Account */}
          <Section id="account" title="Account" description="Who you're signed in as.">
            <Row label={user?.email ?? ''} description={user?.isAdmin ? 'Administrator' : 'Member'}>
              <Button icon={LogOut} onClick={logout}>
                Sign out
              </Button>
            </Row>
            <Row label="Reset settings" description="Put every option on this page back to its default.">
              <Button variant="danger-ghost" icon={RotateCcw} onClick={() => setConfirmReset(true)}>
                Reset to defaults
              </Button>
            </Row>
          </Section>
        </div>
      </div>

      {confirmReset && (
        <ConfirmDialog
          title="Reset settings"
          message="This puts branding, appearance, layout and file settings back to their defaults, on every device."
          confirmLabel="Reset"
          danger
          onClose={() => setConfirmReset(false)}
          onConfirm={reset}
        />
      )}
    </AppShell>
  );
}
