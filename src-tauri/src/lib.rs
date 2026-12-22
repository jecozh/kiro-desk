//! Kiro Desk Tauri v2 desktop shell: embeds `kiro-desk-server` in-process, injects the
//! `window.kiroDesktop` bridge, manages tray/notifications/window state, and handles
//! single-instance and graceful shutdown.

pub mod bootstrap;
pub mod commands;
pub mod notifications;
pub mod shell_env;
pub mod tray;
pub mod updater;
pub mod window_state;

use std::collections::HashMap;
use std::ffi::OsString;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex, RwLock};

use kiro_desk_core::config::{Config, read_settings};
use kiro_desk_core::db::{Database, backup_and_reset_data_dir, needs_recovery};
use kiro_desk_core::desktop_settings::{
    DesktopSettings, discover_lan_urls, load_desktop_settings, save_desktop_settings,
    supports_open_at_login,
};
use kiro_desk_core::paths::{config_file_path_with, data_dir_path_with, home_dir};
use kiro_desk_mcp::agent_file::install_agent_file;
use kiro_desk_server::AppState;
use rand::RngCore;
#[cfg(target_os = "macos")]
use tauri::LogicalPosition;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, RunEvent, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use tokio::net::TcpListener;
use tokio::sync::{Mutex as AsyncMutex, oneshot};
use url::Url;

use crate::bootstrap::{BOOTSTRAP_PATH, BootstrapNonce, build_desktop_router};
use crate::commands::{
    DesktopServerInfo, DesktopSettingsSnapshot, LanAccessResult, is_allowed_external_url,
};
use crate::tray::{TrayViewState, setup_tray, update_tray};
#[cfg(any(target_os = "macos", test))]
use crate::window_state::{DEFAULT_WINDOW_HEIGHT, DEFAULT_WINDOW_WIDTH};
use crate::window_state::{
    DisplayArea, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, WindowBounds, clamp_window_bounds,
    load_window_state, save_window_state,
};

#[derive(Debug, Clone)]
pub struct DesktopPaths {
    pub home: PathBuf,
    pub data_dir: PathBuf,
    pub config_file: PathBuf,
    pub desktop_settings_path: PathBuf,
    pub window_state_path: PathBuf,
    pub web_dist: PathBuf,
}

struct RunningServer {
    base_url: String,
    port: u16,
    token: String,
    state: Arc<AppState>,
    bootstrap: Arc<BootstrapNonce>,
    shutdown_tx: Option<oneshot::Sender<()>>,
    server_task: tauri::async_runtime::JoinHandle<()>,
    notif_task: tauri::async_runtime::JoinHandle<()>,
}

struct RuntimeInner {
    settings: DesktopSettings,
    server: Option<RunningServer>,
    running_count: usize,
    waiting_count: usize,
    lan_change_in_flight: bool,
    last_notification_route: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SavedPhysicalBounds {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
}

pub struct DesktopRuntime {
    pub paths: DesktopPaths,
    pub shell_env: HashMap<String, String>,
    pub app_version: String,
    allowed_origin: RwLock<String>,
    inner: AsyncMutex<RuntimeInner>,
    pre_maximize_bounds: StdMutex<Option<SavedPhysicalBounds>>,
    #[cfg(target_os = "macos")]
    pre_maximize_cocoa_frame: StdMutex<Option<CocoaFrame>>,
    #[cfg(target_os = "macos")]
    mac_maximized: AtomicBool,
    bounds_transitioning: AtomicBool,
    confirm_on_quit: AtomicBool,
    close_to_tray: AtomicBool,
    notifications_enabled: AtomicBool,
    quitting: AtomicBool,
    quit_in_progress: AtomicBool,
}

impl DesktopRuntime {
    fn new(
        paths: DesktopPaths,
        shell_env: HashMap<String, String>,
        settings: DesktopSettings,
        app_version: String,
    ) -> Self {
        let confirm_on_quit = settings.confirm_on_quit;
        let close_to_tray = settings.close_to_tray;
        let notifications_enabled = settings.notifications;
        Self {
            paths,
            shell_env,
            app_version,
            allowed_origin: RwLock::new(String::new()),
            inner: AsyncMutex::new(RuntimeInner {
                settings,
                server: None,
                running_count: 0,
                waiting_count: 0,
                lan_change_in_flight: false,
                last_notification_route: None,
            }),
            pre_maximize_bounds: StdMutex::new(None),
            #[cfg(target_os = "macos")]
            pre_maximize_cocoa_frame: StdMutex::new(None),
            #[cfg(target_os = "macos")]
            mac_maximized: AtomicBool::new(false),
            bounds_transitioning: AtomicBool::new(false),
            confirm_on_quit: AtomicBool::new(confirm_on_quit),
            close_to_tray: AtomicBool::new(close_to_tray),
            notifications_enabled: AtomicBool::new(notifications_enabled),
            quitting: AtomicBool::new(false),
            quit_in_progress: AtomicBool::new(false),
        }
    }

    pub fn is_quitting(&self) -> bool {
        self.quitting.load(Ordering::SeqCst)
    }

    pub fn close_to_tray(&self) -> bool {
        self.close_to_tray.load(Ordering::SeqCst)
    }

    pub fn confirm_on_quit(&self) -> bool {
        self.confirm_on_quit.load(Ordering::SeqCst)
    }

    pub fn notifications_enabled(&self) -> bool {
        self.notifications_enabled.load(Ordering::SeqCst)
    }

    pub fn path_env(&self) -> Option<OsString> {
        self.shell_env
            .get("PATH")
            .map(OsString::from)
            .or_else(|| std::env::var_os("PATH"))
    }

    pub fn file_root(&self) -> PathBuf {
        Config::load_with(
            |name| self.shell_env.get(name).cloned(),
            &self.paths.home,
            &self.paths.home,
        )
        .file_root
    }

    fn set_allowed_origin(&self, base_url: &str) {
        if let Ok(parsed) = Url::parse(base_url) {
            let origin = parsed.origin().ascii_serialization();
            if let Ok(mut guard) = self.allowed_origin.write() {
                *guard = origin;
            }
        }
    }

    fn is_same_origin(&self, target: &Url) -> bool {
        let Ok(guard) = self.allowed_origin.read() else {
            return false;
        };
        !guard.is_empty() && target.origin().ascii_serialization() == *guard
    }

    fn resolve_lan_token(&self) -> String {
        let file_cfg = read_settings(&self.paths.config_file);
        if let Some(tok) = file_cfg
            .get("token")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return tok.to_string();
        }
        generate_ephemeral_token()
    }

