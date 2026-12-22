//! Auto-updater integration (`tauri-plugin-updater`) with graceful GitHub Releases fallback.
//!
//! When `plugins.updater.pubkey` is configured in `tauri.conf.json`, checks and installs
//! cryptographically signed updates directly from GitHub Releases (`latest.json`) and
//! restarts the app via `tauri-plugin-process`. When no signing key is configured yet
//! (unsigned builds), falls back to querying the GitHub Releases API so users still see
//! available updates and can open the release download page in one click.

use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;

use crate::DesktopRuntime;
use crate::commands::is_allowed_external_url;

pub const GITHUB_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/luandnh/kiro-desk/releases/latest";
pub const GITHUB_RELEASES_PAGE: &str = "https://github.com/luandnh/kiro-desk/releases/latest";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub available: bool,
    pub current_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_url: Option<String>,
    pub can_auto_install: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallUpdateResult {
    pub ok: bool,
    pub installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Parses a `v?MAJOR.MINOR.PATCH` version string into a comparable 3-tuple.
pub fn parse_semver_triple(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

/// Returns `true` when `candidate` is strictly newer than `current` (semver major.minor.patch).
pub fn is_newer_version(current: &str, candidate: &str) -> bool {
    match (parse_semver_triple(current), parse_semver_triple(candidate)) {
        (Some(cur), Some(cand)) => cand > cur,
        _ => false,
    }
}

fn has_configured_pubkey(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|v| v.as_str())
        .is_some_and(|s| !s.trim().is_empty())
}

#[derive(Debug, Deserialize)]
struct GithubReleasePayload {
    tag_name: String,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    body: Option<String>,
}

async fn check_github_release_fallback(current_version: &str) -> UpdateCheckResult {
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent(format!("kiro-desk/{current_version}"))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return UpdateCheckResult {
                available: false,
                current_version: current_version.to_string(),
                latest_version: None,
                notes: None,
                release_url: Some(GITHUB_RELEASES_PAGE.to_string()),
                can_auto_install: false,
                error: Some(format!("HTTP client error: {e}")),
            };
        }
    };

    let resp = match client
        .get(GITHUB_LATEST_RELEASE_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return UpdateCheckResult {
                available: false,
                current_version: current_version.to_string(),
                latest_version: None,
                notes: None,
                release_url: Some(GITHUB_RELEASES_PAGE.to_string()),
                can_auto_install: false,
                error: Some(format!("Could not reach GitHub Releases: {e}")),
            };
        }
    };

    if !resp.status().is_success() {
        return UpdateCheckResult {
            available: false,
            current_version: current_version.to_string(),
            latest_version: None,
            notes: None,
            release_url: Some(GITHUB_RELEASES_PAGE.to_string()),
            can_auto_install: false,
            error: Some(format!("GitHub API returned HTTP {}", resp.status())),
        };
    }

    let body_text = match resp.text().await {
        Ok(t) => t,
        Err(e) => {
            return UpdateCheckResult {
                available: false,
                current_version: current_version.to_string(),
                latest_version: None,
                notes: None,
                release_url: Some(GITHUB_RELEASES_PAGE.to_string()),
                can_auto_install: false,
                error: Some(format!("Could not read release metadata: {e}")),
            };
        }
    };

    let payload: GithubReleasePayload = match serde_json::from_str(&body_text) {
        Ok(p) => p,
        Err(e) => {
            return UpdateCheckResult {
                available: false,
                current_version: current_version.to_string(),
                latest_version: None,
                notes: None,
                release_url: Some(GITHUB_RELEASES_PAGE.to_string()),
                can_auto_install: false,
                error: Some(format!("Invalid release metadata: {e}")),
            };
        }
    };

    let latest = payload
        .tag_name
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    let release_url = payload
        .html_url
        .filter(|u| is_allowed_external_url(u))
        .unwrap_or_else(|| GITHUB_RELEASES_PAGE.to_string());
    let available = is_newer_version(current_version, &latest);

    UpdateCheckResult {
        available,
        current_version: current_version.to_string(),
        latest_version: Some(latest),
        notes: payload.body.map(|b| b.trim().to_string()),
        release_url: Some(release_url),
        can_auto_install: false,
        error: None,
    }
}

/// A quiet check masks failures as "no update" so background startup checks stay silent.
pub fn apply_quiet(result: UpdateCheckResult, quiet: bool) -> UpdateCheckResult {
    if quiet && result.error.is_some() {
        UpdateCheckResult {
            available: false,
            error: None,
            ..result
        }
    } else {
        result
    }
}

/// Checks for an update using `tauri-plugin-updater` when signed updates are configured,
/// falling back to the GitHub Releases API on unsigned builds.
pub async fn check_for_update(app: &AppHandle) -> UpdateCheckResult {
    check_for_update_with(app, false).await
}

pub async fn check_for_update_with(app: &AppHandle, quiet: bool) -> UpdateCheckResult {
    apply_quiet(check_for_update_inner(app).await, quiet)
}

