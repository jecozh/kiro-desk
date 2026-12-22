//! Tauri IPC commands matching `window.kiroDesktop` (`desktop/src/preload.ts` and
//! `web/src/util/desktop.ts`) 1:1.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use kiro_desk_core::confined_file::real_confine_to_root;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use url::Url;

use crate::DesktopRuntime;
use crate::updater::{InstallUpdateResult, UpdateCheckResult};

/// Strictly allows only `http:` and `https:` external URLs.
/// Rejects `file:`, `javascript:`, `data:`, `smb:`, custom schemes, and malformed strings.
pub fn is_allowed_external_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    match Url::parse(trimmed) {
        Ok(parsed) => matches!(parsed.scheme(), "http" | "https"),
        Err(_) => false,
    }
}

/// Server info exposed to the WebView. Deliberately NEVER includes the raw LAN token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopServerInfo {
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lan_url: Option<String>,
    pub lan_access: bool,
    pub lan_urls: Vec<String>,
    pub port: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSettingsSnapshot {
    pub lan_access: bool,
    pub lan_port: u16,
    pub lan_urls: Vec<String>,
    pub open_at_login: bool,
    pub can_set_open_at_login: bool,
    pub app_version: String,
    pub confirm_on_quit: bool,
    pub close_to_tray: bool,
    pub notifications: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationStatus {
    pub enabled: bool,
    pub permission: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestNotificationResult {
    pub ok: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorInfo {
    pub id: String,
    pub name: String,
    pub installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanAccessResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub settings: DesktopSettingsSnapshot,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyTokenResult {
    pub ok: bool,
}

#[tauri::command]
pub async fn pick_directory(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |picked| {
        let _ = tx.send(picked);
    });
    let picked = rx
        .await
        .map_err(|_| "Directory picker cancelled".to_string())?;
    Ok(picked.and_then(|fp| {
        fp.into_path()
            .ok()
            .map(|p| p.to_string_lossy().into_owned())
    }))
}

#[tauri::command]
pub async fn open_external(app: AppHandle, url: String) -> Result<bool, String> {
    if !is_allowed_external_url(&url) {
        return Ok(false);
    }
    app.opener()
        .open_url(url.trim(), None::<&str>)
        .map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub async fn get_server_info(
    runtime: State<'_, Arc<DesktopRuntime>>,
) -> Result<DesktopServerInfo, String> {
    runtime.server_info().await
}

#[tauri::command]
pub async fn get_desktop_settings(
    runtime: State<'_, Arc<DesktopRuntime>>,
) -> Result<DesktopSettingsSnapshot, String> {
    Ok(runtime.settings_snapshot().await)
}

#[tauri::command]
pub async fn set_open_at_login(
    app: AppHandle,
    runtime: State<'_, Arc<DesktopRuntime>>,
    enabled: bool,
) -> Result<DesktopSettingsSnapshot, String> {
    Ok(runtime.update_open_at_login(&app, enabled).await)
}

#[tauri::command]
pub async fn set_lan_access(
    app: AppHandle,
    runtime: State<'_, Arc<DesktopRuntime>>,
    enabled: bool,
) -> Result<LanAccessResult, String> {
    Ok(runtime.set_lan_access(&app, enabled).await)
}

#[tauri::command]
pub async fn copy_lan_token(
    app: AppHandle,
    runtime: State<'_, Arc<DesktopRuntime>>,
) -> Result<CopyTokenResult, String> {
    // Write directly to the OS clipboard in Rust; never return the raw token to WebView JS.
    let Some(token) = runtime.lan_token_for_clipboard().await else {
        return Ok(CopyTokenResult { ok: false });
    };
    let ok = app.clipboard().write_text(token).is_ok();
    Ok(CopyTokenResult { ok })
}

#[tauri::command]
pub async fn set_quit_preferences(
    runtime: State<'_, Arc<DesktopRuntime>>,
    confirm_on_quit: Option<bool>,
    close_to_tray: Option<bool>,
) -> Result<DesktopSettingsSnapshot, String> {
    Ok(runtime
        .update_quit_preferences(confirm_on_quit, close_to_tray)
        .await)
}

fn notification_permission(app: &AppHandle) -> String {
    app.notification()
        .permission_state()
        .map(|state| state.to_string())
        .unwrap_or_else(|_| "prompt".to_string())
}

#[tauri::command]
pub async fn get_notification_status(
    app: AppHandle,
    runtime: State<'_, Arc<DesktopRuntime>>,
) -> Result<NotificationStatus, String> {
    Ok(NotificationStatus {
        enabled: runtime.notifications_enabled(),
        permission: notification_permission(&app),
    })
}

#[tauri::command]
pub async fn set_notifications_enabled(
    runtime: State<'_, Arc<DesktopRuntime>>,
    enabled: bool,
) -> Result<DesktopSettingsSnapshot, String> {
    Ok(runtime.update_notifications_enabled(enabled).await)
}

#[tauri::command]
pub async fn request_notification_permission(app: AppHandle) -> Result<String, String> {
    let state = app
        .notification()
        .request_permission()
        .map_err(|e| e.to_string())?;
    Ok(state.to_string())
}

#[tauri::command]
pub async fn send_test_notification(app: AppHandle) -> Result<TestNotificationResult, String> {
    let ok = app
        .notification()
        .builder()
        .title("Kiro Desk")
        .body("Notifications are working.")
        .show()
        .is_ok();
    Ok(TestNotificationResult { ok })
}

#[tauri::command]
pub async fn check_for_update(
    app: AppHandle,
    silent: Option<bool>,
) -> Result<UpdateCheckResult, String> {
    Ok(crate::updater::check_for_update_with(&app, silent.unwrap_or(false)).await)
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn binary_candidates(binary: &str, windows: bool) -> Vec<String> {
    if windows {
        vec![
            format!("{binary}.exe"),
            format!("{binary}.cmd"),
            format!("{binary}.bat"),
            binary.to_string(),
        ]
    } else {
        vec![binary.to_string()]
    }
}

/// Finds an executable on `PATH` without invoking a shell.
pub fn find_in_path(binary: &str, path_env: Option<&OsStr>, windows: bool) -> Option<PathBuf> {
    let path_env = path_env?;
    for dir in std::env::split_paths(path_env) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        for name in binary_candidates(binary, windows) {
            let candidate = dir.join(&name);
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

fn find_app_in_dirs(app: &str, app_dirs: &[PathBuf]) -> Option<PathBuf> {
    app_dirs
        .iter()
        .map(|dir| dir.join(format!("{app}.app")))
        .find(|path| path.is_dir())
}

fn platform_app_dirs(home: &Path) -> Vec<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        vec![
            PathBuf::from("/Applications"),
            home.join("Applications"),
            PathBuf::from("/System/Applications/Utilities"),
        ]
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = home;
        Vec::new()
    }
}

/// Detects installed editors and the preferred terminal emulator for `platform`.
pub fn detect_available_editors(
    platform: &str,
    path_env: Option<&OsStr>,
    app_dirs: &[PathBuf],
) -> Vec<EditorInfo> {
    let windows = platform == "win32";
    let mut out = Vec::new();
    for (id, name, binaries, mac_app) in [
        (
            "vscode",
            "VS Code",
            &["code"][..],
            Some("Visual Studio Code"),
        ),
        ("cursor", "Cursor", &["cursor"][..], Some("Cursor")),
        ("zed", "Zed", &["zed"][..], Some("Zed")),
    ] {
        let found_path = binaries
            .iter()
            .find_map(|b| find_in_path(b, path_env, windows));
        let found_app = if platform == "darwin" {
            mac_app.and_then(|app| find_app_in_dirs(app, app_dirs))
        } else {
            None
        };
        if let Some(path) = found_path.or(found_app) {
            out.push(EditorInfo {
                id: id.to_string(),
                name: name.to_string(),
                installed: true,
                path: Some(path.to_string_lossy().into_owned()),
            });
        }
    }

    let terminal_path = if platform == "darwin" {
        find_app_in_dirs("iTerm", app_dirs).or_else(|| find_app_in_dirs("Terminal", app_dirs))
    } else {
        let candidates: &[&str] = if windows {
            &["wt", "powershell", "cmd"]
        } else {
            &["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"]
        };
        candidates
            .iter()
            .find_map(|b| find_in_path(b, path_env, windows))
    };
    if let Some(path) = terminal_path {
        out.push(EditorInfo {
            id: "terminal".to_string(),
            name: "Terminal".to_string(),
            installed: true,
            path: Some(path.to_string_lossy().into_owned()),
        });
    }
    out
}

fn detect_installed_editors(path_env: Option<&OsStr>, home: &Path) -> Vec<EditorInfo> {
    let platform = crate::desktop_platform();
    let app_dirs = platform_app_dirs(home);
    detect_available_editors(platform, path_env, &app_dirs)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct EditorLaunch {
    program: String,
    args: Vec<String>,
    current_dir: Option<PathBuf>,
}

/// Resolves an absolute target path and enforces `file_root` confinement after symlinks.
pub fn validate_editor_target(file_root: &Path, target_path: &str) -> Result<PathBuf, String> {
    let trimmed = target_path.trim();
    if trimmed.is_empty()
        || trimmed.contains('\0')
        || trimmed.contains('\n')
        || trimmed.contains('\r')
    {
        return Err("Invalid target path".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("Target path must be absolute".to_string());
    }
    real_confine_to_root(file_root, &path)
        .ok_or_else(|| "Target path is outside the allowed file root".to_string())
}

fn build_editor_launch(
    platform: &str,
    editor_id: &str,
    target: &Path,
    path_env: Option<&OsStr>,
    app_dirs: &[PathBuf],
) -> Result<EditorLaunch, String> {
    let windows = platform == "win32";
    let target_str = target.to_string_lossy().into_owned();
    match editor_id {
        "vscode" | "cursor" | "zed" => {
            let (binary, app) = match editor_id {
                "vscode" => ("code", "Visual Studio Code"),
                "cursor" => ("cursor", "Cursor"),
                _ => ("zed", "Zed"),
            };
            if platform == "darwin" && find_app_in_dirs(app, app_dirs).is_some() {
                return Ok(EditorLaunch {
                    program: "/usr/bin/open".to_string(),
                    args: vec!["-a".to_string(), app.to_string(), target_str],
                    current_dir: None,
                });
            }
            if let Some(bin) = find_in_path(binary, path_env, windows) {
                return Ok(EditorLaunch {
                    program: bin.to_string_lossy().into_owned(),
                    args: vec![target_str],
                    current_dir: None,
                });
            }
            Err(format!("{app} is not installed or not on PATH"))
        }
        "terminal" => {
            let dir = if target.is_dir() {
                target.to_path_buf()
            } else {
                target
                    .parent()
                    .map(Path::to_path_buf)
                    .ok_or_else(|| "Target has no parent directory".to_string())?
            };
            if platform == "darwin" {
                let app = if find_app_in_dirs("iTerm", app_dirs).is_some() {
                    "iTerm"
                } else {
                    "Terminal"
                };
                if find_app_in_dirs(app, app_dirs).is_none() {
                    return Err("Terminal is unavailable".to_string());
                }
                return Ok(EditorLaunch {
                    program: "/usr/bin/open".to_string(),
                    args: vec![
                        "-a".to_string(),
                        app.to_string(),
                        dir.to_string_lossy().into_owned(),
                    ],
                    current_dir: None,
                });
            }
            let candidates: &[&str] = if windows {
                &["wt", "powershell", "cmd"]
            } else {
                &["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"]
            };
            let bin = candidates
                .iter()
                .find_map(|b| find_in_path(b, path_env, windows))
                .ok_or_else(|| "No terminal emulator found".to_string())?;
            Ok(EditorLaunch {
                program: bin.to_string_lossy().into_owned(),
                args: Vec::new(),
                current_dir: Some(dir),
            })
        }
        _ => Err(format!("Unknown editor: {editor_id}")),
    }
}

fn spawn_launch(launch: EditorLaunch) -> std::io::Result<()> {
    let mut cmd = launch_command(&launch);
    cmd.args(&launch.args);
    if let Some(dir) = launch.current_dir.as_ref() {
        cmd.current_dir(dir);
    }
    cmd.spawn().map(|_| ())
}

fn launch_command(launch: &EditorLaunch) -> Command {
    #[cfg(windows)]
    {
        let ext = Path::new(&launch.program)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("");
        if ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat") {
            let mut cmd = Command::new("cmd");
            cmd.arg("/C").arg(&launch.program);
            return cmd;
        }
    }
    Command::new(&launch.program)
}

#[tauri::command]
pub async fn detect_editors(
    runtime: State<'_, Arc<DesktopRuntime>>,
) -> Result<Vec<EditorInfo>, String> {
    let path_env = runtime.path_env();
    Ok(detect_installed_editors(
        path_env.as_deref(),
        &runtime.paths.home,
    ))
}

#[tauri::command]
pub async fn open_in_editor(
    runtime: State<'_, Arc<DesktopRuntime>>,
    target_path: String,
    editor_id: String,
) -> Result<bool, String> {
    let file_root = runtime.file_root();
    let target = validate_editor_target(&file_root, &target_path)?;
    let path_env = runtime.path_env();
    let platform = crate::desktop_platform();
    let app_dirs = platform_app_dirs(&runtime.paths.home);
    let launch = build_editor_launch(
        platform,
        editor_id.trim(),
        &target,
        path_env.as_deref(),
        &app_dirs,
    )?;
    spawn_launch(launch).map_err(|e| format!("Could not open editor: {e}"))?;
    Ok(true)
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    runtime: State<'_, Arc<DesktopRuntime>>,
) -> Result<InstallUpdateResult, String> {
    Ok(crate::updater::install_update(&app, runtime.inner()).await)
}

#[tauri::command]
pub async fn toggle_maximize(
    app: AppHandle,
    runtime: State<'_, Arc<DesktopRuntime>>,
) -> Result<bool, String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window is unavailable".to_string())?;
    runtime.toggle_window_maximize(&win)
}

#[tauri::command]
pub async fn is_maximized(
    app: AppHandle,
    runtime: State<'_, Arc<DesktopRuntime>>,
) -> Result<bool, String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window is unavailable".to_string())?;
    Ok(runtime.is_window_maximized(&win))
}

/// Builds the in-app `/preview/<chat>?path=…&line=…` path matching `pathForPreview` in
/// `web/src/util/route.ts`.
pub fn build_preview_next_path(
    chat_id: &str,
    path: &str,
    line: Option<u32>,
) -> Result<String, String> {
    if [chat_id, path]
        .iter()
        .any(|v| v.contains(['\r', '\n', '\0']))
    {
        return Err("Invalid preview target".to_string());
    }
    let chat = chat_id.trim();
    if chat.is_empty() || path.trim().is_empty() {
        return Err("Preview requires a chat and a file path".to_string());
    }
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query.append_pair("path", path);
    if let Some(line) = line.filter(|n| *n > 0) {
        query.append_pair("line", &line.to_string());
    }
    let chat_segment: String = url::form_urlencoded::byte_serialize(chat.as_bytes()).collect();
    Ok(format!("/preview/{chat_segment}?{}", query.finish()))
}

fn preview_window_title(path: &str) -> String {
    let name = Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .unwrap_or(path);
    format!("Preview — {name}")
}

fn next_preview_label(app: &AppHandle) -> String {
    let mut index = 1;
    loop {
        let label = format!("preview-{index}");
        if app.get_webview_window(&label).is_none() {
            return label;
        }
        index += 1;
    }
}

#[tauri::command]
pub async fn open_preview_window(
    app: AppHandle,
    runtime: State<'_, Arc<DesktopRuntime>>,
    chat_id: String,
    path: String,
    line: Option<u32>,
) -> Result<(), String> {
    let next_path = build_preview_next_path(&chat_id, &path, line)?;
    let bootstrap_url = runtime.preview_window_url(&next_path).await?;
    let parsed_url = Url::parse(&bootstrap_url).map_err(|e| format!("Invalid preview URL: {e}"))?;
    let label = next_preview_label(&app);
    let title = preview_window_title(&path);

    let rt_nav = runtime.inner().clone();
    let app_nav = app.clone();
    let app_popup = app.clone();
    let win = WebviewWindowBuilder::new(&app, label, WebviewUrl::External(parsed_url))
        .title(title)
        .inner_size(960.0, 720.0)
        .min_inner_size(480.0, 360.0)
        .initialization_script(crate::build_initialization_script())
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
        })
        .build()
        .map_err(|e| format!("Could not open preview window: {e}"))?;
    let _ = win.set_focus();
    Ok(())
}

#[tauri::command]
pub async fn close_window(window: WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_next_path_matches_web_route_shape() {
        assert_eq!(
            build_preview_next_path("c1", "src/app.ts", Some(12)).unwrap(),
            "/preview/c1?path=src%2Fapp.ts&line=12"
        );
        assert_eq!(
            build_preview_next_path("c1", "docs/a b.md", None).unwrap(),
            "/preview/c1?path=docs%2Fa+b.md"
        );
        assert_eq!(
            build_preview_next_path("c1", "a.ts", Some(0)).unwrap(),
            "/preview/c1?path=a.ts"
        );
        assert!(build_preview_next_path("", "a.ts", None).is_err());
        assert!(build_preview_next_path("c1", "  ", None).is_err());
        assert!(build_preview_next_path("c1", "a.ts\r\n", None).is_err());
    }

    #[test]
    fn preview_window_title_uses_file_name() {
        assert_eq!(preview_window_title("src/app.ts"), "Preview — app.ts");
        assert_eq!(preview_window_title("notes"), "Preview — notes");
    }

    #[test]
    fn external_url_validation_allows_only_http_and_https() {
        assert!(is_allowed_external_url("https://kiro.dev"));
        assert!(is_allowed_external_url("http://127.0.0.1:4319/docs"));
        assert!(is_allowed_external_url("  https://example.com/a?b=1#c  "));

        assert!(!is_allowed_external_url(""));
        assert!(!is_allowed_external_url("   "));
        assert!(!is_allowed_external_url("file:///etc/passwd"));
        assert!(!is_allowed_external_url("javascript:alert(1)"));
        assert!(!is_allowed_external_url(
            "data:text/html,<script>alert(1)</script>"
        ));
        assert!(!is_allowed_external_url("smb://fileserver/share"));
        assert!(!is_allowed_external_url("ftp://example.com/file"));
        assert!(!is_allowed_external_url("mailto:user@example.com"));
        assert!(!is_allowed_external_url("not a url"));
    }

    #[test]
    fn server_info_and_settings_serialize_in_camel_case_without_token() {
        let info = DesktopServerInfo {
            url: "http://127.0.0.1:4319".to_string(),
            lan_url: Some("http://192.168.1.42:4319".to_string()),
            lan_access: true,
            lan_urls: vec!["http://192.168.1.42:4319".to_string()],
            port: 4319,
        };
        let val = serde_json::to_value(&info).unwrap();
        let obj = val.as_object().unwrap();
        assert_eq!(
            obj.get("url"),
            Some(&serde_json::json!("http://127.0.0.1:4319"))
        );
        assert_eq!(
            obj.get("lanUrl"),
            Some(&serde_json::json!("http://192.168.1.42:4319"))
        );
        assert_eq!(obj.get("lanAccess"), Some(&serde_json::json!(true)));
        assert_eq!(obj.get("port"), Some(&serde_json::json!(4319)));
        assert!(!obj.contains_key("token"));
        assert!(!obj.contains_key("lanToken"));

        let snap = DesktopSettingsSnapshot {
            lan_access: false,
            lan_port: 4319,
            lan_urls: vec![],
            open_at_login: true,
            can_set_open_at_login: true,
            app_version: "1.1.0".to_string(),
            confirm_on_quit: true,
            close_to_tray: false,
            notifications: true,
        };
        let snap_val = serde_json::to_value(&snap).unwrap();
        assert_eq!(snap_val["lanAccess"], false);
        assert_eq!(snap_val["lanPort"], 4319);
        assert_eq!(snap_val["openAtLogin"], true);
        assert_eq!(snap_val["canSetOpenAtLogin"], true);
        assert_eq!(snap_val["appVersion"], "1.1.0");
        assert_eq!(snap_val["confirmOnQuit"], true);
        assert_eq!(snap_val["closeToTray"], false);
        assert_eq!(snap_val["notifications"], true);

        let status = NotificationStatus {
            enabled: true,
            permission: "granted".to_string(),
        };
        let status_val = serde_json::to_value(&status).unwrap();
        assert_eq!(status_val["enabled"], true);
        assert_eq!(status_val["permission"], "granted");

        let test_result = TestNotificationResult { ok: false };
        assert_eq!(
            serde_json::to_value(&test_result).unwrap()["ok"],
            serde_json::json!(false)
        );
    }

    #[test]
    fn detects_editors_from_path_and_mac_app_bundles() {
        let dir = tempfile::tempdir().unwrap();
        let bin_dir = dir.path().join("bin");
        std::fs::create_dir_all(&bin_dir).unwrap();
        let code = bin_dir.join("code");
        std::fs::write(&code, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&code, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let apps = dir.path().join("Applications");
        std::fs::create_dir_all(apps.join("Cursor.app")).unwrap();
        std::fs::create_dir_all(apps.join("Terminal.app")).unwrap();
        let path_env = std::env::join_paths([&bin_dir]).unwrap();

        let found = detect_available_editors("darwin", Some(&path_env), &[apps]);
        let ids: Vec<&str> = found.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, vec!["vscode", "cursor", "terminal"]);
        assert!(found.iter().all(|e| e.installed && e.path.is_some()));

        let launch =
            build_editor_launch("darwin", "vscode", dir.path(), Some(&path_env), &[]).unwrap();
        assert_eq!(launch.program, code.to_string_lossy());
        assert_eq!(launch.args, vec![dir.path().to_string_lossy().into_owned()]);

        let mac_launch = build_editor_launch(
            "darwin",
            "cursor",
            dir.path(),
            None,
            &[dir.path().join("Applications")],
        )
        .unwrap();
        assert_eq!(mac_launch.program, "/usr/bin/open");
        assert_eq!(mac_launch.args[1], "Cursor");

        assert!(build_editor_launch("linux", "zed", dir.path(), None, &[]).is_err());
        assert!(build_editor_launch("darwin", "rm", dir.path(), None, &[]).is_err());
    }

    #[test]
    fn validate_editor_target_enforces_file_root_and_symlinks() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        let inside = root.join("src").join("main.rs");
        std::fs::create_dir_all(inside.parent().unwrap()).unwrap();
        std::fs::write(&inside, "fn main() {}").unwrap();
        let outside = dir.path().join("secret.txt");
        std::fs::write(&outside, "nope").unwrap();

        assert_eq!(
            validate_editor_target(&root, inside.to_str().unwrap()).unwrap(),
            std::fs::canonicalize(&inside).unwrap()
        );
        assert!(validate_editor_target(&root, outside.to_str().unwrap()).is_err());
        assert!(validate_editor_target(&root, "relative/path").is_err());
        assert!(validate_editor_target(&root, "").is_err());

        #[cfg(unix)]
        {
            let link = root.join("escape");
            std::os::unix::fs::symlink(&outside, &link).unwrap();
            assert!(validate_editor_target(&root, link.to_str().unwrap()).is_err());
        }
    }
}