    async fn start_server_instance(
        self: &Arc<Self>,
        app: &AppHandle,
        settings: &DesktopSettings,
    ) -> Result<RunningServer, String> {
        let host = if settings.lan_access {
            "0.0.0.0"
        } else {
            "127.0.0.1"
        };
        let requested_port = if settings.lan_access {
            settings.lan_port
        } else {
            0
        };
        let token = if settings.lan_access {
            self.resolve_lan_token()
        } else {
            generate_ephemeral_token()
        };

        let mut config = Config::load_with(
            |name| self.shell_env.get(name).cloned(),
            &self.paths.home,
            &self.paths.home,
        );
        config.host = host.to_string();
        config.port = requested_port;
        config.token = token.clone();
        config.kiro_desk_data_dir = self.paths.data_dir.clone();
        config.web_dist = self.paths.web_dist.clone();
        config.config_file = self.paths.config_file.clone();

        let db = Arc::new(
            Database::open_with_integrity_check(&config.kiro_desk_data_dir)
                .map_err(|e| format!("Failed to open database: {e}"))?,
        );
        let state = Arc::new(AppState::new(config.clone(), db));
        let bootstrap = Arc::new(BootstrapNonce::new());
        let router = build_desktop_router(Arc::clone(&state), Arc::clone(&bootstrap));

        let listener = TcpListener::bind((host, requested_port))
            .await
            .map_err(|e| format!("Failed to bind {host}:{requested_port}: {e}"))?;
        let local_addr = listener
            .local_addr()
            .map_err(|e| format!("Failed to read bound address: {e}"))?;
        let bound_port = local_addr.port();
        let base_url = format!("http://127.0.0.1:{bound_port}");

        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
        let server_task = tauri::async_runtime::spawn(async move {
            let service = router.into_make_service_with_connect_info::<SocketAddr>();
            let _ = axum::serve(listener, service)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await;
        });

        let notif_task = notifications::spawn_notification_listener(
            app.clone(),
            Arc::clone(self),
            Arc::clone(&state),
        );

        Ok(RunningServer {
            base_url,
            port: bound_port,
            token,
            state,
            bootstrap,
            shutdown_tx: Some(shutdown_tx),
            server_task,
            notif_task,
        })
    }

    async fn stop_server_instance(mut srv: RunningServer) {
        srv.notif_task.abort();
        srv.state.manager.dispose_all_and_wait().await;
        if let Some(tx) = srv.shutdown_tx.take() {
            let _ = tx.send(());
        }
        let _ = tokio::time::timeout(std::time::Duration::from_secs(3), srv.server_task).await;
    }

    fn snapshot_from(inner: &RuntimeInner, app_version: &str) -> DesktopSettingsSnapshot {
        let lan_urls = Self::lan_urls_from(inner);
        DesktopSettingsSnapshot {
            lan_access: inner.settings.lan_access,
            lan_port: inner.settings.lan_port,
            lan_urls,
            open_at_login: inner.settings.open_at_login,
            can_set_open_at_login: supports_open_at_login(),
            app_version: app_version.to_string(),
            confirm_on_quit: inner.settings.confirm_on_quit,
            close_to_tray: inner.settings.close_to_tray,
            notifications: inner.settings.notifications,
        }
    }

    fn lan_urls_from(inner: &RuntimeInner) -> Vec<String> {
        if !inner.settings.lan_access {
            return Vec::new();
        }
        let Some(srv) = inner.server.as_ref() else {
            return Vec::new();
        };
        discover_lan_urls(srv.port)
    }

    fn tray_view_from(inner: &RuntimeInner) -> TrayViewState {
        TrayViewState {
            running_count: inner.running_count,
            waiting_count: inner.waiting_count,
            open_at_login: inner.settings.open_at_login,
            lan_urls: Self::lan_urls_from(inner),
        }
    }

    pub async fn server_info(&self) -> Result<DesktopServerInfo, String> {
        let guard = self.inner.lock().await;
        let Some(srv) = guard.server.as_ref() else {
            return Err("Embedded server is not running".to_string());
        };
        let lan_urls = Self::lan_urls_from(&guard);
        let lan_url = lan_urls.first().cloned();
        Ok(DesktopServerInfo {
            url: srv.base_url.clone(),
            lan_url,
            lan_access: guard.settings.lan_access,
            lan_urls,
            port: srv.port,
        })
    }

    pub async fn base_url(&self) -> Option<String> {
        let guard = self.inner.lock().await;
        guard.server.as_ref().map(|s| s.base_url.clone())
    }

    /// A one-time bootstrap URL that authenticates a child window and redirects to `next_path`.
    pub async fn preview_window_url(&self, next_path: &str) -> Result<String, String> {
        let guard = self.inner.lock().await;
        let Some(srv) = guard.server.as_ref() else {
            return Err("Embedded server is not running".to_string());
        };
        Ok(issue_bootstrap_url(srv, Some(next_path)))
    }

    pub async fn settings_snapshot(&self) -> DesktopSettingsSnapshot {
        let guard = self.inner.lock().await;
        Self::snapshot_from(&guard, &self.app_version)
    }

    pub async fn lan_token_for_clipboard(&self) -> Option<String> {
        let guard = self.inner.lock().await;
        if !guard.settings.lan_access {
            return None;
        }
        guard.server.as_ref().map(|s| s.token.clone())
    }

    pub async fn running_count(&self) -> usize {
        self.inner.lock().await.running_count
    }

    pub async fn update_counts(&self, app: &AppHandle, running: usize, waiting: usize) {
        let view = {
            let mut guard = self.inner.lock().await;
            guard.running_count = running;
            guard.waiting_count = waiting;
            Self::tray_view_from(&guard)
        };
        update_tray(app, &view);
    }

    pub async fn set_last_notification_route(&self, route: String) {
        let mut guard = self.inner.lock().await;
        guard.last_notification_route = Some(route);
    }

    pub async fn update_quit_preferences(
        &self,
        confirm_on_quit: Option<bool>,
        close_to_tray: Option<bool>,
    ) -> DesktopSettingsSnapshot {
        let mut guard = self.inner.lock().await;
        if let Some(value) = confirm_on_quit {
            guard.settings.confirm_on_quit = value;
        }
        if let Some(value) = close_to_tray {
            guard.settings.close_to_tray = value;
        }
        let _ = save_desktop_settings(&self.paths.desktop_settings_path, &guard.settings);
        self.confirm_on_quit
            .store(guard.settings.confirm_on_quit, Ordering::SeqCst);
        self.close_to_tray
            .store(guard.settings.close_to_tray, Ordering::SeqCst);
        Self::snapshot_from(&guard, &self.app_version)
    }

    pub async fn update_notifications_enabled(&self, enabled: bool) -> DesktopSettingsSnapshot {
        let mut guard = self.inner.lock().await;
        guard.settings.notifications = enabled;
        let _ = save_desktop_settings(&self.paths.desktop_settings_path, &guard.settings);
        self.notifications_enabled.store(enabled, Ordering::SeqCst);
        Self::snapshot_from(&guard, &self.app_version)
    }

    pub async fn update_open_at_login(
        &self,
        app: &AppHandle,
        enabled: bool,
    ) -> DesktopSettingsSnapshot {
        let (snapshot, view) = {
            let mut guard = self.inner.lock().await;
            guard.settings.open_at_login = enabled;
            let _ = save_desktop_settings(&self.paths.desktop_settings_path, &guard.settings);
            (
                Self::snapshot_from(&guard, &self.app_version),
                Self::tray_view_from(&guard),
            )
        };
        apply_open_at_login(app, enabled);
        update_tray(app, &view);
        snapshot
    }

