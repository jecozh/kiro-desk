//! Filesystem directory picker and confined absolute file preview/download routes,
//! matching `server/src/routes/fs.ts`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::Json;
use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::header::{CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_TYPE};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use kiro_desk_core::confined_file::{
    DirentKind, RequireKind, absolute_roots, classify_dirent, resolve_absolute_path,
};
use kiro_desk_core::git_branch::read_git_branch_in_dir;
use kiro_desk_core::paths::lexical_resolve;
use serde::{Deserialize, Serialize};
use tokio_util::io::ReaderStream;

use crate::routes::file_preview::send_file_preview;
use crate::routes::{confine_error, json_error};
use crate::state::AppState;

const MAX_DIR_BRANCH_PROBES: usize = 200;

fn is_word_sep(c: char) -> bool {
    c.is_whitespace() || matches!(c, '-' | '_' | '.' | '/')
}

fn find_best_substring(haystack: &str, needle: &str) -> Option<(usize, bool)> {
    let mut first: Option<usize> = None;
    let mut offset = 0;
    while let Some(rel) = haystack[offset..].find(needle) {
        let pos = offset + rel;
        let at_boundary = pos == 0 || haystack[..pos].chars().next_back().is_some_and(is_word_sep);
        if at_boundary {
            return Some((pos, true));
        }
        if first.is_none() {
            first = Some(pos);
        }
        let step = haystack[pos..].chars().next().map_or(1, char::len_utf8);
        offset = pos + step;
    }
    first.map(|pos| (pos, false))
}

/// Scores a directory `name` against `query` in strict tiers:
/// exact (10_000) > prefix (5_000..=6_000) > substring (2_000..=3_300) > fuzzy (1..=1_999).
/// Empty `query` matches everything with score `0`.
pub(crate) fn match_dir_score(query: &str, name: &str) -> Option<u32> {
    if query.is_empty() {
        return Some(0);
    }
    let q = query.to_lowercase();
    let t = name.to_lowercase();
    let q_len = q.chars().count() as u32;
    let t_len = t.chars().count() as u32;

    if t == q {
        return Some(10_000);
    }

    if t.starts_with(&q) {
        let extra = t_len.saturating_sub(q_len).min(1_000);
        return Some(5_000 + (1_000 - extra));
    }

    if let Some((pos, at_boundary)) = find_best_substring(&t, &q) {
        let mut score: u32 = 2_000;
        if at_boundary {
            score += 500;
        }
        let pos_penalty = (t[..pos].chars().count() as u32).min(400);
        let len_penalty = t_len.saturating_sub(q_len).min(400);
        score += (400 - pos_penalty) + (400 - len_penalty);
        return Some(score);
    }

    // Fuzzy subsequence matching (mirrors `web/src/util/fuzzy.ts`).
    let t_chars: Vec<char> = t.chars().collect();
    let mut score: u32 = 0;
    let mut ti: usize = 0;
    let mut prev_match: Option<usize> = None;
    for ch in q.chars() {
        let found = t_chars[ti..]
            .iter()
            .position(|&c| c == ch)
            .map(|i| ti + i)?;
        score = score.saturating_add(1);
        if prev_match.is_some_and(|p| found == p + 1) {
            score = score.saturating_add(3);
        }
        if found == 0 || is_word_sep(t_chars[found - 1]) {
            score = score.saturating_add(2);
        }
        prev_match = Some(found);
        ti = found + 1;
    }

    Some(score.clamp(1, 1_999))
}

#[derive(Debug, Default, Deserialize)]
pub struct DirsQuery {
    #[serde(default)]
    path: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct FsFileQuery {
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    raw: Option<String>,
    #[serde(default)]
    download: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirListing {
    pub dir: String,
    pub entries: Vec<String>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub entry_branches: HashMap<String, String>,
    pub target: String,
    pub target_kind: &'static str,
}

pub async fn list_dirs(
    State(state): State<Arc<AppState>>,
    Query(query): Query<DirsQuery>,
) -> Response {
    let input = query.path.as_deref().unwrap_or("").trim();
    let base = &state.config.default_cwd;

    let ends_with_sep = input.ends_with('/');
    let resolved = if input.is_empty() {
        lexical_resolve(base, Path::new(""))
    } else {
        lexical_resolve(base, Path::new(input))
    };

    let (dir, prefix) = if ends_with_sep || input.is_empty() {
        (resolved.clone(), String::new())
    } else {
        let parent = resolved
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| resolved.clone());
        let pref = resolved
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        (parent, pref)
    };

    let target_kind = match std::fs::metadata(&resolved) {
        Ok(m) if m.is_dir() => "directory",
        Ok(_) => "file",
        Err(_) => "missing",
    };

    let dir_str = dir.to_string_lossy().into_owned();
    let resolved_str = resolved.to_string_lossy().into_owned();

    let listing = match resolve_absolute_path(
        &dir_str,
        &state.config.file_root,
        &state.config.kiro_desk_data_dir,
        RequireKind::Directory,
    ) {
        Ok(r) => r,
        Err(f) if f.status == 403 => return confine_error(f),
        Err(_) => {
            return (
                StatusCode::OK,
                Json(DirListing {
                    dir: dir_str,
                    entries: Vec::new(),
                    entry_branches: HashMap::new(),
                    target: resolved_str,
                    target_kind,
                }),
            )
                .into_response();
        }
    };

    let roots = absolute_roots(&state.config.file_root, &state.config.kiro_desk_data_dir);
    let mut matched: Vec<(String, u32, PathBuf)> = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&listing.real) {
        for item in rd.flatten() {
            let Ok(ft) = item.file_type() else {
                continue;
            };
            let os_name = item.file_name();
            if let Some(target) = classify_dirent(&listing.real, &os_name, &ft, &roots)
                && target.kind == DirentKind::Directory
            {
                let name = os_name.to_string_lossy().into_owned();
                if let Some(score) = match_dir_score(&prefix, &name) {
                    matched.push((name, score, target.real));
                }
            }
        }
    }

