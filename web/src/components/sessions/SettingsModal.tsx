import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PushConfigResponse, SettingsResponse, ToolsResponse, UpdateDefaultsRequest } from '@kiro-desk/shared';
import { api } from '../../api/rest.js';
import { usePreferences } from '../../state/preferences.js';
import { useStore } from '../../state/store.js';
import { sessionController } from '../../state/sessionController.js';
import { formatElapsed } from '../../util/duration.js';
import {
  checkForUpdate,
  copyLanToken,
  getDesktopSettings,
  getNotificationStatus,
  installUpdate,
  isDesktop,
  requestNotificationPermission,
  sendTestNotification,
  setLanAccess,
  setNotificationsEnabled,
  setOpenAtLogin,
  setQuitPreferences,
  type DesktopSettingsSnapshot,
  type NotificationStatus,
  type UpdateCheckResult,
} from '../../util/desktop.js';
import { Dropdown } from '../common/Dropdown.js';
import { ChevronRightIcon, CloseIcon, LockIcon, PlusIcon, SearchIcon, TrashIcon } from '../common/icons.js';
import { AppearanceCard } from '../controls/AppearanceControls.js';
import { effortName } from '../controls/Pickers.js';
import { useModalFocus } from '../common/useModalFocus.js';
import { DevicesPanel } from './DevicesPanel.js';
import {
  FilterCard,
  Highlight,
  SettingsSearchProvider,
  useCardMatch,
  useSettingsQuery,
} from './settingsSearch.js';

type Tab = 'general' | 'tools' | 'account' | 'about';

const TABS: { id: Tab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'tools', label: 'Tools' },
  { id: 'account', label: 'Account' },
  { id: 'about', label: 'About' },
];

interface Props {
  onClose: () => void;
  onLock: () => void;
}

/** Kiro Desk's settings, one tab per area. Each tab holds everything for its area, so none
 *  opens another dialog. The search runs across every tab at once. */