    pub async fn set_lan_access(
        self: &Arc<Self>,
        app: &AppHandle,
        enabled: bool,
    ) -> LanAccessResult {
        let (previous_settings, next_settings, old_server) = {
            let mut guard = self.inner.lock().await;
            if guard.lan_change_in_flight {
                return LanAccessResult {
                    ok: false,
                    error: Some("LAN access change is already in progress.".to_string()),
                    settings: Self::snapshot_from(&guard, &self.app_version),
                };
            }
            if guard.server.is_none() {
                return LanAccessResult {
                    ok: false,
                    error: Some("Embedded server is not running.".to_string()),
                    settings: Self::snapshot_from(&guard, &self.app_version),
                };
            }
            if guard.settings.lan_access == enabled {
                return LanAccessResult {
                    ok: true,
                    error: None,
                    settings: Self::snapshot_from(&guard, &self.app_version),
                };
            }
            if guard.running_count > 0 {
                return LanAccessResult {
                    ok: false,
                    error: Some(
                        "Wait for running tasks to finish before changing LAN access.".to_string(),
                    ),
                    settings: Self::snapshot_from(&guard, &self.app_version),
                };
            }

            guard.lan_change_in_flight = true;
            let prev = guard.settings.clone();
            let mut next = prev.clone();
            next.lan_access = enabled;
            let srv = guard.server.take();
            (prev, next, srv)
        };

        // Preserve current in-app path across server restart.
        let next_path = current_window_path(app);

        if let Some(srv) = old_server {
            Self::stop_server_instance(srv).await;
        }

        match self.start_server_instance(app, &next_settings).await {
            Ok(started) => {
                let bootstrap_url = issue_bootstrap_url(&started, next_path.as_deref());
                self.set_allowed_origin(&started.base_url);

                let (snapshot, view) = {
                    let mut guard = self.inner.lock().await;
                    guard.settings = next_settings;
                    let _ =
                        save_desktop_settings(&self.paths.desktop_settings_path, &guard.settings);
                    guard.server = Some(started);
                    guard.lan_change_in_flight = false;
                    (
                        Self::snapshot_from(&guard, &self.app_version),
                        Self::tray_view_from(&guard),
                    )
                };

                navigate_main_window(app, &bootstrap_url);
                update_tray(app, &view);
                LanAccessResult {
                    ok: true,
                    error: None,
                    settings: snapshot,
                }
            }
            Err(err_msg) => {
                // Attempt recovery back to previous settings.
                let recovered = self
                    .start_server_instance(app, &previous_settings)
                    .await
                    .ok();
                let bootstrap_url = recovered
                    .as_ref()
                    .map(|srv| issue_bootstrap_url(srv, next_path.as_deref()));

                if let Some(srv) = recovered.as_ref() {
                    self.set_allowed_origin(&srv.base_url);
                }

                let (snapshot, view) = {
                    let mut guard = self.inner.lock().await;
                    guard.settings = previous_settings;
                    guard.server = recovered;
                    guard.lan_change_in_flight = false;
                    (
                        Self::snapshot_from(&guard, &self.app_version),
                        Self::tray_view_from(&guard),
                    )
                };

                if let Some(url) = bootstrap_url {
                    navigate_main_window(app, &url);
                }
                update_tray(app, &view);
                LanAccessResult {
                    ok: false,
                    error: Some(err_msg),
                    settings: snapshot,
                }
            }
        }
    }

    pub async fn shutdown(&self) {
        let srv = {
            let mut guard = self.inner.lock().await;
            guard.server.take()
        };
        if let Some(srv) = srv {
            Self::stop_server_instance(srv).await;
        }
    }
}

fn generate_ephemeral_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

fn issue_bootstrap_url(srv: &RunningServer, next_path: Option<&str>) -> String {
    let nonce = srv.bootstrap.issue(next_path);
    format!("{}{}?nonce={}", srv.base_url, BOOTSTRAP_PATH, nonce)
}

fn apply_open_at_login(app: &AppHandle, enabled: bool) {
    if !supports_open_at_login() {
        return;
    }
    let mgr = app.autolaunch();
    if enabled {
        let _ = mgr.enable();
    } else {
        let _ = mgr.disable();
    }
}

fn is_valid_web_dist(dir: &Path) -> bool {
    dir.join("index.html").is_file() && dir.join("assets").is_dir()
}

fn resolve_web_dist(app: &AppHandle, env: &HashMap<String, String>) -> PathBuf {
    if let Some(explicit) = env
        .get("KIRO_DESK_WEB_DIST")
        .filter(|s| !s.trim().is_empty())
    {
        let p = PathBuf::from(explicit);
        if p.is_dir() {
            return p;
        }
    }

    let dev_dist = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../web/dist");
    #[cfg(debug_assertions)]
    if is_valid_web_dist(&dev_dist) {
        return dev_dist;
    }

    if let Ok(res_dir) = app.path().resource_dir() {
        for rel in ["web", "web/dist"] {
            let candidate = res_dir.join(rel);
            if is_valid_web_dist(&candidate) {
                return candidate;
            }
        }
    }

    if is_valid_web_dist(&dev_dist) {
        return dev_dist;
    }
    PathBuf::from("web/dist")
}

fn resolve_desktop_paths(app: &AppHandle, env: &HashMap<String, String>) -> DesktopPaths {
    let home = home_dir();
    let xdg = env.get("XDG_CONFIG_HOME").map(String::as_str);
    let data_env = env.get("KIRO_DESK_DATA_DIR").map(String::as_str);
    let config_file = config_file_path_with(xdg, &home);
    let data_dir = data_dir_path_with(data_env, &home);
    let desktop_settings_path = data_dir.join("desktop-settings.json");
    let window_state_path = data_dir.join("window-state.json");
    let web_dist = resolve_web_dist(app, env);
    DesktopPaths {
        home,
        data_dir,
        config_file,
        desktop_settings_path,
        window_state_path,
        web_dist,
    }
}

/// Platform identifier matching Node's `process.platform` (`'darwin'`, `'win32'`, `'linux'`).
pub const fn desktop_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    }
}

