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
use bytes::Bytes;
use chrono::{DateTime, SecondsFormat, Utc};
use kiro_desk_core::confined_file::{
    ConfineFailure, DirentKind, RequireKind, classify_dirent, confine_to_root,
    real_confine_ancestor, real_confine_to_root, resolve_chat_path, workspace_not_found,
};
use kiro_desk_core::paths::lexical_resolve_cwd;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio_util::io::ReaderStream;

use crate::routes::file_preview::send_file_preview;
use crate::routes::{confine_error, json_error, ok_json, parse_optional_json};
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
    pub directories: Vec<String>,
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
    let Some(index) = index_workspace_files(&resolved.real, &real_roots, &filter, limit) else {
        return confine_error(workspace_not_found(&resolved.cwd));
    };

    (
        StatusCode::OK,
        Json(WorkspaceFileListResponse {
            files: index.files,
            directories: index.directories,
            truncated: index.truncated,
        }),
    )
        .into_response()
}

struct WorkspaceIndex {
    files: Vec<String>,
    directories: Vec<String>,
    truncated: bool,
}

/// BFS over the chat workspace. Files and directories are capped separately so directory
/// results never change which files come back.
fn index_workspace_files(
    root_real: &StdPath,
    real_roots: &[PathBuf],
    filter: &str,
    limit: usize,
) -> Option<WorkspaceIndex> {
    let mut files = Vec::new();
    let mut directories = Vec::new();
    let mut truncated = false;
    let mut stop = false;
    let mut visited = 0usize;
    let mut seen_dirs: HashSet<PathBuf> = HashSet::new();
    seen_dirs.insert(root_real.to_path_buf());
    let mut queue: VecDeque<(PathBuf, String, usize)> = VecDeque::new();
    queue.push_back((root_real.to_path_buf(), String::new(), 0));

    while let Some((real_dir, rel_dir, depth)) = queue.pop_front() {
        let read_dir = match std::fs::read_dir(&real_dir) {
            Ok(rd) => rd,
            Err(_) => {
                if depth == 0 {
                    return None;
                }
                continue;
            }
        };

        let mut dirents: Vec<_> = read_dir.flatten().collect();
        dirents.sort_by_key(|d| d.file_name());

        for d in dirents {
            if visited >= MAX_FILE_INDEX_VISITED {
                truncated = true;
                stop = true;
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

            let Some(target) = classify_dirent(&real_dir, &os_name, &ft, real_roots) else {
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
                if filter.is_empty() || rel_path.to_lowercase().contains(filter) {
                    if directories.len() >= limit {
                        truncated = true;
                    } else {
                        directories.push(rel_path.clone());
                    }
                }
                if depth < MAX_FILE_INDEX_DEPTH && seen_dirs.insert(target.real.clone()) {
                    queue.push_back((target.real, rel_path, depth + 1));
                }
                continue;
            }

            if filter.is_empty() || rel_path.to_lowercase().contains(filter) {
                if files.len() >= limit {
                    truncated = true;
                    stop = true;
                    break;
                }
                files.push(rel_path);
            }
        }
        if stop {
            break;
        }
    }

    Some(WorkspaceIndex {
        files,
        directories,
        truncated,
    })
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

// -----------------------------------------------------------------------------
// Confined workspace filesystem mutations
// -----------------------------------------------------------------------------

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FsCreateBody {
    #[serde(default)]
    parent_path: Option<String>,
    #[serde(default)]
    name: String,
    #[serde(default)]
    kind: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FsRenameBody {
    #[serde(default)]
    path: String,
    #[serde(default)]
    new_name: String,
}

#[derive(Debug, Default, Deserialize)]
pub struct FsDeleteBody {
    #[serde(default)]
    path: String,
}

fn validate_segment(name: &str) -> Result<(), ConfineFailure> {
    if name.trim().is_empty()
        || name == "."
        || name == ".."
        || name.contains("..")
        || name.contains('/')
        || name.contains('\\')
        || name.contains('\0')
    {
        return Err(ConfineFailure::new(400, "Invalid file name"));
    }
    Ok(())
}

fn fs_io_error(err: std::io::Error, fallback: &str) -> Response {
    match err.kind() {
        std::io::ErrorKind::NotFound => json_error(StatusCode::NOT_FOUND, "File not found"),
        std::io::ErrorKind::AlreadyExists => json_error(StatusCode::CONFLICT, "Already exists"),
        std::io::ErrorKind::PermissionDenied => {
            json_error(StatusCode::FORBIDDEN, "Permission denied")
        }
        _ => json_error(StatusCode::BAD_REQUEST, fallback),
    }
}

/// Resolves a mutation source relative to `cwd`, rejecting traversal (400), workspace
/// root targets (400), missing paths (404), and symlinks resolving outside `file_root` (403).
fn resolve_mutation_source(
    cwd: &StdPath,
    file_root: &StdPath,
    rel: &str,
) -> Result<(PathBuf, std::fs::Metadata), ConfineFailure> {
    if rel.is_empty() || rel.contains('\0') {
        return Err(ConfineFailure::new(400, "path parameter is required"));
    }
    let Some(lexical) = confine_to_root(cwd, rel) else {
        return Err(ConfineFailure::new(400, "Invalid path"));
    };
    if lexical == lexical_resolve_cwd(cwd) {
        return Err(ConfineFailure::new(400, "Cannot modify the workspace root"));
    }
    let meta = match std::fs::symlink_metadata(&lexical) {
        Ok(m) => m,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(ConfineFailure::new(404, "File not found"));
        }
        Err(_) => return Err(ConfineFailure::new(400, "Invalid path")),
    };
    let Some(real) = real_confine_to_root(file_root, &lexical) else {
        return Err(ConfineFailure::new(403, "Path outside allowed root"));
    };
    if let Ok(real_cwd) = std::fs::canonicalize(cwd)
        && real == real_cwd
    {
        return Err(ConfineFailure::new(400, "Cannot modify the workspace root"));
    }
    Ok((lexical, meta))
}

#[allow(clippy::too_many_arguments)]
fn resolve_workspace_dir(
    cwd: &StdPath,
    file_root: &StdPath,
    input: &str,
) -> Result<(PathBuf, String), ConfineFailure> {
    let relative = input
        .trim_start_matches('/')
        .trim_end_matches('/')
        .to_string();
    let Some(lexical) = confine_to_root(cwd, &relative) else {
        return Err(ConfineFailure::new(400, "Invalid path"));
    };
    match std::fs::symlink_metadata(&lexical) {
        Ok(_) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(ConfineFailure::new(404, "Directory not found"));
        }
        Err(_) => return Err(ConfineFailure::new(400, "Invalid path")),
    }
    let Some(real) = real_confine_to_root(file_root, &lexical) else {
        return Err(ConfineFailure::new(403, "Path outside allowed root"));
    };
    if !std::fs::metadata(&real).is_ok_and(|m| m.is_dir()) {
        return Err(ConfineFailure::new(404, "Directory not found"));
    }
    Ok((real, relative))
}

pub async fn create_fs_entry(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    body: Bytes,
) -> Response {
    let cwd = match state.manager.get_chat_cwd(&id).await {
        Ok(c) => c,
        Err(_) => return json_error(StatusCode::NOT_FOUND, "Chat not found"),
    };
    let req: FsCreateBody = match parse_optional_json(&body) {
        Ok(r) => r,
        Err(resp) => return resp,
    };
    if req.kind != "file" && req.kind != "directory" {
        return json_error(
            StatusCode::BAD_REQUEST,
            "kind must be 'file' or 'directory'",
        );
    }
    if let Err(failure) = validate_segment(&req.name) {
        return confine_error(failure);
    }
    let parent_input = req.parent_path.as_deref().unwrap_or("");
    let (parent_real, parent_rel) =
        match resolve_workspace_dir(&cwd, &state.config.file_root, parent_input) {
            Ok(p) => p,
            Err(f) => return confine_error(f),
        };
    let dest = parent_real.join(&req.name);
    if !real_confine_ancestor(&state.config.file_root, &dest) {
        return json_error(StatusCode::FORBIDDEN, "Path outside allowed root");
    }
    if std::fs::symlink_metadata(&dest).is_ok() {
        return json_error(StatusCode::CONFLICT, "Already exists");
    }
    let result = if req.kind == "file" {
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&dest)
            .map(|_| ())
    } else {
        std::fs::create_dir(&dest)
    };
    if let Err(err) = result {
        return fs_io_error(err, "Could not create entry");
    }
    let rel_path = if parent_rel.is_empty() {
        req.name
    } else {
        format!("{parent_rel}/{}", req.name)
    };
    (
        StatusCode::OK,
        Json(json!({ "ok": true, "path": rel_path })),
    )
        .into_response()
}