async fn check_for_update_inner(app: &AppHandle) -> UpdateCheckResult {
    let current_version = app.package_info().version.to_string();

    if has_configured_pubkey(app) {
        match app.updater() {
            Ok(updater) => match updater.check().await {
                Ok(Some(update)) => {
                    return UpdateCheckResult {
                        available: true,
                        current_version,
                        latest_version: Some(update.version.clone()),
                        notes: update.body.clone(),
                        release_url: Some(format!(
                            "https://github.com/luandnh/kiro-desk/releases/tag/v{}",
                            update.version
                        )),
                        can_auto_install: true,
                        error: None,
                    };
                }
                Ok(None) => {
                    return UpdateCheckResult {
                        available: false,
                        current_version: current_version.clone(),
                        latest_version: Some(current_version),
                        notes: None,
                        release_url: Some(GITHUB_RELEASES_PAGE.to_string()),
                        can_auto_install: true,
                        error: None,
                    };
                }
                Err(e) => {
                    return UpdateCheckResult {
                        available: false,
                        current_version,
                        latest_version: None,
                        notes: None,
                        release_url: Some(GITHUB_RELEASES_PAGE.to_string()),
                        can_auto_install: true,
                        error: Some(format!("Update check failed: {e}")),
                    };
                }
            },
            Err(e) => {
                return UpdateCheckResult {
                    available: false,
                    current_version,
                    latest_version: None,
                    notes: None,
                    release_url: Some(GITHUB_RELEASES_PAGE.to_string()),
                    can_auto_install: false,
                    error: Some(format!("Updater unavailable: {e}")),
                };
            }
        }
    }

    check_github_release_fallback(&current_version).await
}

/// Downloads and installs a signed update via `tauri-plugin-updater` and restarts the app.
/// On unsigned builds, opens the latest GitHub Release page in the system browser.
pub async fn install_update(app: &AppHandle, runtime: &Arc<DesktopRuntime>) -> InstallUpdateResult {
    if !has_configured_pubkey(app) {
        let _ = app.opener().open_url(GITHUB_RELEASES_PAGE, None::<&str>);
        return InstallUpdateResult {
            ok: true,
            installed: false,
            error: None,
        };
    }

    let updater = match app.updater() {
        Ok(u) => u,
        Err(e) => {
            return InstallUpdateResult {
                ok: false,
                installed: false,
                error: Some(format!("Updater unavailable: {e}")),
            };
        }
    };

    let update = match updater.check().await {
        Ok(Some(u)) => u,
        Ok(None) => {
            return InstallUpdateResult {
                ok: true,
                installed: false,
                error: None,
            };
        }
        Err(e) => {
            return InstallUpdateResult {
                ok: false,
                installed: false,
                error: Some(format!("Update check failed: {e}")),
            };
        }
    };

    if let Err(e) = update.download_and_install(|_, _| {}, || {}).await {
        return InstallUpdateResult {
            ok: false,
            installed: false,
            error: Some(format!("Update installation failed: {e}")),
        };
    }

    runtime.shutdown().await;
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_parsing_and_comparison() {
        assert_eq!(parse_semver_triple("1.2.1"), Some((1, 2, 1)));
        assert_eq!(parse_semver_triple("v1.2.1"), Some((1, 2, 1)));
        assert_eq!(parse_semver_triple("v2.0.0-rc.1"), Some((2, 0, 0)));
        assert_eq!(parse_semver_triple("invalid"), None);
        assert_eq!(parse_semver_triple("1.2"), None);

        assert!(is_newer_version("1.2.0", "1.2.1"));
        assert!(is_newer_version("1.2.1", "v1.3.0"));
        assert!(is_newer_version("1.9.9", "2.0.0"));
        assert!(!is_newer_version("1.2.1", "1.2.1"));
        assert!(!is_newer_version("1.2.1", "1.2.0"));
        assert!(!is_newer_version("1.2.1", "invalid"));
    }

    #[test]
    fn update_check_result_serializes_in_camel_case() {
        let res = UpdateCheckResult {
            available: true,
            current_version: "1.2.1".to_string(),
            latest_version: Some("1.3.0".to_string()),
            notes: Some("Release notes".to_string()),
            release_url: Some(
                "https://github.com/luandnh/kiro-desk/releases/tag/v1.3.0".to_string(),
            ),
            can_auto_install: false,
            error: None,
        };
        let v = serde_json::to_value(&res).unwrap();
        assert_eq!(v["available"], true);
        assert_eq!(v["currentVersion"], "1.2.1");
        assert_eq!(v["latestVersion"], "1.3.0");
        assert_eq!(v["canAutoInstall"], false);
        assert!(v.get("error").is_none());
    }

    #[test]
    fn quiet_check_masks_errors_but_keeps_available_results() {
        let failed = UpdateCheckResult {
            available: true,
            current_version: "1.2.1".to_string(),
            latest_version: None,
            notes: None,
            release_url: None,
            can_auto_install: false,
            error: Some("network down".to_string()),
        };
        let quiet = apply_quiet(failed, true);
        assert!(!quiet.available);
        assert!(quiet.error.is_none());

        let ok = UpdateCheckResult {
            available: true,
            current_version: "1.2.1".to_string(),
            latest_version: Some("1.3.0".to_string()),
            notes: None,
            release_url: None,
            can_auto_install: true,
            error: None,
        };
        assert_eq!(apply_quiet(ok.clone(), true), ok);
    }
}