    let prefer_non_dotfiles = !prefix.starts_with('.');
    matched.sort_by(|(a_name, a_score, _), (b_name, b_score, _)| {
        if prefer_non_dotfiles {
            let a_dot = a_name.starts_with('.');
            let b_dot = b_name.starts_with('.');
            if a_dot != b_dot {
                return if a_dot {
                    std::cmp::Ordering::Greater
                } else {
                    std::cmp::Ordering::Less
                };
            }
        }
        b_score.cmp(a_score).then_with(|| a_name.cmp(b_name))
    });
    matched.truncate(500);

    let mut entries = Vec::with_capacity(matched.len());
    let mut entry_branches = HashMap::new();
    for (idx, (name, _score, real_path)) in matched.into_iter().enumerate() {
        let entry_path = dir.join(&name).to_string_lossy().into_owned();
        if idx < MAX_DIR_BRANCH_PROBES
            && let Some(branch) = read_git_branch_in_dir(&real_path, Some(&state.config.file_root))
        {
            entry_branches.insert(entry_path.clone(), branch);
        }
        entries.push(entry_path);
    }

    (
        StatusCode::OK,
        Json(DirListing {
            dir: dir_str,
            entries,
            entry_branches,
            target: resolved_str,
            target_kind,
        }),
    )
        .into_response()
}

pub async fn get_fs_file(
    State(state): State<Arc<AppState>>,
    Query(query): Query<FsFileQuery>,
    headers: HeaderMap,
) -> Response {
    let file_path = query.path.as_deref().unwrap_or("").trim();
    if file_path.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "path parameter is required");
    }
    if !Path::new(file_path).is_absolute() {
        return json_error(StatusCode::BAD_REQUEST, "path must be absolute");
    }

    let resolved = match resolve_absolute_path(
        file_path,
        &state.config.file_root,
        &state.config.kiro_desk_data_dir,
        RequireKind::File,
    ) {
        Ok(r) => r,
        Err(f) => return confine_error(f),
    };

    if query.download.as_deref() == Some("1") {
        let filename = resolved
            .real
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("download")
            .replace('"', "");
        let file = match tokio::fs::File::open(&resolved.real).await {
            Ok(f) => f,
            Err(_) => return json_error(StatusCode::NOT_FOUND, "File not found"),
        };
        let stream = ReaderStream::new(file);
        return Response::builder()
            .status(StatusCode::OK)
            .header(CONTENT_TYPE, "application/octet-stream")
            .header(
                CONTENT_DISPOSITION,
                format!("attachment; filename=\"{filename}\""),
            )
            .header(CONTENT_LENGTH, resolved.metadata.len().to_string())
            .body(Body::from_stream(stream))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    send_file_preview(
        &headers,
        query.raw.as_deref(),
        &resolved.real,
        &resolved.metadata,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn match_dir_score_ranks_exact_prefix_substring_fuzzy_and_none() {
        assert_eq!(match_dir_score("", "anything"), Some(0));
        assert_eq!(match_dir_score("xyz", "kiro-desk"), None);

        let exact = match_dir_score("desk", "desk").unwrap();
        let prefix_short = match_dir_score("desk", "desk-app").unwrap();
        let prefix_long = match_dir_score("desk", "desk-application-ui").unwrap();
        let sub_boundary = match_dir_score("desk", "kiro-desk").unwrap();
        let sub_mid = match_dir_score("desk", "myredesk").unwrap();
        let fuzzy = match_dir_score("desk", "d_e_s_k").unwrap();

        assert!(exact > prefix_short);
        assert!(prefix_short > prefix_long);
        assert!(prefix_long > sub_boundary);
        assert!(sub_boundary > sub_mid);
        assert!(sub_mid > fuzzy);
        assert!(fuzzy >= 1);

        // Case-insensitive + acronym fuzzy matching
        assert!(match_dir_score("KD", "kiro-desk").is_some());
        assert!(
            match_dir_score("kd", "kiro-desk").unwrap() > match_dir_score("kd", "xkxyd").unwrap()
        );
    }
}