pub async fn rename_fs_entry(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    body: Bytes,
) -> Response {
    let cwd = match state.manager.get_chat_cwd(&id).await {
        Ok(c) => c,
        Err(_) => return json_error(StatusCode::NOT_FOUND, "Chat not found"),
    };
    let req: FsRenameBody = match parse_optional_json(&body) {
        Ok(r) => r,
        Err(resp) => return resp,
    };
    if let Err(failure) = validate_segment(&req.new_name) {
        return confine_error(failure);
    }
    let (source, _meta) = match resolve_mutation_source(&cwd, &state.config.file_root, &req.path) {
        Ok(r) => r,
        Err(f) => return confine_error(f),
    };
    let Some(parent) = source.parent() else {
        return json_error(StatusCode::BAD_REQUEST, "Invalid path");
    };
    let dest = parent.join(&req.new_name);
    if !real_confine_ancestor(&state.config.file_root, &dest) {
        return json_error(StatusCode::FORBIDDEN, "Path outside allowed root");
    }
    let cwd_norm = lexical_resolve_cwd(&cwd);
    if dest == cwd_norm || dest == cwd {
        return json_error(StatusCode::BAD_REQUEST, "Cannot modify the workspace root");
    }
    if source != dest && std::fs::symlink_metadata(&dest).is_ok() {
        return json_error(StatusCode::CONFLICT, "Destination already exists");
    }
    if let Err(err) = std::fs::rename(&source, &dest) {
        return fs_io_error(err, "Could not rename entry");
    }
    let rel_path = dest
        .strip_prefix(&cwd_norm)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| req.new_name.clone());
    (
        StatusCode::OK,
        Json(json!({ "ok": true, "path": rel_path })),
    )
        .into_response()
}