/// Builds the Tauri `initialization_script` that defines `window.kiroDesktop` matching
/// `desktop/src/preload.ts` 1:1 (plus WKWebView macOS titlebar drag support).
pub fn build_initialization_script() -> String {
    let platform = desktop_platform();
    format!(
        r#"(function () {{
  if (window.kiroDesktop && window.kiroDesktop.isDesktop) return;
  var invoke = function (cmd, args) {{
    var internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== 'function') {{
      return Promise.reject(new Error('Tauri IPC bridge is unavailable'));
    }}
    return internals.invoke(cmd, args || {{}});
  }};

  Object.defineProperty(window, 'kiroDesktop', {{
    configurable: true,
    enumerable: true,
    value: Object.freeze({{
      isDesktop: true,
      platform: '{platform}',
      pickDirectory: function () {{ return invoke('pick_directory'); }},
      openExternal: function (url) {{ return invoke('open_external', {{ url: url }}); }},
      getServerInfo: function () {{ return invoke('get_server_info'); }},
      getDesktopSettings: function () {{ return invoke('get_desktop_settings'); }},
      setOpenAtLogin: function (enabled) {{ return invoke('set_open_at_login', {{ enabled: Boolean(enabled) }}); }},
      setLanAccess: function (enabled) {{ return invoke('set_lan_access', {{ enabled: Boolean(enabled) }}); }},
      setQuitPreferences: function (confirmOnQuit, closeToTray) {{
        return invoke('set_quit_preferences', {{
          confirmOnQuit: Boolean(confirmOnQuit),
          closeToTray: Boolean(closeToTray),
        }});
      }},
      getNotificationStatus: function () {{ return invoke('get_notification_status'); }},
      setNotificationsEnabled: function (enabled) {{ return invoke('set_notifications_enabled', {{ enabled: Boolean(enabled) }}); }},
      requestNotificationPermission: function () {{ return invoke('request_notification_permission'); }},
      sendTestNotification: function () {{ return invoke('send_test_notification'); }},
      copyLanToken: function () {{ return invoke('copy_lan_token'); }},
      checkForUpdate: function (opts) {{
        return invoke('check_for_update', {{ silent: Boolean(opts && opts.silent) }});
      }},
      installUpdate: function () {{ return invoke('install_update'); }},
      detectEditors: function () {{ return invoke('detect_editors'); }},
      openInEditor: function (targetPath, editorId) {{
        return invoke('open_in_editor', {{ targetPath: String(targetPath), editorId: String(editorId) }});
      }},
      openPreviewWindow: function (chatId, path, line) {{
        return invoke('open_preview_window', {{
          chatId: String(chatId),
          path: String(path),
          line: line == null ? null : Number(line),
        }});
      }},
      closeWindow: function () {{ return invoke('close_window'); }},
      startDragging: function () {{ return invoke('plugin:window|start_dragging'); }},
      toggleMaximize: function () {{
        return invoke('toggle_maximize').then(function (max) {{
          try {{ window.dispatchEvent(new CustomEvent('kiro-desktop:maximize-changed', {{ detail: Boolean(max) }})); }} catch (_e) {{}}
          return max;
        }});
      }},
      isMaximized: function () {{ return invoke('is_maximized'); }},
    }}),
  }});

  var DRAG_SEL = '.sidebar-head, .chat-head, .chats-head, .wsp-tabs';
  var NO_DRAG_SEL = 'button, a, input, select, textarea, [role="button"], [role="menu"], [role="tab"], .pane-resizer, [data-no-drag]';
  var DRAG_THRESHOLD = 3;
  var isDragTarget = function (raw) {{
    var el = raw && raw.nodeType === 1 ? raw : raw && raw.parentElement;
    if (!el || typeof el.closest !== 'function') return false;
    if (!el.closest(DRAG_SEL)) return false;
    if (el.closest(NO_DRAG_SEL)) return false;
    return true;
  }};
  var triggerToggleMaximize = function () {{
    invoke('toggle_maximize')
      .then(function (max) {{
        try {{ window.dispatchEvent(new CustomEvent('kiro-desktop:maximize-changed', {{ detail: Boolean(max) }})); }} catch (_e) {{}}
      }})
      .catch(function () {{}});
  }};

  var dragPending = null;
  var stopDragTracking = function () {{
    window.removeEventListener('mousemove', onDragMove);
    window.removeEventListener('mouseup', stopDragTracking);
    dragPending = null;
  }};
  var onDragMove = function (e) {{
    if (!dragPending || dragPending.started) return;
    if (Math.hypot(e.screenX - dragPending.x, e.screenY - dragPending.y) < DRAG_THRESHOLD) return;
    dragPending.started = true;
    invoke('plugin:window|start_dragging').catch(function () {{}});
  }};
  document.addEventListener('mousedown', function (e) {{
    if (e.button !== 0 || e.detail > 1) return;
    if (!isDragTarget(e.target)) return;
    stopDragTracking();
    dragPending = {{ x: e.screenX, y: e.screenY, started: false }};
    window.addEventListener('mousemove', onDragMove);
    window.addEventListener('mouseup', stopDragTracking);
  }});
  document.addEventListener('dblclick', function (e) {{
    if (e.button !== 0) return;
    if (!isDragTarget(e.target)) return;
    e.preventDefault();
    triggerToggleMaximize();
  }});
}})();"#
    )
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn current_window_path(app: &AppHandle) -> Option<String> {
    let win = app.get_webview_window("main")?;
    let url = win.url().ok()?;
    let mut path = url.path().to_string();
    if let Some(q) = url.query() {
        path.push('?');
        path.push_str(q);
    }
    Some(path)
}

fn navigate_main_window(app: &AppHandle, target_url: &str) {
    if let Some(win) = app.get_webview_window("main")
        && let Ok(parsed) = Url::parse(target_url)
    {
        let _ = win.navigate(parsed);
    }
}

pub async fn navigate_to(app: &AppHandle, runtime: &DesktopRuntime, route: &str) {
    show_main_window(app);
    let Some(base_url) = runtime.base_url().await else {
        return;
    };
    let clean = if route.starts_with('/') {
        route.to_string()
    } else {
        format!("/{route}")
    };
    navigate_main_window(app, &format!("{base_url}{clean}"));
}

pub fn open_settings_in_window(app: &AppHandle) {
    show_main_window(app);
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.eval("document.querySelector('.sidebar-foot .snav-item')?.click();");
    }
}

/// A window frame in Cocoa points (origin bottom-left, size in points).
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Clone, Copy, PartialEq)]
struct CocoaFrame {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[cfg(any(target_os = "macos", test))]
const FRAME_TOLERANCE_POINTS: f64 = 1.0;

#[cfg(any(target_os = "macos", test))]
fn frames_close(a: CocoaFrame, b: CocoaFrame) -> bool {
    (a.x - b.x).abs() <= FRAME_TOLERANCE_POINTS
        && (a.y - b.y).abs() <= FRAME_TOLERANCE_POINTS
        && (a.width - b.width).abs() <= FRAME_TOLERANCE_POINTS
        && (a.height - b.height).abs() <= FRAME_TOLERANCE_POINTS
}

#[cfg(any(target_os = "macos", test))]
fn frame_overlap_area(a: CocoaFrame, b: CocoaFrame) -> f64 {
    let left = a.x.max(b.x);
    let right = (a.x + a.width).min(b.x + b.width);
    let bottom = a.y.max(b.y);
    let top = (a.y + a.height).min(b.y + b.height);
    (right - left).max(0.0) * (top - bottom).max(0.0)
}

/// Picks the screen whose visible frame overlaps the window the most.
#[cfg(any(target_os = "macos", test))]
fn pick_screen_visible_frame(window: CocoaFrame, screens: &[CocoaFrame]) -> Option<CocoaFrame> {
    let mut best: Option<(f64, CocoaFrame)> = None;
    for &screen in screens {
        let overlap = frame_overlap_area(window, screen);
        if overlap > 0.0 && best.is_none_or(|(area, _)| overlap > area) {
            best = Some((overlap, screen));
        }
    }
    best.map(|(_, frame)| frame)
}

#[cfg(any(target_os = "macos", test))]
fn default_restore_cocoa_frame(visible: CocoaFrame) -> CocoaFrame {
    let width = f64::from(DEFAULT_WINDOW_WIDTH).min(visible.width).max(1.0);
    let height = f64::from(DEFAULT_WINDOW_HEIGHT)
        .min(visible.height)
        .max(1.0);
    CocoaFrame {
        x: visible.x + (visible.width - width) / 2.0,
        y: visible.y + (visible.height - height) / 2.0,
        width,
        height,
    }
}

#[cfg(target_os = "macos")]
mod mac_window {
    use std::sync::mpsc;
    use std::time::Duration;

    use objc2_app_kit::{NSScreen, NSWindow};
    use objc2_foundation::{MainThreadMarker, NSPoint, NSRect, NSSize};
    use tauri::WebviewWindow;

    use super::{CocoaFrame, frames_close, pick_screen_visible_frame};

    impl CocoaFrame {
        fn to_nsrect(self) -> NSRect {
            NSRect::new(
                NSPoint::new(self.x, self.y),
                NSSize::new(self.width, self.height),
            )
        }
    }

    fn from_nsrect(rect: NSRect) -> CocoaFrame {
        CocoaFrame {
            x: rect.origin.x,
            y: rect.origin.y,
            width: rect.size.width,
            height: rect.size.height,
        }
    }

