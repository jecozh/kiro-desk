//! Workspace file tree, BFS file index, download, and preview routes,
//! matching `server/src/routes/workspace.ts`.

use std::collections::{HashSet, VecDeque};
use std::path::{Path as StdPath, PathBuf};
use std::sync::Arc;

use axum::Json;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::header::{CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_TYPE};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, SecondsFormat, Utc};
use kiro_desk_core::confined_file::{
    DirentKind, RequireKind, classify_dirent, real_confine_to_root, resolve_chat_path,
    workspace_not_found,
};
use serde::{Deserialize, Serialize};
use tokio_util::io::ReaderStream;

use crate::routes::file_preview::send_file_preview;
use crate::routes::{confine_error, json_error};
use crate::state::AppState;
use crate::util::filekind::mime_for_ext;
use crate::util::kiro_cli::parse_front_matter;

const MAX_DOWNLOAD_BYTES: u64 = 100 * 1024 * 1024;
const MAX_WORKFLOW_DOC_BYTES: u64 = 512 * 1024;
const MAX_DESCRIPTION_CHARS: usize = 140;
const IGNORED_DIRS: &[&str] = &[".git", "node_modules", "dist", ".worktrees"];
const MAX_FILE_INDEX_DEPTH: usize = 6;
const MAX_FILE_INDEX_VISITED: usize = 2000;
const DEFAULT_FILE_INDEX_LIMIT: usize = 500;