pub async fn delete_fs_entry(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    body: Bytes,
) -> Response {
    let cwd = match state.manager.get_chat_cwd(&id).await {
        Ok(c) => c,
        Err(_) => return json_error(StatusCode::NOT_FOUND, "Chat not found"),
    };
    let req: FsDeleteBody = match parse_optional_json(&body) {
        Ok(r) => r,
        Err(resp) => return resp,
    };
    let (target, meta) = match resolve_mutation_source(&cwd, &state.config.file_root, &req.path) {
        Ok(r) => r,
        Err(f) => return confine_error(f),
    };
    let ft = meta.file_type();
    let result = if ft.is_dir() && !ft.is_symlink() {
        std::fs::remove_dir_all(&target)
    } else {
        std::fs::remove_file(&target)
    };
    if let Err(err) = result {
        return fs_io_error(err, "Could not delete entry");
    }
    ok_json()
}

// -----------------------------------------------------------------------------
// Kiro config aggregation (project + global .kiro/)
// -----------------------------------------------------------------------------

const MAX_CONFIG_FILE_BYTES: u64 = 512 * 1024;

const INFERRED_STACKS: &[&str] = &[
    "react",
    "vue",
    "svelte",
    "angular",
    "next",
    "frontend",
    "front-end",
    "backend",
    "back-end",
    "fullstack",
    "full-stack",
    "web",
    "desktop",
    "mobile",
    "ios",
    "android",
    "rust",
    "python",
    "node",
    "typescript",
    "javascript",
    "go",
    "golang",
    "java",
    "kotlin",
    "swift",
    "ruby",
    "php",
    "dotnet",
    "cpp",
    "csharp",
    "devops",
    "infra",
    "cloud",
    "aws",
    "azure",
    "gcp",
    "docker",
    "kubernetes",
    "k8s",
    "data",
    "ml",
    "ai",
    "security",
    "testing",
    "qa",
    "database",
    "sql",
    "graphql",
    "api",
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KiroConfigAgent {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relative_path: Option<String>,
    pub scope: &'static str,
    pub group: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stack: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub config: Option<Value>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KiroConfigSkill {
    pub name: String,
    pub description: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relative_path: Option<String>,
    pub scope: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KiroConfigSteering {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relative_path: Option<String>,
    pub scope: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inclusion: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KiroConfigMcpServer {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub args: Vec<String>,
    pub env_keys: Vec<String>,
    pub disabled: bool,
    pub path: String,
    pub scope: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KiroConfigResponse {
    pub agents: Vec<KiroConfigAgent>,
    pub skills: Vec<KiroConfigSkill>,
    pub steering: Vec<KiroConfigSteering>,
    pub mcp_servers: Vec<KiroConfigMcpServer>,
}

fn scope_rank(scope: &str) -> u8 {
    if scope == "project" { 0 } else { 1 }
}

fn read_config_text(path: &StdPath) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_CONFIG_FILE_BYTES {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

fn redact_secret_fields(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut out = Map::new();
            for (key, val) in map {
                let lower = key.to_ascii_lowercase();
                let redact_values = matches!(
                    lower.as_str(),
                    "env" | "environment" | "envvars" | "env_vars" | "headers" | "secrets"
                );
                if redact_values {
                    if let Some(obj) = val.as_object() {
                        let redacted = obj
                            .keys()
                            .map(|k| (k.clone(), Value::String("[redacted]".to_string())))
                            .collect();
                        out.insert(key.clone(), Value::Object(redacted));
                    } else {
                        out.insert(key.clone(), Value::String("[redacted]".to_string()));
                    }
                    continue;
                }
                if lower.contains("token")
                    || lower.contains("secret")
                    || lower.contains("password")
                    || lower.contains("passwd")
                    || lower.contains("api_key")
                    || lower.contains("apikey")
                    || lower.contains("authorization")
                    || lower.contains("credential")
                    || lower.contains("private_key")
                {
                    out.insert(key.clone(), Value::String("[redacted]".to_string()));
                    continue;
                }
                out.insert(key.clone(), redact_secret_fields(val));
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.iter().map(redact_secret_fields).collect()),
        other => other.clone(),
    }
}

fn infer_agent_stack(name: &str) -> Option<String> {
    let tokens: Vec<String> = name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| !t.is_empty())
        .map(str::to_ascii_lowercase)
        .collect();
    tokens
        .iter()
        .find(|t| INFERRED_STACKS.contains(&t.as_str()))
        .cloned()
}

fn agent_stack(obj: &Map<String, Value>, name: &str) -> Option<String> {
    for key in ["stack", "group", "category"] {
        if let Some(val) = obj
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(val.to_string());
        }
    }
    if let Some(meta) = obj.get("metadata").and_then(Value::as_object) {
        for key in ["stack", "group", "category"] {
            if let Some(val) = meta
                .get(key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Some(val.to_string());
            }
        }
    }
    infer_agent_stack(name)
}

#[allow(clippy::too_many_arguments)]
fn scan_agent_dir(
    dir: &StdPath,
    file_root: Option<&StdPath>,
    rel_prefix: Option<&str>,
    scope: &'static str,
    out: &mut Vec<KiroConfigAgent>,
    seen: &mut HashSet<String>,
) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return;
    };
    let mut names: Vec<String> = read_dir
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|name| name.ends_with(".json"))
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
        let Some(text) = read_config_text(&target) else {
            continue;
        };
        let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let stem = file_name.strip_suffix(".json").unwrap_or(&file_name);
        let name = obj
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(stem)
            .to_string();
        if !seen.insert(name.to_lowercase()) {
            continue;
        }
        let description = obj
            .get("description")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let stack = agent_stack(&obj, &name);
        let group = stack.clone().unwrap_or_else(|| scope.to_string());
        let relative_path = rel_prefix.map(|p| format!("{p}/{file_name}"));
        out.push(KiroConfigAgent {
            name,
            description,
            path: target.to_string_lossy().into_owned(),
            relative_path,
            scope,
            group,
            stack,
            config: Some(redact_secret_fields(&Value::Object(obj))),
        });
    }
}

