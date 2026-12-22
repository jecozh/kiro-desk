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

fn main() {
    let attributes = tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS));
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