    /// Visible frame of the screen holding the window, falling back to the screen with the
    /// largest overlap and then the main screen when AppKit reports no screen yet.
    fn screen_visible_frame(window: &NSWindow) -> Option<CocoaFrame> {
        if let Some(screen) = window.screen() {
            return Some(from_nsrect(screen.visibleFrame()));
        }
        let mtm = MainThreadMarker::from(window);
        let mut visible_frames = Vec::new();
        for screen in NSScreen::screens(mtm) {
            visible_frames.push(from_nsrect(screen.visibleFrame()));
        }
        pick_screen_visible_frame(from_nsrect(window.frame()), &visible_frames)
            .or_else(|| NSScreen::mainScreen(mtm).map(|screen| from_nsrect(screen.visibleFrame())))
            .or_else(|| visible_frames.first().copied())
    }

    fn run_with_window<T: Send + 'static>(
        win: &WebviewWindow,
        f: impl FnOnce(*mut NSWindow) -> T + Send + 'static,
    ) -> Option<T> {
        let addr = win.ns_window().ok()? as usize;
        let (tx, rx) = mpsc::channel();
        win.run_on_main_thread(move || {
            let value = f(addr as *mut NSWindow);
            let _ = tx.send(value);
        })
        .ok()?;
        rx.recv_timeout(Duration::from_secs(2)).ok()
    }

    fn apply_frame(window: &NSWindow, frame: CocoaFrame, zoom_fallback: bool) -> CocoaFrame {
        window.setFrame_display_animate(frame.to_nsrect(), true, false);
        let mut applied = from_nsrect(window.frame());
        if zoom_fallback && !frames_close(applied, frame) && !window.isZoomed() {
            window.zoom(None);
            let zoomed = from_nsrect(window.frame());
            if frames_close(zoomed, frame) {
                applied = zoomed;
            }
        }
        applied
    }

    pub fn current_frame(win: &WebviewWindow) -> Option<CocoaFrame> {
        run_with_window(win, |ptr| {
            let window = unsafe { &*ptr };
            from_nsrect(window.frame())
        })
    }

    pub fn visible_frame(win: &WebviewWindow) -> Option<CocoaFrame> {
        run_with_window(win, |ptr| {
            let window = unsafe { &*ptr };
            screen_visible_frame(window)
        })
        .flatten()
    }

    pub fn fills_visible_frame(win: &WebviewWindow) -> bool {
        run_with_window(win, |ptr| {
            let window = unsafe { &*ptr };
            let Some(visible) = screen_visible_frame(window) else {
                return false;
            };
            frames_close(from_nsrect(window.frame()), visible)
        })
        .unwrap_or(false)
    }

    pub fn set_frame(win: &WebviewWindow, frame: CocoaFrame) -> Result<CocoaFrame, String> {
        run_with_window(win, move |ptr| {
            let window = unsafe { &*ptr };
            apply_frame(window, frame, false)
        })
        .ok_or_else(|| "Could not apply the window frame on the main thread".to_string())
    }

    pub fn maximize_frame(win: &WebviewWindow, frame: CocoaFrame) -> Result<CocoaFrame, String> {
        run_with_window(win, move |ptr| {
            let window = unsafe { &*ptr };
            apply_frame(window, frame, true)
        })
        .ok_or_else(|| "Could not apply the window frame on the main thread".to_string())
    }
}

struct BoundsTransition<'a>(&'a AtomicBool);

impl<'a> BoundsTransition<'a> {
    fn begin(flag: &'a AtomicBool) -> Self {
        flag.store(true, Ordering::SeqCst);
        Self(flag)
    }
}

impl Drop for BoundsTransition<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl DesktopRuntime {
    #[cfg(target_os = "macos")]
    fn reconcile_maximized_state(&self, win: &WebviewWindow) {
        if self.bounds_transitioning.load(Ordering::SeqCst)
            || !self.mac_maximized.load(Ordering::SeqCst)
            || mac_window::fills_visible_frame(win)
        {
            return;
        }
        self.mac_maximized.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = self.pre_maximize_cocoa_frame.lock() {
            *guard = None;
        }
        if let Ok(mut guard) = self.pre_maximize_bounds.lock() {
            *guard = None;
        }
    }
}

impl DesktopRuntime {
    pub fn is_window_maximized(&self, win: &WebviewWindow) -> bool {
        #[cfg(target_os = "macos")]
        {
            win.is_fullscreen().unwrap_or(false)
                || self.mac_maximized.load(Ordering::SeqCst)
                || mac_window::fills_visible_frame(win)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = self;
            win.is_maximized().unwrap_or(false)
        }
    }

    pub fn maximize_window(&self, win: &WebviewWindow) -> Result<bool, String> {
        #[cfg(target_os = "macos")]
        {
            if self.is_window_maximized(win) {
                return Ok(true);
            }
            if let (Ok(pos), Ok(size)) = (win.outer_position(), win.inner_size())
                && let Ok(mut guard) = self.pre_maximize_bounds.lock()
            {
                *guard = Some(SavedPhysicalBounds {
                    position: pos,
                    size,
                });
            }
            let frame = mac_window::current_frame(win);
            if let Ok(mut guard) = self.pre_maximize_cocoa_frame.lock() {
                *guard = frame;
            }
            if let Some(target) = mac_window::visible_frame(win) {
                let applied = {
                    let _transition = BoundsTransition::begin(&self.bounds_transitioning);
                    mac_window::maximize_frame(win, target)?
                };
                if !frames_close(applied, target) {
                    let _ = win.maximize();
                }
                self.mac_maximized.store(true, Ordering::SeqCst);
                persist_window_bounds(win, self);
                return Ok(true);
            }
            {
                let _transition = BoundsTransition::begin(&self.bounds_transitioning);
                win.maximize().map_err(|e| e.to_string())?;
            }
            self.mac_maximized.store(true, Ordering::SeqCst);
            persist_window_bounds(win, self);
            Ok(true)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _transition = BoundsTransition::begin(&self.bounds_transitioning);
            win.maximize().map_err(|e| e.to_string())?;
            drop(_transition);
            persist_window_bounds(win, self);
            Ok(true)
        }
    }