fn scan_skill_dir(
    dir: &StdPath,
    file_root: &StdPath,
    rel_prefix: &str,
    out: &mut Vec<KiroConfigSkill>,
    seen: &mut HashSet<String>,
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
        let Some(text) = read_config_text(&real) else {
            continue;
        };
        let meta = parse_front_matter(&text);
        let name = meta
            .get("name")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&skill_dir)
            .to_string();
        if !seen.insert(name.to_lowercase()) {
            continue;
        }
        let description = meta
            .get("description")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| extract_fallback_description(&text));
        out.push(KiroConfigSkill {
            name,
            description,
            path: real.to_string_lossy().into_owned(),
            relative_path: Some(format!("{rel_prefix}/{skill_dir}/SKILL.md")),
            scope: "project",
        });
    }
}

#[allow(clippy::too_many_arguments)]
fn scan_steering_dir(
    dir: &StdPath,
    file_root: Option<&StdPath>,
    rel_prefix: Option<&str>,
    scope: &'static str,
    out: &mut Vec<KiroConfigSteering>,
    seen: &mut HashSet<String>,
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
        let Some(text) = read_config_text(&target) else {
            continue;
        };
        let meta = parse_front_matter(&text);
        let stem = file_name.strip_suffix(".md").unwrap_or(&file_name);
        let name = meta
            .get("name")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(stem)
            .to_string();
        if !seen.insert(name.to_lowercase()) {
            continue;
        }
        let description = meta
            .get("description")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let inclusion = meta
            .get("inclusion")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        out.push(KiroConfigSteering {
            name,
            description,
            path: target.to_string_lossy().into_owned(),
            relative_path: rel_prefix.map(|p| format!("{p}/{file_name}")),
            scope,
            inclusion,
        });
    }
}