#[derive(Debug, Default, Deserialize)]
pub struct PathQuery {
    #[serde(default)]
    path: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct PreviewQuery {
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    raw: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct FilesQuery {
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    limit: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    #[serde(rename = "type")]
    pub entry_type: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeResponse {
    pub cwd: String,
    pub relative_to: String,
    pub entries: Vec<FileEntry>,
}

#[derive(Debug, Serialize)]
pub struct WorkspaceFileListResponse {
    pub files: Vec<String>,
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowEntry {
    pub name: String,
    pub description: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relative_path: Option<String>,
    pub source: &'static str,
    pub kind: &'static str,
}

#[derive(Debug, Serialize)]
pub struct WorkflowListResponse {
    pub workflows: Vec<WorkflowEntry>,
}

fn rfc5987_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn ascii_safe_filename(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect()
}

pub async fn get_tree(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(query): Query<PathQuery>,
) -> Response {
    let cwd = match state.manager.get_chat_cwd(&id).await {
        Ok(c) => c,
        Err(_) => return json_error(StatusCode::NOT_FOUND, "Chat not found"),
    };
    let resolved = match resolve_chat_path(
        &cwd,
        &state.config.file_root,
        query.path.as_deref(),
        RequireKind::Directory,
    ) {
        Ok(r) => r,
        Err(f) => return confine_error(f),
    };

    let read_dir = match std::fs::read_dir(&resolved.real) {
        Ok(rd) => rd,
        Err(_) => return confine_error(workspace_not_found(&resolved.cwd)),
    };

    let real_roots = [state.config.file_root.clone()];
    let mut entries = Vec::new();
    for item in read_dir.flatten() {
        let Ok(ft) = item.file_type() else {
            continue;
        };
        let os_name = item.file_name();
        let Some(target) = classify_dirent(&resolved.real, &os_name, &ft, &real_roots) else {
            continue;
        };
        let name = os_name.to_string_lossy().into_owned();
        let entry_rel = if resolved.relative.is_empty() {
            name.clone()
        } else {
            format!("{}/{name}", resolved.relative)
        };

        match target.kind {
            DirentKind::Directory => {
                entries.push(FileEntry {
                    name,
                    path: entry_rel,
                    entry_type: "directory",
                    size: None,
                    modified_at: None,
                });
            }
            DirentKind::File => {
                if let Ok(meta) = std::fs::metadata(&target.real) {
                    let modified_at = meta.modified().ok().map(|t| {
                        let dt: DateTime<Utc> = t.into();
                        dt.to_rfc3339_opts(SecondsFormat::Millis, true)
                    });
                    entries.push(FileEntry {
                        name,
                        path: entry_rel,
                        entry_type: "file",
                        size: Some(meta.len()),
                        modified_at,
                    });
                }
            }
        }
    }

    entries.sort_by(|a, b| {
        if a.entry_type != b.entry_type {
            if a.entry_type == "directory" {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            }
        } else {
            a.name.cmp(&b.name)
        }
    });

    (
        StatusCode::OK,
        Json(TreeResponse {
            cwd: resolved.cwd.to_string_lossy().into_owned(),
            relative_to: resolved.relative,
            entries,
        }),
    )
        .into_response()
}

pub async fn list_workspace_files(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(query): Query<FilesQuery>,
) -> Response {
    let cwd = match state.manager.get_chat_cwd(&id).await {
        Ok(c) => c,
        Err(_) => return json_error(StatusCode::NOT_FOUND, "Chat not found"),
    };
    let resolved = match resolve_chat_path(
        &cwd,
        &state.config.file_root,
        Some(""),
        RequireKind::Directory,
    ) {
        Ok(r) => r,
        Err(f) => return confine_error(f),
    };

    let filter = query.q.as_deref().unwrap_or("").trim().to_lowercase();
    let limit = query
        .limit
        .as_deref()
        .and_then(|s| s.parse::<usize>().ok())
        .map(|n| n.clamp(1, MAX_FILE_INDEX_VISITED))
        .unwrap_or(DEFAULT_FILE_INDEX_LIMIT);

    let real_roots = [state.config.file_root.clone()];
    let mut files = Vec::new();
    let mut truncated = false;
    let mut visited = 0usize;
    let mut seen_dirs: HashSet<PathBuf> = HashSet::new();
    seen_dirs.insert(resolved.real.clone());
    let mut queue: VecDeque<(PathBuf, String, usize)> = VecDeque::new();
    queue.push_back((resolved.real.clone(), String::new(), 0));

    while let Some((real_dir, rel_dir, depth)) = queue.pop_front() {
        let read_dir = match std::fs::read_dir(&real_dir) {
            Ok(rd) => rd,
            Err(_) => {
                if depth == 0 {
                    return confine_error(workspace_not_found(&resolved.cwd));
                }
                continue;
            }
        };

        let mut dirents: Vec<_> = read_dir.flatten().collect();
        dirents.sort_by_key(|d| d.file_name());

        for d in dirents {
            if visited >= MAX_FILE_INDEX_VISITED {
                truncated = true;
                break;
            }
            visited += 1;

            let Ok(ft) = d.file_type() else {
                continue;
            };
            let os_name = d.file_name();
            let name = os_name.to_string_lossy().into_owned();
            if ft.is_dir() && IGNORED_DIRS.contains(&name.as_str()) {
                continue;
            }

            let Some(target) = classify_dirent(&real_dir, &os_name, &ft, &real_roots) else {
                continue;
            };

            let rel_path = if rel_dir.is_empty() {
                name.clone()
            } else {
                format!("{rel_dir}/{name}")
            };

            if target.kind == DirentKind::Directory {
                if IGNORED_DIRS.contains(&name.as_str()) {
                    continue;
                }
                if depth < MAX_FILE_INDEX_DEPTH && seen_dirs.insert(target.real.clone()) {
                    queue.push_back((target.real, rel_path, depth + 1));
                }
                continue;
            }

            if filter.is_empty() || rel_path.to_lowercase().contains(&filter) {
                if files.len() >= limit {
                    truncated = true;
                    break;
                }
                files.push(rel_path);
            }
        }
        if truncated {
            break;
        }
    }

    (
        StatusCode::OK,
        Json(WorkspaceFileListResponse { files, truncated }),
    )
        .into_response()
}

pub async fn download_file(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(query): Query<PathQuery>,
) -> Response {
    let cwd = match state.manager.get_chat_cwd(&id).await {
        Ok(c) => c,
        Err(_) => return json_error(StatusCode::NOT_FOUND, "Chat not found"),
    };
    let resolved = match resolve_chat_path(
        &cwd,
        &state.config.file_root,
        query.path.as_deref(),
        RequireKind::File,
    ) {
        Ok(r) => r,
        Err(f) => return confine_error(f),
    };

    let size = resolved.metadata.len();
    if size > MAX_DOWNLOAD_BYTES {
        return json_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!(
                "File too large ({:.1} MB, max 100 MB)",
                (size as f64) / (1024.0 * 1024.0)
            ),
        );
    }

    let ext = resolved
        .real
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{e}"))
        .unwrap_or_default();
    let filename = resolved
        .real
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("download");
    let ascii = ascii_safe_filename(filename);
    let encoded = rfc5987_encode(filename);

    let file = match tokio::fs::File::open(&resolved.real).await {
        Ok(f) => f,
        Err(_) => return json_error(StatusCode::NOT_FOUND, "File not found"),
    };
    let stream = ReaderStream::new(file);

    Response::builder()
        .status(StatusCode::OK)
        .header(CONTENT_TYPE, mime_for_ext(&ext))
        .header(
            CONTENT_DISPOSITION,
            format!("attachment; filename=\"{ascii}\"; filename*=UTF-8''{encoded}"),
        )
        .header(CONTENT_LENGTH, size.to_string())
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

pub async fn preview_file(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(query): Query<PreviewQuery>,
    headers: HeaderMap,
) -> Response {
    let cwd = match state.manager.get_chat_cwd(&id).await {
        Ok(c) => c,
        Err(_) => return json_error(StatusCode::NOT_FOUND, "Chat not found"),
    };
    let resolved = match resolve_chat_path(
        &cwd,
        &state.config.file_root,
        query.path.as_deref(),
        RequireKind::File,
    ) {
        Ok(r) => r,
        Err(f) => return confine_error(f),
    };

    send_file_preview(
        &headers,
        query.raw.as_deref(),
        &resolved.real,
        &resolved.metadata,
    )
    .await
}

fn strip_front_matter(text: &str) -> &str {
    let Some(rest) = text
        .strip_prefix("---\n")
        .or_else(|| text.strip_prefix("---\r\n"))
    else {
        return text;
    };
    let mut offset = 0usize;
    for line in rest.split_inclusive('\n') {
        offset += line.len();
        if line.trim_end() == "---" {
            return &rest[offset..];
        }
    }
    text
}

fn extract_fallback_description(text: &str) -> String {
    let body = strip_front_matter(text);
    for raw in body.lines() {
        let trimmed = raw.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("<!--")
            || trimmed.starts_with("```")
            || trimmed.chars().all(|c| matches!(c, '-' | '*' | '_' | '='))
        {
            continue;
        }
        let cleaned = trimmed.trim_start_matches('#').trim();
        if cleaned.is_empty() {
            continue;
        }
        let mut chars = cleaned.chars();
        let taken: String = chars.by_ref().take(MAX_DESCRIPTION_CHARS).collect();
        if chars.next().is_some() {
            return format!("{}...", taken.trim_end());
        }
        return taken;
    }
    String::new()
}

fn read_workflow_doc(path: &StdPath) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_WORKFLOW_DOC_BYTES {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

fn build_workflow_entry(
    file_path: &StdPath,
    fallback_name: &str,
    relative_path: Option<String>,
    source: &'static str,
    kind: &'static str,
) -> Option<WorkflowEntry> {
    let text = read_workflow_doc(file_path)?;
    let meta = parse_front_matter(&text);
    let name = meta
        .get("name")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_name)
        .to_string();
    let description = meta
        .get("description")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| extract_fallback_description(&text));
    Some(WorkflowEntry {
        name,
        description,
        path: file_path.to_string_lossy().into_owned(),
        relative_path,
        source,
        kind,
    })
}

fn scan_markdown_dir(
    dir: &StdPath,
    file_root: Option<&StdPath>,
    rel_prefix: Option<&str>,
    source: &'static str,
    out: &mut Vec<WorkflowEntry>,
    seen: &mut HashSet<(&'static str, String)>,
) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return;
    };
    let mut names: Vec<String> = read_dir
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|name| name.ends_with(".md"))
        .collect();
    names.sort();

    for file_name in names {
        let candidate = dir.join(&file_name);
        let target = match file_root {
            Some(root) => match real_confine_to_root(root, &candidate) {
                Some(real) => real,
                None => continue,
            },
            None => candidate,
        };
        let stem = file_name.strip_suffix(".md").unwrap_or(&file_name);
        let rel_path = rel_prefix.map(|p| format!("{p}/{file_name}"));
        if let Some(entry) = build_workflow_entry(&target, stem, rel_path, source, "workflow")
            && seen.insert((entry.kind, entry.name.to_lowercase()))
        {
            out.push(entry);
        }
    }
}

fn scan_project_skills_dir(
    dir: &StdPath,
    file_root: &StdPath,
    rel_prefix: &str,
    out: &mut Vec<WorkflowEntry>,
    seen: &mut HashSet<(&'static str, String)>,
) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return;
    };
    let mut names: Vec<String> = read_dir
        .filter_map(|e| e.ok())
        .filter(|e| {
            e.file_type()
                .map(|ft| ft.is_dir() || ft.is_symlink())
                .unwrap_or(false)
        })
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();