export function SettingsModal({ onClose, onLock }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  useModalFocus(panelRef);
  const [tab, setTab] = useState<Tab>('general');
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [matchCount, setMatchCount] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const queryRef = useRef(query);
  queryRef.current = query;
  const matchedCards = useRef(new Set<string>());

  const registerMatch = useCallback((id: string) => {
    matchedCards.current.add(id);
    setMatchCount(matchedCards.current.size);
    return () => {
      matchedCards.current.delete(id);
      setMatchCount(matchedCards.current.size);
    };
  }, []);

  const refresh = () =>
    api.settings().then(
      (s) => setSettings(s),
      (err: unknown) => setError(err instanceof Error ? err.message : 'Could not read the settings.'),
    );

  useEffect(() => {
    void refresh();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // An active search swallows the first Escape: clear it and stay in the field.
      if (queryRef.current.trim() !== '') {
        e.preventDefault();
        setQuery('');
        searchRef.current?.focus();
        return;
      }
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const trimmed = query.trim();
  const searching = trimmed !== '';
  const clearAndGo = (id: Tab) => {
    setQuery('');
    setTab(id);
  };

  // Portalled for the same reason as the other dialogs: the sidebar is transformed.
  return createPortal(
    <div className="search-backdrop" onClick={onClose}>
      <div ref={panelRef} className="search-modal settings-modal" role="dialog" aria-modal="true" aria-label="Settings" onClick={(e) => e.stopPropagation()}>
        <div className="devices-head settings-head">
          <span className="devices-title">Settings</span>
          <div className="settings-search">
            <SearchIcon size={15} className="settings-search-icon" />
            <input
              ref={searchRef}
              className="settings-search-input"
              type="search"
              aria-label="Search settings"
              placeholder="Search settings"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <kbd className={`search-esc settings-search-esc${searching ? '' : ' is-hidden'}`} aria-hidden="true">
              esc
            </kbd>
          </div>
          <button className="iconbtn settings-close" aria-label="Close settings" onClick={onClose}>
            <CloseIcon size={16} />
          </button>
        </div>
        <div className="settings-body">
          <nav className="settings-tabs" role="tablist" aria-label="Settings sections">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                className={`settings-tab${tab === t.id ? ' is-active' : ''}`}
                onClick={() => clearAndGo(t.id)}
              >
                {t.label}
              </button>
            ))}
          </nav>
          <div
            className={`settings-pane settings-pane-${tab}${searching ? ' is-searching' : ''}`}
            role="tabpanel"
          >
            {error && <p className="settings-error">{error}</p>}
            {searching ? (
              <SettingsSearchProvider query={trimmed} register={registerMatch}>
                <div className="settings-search-results">
                  <GeneralPane settings={settings} onError={setError} onSaved={refresh} />
                  <ToolsPane onError={setError} />
                  <AccountPane onLock={onLock} />
                  <AboutPane settings={settings} />
                </div>
                {matchCount === 0 && (
                  <p className="settings-empty settings-search-empty" role="status">
                    No settings match
                  </p>
                )}
              </SettingsSearchProvider>
            ) : (
              <>
                {tab === 'general' && <GeneralPane settings={settings} onError={setError} onSaved={refresh} />}
                {tab === 'tools' && <ToolsPane onError={setError} />}
                {tab === 'account' && <AccountPane onLock={onLock} />}
                {tab === 'about' && <AboutPane settings={settings} />}
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function AccountPane({ onLock }: { onLock: () => void }) {
  return (
    <div className="settings-stack">
      {/* Desktop is a single-user local app: its session cookies would pile up as devices. */}
      {!isDesktop() && <DevicesPanel onSelfRevoked={onLock} />}
      <FilterCard text="This browser Lock this app Sign this browser out. Running chats keep going. Lock">
        <section className="settings-card" aria-label="This browser">
          <header className="settings-card-head">
            <span className="settings-card-title">
              <Highlight text="This browser" />
            </span>
          </header>
          <SettingRow
            icon={<LockIcon size={16} />}
            label="Lock this app"
            hint="Sign this browser out. Running chats keep going."
          >
            <button className="btn-sm" onClick={onLock}>
              Lock
            </button>
          </SettingRow>
        </section>
      </FilterCard>
    </div>
  );
}

function SettingRow({
  icon,
  label,
  hint,
  children,
}: {
  icon?: React.ReactNode;
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="settings-item">
      {icon && <span className="settings-item-icon">{icon}</span>}
      <span className="settings-item-text">
        <span className="settings-item-name">
          <Highlight text={label} />
        </span>
        {hint && (
          <span className="settings-item-desc">
            <Highlight text={hint} />
          </span>
        )}
      </span>
      <span className="setting-control">{children}</span>
    </div>
  );
}

function GeneralPane({
  settings,
  onError,
  onSaved,
}: {
  settings: SettingsResponse | null;
  onError: (message: string | null) => void;
  onSaved: () => void;
}) {
  const models = useStore((s) => s.models);
  const agents = useStore((s) => s.agents);
  const model = models.find((m) => m.isDefault);
  const levels = model?.effortLevels ?? [];

  const save = async (change: UpdateDefaultsRequest) => {
    onError(null);
    try {
      await api.updateDefaults(change);
      // The pickers take their defaults from these lists.
      sessionController.loadPickers();
      onSaved();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not save the setting.');
    }
  };

  return (
    <div className="settings-stack">
      <AppearanceCard />
      <AgentOfficeCard />
      <FilterCard text="Defaults for new chats all devices Model The model a new chat starts on. Effort How long the model thinks before it answers. Agent The agent a new chat uses. These are kiro's own defaults, so the kiro CLI uses them too.">
        <section className="settings-card settings-card-menus" aria-label="Defaults for new chats">
          <header className="settings-card-head">
            <span className="settings-card-heading">
              <span className="settings-card-title">
                <Highlight text="Defaults for new chats" />
              </span>
              <span className="settings-scope">
                <Highlight text="all devices" />
              </span>
            </span>
          </header>
          <SettingRow label="Model" hint="The model a new chat starts on.">
            <Dropdown
              ariaLabel="Default model"
              value={model?.modelId}
              onChange={(modelId) => void save({ modelId })}
              options={models.map((m) => ({ value: m.modelId, label: m.modelName, hint: `${m.rateMultiplier}x` }))}
            />
          </SettingRow>
          {/* Always shown, so changing the model never changes the card's height. */}
          <SettingRow label="Effort" hint="How long the model thinks before it answers.">
            {model && levels.length > 0 ? (
              <Dropdown
                ariaLabel="Default effort"
                value={model.defaultEffort}
                onChange={(level) => void save({ effort: { modelId: model.modelId, level } })}
                options={levels.map((l) => ({ value: l, label: effortName(l) }))}
              />
            ) : (
              <span className="setting-none">Not set for this model</span>
            )}
          </SettingRow>
          <SettingRow label="Agent" hint="The agent a new chat uses.">
            <Dropdown
              ariaLabel="Default agent"
              value={settings?.defaultAgentId}
              onChange={(agentId) => void save({ agentId })}
              options={agents.map((a) => ({ value: a.id, label: a.name }))}
            />
          </SettingRow>
        </section>
        <p className="settings-note">
          <Highlight text="These are kiro’s own defaults, so the kiro CLI uses them too." />
        </p>
      </FilterCard>
      {!isDesktop() && <NotificationsCard />}
      {isDesktop() && <DesktopCard />}
    </div>
  );
}

function AgentOfficeCard() {
  const sessionOffice = usePreferences((s) => s.features.sessionOffice);
  const sharedOffice = usePreferences((s) => s.features.sharedOffice);
  const setFeature = usePreferences((s) => s.setFeature);
  return (
    <FilterCard text="Agent office this browser Session office A pixel office for the open chat, with one character per agent. Opens from the chat header. Shared office One office showing every live session. Opens from the sidebar.">
      <section className="settings-card" aria-label="Agent office">
        <header className="settings-card-head">
          <span className="settings-card-heading">
            <span className="settings-card-title">
              <Highlight text="Agent office" />
            </span>
            <span className="settings-scope">
              <Highlight text="this browser" />
            </span>
          </span>
        </header>
        <SettingRow
          label="Session office"
          hint="A pixel office for the open chat, with one character per agent. Opens from the chat header."
        >
          <button
            type="button"
            role="switch"
            className="desktop-switch"
            aria-checked={sessionOffice}
            aria-label="Session office"
            onClick={() => setFeature('sessionOffice', !sessionOffice)}
          >
            <span className="desktop-switch-thumb" aria-hidden="true" />
          </button>
        </SettingRow>
        <SettingRow
          label="Shared office"
          hint="One office showing every live session. Opens from the sidebar."
        >
          <button
            type="button"
            role="switch"
            className="desktop-switch"
            aria-checked={sharedOffice}
            aria-label="Shared office"
            onClick={() => setFeature('sharedOffice', !sharedOffice)}
          >
            <span className="desktop-switch-thumb" aria-hidden="true" />
          </button>
        </SettingRow>
      </section>
    </FilterCard>
  );
}

const DESKTOP_SEARCH_TEXT =
  'Desktop this device Launch at login Start Kiro Desk automatically when you sign in. Confirm before quitting Ask before quitting when no task is running. A running task always asks. Close to tray Closing the window keeps Kiro Desk running in the tray. Allow LAN access Let phones and tablets on the same Wi-Fi connect using the access token. Notifications Show native notifications when a turn finishes, fails, or needs approval. Notification permission Allowed in system settings. Enable notifications Send test App updates Copy URL Copy access token No local network IPv4 address detected. Check for updates Install & restart Download update';

function DesktopCard() {
  const storeUpdate = useStore((s) => s.desktopUpdate);
  const show = useCardMatch(DESKTOP_SEARCH_TEXT);
  const [desktop, setDesktop] = useState<DesktopSettingsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notifBusy, setNotifBusy] = useState(false);
  const [notificationStatus, setNotificationStatus] = useState<NotificationStatus | null>(null);
  const [notificationMessage, setNotificationMessage] = useState<string | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(
    () => useStore.getState().desktopUpdate,
  );
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (storeUpdate) setUpdateInfo(storeUpdate);
  }, [storeUpdate]);

  useEffect(() => {
    let active = true;
    void getDesktopSettings().then(
      (snap) => {
        if (!active) return;
        setDesktop(snap);
        setLoading(false);
      },
      (err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Could not load desktop settings.');
        setLoading(false);
      },
    );
    void getNotificationStatus().then(
      (status) => {
        if (active && status) setNotificationStatus(status);
      },
      () => {},
    );
    return () => {
      active = false;
      if (statusTimerRef.current !== null) {
        clearTimeout(statusTimerRef.current);
      }
    };
  }, []);

  const flashStatus = (message: string) => {
    setStatus(message);
    if (statusTimerRef.current !== null) clearTimeout(statusTimerRef.current);
    statusTimerRef.current = setTimeout(() => {
      statusTimerRef.current = null;
      setStatus(null);
    }, 2500);
  };

  const toggleOpenAtLogin = async () => {
    if (!desktop || busy) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const next = await setOpenAtLogin(!desktop.openAtLogin);
      if (next) {
        setDesktop(next);
      } else {
        setError('Could not update launch at login.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update launch at login.');
    } finally {
      setBusy(false);
    }
  };

  const toggleConfirmOnQuit = async () => {
    if (!desktop || busy) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const next = await setQuitPreferences(
        !(desktop.confirmOnQuit ?? false),
        desktop.closeToTray ?? true,
      );
      if (next) {
        setDesktop(next);
      } else {
        setError('Could not update quit preferences.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update quit preferences.');
    } finally {
      setBusy(false);
    }
  };

  const toggleCloseToTray = async () => {
    if (!desktop || busy) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const next = await setQuitPreferences(
        desktop.confirmOnQuit ?? false,
        !(desktop.closeToTray ?? true),
      );
      if (next) {
        setDesktop(next);
      } else {
        setError('Could not update quit preferences.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update quit preferences.');
    } finally {
      setBusy(false);
    }
  };

  const toggleNotifications = async () => {
    if (!desktop || busy) return;
    setBusy(true);
    setError(null);
    setNotificationMessage(null);
    try {
      const next = await setNotificationsEnabled(!(desktop.notifications ?? true));
      if (next) {
        setDesktop(next);
        setNotificationStatus((prev) =>
          prev ? { ...prev, enabled: next.notifications ?? prev.enabled } : prev,
        );
      } else {
        setError('Could not update notifications.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update notifications.');
    } finally {
      setBusy(false);
    }
  };

  const handleRequestNotificationPermission = async () => {
    if (notifBusy) return;
    setNotifBusy(true);
    setError(null);
    setNotificationMessage(null);
    try {
      const permission = await requestNotificationPermission();
      if (!permission) {
        setNotificationMessage('Notification permission is unavailable.');
        return;
      }
      const refreshed = await getNotificationStatus();
      setNotificationStatus({
        enabled: refreshed?.enabled ?? desktop?.notifications ?? true,
        permission: refreshed?.permission ?? permission,
      });
      setNotificationMessage(
        (refreshed?.permission ?? permission) === 'granted'
          ? 'Notifications allowed.'
          : 'Permission was not granted.',
      );
    } catch (err) {
      setNotificationMessage(
        err instanceof Error ? err.message : 'Could not request notification permission.',
      );
    } finally {
      setNotifBusy(false);
    }
  };

  const handleSendTestNotification = async () => {
    if (notifBusy) return;
    setNotifBusy(true);
    setError(null);
    setNotificationMessage(null);
    try {
      const res = await sendTestNotification();
      setNotificationMessage(
        res.ok ? 'Test notification sent.' : 'Could not send a test notification.',
      );
    } catch (err) {
      setNotificationMessage(
        err instanceof Error ? err.message : 'Could not send a test notification.',
      );
    } finally {
      setNotifBusy(false);
    }
  };

  const toggleLanAccess = async () => {
    if (!desktop || busy) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const res = await setLanAccess(!desktop.lanAccess);
      if (!res) {
        setError('Could not update LAN access.');
      } else {
        if (res.settings) setDesktop(res.settings);
        if (!res.ok) {
          setError(res.error ?? 'Could not update LAN access.');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update LAN access.');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyUrl = async (url: string) => {
    setError(null);
    try {
      const clipboard = typeof window !== 'undefined' ? window.navigator?.clipboard : undefined;
      if (!clipboard || typeof clipboard.writeText !== 'function') {
        setError('Clipboard is unavailable.');
        return;
      }
      await clipboard.writeText(url);
      flashStatus('Copied URL');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not copy URL.');
    }
  };

  const handleCopyToken = async () => {
    setError(null);
    try {
      const res = await copyLanToken();
      if (res.ok) {
        flashStatus('Copied access token');
      } else {
        setError('Could not copy access token.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not copy access token.');
    }
  };

  const handleCheckUpdate = async () => {
    if (updateBusy) return;
    setUpdateBusy(true);
    setError(null);
    try {
      const res = await checkForUpdate();
      if (!res) {
        setError('Update checks are unavailable in this shell.');
      } else if (res.error) {
        setError(res.error);
      } else {
        setUpdateInfo(res);
        useStore.getState().setDesktopUpdate(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not check for updates.');
    } finally {
      setUpdateBusy(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (updateBusy) return;
    setUpdateBusy(true);
    setError(null);
    try {
      const res = await installUpdate();
      if (res && !res.ok) {
        setError(res.error ?? 'Could not install update.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not install update.');
    } finally {
      setUpdateBusy(false);
    }
  };

  if (!show) return null;

  return (
    <section className="settings-card" aria-label="Desktop">
      <header className="settings-card-head">
        <span className="settings-card-heading">
          <span className="settings-card-title">
            <Highlight text="Desktop" />
          </span>
          <span className="settings-scope">
            <Highlight text="this device" />
          </span>
        </span>
      </header>
      {loading ? (
        <p className="settings-empty">Loading desktop settings…</p>
      ) : desktop ? (
        <>
          {desktop.canSetOpenAtLogin && (
            <SettingRow
              label="Launch at login"
              hint="Start Kiro Desk automatically when you sign in."
            >
              <button
                type="button"
                role="switch"
                className="desktop-switch"
                aria-checked={desktop.openAtLogin}
                aria-label="Launch at login"
                disabled={busy}
                onClick={() => void toggleOpenAtLogin()}
              >
                <span className="desktop-switch-thumb" aria-hidden="true" />
              </button>
            </SettingRow>
          )}
          <SettingRow
            label="Confirm before quitting"
            hint="Ask before quitting when no task is running. A running task always asks."
          >
            <button
              type="button"
              role="switch"
              className="desktop-switch"
              aria-checked={desktop.confirmOnQuit ?? false}
              aria-label="Confirm before quitting"
              disabled={busy}
              onClick={() => void toggleConfirmOnQuit()}
            >
              <span className="desktop-switch-thumb" aria-hidden="true" />
            </button>
          </SettingRow>
          <SettingRow
            label="Close to tray"
            hint="Closing the window keeps Kiro Desk running in the tray."
          >
            <button
              type="button"
              role="switch"
              className="desktop-switch"
              aria-checked={desktop.closeToTray ?? true}
              aria-label="Close to tray"
              disabled={busy}
              onClick={() => void toggleCloseToTray()}
            >
              <span className="desktop-switch-thumb" aria-hidden="true" />
            </button>
          </SettingRow>
          <SettingRow
            label="Notifications"
            hint="Show native notifications when a turn finishes, fails, or needs approval."
          >
            <button
              type="button"
              role="switch"
              className="desktop-switch"
              aria-checked={desktop.notifications ?? true}
              aria-label="Notifications"
              disabled={busy}
              onClick={() => void toggleNotifications()}
            >
              <span className="desktop-switch-thumb" aria-hidden="true" />
            </button>
          </SettingRow>
          <SettingRow
            label="Notification permission"
            hint={
              notificationStatus?.permission === 'granted'
                ? 'Allowed in system settings.'
                : notificationStatus?.permission === 'denied'
                  ? 'Blocked in system settings. Allow Kiro Desk in your OS notification settings.'
                  : notificationStatus
                    ? 'Permission has not been requested yet.'
                    : 'System permission for native notifications.'
            }
          >
            <span className="push-actions">
              {notificationStatus && notificationStatus.permission !== 'granted' && (
                <button
                  type="button"
                  className="btn-sm btn-primary"
                  disabled={notifBusy}
                  onClick={() => void handleRequestNotificationPermission()}
                >
                  Enable notifications
                </button>
              )}
              <button
                type="button"
                className="btn-sm btn-secondary"
                disabled={notifBusy}
                onClick={() => void handleSendTestNotification()}
              >
                Send test
              </button>
            </span>
          </SettingRow>
          <p className="push-status" role="status" aria-live="polite">
            {notificationMessage ?? ''}
          </p>
          <SettingRow
            label="Allow LAN access"
            hint="Let phones and tablets on the same Wi-Fi connect using the access token."
          >
            <button
              type="button"
              role="switch"
              className="desktop-switch"
              aria-checked={desktop.lanAccess}
              aria-label="Allow LAN access"
              disabled={busy}
              onClick={() => void toggleLanAccess()}
            >
              <span className="desktop-switch-thumb" aria-hidden="true" />
            </button>
          </SettingRow>
          {desktop.lanAccess && (
            <div className="desktop-lan-box">
              {desktop.lanUrls.length > 0 ? (
                desktop.lanUrls.map((url) => (
                  <div key={url} className="desktop-lan-row">
                    <code className="desktop-lan-url">{url}</code>
                    <button
                      type="button"
                      className="btn-sm btn-secondary"
                      onClick={() => void handleCopyUrl(url)}
                    >
                      Copy URL
                    </button>
                  </div>
                ))
              ) : (
                <p className="desktop-lan-empty">No local network IPv4 address detected.</p>
              )}
              <div className="desktop-lan-actions">
                <button
                  type="button"
                  className="btn-sm btn-secondary"
                  disabled={busy}
                  onClick={() => void handleCopyToken()}
                >
                  Copy access token
                </button>
                <span className="desktop-status" role="status" aria-live="polite">
                  {status ?? ''}
                </span>
              </div>
            </div>
          )}
          <SettingRow
            label="App updates"
            hint={
              updateInfo?.available && updateInfo.latestVersion
                ? `Version ${updateInfo.latestVersion} is available (current: v${desktop.appVersion}).`
                : updateInfo && !updateInfo.available
                  ? `Up to date (v${desktop.appVersion}).`
                  : `Running v${desktop.appVersion}.`
            }
          >
            {updateInfo?.available ? (
              <button
                type="button"
                className="btn-sm btn-primary"
                disabled={updateBusy}
                onClick={() => void handleInstallUpdate()}
              >
                {updateInfo.canAutoInstall ? 'Install & restart' : 'Download update'}
              </button>
            ) : (
              <button
                type="button"
                className="btn-sm btn-secondary"
                disabled={updateBusy}
                onClick={() => void handleCheckUpdate()}
              >
                {updateBusy ? 'Checking…' : 'Check for updates'}
              </button>
            )}
          </SettingRow>
        </>
      ) : (
        <p className="settings-empty">Desktop settings unavailable.</p>
      )}
      {error && (
        <p className="desktop-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buf = new ArrayBuffer(raw.length);
  const output = new Uint8Array(buf);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

function browserSupportsPush(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in window.navigator &&
    'PushManager' in window
  );
}

async function existingRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  const sw = window.navigator.serviceWorker;
  if (typeof sw.getRegistration === 'function') return sw.getRegistration();
  return sw.ready;
}

async function ensureRegistration(): Promise<ServiceWorkerRegistration> {
  const sw = window.navigator.serviceWorker;
  if (typeof sw.getRegistration === 'function') {
    const existing = await sw.getRegistration();
    if (existing) return existing;
    if (typeof sw.register === 'function') {
      await sw.register('/sw-push.js');
    }
  }
  return sw.ready;
}

function NotificationsCard() {
  const supportedInBrowser = browserSupportsPush();
  const insecureContext = typeof window !== 'undefined' && window.isSecureContext === false;
  const [config, setConfig] = useState<PushConfigResponse | null>(null);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      let currentEndpoint: string | undefined;
      if (supportedInBrowser) {
        try {
          const reg = await existingRegistration();
          const existing = reg?.pushManager ? await reg.pushManager.getSubscription() : null;
          if (existing) currentEndpoint = existing.endpoint;
        } catch {
          /* ignore service worker readiness errors */
        }
      }
      try {
        const cfg = await api.pushConfig(currentEndpoint);
        if (!active) return;
        setConfig(cfg);
        setEndpoint(currentEndpoint ?? null);
        setSubscribed(Boolean(cfg.subscribed));
      } catch {
        /* push config is optional; keep card quiet if unavailable */
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [supportedInBrowser]);

  const toggle = async () => {
    if (busy || !config?.supported || !supportedInBrowser) return;
    setBusy(true);
    setStatus(null);
    try {
      if (subscribed) {
        const reg = await existingRegistration();
        const existing = reg?.pushManager ? await reg.pushManager.getSubscription() : null;
        const target = existing?.endpoint ?? endpoint;
        if (target) await api.pushUnsubscribe(target);
        if (existing) await existing.unsubscribe();
        setEndpoint(null);
        setSubscribed(false);
        setStatus('Notifications turned off.');
      } else {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') {
          setStatus('Permission was not granted.');
          return;
        }
        const reg = await ensureRegistration();
        const existing = await reg.pushManager.getSubscription();
        const sub =
          existing ??
          (await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(config.publicKey),
          }));
        const json = sub.toJSON();
        await api.pushSubscribe({
          endpoint: sub.endpoint,
          keys: {
            p256dh: json.keys?.p256dh ?? '',
            auth: json.keys?.auth ?? '',
          },
        });
        setEndpoint(sub.endpoint);
        setSubscribed(true);
        setStatus('Notifications enabled.');
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not update notifications.');
    } finally {
      setBusy(false);
    }
  };

  const sendTest = async () => {
    if (busy || !subscribed) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await api.pushTest();
      setStatus(res.sent > 0 ? 'Test notification sent.' : 'No active subscription received the test.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not send a test notification.');
    } finally {
      setBusy(false);
    }
  };

  const canToggle = supportedInBrowser && Boolean(config?.supported);
  const hint = !supportedInBrowser
    ? insecureContext
      ? 'Requires HTTPS or localhost for browser push notifications.'
      : 'Not supported in this browser.'
    : config && !config.supported
      ? 'Not configured on this server.'
      : 'Alerts when a turn finishes, fails, or needs approval.';
  const show = useCardMatch(
    `Notifications this browser Push notifications ${hint} Send test Enable Disable Unavailable`,
  );
  if (!show) return null;

  return (
    <section className="settings-card" aria-label="Notifications">
      <header className="settings-card-head">
        <span className="settings-card-heading">
          <span className="settings-card-title">
            <Highlight text="Notifications" />
          </span>
          <span className="settings-scope">
            <Highlight text="this browser" />
          </span>
        </span>
      </header>
      <SettingRow label="Push notifications" hint={hint}>
        {canToggle ? (
          <span className="push-actions">
            {subscribed && (
              <button
                type="button"
                className="btn-sm btn-secondary"
                disabled={busy}
                onClick={() => void sendTest()}
              >
                Send test
              </button>
            )}
            <button
              type="button"
              className={`btn-sm ${subscribed ? 'btn-secondary' : 'btn-primary'}`}
              disabled={busy}
              onClick={() => void toggle()}
            >
              {subscribed ? 'Disable' : 'Enable'}
            </button>
          </span>
        ) : (
          <span className="setting-none">Unavailable</span>
        )}
      </SettingRow>
      <p className="push-status" role="status" aria-live="polite">
        {status ?? ''}
      </p>
    </section>
  );
}

function AboutPane({ settings }: { settings: SettingsResponse | null }) {
  const searching = useSettingsQuery() !== '';
  if (!settings) return searching ? null : <p className="settings-note">Loading…</p>;
  const s = settings.server;
  const cards: { title: string; rows: [string, string][] }[] = [
    {
      title: 'Versions',
      rows: [
        ['Kiro Desk', s.version],
        ['kiro-cli', s.kiroVersion ?? 'unknown'],
        ['kiro-cli path', s.kiroBin],
      ],
    },
    {
      title: 'Server',
      rows: [
        ['Listening on', `${s.host}:${s.port}`],
        ['Login', s.authEnabled ? 'Required' : 'Off'],
        ['Live sessions', `${s.liveSessions} of ${s.maxLiveSessions}`],
        ['Running for', formatElapsed(s.uptimeMs / 1000)],
      ],
    },
    {
      title: 'Folders',
      rows: [
        ['File access root', s.fileRoot],
        ['Default folder', s.defaultCwd],
        ['Data folder', s.dataDir],
        ['Config file', s.configFile],
      ],
    },
  ];
  return (
    <div className="settings-stack">
      {!searching && (
        <p className="settings-note">These come from the config file and the environment, and change on a restart.</p>
      )}
      {cards.map((c) => (
        <FilterCard
          key={c.title}
          text={[c.title, ...c.rows.flatMap(([k, v]) => [k, v])].join(' ')}
        >
          <section className="settings-card" aria-label={c.title}>
            <header className="settings-card-head">
              <span className="settings-card-title">
                <Highlight text={c.title} />
              </span>
            </header>
            <dl className="settings-about">
              {c.rows.map(([k, v]) => (
                <div key={k} className="settings-about-row">
                  <dt>
                    <Highlight text={k} />
                  </dt>
                  <dd>
                    <Highlight text={v} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        </FilterCard>
      ))}
    </div>
  );
}

/** Splits a line of arguments on spaces, keeping quoted parts whole. */
function splitArgs(line: string): string[] {
  return [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? '');
}

/** `KEY=value` lines. */
function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) throw new Error(`Write each variable as NAME=value: ${t}`);
    env[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
  }
  return env;
}

function ToolsPane({ onError }: { onError: (message: string | null) => void }) {
  const [tools, setTools] = useState<ToolsResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', target: '', args: '', env: '' });

  const refresh = () =>
    api.tools().then(setTools, (err: unknown) => onError(err instanceof Error ? err.message : 'Could not read the tools.'));
  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const act = async (run: () => Promise<unknown>) => {
    setBusy(true);
    onError(null);
    try {
      await run();
      await refresh();
      return true;
    } catch (err) {
      onError(err instanceof Error ? err.message : 'That did not work.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const target = form.target.trim();
  const isUrl = /^https?:\/\//.test(target);

  const addServer = async () => {
    let env: Record<string, string>;
    try {
      env = parseEnv(form.env);
    } catch (err) {
      onError((err as Error).message);
      return;
    }
    const ok = await act(() =>
      api.addMcpServer({
        name: form.name.trim(),
        ...(isUrl ? { url: target } : { command: target, args: splitArgs(form.args) }),
        ...(Object.keys(env).length ? { env } : {}),
      }),
    );
    if (ok) {
      setAdding(false);
      setForm({ name: '', target: '', args: '', env: '' });
    }
  };

  const searching = useSettingsQuery() !== '';
  const mcpText = tools
    ? [
        'MCP servers',
        'all devices',
        'Add server',
        'Name',
        'Command or URL',
        'Arguments',
        'Environment',
        'No servers in ~/.kiro/settings/mcp.json.',
        ...tools.mcpServers.flatMap((m) => [
          m.name,
          m.url ?? [m.command, ...m.args].join(' '),
          m.envKeys.join(' '),
          m.disabled ? 'Off' : '',
        ]),
      ].join(' ')
    : 'MCP servers all devices Add server';
  const skillsText = tools
    ? [
        'Skills',
        'all devices',
        '~/.kiro/skills',
        'No skills in ~/.kiro/skills.',
        ...tools.skills.flatMap((sk) => [sk.name, sk.description]),
      ].join(' ')
    : 'Skills all devices ~/.kiro/skills';
  const showMcp = useCardMatch(mcpText, tools !== null);
  const showSkills = useCardMatch(skillsText, tools !== null);

  if (!tools) return searching ? null : <p className="settings-note">Loading…</p>;
  return (
    <div className="settings-stack">
      {!searching && (
        <p className="settings-note">kiro reads these when a session starts: a new chat, or an open one after Reload.</p>
      )}

      {showMcp && (
        <section className="settings-card" aria-label="MCP servers">
          <header className="settings-card-head">
            <span className="settings-card-heading">
              <span className="settings-card-title">
                <Highlight text="MCP servers" /> <span className="settings-count">{tools.mcpServers.length}</span>
              </span>
              <span className="settings-scope">
                <Highlight text="all devices" />
              </span>
            </span>
            {!adding && (
              <button className="btn-sm tools-add" onClick={() => setAdding(true)}>
                <PlusIcon size={13} />
                Add server
              </button>
            )}
          </header>

          {adding && (
            <div className="mcp-form">
              <label className="mcp-field">
                <span>Name</span>
                <input
                  className="settings-input"
                  aria-label="Server name"
                  placeholder="figma"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </label>
              <label className="mcp-field">
                <span>Command or URL</span>
                <input
                  className="settings-input"
                  aria-label="Command or URL"
                  placeholder="npx, or https://…"
                  value={form.target}
                  onChange={(e) => setForm({ ...form, target: e.target.value })}
                />
              </label>
              {!isUrl && (
                <label className="mcp-field mcp-field-wide">
                  <span>Arguments</span>
                  <input
                    className="settings-input"
                    aria-label="Arguments"
                    placeholder="-y figma-developer-mcp --stdio"
                    value={form.args}
                    onChange={(e) => setForm({ ...form, args: e.target.value })}
                  />
                </label>
              )}
              <label className="mcp-field mcp-field-wide">
                <span>Environment</span>
                <textarea
                  className="settings-input settings-mono-input"
                  aria-label="Environment variables"
                  placeholder={'API_KEY=…  (one per line)'}
                  rows={2}
                  value={form.env}
                  onChange={(e) => setForm({ ...form, env: e.target.value })}
                />
              </label>
              <div className="mcp-form-actions mcp-field-wide">
                <button className="btn-sm btn-ghost" onClick={() => setAdding(false)}>
                  Cancel
                </button>
                <button
                  className="btn-sm btn-primary"
                  disabled={busy || !form.name.trim() || !target}
                  onClick={() => void addServer()}
                >
                  Add server
                </button>
              </div>
            </div>
          )}

          {tools.mcpServers.length === 0 ? (
            <p className="settings-empty">No servers in ~/.kiro/settings/mcp.json.</p>
          ) : (
            tools.mcpServers.map((m) => (
              <div className={`settings-item${m.disabled ? ' is-off' : ''}`} key={m.name}>
                <span className="settings-item-text">
                  <span className="settings-item-name">
                    <Highlight text={m.name} />
                    <span className="tools-tag">{m.url ? 'HTTP' : 'stdio'}</span>
                    {m.disabled && <span className="tools-tag is-off">Off</span>}
                  </span>
                  <code className="settings-item-detail">
                    <Highlight text={m.url ?? [m.command, ...m.args].join(' ')} />
                  </code>
                  {m.envKeys.length > 0 && (
                    <span className="settings-item-env">
                      env: <Highlight text={m.envKeys.join(', ')} />
                    </span>
                  )}
                </span>
                <span className="settings-item-actions">
                  <label className="switch" title={m.disabled ? 'Turn on' : 'Turn off'}>
                    <input
                      type="checkbox"
                      aria-label={`Use ${m.name}`}
                      checked={!m.disabled}
                      disabled={busy}
                      onChange={(e) => void act(() => api.setMcpServerDisabled(m.name, !e.target.checked))}
                    />
                    <span className="switch-track" aria-hidden />
                  </label>
                  <button
                    className="iconbtn tools-remove"
                    aria-label={`Remove ${m.name}`}
                    title="Remove"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(`Remove ${m.name} from kiro's MCP servers?`)) void act(() => api.removeMcpServer(m.name));
                    }}
                  >
                    <TrashIcon size={15} />
                  </button>
                </span>
              </div>
            ))
          )}
        </section>
      )}

      {showSkills && (
        <section className="settings-card" aria-label="Skills">
          <header className="settings-card-head">
            <span className="settings-card-heading">
              <span className="settings-card-title">
                <Highlight text="Skills" /> <span className="settings-count">{tools.skills.length}</span>
              </span>
              <span className="settings-scope">
                <Highlight text="all devices" />
              </span>
            </span>
            <span className="settings-card-where">~/.kiro/skills</span>
          </header>
          {tools.skills.length === 0 ? (
            <p className="settings-empty">No skills in ~/.kiro/skills.</p>
          ) : (
            tools.skills.map((sk) => (
              <a className="settings-item settings-item-link" key={sk.path} href={api.previewUrl('', sk.path)} target="_blank" rel="noopener noreferrer">
                <span className="settings-item-text">
                  <span className="settings-item-name">
                    <Highlight text={sk.name} />
                  </span>
                  {sk.description && (
                    <span className="settings-item-desc">
                      <Highlight text={sk.description} />
                    </span>
                  )}
                </span>
                <ChevronRightIcon size={14} className="settings-item-chevron" />
              </a>
            ))
          )}
        </section>
      )}
    </div>
  );
}