fn scan_mcp_file(
    target: &StdPath,
    scope: &'static str,
    out: &mut Vec<KiroConfigMcpServer>,
    seen: &mut HashSet<String>,
) {
    let Some(text) = read_config_text(target) else {
        return;
    };
    let Ok(Value::Object(root)) = serde_json::from_str::<Value>(&text) else {
        return;
    };
    let Some(servers) = root.get("mcpServers").and_then(Value::as_object) else {
        return;
    };
    let mut names: Vec<&String> = servers.keys().collect();
    names.sort();
    for name in names {
        let Some(obj) = servers.get(name).and_then(Value::as_object) else {
            continue;
        };
        if !seen.insert(name.to_lowercase()) {
            continue;
        }
        let command = obj
            .get("command")
            .and_then(Value::as_str)
            .map(str::to_string);
        let url = obj.get("url").and_then(Value::as_str).map(str::to_string);
        let args = obj
            .get("args")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        let mut env_keys: Vec<String> = obj
            .get("env")
            .and_then(Value::as_object)
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        env_keys.sort();
        let disabled = obj
            .get("disabled")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        out.push(KiroConfigMcpServer {
            name: name.clone(),
            command,
            url,
            args,
            env_keys,
            disabled,
            path: target.to_string_lossy().into_owned(),
            scope,
        });
    }
}