    for skill_dir in names {
        let candidate = dir.join(&skill_dir).join("SKILL.md");
        let Some(real) = real_confine_to_root(file_root, &candidate) else {
            continue;
        };
        let rel_path = Some(format!("{rel_prefix}/{skill_dir}/SKILL.md"));
        if let Some(entry) =
            build_workflow_entry(&real, &skill_dir, rel_path, "project-skill", "skill")
            && seen.insert((entry.kind, entry.name.to_lowercase()))
        {
            out.push(entry);
        }
    }
}

pub async fn list_workflows(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Response {
    let cwd = match state.manager.get_chat_cwd(&id).await {
        Ok(c) => c,
        Err(_) => return json_error(StatusCode::NOT_FOUND, "Chat not found"),
    };
    let resolved = match resolve_chat_path(
        &cwd,
        &state.config.file_root,
        Some(""),
        RequireKind::Directory,
    ) {
        Ok(r) => r,
        Err(f) => return confine_error(f),
    };

    let mut workflows = Vec::new();
    let mut seen: HashSet<(&'static str, String)> = HashSet::new();
    let file_root = &state.config.file_root;

    // 1. Project-local prompts, workflows, and skills (confined to file_root)
    scan_markdown_dir(
        &resolved.real.join(".kiro/prompts"),
        Some(file_root),
        Some(".kiro/prompts"),
        "project-prompt",
        &mut workflows,
        &mut seen,
    );
    scan_markdown_dir(
        &resolved.real.join(".kiro/workflows"),
        Some(file_root),
        Some(".kiro/workflows"),
        "project-workflow",
        &mut workflows,
        &mut seen,
    );
    scan_markdown_dir(
        &resolved.real.join(".agents/workflows"),
        Some(file_root),
        Some(".agents/workflows"),
        "project-workflow",
        &mut workflows,
        &mut seen,
    );
    scan_project_skills_dir(
        &resolved.real.join(".kiro/skills"),
        file_root,
        ".kiro/skills",
        &mut workflows,
        &mut seen,
    );
    scan_project_skills_dir(
        &resolved.real.join(".agents/skills"),
        file_root,
        ".agents/skills",
        &mut workflows,
        &mut seen,
    );

    // 2. Global prompts, workflows, and skills under kiro_home
    let kiro_home = state.kiro_cli.kiro_home();
    scan_markdown_dir(
        &kiro_home.join("prompts"),
        None,
        None,
        "global-prompt",
        &mut workflows,
        &mut seen,
    );
    scan_markdown_dir(
        &kiro_home.join("workflows"),
        None,
        None,
        "global-workflow",
        &mut workflows,
        &mut seen,
    );
    for skill in state.kiro_cli.list_skills() {
        let description = if skill.description.trim().is_empty() {
            read_workflow_doc(StdPath::new(&skill.path))
                .map(|text| extract_fallback_description(&text))
                .unwrap_or_default()
        } else {
            skill.description
        };
        if seen.insert(("skill", skill.name.to_lowercase())) {
            workflows.push(WorkflowEntry {
                name: skill.name,
                description,
                path: skill.path,
                relative_path: None,
                source: "global-skill",
                kind: "skill",
            });
        }
    }

    workflows.sort_by(|a, b| {
        let a_kind = if a.kind == "workflow" { 0u8 } else { 1u8 };
        let b_kind = if b.kind == "workflow" { 0u8 } else { 1u8 };
        let a_scope = if a.source.starts_with("project-") {
            0u8
        } else {
            1u8
        };
        let b_scope = if b.source.starts_with("project-") {
            0u8
        } else {
            1u8
        };
        a_kind
            .cmp(&b_kind)
            .then_with(|| a_scope.cmp(&b_scope))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });

    (StatusCode::OK, Json(WorkflowListResponse { workflows })).into_response()
}