    pub fn toggle_window_maximize(&self, win: &WebviewWindow) -> Result<bool, String> {
        #[cfg(target_os = "macos")]
        {
            if win.is_fullscreen().unwrap_or(false) {
                win.set_fullscreen(false).map_err(|e| e.to_string())?;
                return Ok(false);
            }
            if self.is_window_maximized(win) {
                self.mac_maximized.store(false, Ordering::SeqCst);
                let saved_cocoa = self
                    .pre_maximize_cocoa_frame
                    .lock()
                    .ok()
                    .and_then(|mut g| g.take());
                let _saved_physical = self
                    .pre_maximize_bounds
                    .lock()
                    .ok()
                    .and_then(|mut g| g.take());
                let target = saved_cocoa
                    .or_else(|| mac_window::visible_frame(win).map(default_restore_cocoa_frame));
                if let Some(frame) = target {
                    {
                        let _transition = BoundsTransition::begin(&self.bounds_transitioning);
                        mac_window::set_frame(win, frame)?;
                    }
                    persist_window_bounds(win, self);
                }
                Ok(false)
            } else {
                self.maximize_window(win)
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            let maximized = win.is_maximized().map_err(|e| e.to_string())?;
            {
                let _transition = BoundsTransition::begin(&self.bounds_transitioning);
                if maximized {
                    win.unmaximize().map_err(|e| e.to_string())?;
                } else {
                    win.maximize().map_err(|e| e.to_string())?;
                }
            }
            persist_window_bounds(win, self);
            Ok(!maximized)
        }
    }
}

fn persist_window_bounds(win: &WebviewWindow, runtime: &DesktopRuntime) {
    if runtime.bounds_transitioning.load(Ordering::SeqCst) {
        return;
    }
    let maximized = runtime.is_window_maximized(win);
    let scale = win.scale_factor().unwrap_or(1.0).max(0.5);
    let saved_normal = if maximized {
        runtime.pre_maximize_bounds.lock().ok().and_then(|g| *g)
    } else {
        None
    };
    let (pos, size) = if let Some(normal) = saved_normal {
        (normal.position, normal.size)
    } else {
        let Ok(pos) = win.outer_position() else {
            return;
        };
        let Ok(size) = win.inner_size() else {
            return;
        };
        (pos, size)
    };
    let bounds = WindowBounds {
        x: Some((f64::from(pos.x) / scale).round() as i32),
        y: Some((f64::from(pos.y) / scale).round() as i32),
        width: (f64::from(size.width) / scale).round().max(1.0) as u32,
        height: (f64::from(size.height) / scale).round().max(1.0) as u32,
        maximized,
    };
    let _ = save_window_state(&runtime.paths.window_state_path, &bounds);
}

fn collect_display_areas(app: &AppHandle) -> Vec<DisplayArea> {
    let Ok(monitors) = app.available_monitors() else {
        return Vec::new();
    };
    monitors
        .into_iter()
        .map(|m| {
            let scale = m.scale_factor().max(0.5);
            let wa = m.work_area();
            DisplayArea {
                x: (f64::from(wa.position.x) / scale).round() as i32,
                y: (f64::from(wa.position.y) / scale).round() as i32,
                width: (f64::from(wa.size.width) / scale).round().max(1.0) as u32,
                height: (f64::from(wa.size.height) / scale).round().max(1.0) as u32,
            }
        })
        .collect()
}

fn js_safe_json(value: &serde_json::Value) -> String {
    serde_json::to_string(value)
        .unwrap_or_else(|_| "[]".to_string())
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029")
}

fn create_main_window(
    app: &AppHandle,
    runtime: Arc<DesktopRuntime>,
    bootstrap_url: &str,
) -> tauri::Result<WebviewWindow> {
    let displays = collect_display_areas(app);
    let saved = load_window_state(&runtime.paths.window_state_path);
    let bounds = clamp_window_bounds(saved.as_ref(), &displays);

    let parsed_url = Url::parse(bootstrap_url)
        .map_err(|e| tauri::Error::AssetNotFound(format!("Invalid bootstrap URL: {e}")))?;

    let rt_nav = Arc::clone(&runtime);
    let app_nav = app.clone();
    let app_popup = app.clone();

    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed_url))
        .title("Kiro Desk")
        .inner_size(f64::from(bounds.width), f64::from(bounds.height))
        .min_inner_size(f64::from(MIN_WINDOW_WIDTH), f64::from(MIN_WINDOW_HEIGHT))
        .initialization_script(build_initialization_script())
        .on_navigation(move |url| {
            if matches!(url.as_str(), "about:blank" | "about:srcdoc") || rt_nav.is_same_origin(url)
            {
                return true;
            }
            if is_allowed_external_url(url.as_str()) {
                let _ = app_nav.opener().open_url(url.as_str(), None::<&str>);
            }
            false
        })
        .on_new_window(move |url, _features| {
            if is_allowed_external_url(url.as_str()) {
                let _ = app_popup.opener().open_url(url.as_str(), None::<&str>);
            }
            tauri::webview::NewWindowResponse::Deny
        });

    if let (Some(x), Some(y)) = (bounds.x, bounds.y) {
        builder = builder.position(f64::from(x), f64::from(y));
    }

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(LogicalPosition::new(14.0, 19.0));
    }

    let win = builder.build()?;
    if bounds.maximized {
        let _ = runtime.maximize_window(&win);
    }

    let win_ref = win.clone();
    let rt_events = Arc::clone(&runtime);
    win.on_window_event(move |event| match event {
        WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
            #[cfg(target_os = "macos")]
            rt_events.reconcile_maximized_state(&win_ref);
            persist_window_bounds(&win_ref, &rt_events);
        }
        WindowEvent::CloseRequested { api, .. } => {
            persist_window_bounds(&win_ref, &rt_events);
            if !rt_events.is_quitting() {
                api.prevent_close();
                if rt_events.close_to_tray() {
                    let _ = win_ref.hide();
                } else {
                    let app_h = win_ref.app_handle().clone();
                    let rt = Arc::clone(&rt_events);
                    tauri::async_runtime::spawn(async move {
                        confirm_and_quit(app_h, rt).await;
                    });
                }
            }
        }
        WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
            let files: Vec<String> = paths
                .iter()
                .map(|path| {
                    let mut raw = path.to_string_lossy().into_owned();
                    if path.is_dir()
                        && !raw.ends_with('/')
                        && !raw.ends_with(std::path::MAIN_SEPARATOR)
                    {
                        raw.push(std::path::MAIN_SEPARATOR);
                    }
                    raw
                })
                .collect();
            let payload = js_safe_json(&serde_json::json!(files));
            let script = format!(
                "window.dispatchEvent(new CustomEvent('kiro-desktop:files-dropped', {{ detail: {payload} }}));"
            );
            let _ = win_ref.eval(&script);
        }
        _ => {}
    });

    Ok(win)
}

fn should_confirm_quit(confirm_on_quit: bool, running: usize) -> bool {
    running > 0 || confirm_on_quit
}

pub async fn confirm_and_quit(app: AppHandle, runtime: Arc<DesktopRuntime>) {
    if runtime
        .quit_in_progress
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }

    let running = runtime.running_count().await;
    if should_confirm_quit(runtime.confirm_on_quit(), running) {
        let (message, confirm_label) = if running == 1 {
            (
                "1 Kiro task is still running in the background.\n\nQuitting stops the local Kiro Desk server and interrupts active turns."
                    .to_string(),
                "Quit Anyway".to_string(),
            )
        } else if running > 1 {
            (
                format!(
                    "{running} Kiro tasks are still running in the background.\n\nQuitting stops the local Kiro Desk server and interrupts active turns."
                ),
                "Quit Anyway".to_string(),
            )
        } else {
            ("Quit Kiro Desk?".to_string(), "Quit".to_string())
        };

        let (tx, rx) = oneshot::channel();
        app.dialog()
            .message(message)
            .title("Quit Kiro Desk?")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                confirm_label,
                "Cancel".to_string(),
            ))
            .show(move |confirmed| {
                let _ = tx.send(confirmed);
            });

        let confirmed = rx.await.unwrap_or(false);
        if !confirmed {
            runtime.quit_in_progress.store(false, Ordering::SeqCst);
            return;
        }
    }

    runtime.quitting.store(true, Ordering::SeqCst);
    runtime.shutdown().await;
    app.exit(0);
}

