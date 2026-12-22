import { useEffect, useRef, useState } from 'react';
import { usePreferences, type FontPref, type ThemePref, type WidthPref } from '../../state/preferences.js';
import { isDesktop, isMaximized, toggleMaximize } from '../../util/desktop.js';
import { FilterCard, Highlight } from '../sessions/settingsSearch.js';
import {
  CompressWidthIcon,
  ExpandWidthIcon,
  MaximizeWindowIcon,
  MonitorIcon,
  MoonIcon,
  RestoreWindowIcon,
  SunIcon,
} from '../common/icons.js';

// Controls for the two display preferences in state/preferences.ts. They only read and write
// that store, so none of them waits on the server.

interface ThemeToggleProps {
  /** Icon-only rail button: no visible label, named by aria-label and title. */
  iconOnly?: boolean;
}

/** Sidebar item: flips between an explicit light and dark theme from what is showing now. */
export function ThemeToggleButton({ iconOnly = false }: ThemeToggleProps = {}) {
  const resolved = usePreferences((s) => s.resolved);
  const setTheme = usePreferences((s) => s.setTheme);
  const next = resolved === 'dark' ? 'light' : 'dark';
  const label = next === 'light' ? 'Light mode' : 'Dark mode';
  return (
    <button
      type="button"
      className={`snav-item theme-toggle${iconOnly ? ' rail-item' : ''}`}
      onClick={() => setTheme(next)}
      title={`Switch to ${next} theme`}
      aria-label={iconOnly ? label : undefined}
    >
      <span className="sb-icon">{next === 'light' ? <SunIcon size={16} /> : <MoonIcon size={16} />}</span>
      {!iconOnly && label}
    </button>
  );
}

/** Chat header button: a pressed state for the wide column. A fixed box, so the icon swap moves nothing. */
export function WidthToggleButton() {
  const width = usePreferences((s) => s.width);
  const setWidth = usePreferences((s) => s.setWidth);
  const wide = width === 'wide';
  return (
    <button
      type="button"
      className="chat-head-btn width-toggle"
      onClick={() => setWidth(wide ? 'standard' : 'wide')}
      aria-label="Wide chat width"
      aria-pressed={wide}
      title={wide ? 'Wide width. Switch to standard.' : 'Standard width. Switch to wide.'}
    >
      {wide ? <CompressWidthIcon size={18} /> : <ExpandWidthIcon size={18} />}
    </button>
  );
}

/** Desktop titlebar button: toggles native window maximize/restore. Hidden in web browsers. */
export function WindowMaximizeButton() {
  const desktop = isDesktop();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!desktop) return;
    let cancelled = false;
    let rafId: number | null = null;

    const sync = () => {
      void isMaximized()
        .then((val) => {
          if (!cancelled && typeof val === 'boolean') setMaximized(val);
        })
        .catch(() => {});
    };

    const onResize = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        sync();
      });
    };

    const onMaximizeEvent = (e: Event) => {
      const detail = (e as CustomEvent<unknown>).detail;
      if (!cancelled && typeof detail === 'boolean') setMaximized(detail);
    };

    sync();
    window.addEventListener('resize', onResize);
    window.addEventListener('kiro-desktop:maximize-changed', onMaximizeEvent);
    return () => {
      cancelled = true;
      window.removeEventListener('resize', onResize);
      window.removeEventListener('kiro-desktop:maximize-changed', onMaximizeEvent);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [desktop]);

  if (!desktop) return null;

  const handleToggle = async () => {
    try {
      const next = await toggleMaximize();
      if (typeof next === 'boolean') setMaximized(next);
    } catch (error) {
      // Ignore transient IPC errors; the next resize or click resyncs.
      console.warn('Failed to toggle window maximize', error);
    }
  };

  return (
    <button
      type="button"
      className="chat-head-btn window-max-toggle"
      aria-label={maximized ? 'Restore window size' : 'Maximize window'}
      aria-pressed={maximized}
      title={maximized ? 'Restore window' : 'Maximize window'}
      onClick={() => void handleToggle()}
    >
      {maximized ? <RestoreWindowIcon size={17} /> : <MaximizeWindowIcon size={17} />}
    </button>
  );
}

interface SegmentOption<T extends string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
}

/** A radiogroup of buttons with one tab stop: arrows move and select, Home and End jump. */
function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: SegmentOption<T>[];
  onChange: (value: T) => void;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const choose = (i: number) => {
    const n = options.length;
    const target = options[((i % n) + n) % n]!;
    onChange(target.value);
    refs.current[((i % n) + n) % n]?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        choose(i + 1);
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        choose(i - 1);
        break;
      case 'Home':
        choose(0);
        break;
      case 'End':
        choose(options.length - 1);
        break;
      case 'Enter':
      case ' ':
        choose(i);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o, i) => {
        const checked = o.value === value;
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className={`segmented-opt${checked ? ' is-checked' : ''}`}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {o.icon && <span className="segmented-icon">{o.icon}</span>}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

const THEME_OPTIONS: SegmentOption<ThemePref>[] = [
  { value: 'light', label: 'Light', icon: <SunIcon size={14} /> },
  { value: 'dark', label: 'Dark', icon: <MoonIcon size={14} /> },
  { value: 'system', label: 'System', icon: <MonitorIcon size={14} /> },
];

const WIDTH_OPTIONS: SegmentOption<WidthPref>[] = [
  { value: 'standard', label: 'Standard' },
  { value: 'wide', label: 'Wide' },
];

const FONT_OPTIONS: SegmentOption<FontPref>[] = [
  { value: 'system', label: 'System' },
  { value: 'rounded', label: 'Rounded' },
  { value: 'serif', label: 'Serif' },
  { value: 'mono', label: 'Mono' },
];

function Row({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="settings-item">
      <span className="settings-item-text">
        <span className="settings-item-name">
          <Highlight text={label} />
        </span>
        <span className="settings-item-desc">
          <Highlight text={hint} />
        </span>
      </span>
      <span className="setting-control">{children}</span>
    </div>
  );
}

/** Settings card for theme, chat width and font. Saved in this browser, so it needs no server call. */
export function AppearanceCard() {
  const theme = usePreferences((s) => s.theme);
  const width = usePreferences((s) => s.width);
  const font = usePreferences((s) => s.font);
  const setTheme = usePreferences((s) => s.setTheme);
  const setWidth = usePreferences((s) => s.setWidth);
  const setFont = usePreferences((s) => s.setFont);
  return (
    <FilterCard
      text="Appearance this browser Theme System follows your device. Light Dark System Chat width Wide gives code, tables and diffs more room. Standard Wide Font System Rounded Serif Mono macOS System uses the macOS system font (San Francisco). No fonts are downloaded."
    >
      <section className="settings-card settings-card-menus" aria-label="Appearance">
        <header className="settings-card-head">
          <span className="settings-card-heading">
            <span className="settings-card-title">
              <Highlight text="Appearance" />
            </span>
            <span className="settings-scope">
              <Highlight text="this browser" />
            </span>
          </span>
        </header>
        <Row label="Theme" hint="System follows your device.">
          <Segmented label="Theme" value={theme} options={THEME_OPTIONS} onChange={setTheme} />
        </Row>
        <Row label="Chat width" hint="Wide gives code, tables and diffs more room.">
          <Segmented label="Chat width" value={width} options={WIDTH_OPTIONS} onChange={setWidth} />
        </Row>
        <Row label="Font" hint="System uses the macOS system font (San Francisco). No fonts are downloaded.">
          <Segmented label="Font" value={font} options={FONT_OPTIONS} onChange={setFont} />
        </Row>
      </section>
    </FilterCard>
  );
}