pub async fn get_kiro_config(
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
    let file_root = &state.config.file_root;
    let project_root = &resolved.real;
    let kiro_home = state.kiro_cli.kiro_home();

    let mut agents = Vec::new();
    let mut seen_agents = HashSet::new();
    scan_agent_dir(
        &project_root.join(".kiro/agents"),
        Some(file_root),
        Some(".kiro/agents"),
        "project",
        &mut agents,
        &mut seen_agents,
    );
    scan_agent_dir(
        &kiro_home.join("agents"),
        None,
        None,
        "global",
        &mut agents,
        &mut seen_agents,
    );
    agents.sort_by(|a, b| {
        scope_rank(a.scope)
            .cmp(&scope_rank(b.scope))
            .then_with(|| a.group.to_lowercase().cmp(&b.group.to_lowercase()))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });

    let mut skills = Vec::new();
    let mut seen_skills = HashSet::new();
    scan_skill_dir(
        &project_root.join(".kiro/skills"),
        file_root,
        ".kiro/skills",
        &mut skills,
        &mut seen_skills,
    );
    for skill in state.kiro_cli.list_skills() {
        if seen_skills.insert(skill.name.to_lowercase()) {
            skills.push(KiroConfigSkill {
                name: skill.name,
                description: skill.description,
                path: skill.path,
                relative_path: None,
                scope: "global",
            });
        }
    }
    skills.sort_by(|a, b| {
        scope_rank(a.scope)
            .cmp(&scope_rank(b.scope))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });

    let mut steering = Vec::new();
    let mut seen_steering = HashSet::new();
    scan_steering_dir(
        &project_root.join(".kiro/steering"),
        Some(file_root),
        Some(".kiro/steering"),
        "project",
        &mut steering,
        &mut seen_steering,
    );
    scan_steering_dir(
        &kiro_home.join("steering"),
        None,
        None,
        "global",
        &mut steering,
        &mut seen_steering,
    );
    steering.sort_by(|a, b| {
        scope_rank(a.scope)
            .cmp(&scope_rank(b.scope))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });

    let mut mcp_servers = Vec::new();
    let mut seen_mcp = HashSet::new();
    let project_mcp = project_root.join(".kiro/settings/mcp.json");
    if let Some(real) = real_confine_to_root(file_root, &project_mcp) {
        scan_mcp_file(&real, "project", &mut mcp_servers, &mut seen_mcp);
    }
    scan_mcp_file(
        &kiro_home.join("settings/mcp.json"),
        "global",
        &mut mcp_servers,
        &mut seen_mcp,
    );
    mcp_servers.sort_by(|a, b| {
        scope_rank(a.scope)
            .cmp(&scope_rank(b.scope))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });

    (
        StatusCode::OK,
        Json(KiroConfigResponse {
            agents,
            skills,
            steering,
            mcp_servers,
        }),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn touch(root: &StdPath, rel: &str) {
        let path = root.join(rel);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(path, "x").unwrap();
    }

    #[test]
    fn index_filters_directories_like_files() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        touch(root, "src/app.ts");
        touch(root, "src/lib/util.ts");
        touch(root, "docs/guide.md");
        let roots = [root.to_path_buf()];

        let index = index_workspace_files(root, &roots, "src", 500).unwrap();
        assert_eq!(index.files, vec!["src/app.ts", "src/lib/util.ts"]);
        assert_eq!(index.directories, vec!["src", "src/lib"]);
        assert!(!index.truncated);
    }

    #[test]
    fn index_skips_ignored_directories_for_files_and_directories() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        touch(root, ".git/HEAD");
        touch(root, "node_modules/pkg/index.js");
        touch(root, "dist/bundle.js");
        touch(root, ".worktrees/wt/notes.md");
        touch(root, "src/keep.ts");
        touch(root, "src/node_modules/dep.js");
        touch(root, "visible_dir/file.txt");
        let roots = [root.to_path_buf()];

        let index = index_workspace_files(root, &roots, "", 500).unwrap();
        assert_eq!(index.files, vec!["src/keep.ts", "visible_dir/file.txt"]);
        assert_eq!(index.directories, vec!["src", "visible_dir"]);
        assert!(!index.truncated);
    }

    #[test]
    fn index_caps_directories_without_changing_files() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        std::fs::create_dir_all(root.join("a")).unwrap();
        std::fs::create_dir_all(root.join("b")).unwrap();
        touch(root, "z.txt");
        let roots = [root.to_path_buf()];

        let index = index_workspace_files(root, &roots, "", 1).unwrap();
        assert_eq!(index.directories, vec!["a"]);
        assert_eq!(index.files, vec!["z.txt"]);
        assert!(index.truncated);

        let files_only = {
            let tmp = tempdir().unwrap();
            let root = tmp.path();
            touch(root, "a.txt");
            touch(root, "b.txt");
            let roots = [root.to_path_buf()];
            index_workspace_files(root, &roots, "", 1).unwrap()
        };
        assert_eq!(files_only.files, vec!["a.txt"]);
        assert!(files_only.directories.is_empty());
        assert!(files_only.truncated);
    }
}