async fn finish_startup(
    app: &AppHandle,
    runtime: Arc<DesktopRuntime>,
    settings: &DesktopSettings,
) -> Result<(), String> {
    let started = runtime.start_server_instance(app, settings).await?;
    let bootstrap_url = issue_bootstrap_url(&started, Some("/"));
    runtime.set_allowed_origin(&started.base_url);
    let tray_view = {
        let mut guard = runtime.inner.lock().await;
        guard.server = Some(started);
        DesktopRuntime::tray_view_from(&guard)
    };
    update_tray(app, &tray_view);
    create_main_window(app, runtime, &bootstrap_url).map_err(|e| e.to_string())?;
    Ok(())
}

fn show_blocking_error(app: &AppHandle, title: &str, message: String) {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::Ok)
        .show(move |_| {
            let _ = tx.send(());
        });
    let _ = rx.recv_timeout(std::time::Duration::from_secs(30));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shell_env = shell_env::resolve_login_shell_env();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .invoke_handler(tauri::generate_handler![
            commands::pick_directory,
            commands::open_external,
            commands::get_server_info,
            commands::get_desktop_settings,
            commands::set_open_at_login,
            commands::set_lan_access,
            commands::set_quit_preferences,
            commands::get_notification_status,
            commands::set_notifications_enabled,
            commands::request_notification_permission,
            commands::send_test_notification,
            commands::copy_lan_token,
            commands::check_for_update,
            commands::install_update,
            commands::detect_editors,
            commands::open_in_editor,
            commands::toggle_maximize,
            commands::is_maximized,
            commands::open_preview_window,
            commands::close_window,
        ])
        .setup(move |app| {
            let handle = app.handle();
            let paths = resolve_desktop_paths(handle, &shell_env);

            // Install/refresh ~/.kiro/agents/kiro-desk.json pointing mcpServers["kiro-desk"]
            // to `<current_exe> mcp` so kiro-cli can run MCP tools via this bundled binary.
            let _ = install_agent_file(&paths.home, &paths.data_dir);

            let settings = load_desktop_settings(&paths.desktop_settings_path);
            apply_open_at_login(handle, settings.open_at_login);

            let version = app.package_info().version.to_string();
            let runtime = Arc::new(DesktopRuntime::new(
                paths,
                shell_env,
                settings.clone(),
                version,
            ));

            app.manage(Arc::clone(&runtime));
            let initial_tray = TrayViewState {
                running_count: 0,
                waiting_count: 0,
                open_at_login: settings.open_at_login,
                lan_urls: Vec::new(),
            };
            setup_tray(handle, Arc::clone(&runtime), &initial_tray)?;

            if needs_recovery(&runtime.paths.data_dir) {
                let app_h = handle.clone();
                let rt = Arc::clone(&runtime);
                let recovery_settings = settings.clone();
                tauri::async_runtime::spawn(async move {
                    let (tx, rx) = oneshot::channel();
                    app_h
                        .dialog()
                        .message(
                            "Kiro Desk found a corrupted local database or settings file.\n\nBack up the damaged files and start with a clean database?",
                        )
                        .title("Crash Recovery")
                        .kind(MessageDialogKind::Warning)
                        .buttons(MessageDialogButtons::OkCancelCustom(
                            "Backup & Reset".to_string(),
                            "Quit".to_string(),
                        ))
                        .show(move |reset| {
                            let _ = tx.send(reset);
                        });
                    if !rx.await.unwrap_or(false) {
                        app_h.exit(0);
                        return;
                    }
                    if let Err(err) = backup_and_reset_data_dir(&rt.paths.data_dir) {
                        show_blocking_error(
                            &app_h,
                            "Crash Recovery",
                            format!("Kiro Desk could not back up the damaged data: {err}"),
                        );
                        app_h.exit(1);
                        return;
                    }
                    if let Err(err) = finish_startup(&app_h, rt, &recovery_settings).await {
                        show_blocking_error(&app_h, "Startup Failed", err);
                        app_h.exit(1);
                    }
                });
            } else {
                tauri::async_runtime::block_on(finish_startup(
                    handle,
                    Arc::clone(&runtime),
                    &settings,
                ))
                .map_err(std::io::Error::other)?;
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Kiro Desk Tauri application");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            if let Some(runtime) = app_handle.try_state::<Arc<DesktopRuntime>>() {
                let runtime = runtime.inner().clone();
                if !runtime.is_quitting() {
                    api.prevent_exit();
                    let app_h = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        confirm_and_quit(app_h, runtime).await;
                    });
                }
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => {
            show_main_window(app_handle);
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initialization_script_exposes_complete_kiro_desktop_bridge() {
        let script = build_initialization_script();
        assert!(script.contains("window, 'kiroDesktop'"));
        assert!(script.contains("isDesktop: true"));
        assert!(script.contains(&format!("platform: '{}'", desktop_platform())));
        for cmd in [
            "pick_directory",
            "open_external",
            "get_server_info",
            "get_desktop_settings",
            "set_open_at_login",
            "set_lan_access",
            "set_quit_preferences",
            "get_notification_status",
            "set_notifications_enabled",
            "request_notification_permission",
            "send_test_notification",
            "copy_lan_token",
            "check_for_update",
            "install_update",
            "detect_editors",
            "open_in_editor",
            "toggle_maximize",
            "is_maximized",
            "start_dragging",
            "open_preview_window",
            "close_window",
        ] {
            assert!(
                script.contains(cmd),
                "init script missing Tauri command {cmd}"
            );
        }
        assert!(script.contains("setQuitPreferences"));
        assert!(script.contains("getNotificationStatus"));
        assert!(script.contains("setNotificationsEnabled"));
        assert!(script.contains("requestNotificationPermission"));
        assert!(script.contains("sendTestNotification"));
        assert!(script.contains("detectEditors"));
        assert!(script.contains("openInEditor"));
        assert!(script.contains("openPreviewWindow"));
        assert!(script.contains("closeWindow"));
        assert!(script.contains("toggleMaximize"));
        assert!(script.contains("isMaximized"));
        assert!(script.contains("mouseup"));
        assert!(script.contains("dblclick"));
        assert!(script.contains("DRAG_THRESHOLD = 3"));
        assert!(script.contains("onDragMove"));
        assert!(script.contains("Math.hypot"));
        assert!(script.contains("kiro-desktop:maximize-changed"));
        assert!(script.contains(".wsp-tabs"));
        // Never embeds any server token in the injected script.
        assert!(!script.contains("KIRO_DESK_TOKEN"));
    }

    const APP_COMMANDS: &[&str] = &[
        "pick_directory",
        "open_external",
        "get_server_info",
        "get_desktop_settings",
        "set_open_at_login",
        "set_lan_access",
        "set_quit_preferences",
        "get_notification_status",
        "set_notifications_enabled",
        "request_notification_permission",
        "send_test_notification",
        "copy_lan_token",
        "check_for_update",
        "install_update",
        "detect_editors",
        "open_in_editor",
        "toggle_maximize",
        "is_maximized",
        "open_preview_window",
        "close_window",
    ];

    fn kebab(command: &str) -> String {
        command.replace('_', "-")
    }

    #[test]
    fn app_commands_have_manifest_and_capability_grants() {
        let mut expected: Vec<&str> = APP_COMMANDS.to_vec();
        expected.sort_unstable();

        // generate_handler! must match the manifest command list.
        let source = include_str!("lib.rs");
        let start = source
            .find(".invoke_handler(tauri::generate_handler![")
            .expect("generate_handler! block missing");
        let end = source[start..]
            .find("])")
            .map(|i| start + i)
            .expect("generate_handler! block unterminated");
        let mut handler: Vec<&str> = source[start..end]
            .match_indices("commands::")
            .map(|(i, marker)| {
                source[start + i + marker.len()..end]
                    .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                    .next()
                    .unwrap_or_default()
            })
            .collect();
        handler.sort_unstable();
        assert_eq!(handler, expected, "generate_handler! drift");

        // The init script bridge must invoke exactly the same app commands.
        let script = build_initialization_script();
        let mut bridge: Vec<String> = Vec::new();
        let mut rest = script.as_str();
        while let Some(pos) = rest.find("invoke('") {
            let after = &rest[pos + "invoke('".len()..];
            let end = after.find('\'').expect("unterminated invoke name");
            let cmd = &after[..end];
            if !cmd.starts_with("plugin:") && !bridge.iter().any(|c| c == cmd) {
                bridge.push(cmd.to_string());
            }
            rest = &after[end..];
        }
        bridge.sort_unstable();
        assert_eq!(
            bridge,
            expected.iter().map(|c| c.to_string()).collect::<Vec<_>>(),
            "init script bridge drift"
        );

        // build.rs must register every command in the app manifest.
        let build_rs = include_str!("../build.rs");
        for cmd in APP_COMMANDS {
            assert!(
                build_rs.contains(&format!("\"{cmd}\"")),
                "build.rs app manifest missing command {cmd}"
            );
        }

        // The capability must grant every generated allow-* permission.
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json"))
                .expect("capability JSON must parse");
        let permissions: Vec<&str> = capability["permissions"]
            .as_array()
            .expect("permissions array missing")
            .iter()
            .map(|v| v.as_str().expect("permission must be a string"))
            .collect();
        for cmd in APP_COMMANDS {
            let allow = format!("allow-{}", kebab(cmd));
            assert!(
                permissions.contains(&allow.as_str()),
                "capability missing app permission {allow}"
            );

            let toml = std::fs::read_to_string(format!(
                "{}/permissions/autogenerated/{cmd}.toml",
                env!("CARGO_MANIFEST_DIR")
            ))
            .unwrap_or_else(|e| panic!("missing generated permission for {cmd}: {e}"));
            assert!(
                toml.contains(&format!("identifier = \"{allow}\"")),
                "generated permission for {cmd} missing {allow}"
            );
        }
    }

    #[test]
    fn notifications_setting_updates_atomic_and_persists() {
        let dir = tempfile::tempdir().unwrap();
        let paths = DesktopPaths {
            home: dir.path().to_path_buf(),
            data_dir: dir.path().to_path_buf(),
            config_file: dir.path().join("config.json"),
            desktop_settings_path: dir.path().join("desktop-settings.json"),
            window_state_path: dir.path().join("window-state.json"),
            web_dist: dir.path().join("web"),
        };
        let runtime = DesktopRuntime::new(
            paths,
            HashMap::new(),
            DesktopSettings::default(),
            "1.0.0".to_string(),
        );
        assert!(runtime.notifications_enabled());

        let snapshot = tauri::async_runtime::block_on(runtime.update_notifications_enabled(false));
        assert!(!snapshot.notifications);
        assert!(!runtime.notifications_enabled());
        assert!(
            !load_desktop_settings(&runtime.paths.desktop_settings_path).notifications,
            "saved settings should persist notifications = false"
        );

        let snapshot = tauri::async_runtime::block_on(runtime.update_notifications_enabled(true));
        assert!(snapshot.notifications);
        assert!(runtime.notifications_enabled());
    }

    #[test]
    fn settings_snapshot_includes_notifications() {
        let inner = RuntimeInner {
            settings: DesktopSettings {
                notifications: false,
                ..DesktopSettings::default()
            },
            server: None,
            running_count: 0,
            waiting_count: 0,
            lan_change_in_flight: false,
            last_notification_route: None,
        };
        let snapshot = DesktopRuntime::snapshot_from(&inner, "1.0.0");
        assert!(!snapshot.notifications);
    }

    #[test]
    fn quit_confirmation_always_prompts_for_running_tasks() {
        assert!(!should_confirm_quit(false, 0));
        assert!(should_confirm_quit(true, 0));
        assert!(should_confirm_quit(false, 1));
        assert!(should_confirm_quit(true, 3));
    }

    #[test]
    fn js_safe_json_escapes_markup_and_line_separators() {
        let payload = serde_json::json!(["/tmp/</script>&\u{2028}x"]);
        let encoded = js_safe_json(&payload);
        assert!(!encoded.contains('<'));
        assert!(!encoded.contains('>'));
        assert!(!encoded.contains('&'));
        assert!(!encoded.contains('\u{2028}'));
    }

    #[test]
    fn frames_close_matches_visible_frame_within_one_point() {
        let visible = CocoaFrame {
            x: 0.0,
            y: 37.0,
            width: 1512.0,
            height: 945.0,
        };
        assert!(frames_close(visible, visible));
        assert!(frames_close(
            CocoaFrame {
                x: 0.5,
                y: 37.5,
                width: 1511.0,
                height: 944.5,
            },
            visible,
        ));
        assert!(!frames_close(
            CocoaFrame {
                x: 2.0,
                y: 37.0,
                width: 1512.0,
                height: 945.0,
            },
            visible,
        ));
        assert!(!frames_close(
            CocoaFrame {
                x: 0.0,
                y: 37.0,
                width: 1510.0,
                height: 945.0,
            },
            visible,
        ));
    }

    #[test]
    fn pick_screen_visible_frame_chooses_largest_overlap() {
        let left = CocoaFrame {
            x: 0.0,
            y: 0.0,
            width: 1440.0,
            height: 875.0,
        };
        let right = CocoaFrame {
            x: 1440.0,
            y: 0.0,
            width: 1200.0,
            height: 775.0,
        };
        let span = CocoaFrame {
            x: 900.0,
            y: 100.0,
            width: 1400.0,
            height: 600.0,
        };
        assert_eq!(pick_screen_visible_frame(span, &[left, right]), Some(right));
        assert_eq!(
            pick_screen_visible_frame(
                CocoaFrame {
                    x: 200.0,
                    y: 100.0,
                    width: 600.0,
                    height: 400.0,
                },
                &[left, right],
            ),
            Some(left)
        );
        assert_eq!(pick_screen_visible_frame(span, &[]), None);
        assert_eq!(
            pick_screen_visible_frame(
                CocoaFrame {
                    x: 4000.0,
                    y: 4000.0,
                    width: 100.0,
                    height: 100.0,
                },
                &[left, right],
            ),
            None
        );
    }

    #[test]
    fn default_restore_cocoa_frame_centers_and_clamps_to_visible_frame() {
        let restored = default_restore_cocoa_frame(CocoaFrame {
            x: 0.0,
            y: 37.0,
            width: 1512.0,
            height: 945.0,
        });
        assert_eq!(restored.width, 1280.0);
        assert_eq!(restored.height, 840.0);
        assert_eq!(restored.x, 116.0);
        assert_eq!(restored.y, 89.5);

        let clamped = default_restore_cocoa_frame(CocoaFrame {
            x: 10.0,
            y: 20.0,
            width: 1000.0,
            height: 700.0,
        });
        assert_eq!(clamped.width, 1000.0);
        assert_eq!(clamped.height, 700.0);
        assert_eq!(clamped.x, 10.0);
        assert_eq!(clamped.y, 20.0);
    }
}
