//! Lightweight `.git/HEAD` reader for resolving the current Git branch without spawning `git`.

use std::path::{Path, PathBuf};

use crate::confined_file::{is_within_root, real_confine_to_root};
use crate::paths::{lexical_resolve, lexical_resolve_cwd};

const MAX_GIT_META_BYTES: u64 = 64 * 1024;

fn normalize_path(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| lexical_resolve_cwd(path))
}

fn read_small_file(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_GIT_META_BYTES {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

fn parse_head_content(content: &str) -> Option<String> {
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(branch) = trimmed.strip_prefix("ref: refs/heads/") {
        let branch = branch.trim();
        return (!branch.is_empty()).then(|| branch.to_string());
    }
    if let Some(ref_name) = trimmed.strip_prefix("ref: ") {
        let ref_name = ref_name.trim();
        if ref_name.is_empty() {
            return None;
        }
        let short = ref_name
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or(ref_name);
        return Some(short.to_string());
    }
    if trimmed.len() >= 7 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Some(trimmed[..7].to_string());
    }
    None
}

fn resolve_git_head_in_dir(dir: &Path, gitdir_root: Option<&Path>) -> Option<PathBuf> {
    let dot_git = dir.join(".git");
    let meta = std::fs::metadata(&dot_git).ok()?;

    let git_dir = if meta.is_dir() {
        if let Some(root) = gitdir_root {
            real_confine_to_root(root, &dot_git)?
        } else {
            dot_git
        }
    } else if meta.is_file() {
        let safe_dot_git = if let Some(root) = gitdir_root {
            real_confine_to_root(root, &dot_git)?
        } else {
            dot_git
        };
        let text = read_small_file(&safe_dot_git)?;
        let raw_target = text.trim().strip_prefix("gitdir:")?.trim();
        if raw_target.is_empty() {
            return None;
        }
        let target_path = Path::new(raw_target);
        let candidate = if target_path.is_absolute() {
            target_path.to_path_buf()
        } else {
            lexical_resolve(dir, target_path)
        };
        if let Some(root) = gitdir_root {
            real_confine_to_root(root, &candidate)?
        } else {
            std::fs::canonicalize(&candidate).ok()?
        }
    } else {
        return None;
    };

    let head = git_dir.join("HEAD");
    if let Some(root) = gitdir_root {
        real_confine_to_root(root, &head)
    } else {
        Some(head)
    }
}

fn read_git_branch_with_roots(
    cwd: &Path,
    stop_at: Option<&Path>,
    gitdir_root: Option<&Path>,
) -> Option<String> {
    let start = normalize_path(cwd);
    if !start.is_dir() {
        return None;
    }
    let norm_stop = stop_at.map(normalize_path);

    let mut dir = start;
    loop {
        if let Some(ref root) = norm_stop
            && !is_within_root(root, &dir)
        {
            break;
        }

        let dot_git = dir.join(".git");
        if std::fs::symlink_metadata(&dot_git).is_ok() {
            let head = resolve_git_head_in_dir(&dir, gitdir_root)?;
            let content = read_small_file(&head)?;
            return parse_head_content(&content);
        }

        match dir.parent() {
            Some(parent) if parent != dir => dir = parent.to_path_buf(),
            _ => break,
        }
    }
    None
}

/// Walks up from `cwd` looking for `.git` (directory or worktree/submodule file) and
/// returns the checked-out branch name or 7-char detached HEAD SHA.
///
/// When `stop_at` is `Some(root)`, ancestor traversal and worktree `gitdir:` resolution
/// never cross outside `root`.
pub fn read_git_branch(cwd: &Path, stop_at: Option<&Path>) -> Option<String> {
    read_git_branch_with_roots(cwd, stop_at, stop_at)
}

/// Checks only `dir` itself (no parent traversal) for a `.git` directory or worktree file,
/// while still confining any worktree `gitdir:` target within `file_root` when provided.
pub fn read_git_branch_in_dir(dir: &Path, file_root: Option<&Path>) -> Option<String> {
    read_git_branch_with_roots(dir, Some(dir), file_root)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn reads_normal_and_nested_slash_branches() {
        let tmp = tempdir().unwrap();
        let repo = tmp.path().join("repo");
        let sub = repo.join("src").join("nested");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(&sub).unwrap();

        std::fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        assert_eq!(
            read_git_branch(&repo, Some(tmp.path())),
            Some("main".to_string())
        );
        assert_eq!(
            read_git_branch(&sub, Some(tmp.path())),
            Some("main".to_string())
        );

        std::fs::write(repo.join(".git/HEAD"), "ref: refs/heads/feat/foo-bar\n").unwrap();
        assert_eq!(
            read_git_branch(&sub, Some(tmp.path())),
            Some("feat/foo-bar".to_string())
        );
    }

    #[test]
    fn reads_detached_head_short_sha() {
        let tmp = tempdir().unwrap();
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::write(
            repo.join(".git/HEAD"),
            "a1b2c3d4e5f6789012345678901234567890abcd\n",
        )
        .unwrap();

        assert_eq!(
            read_git_branch(&repo, Some(tmp.path())),
            Some("a1b2c3d".to_string())
        );
    }

    #[test]
    fn reads_worktree_gitdir_file_and_enforces_root_confinement() {
        let tmp = tempdir().unwrap();
        let allowed = tmp.path().join("allowed");
        let outside = tmp.path().join("outside");

        // Relative worktree inside allowed root
        let main_git = allowed.join("repo/.git/worktrees/wt1");
        let wt = allowed.join("repo/.worktrees/wt1");
        std::fs::create_dir_all(&main_git).unwrap();
        std::fs::create_dir_all(&wt).unwrap();
        std::fs::write(main_git.join("HEAD"), "ref: refs/heads/spec/my-wt\n").unwrap();
        std::fs::write(wt.join(".git"), "gitdir: ../../.git/worktrees/wt1\n").unwrap();

        assert_eq!(
            read_git_branch(&wt, Some(&allowed)),
            Some("spec/my-wt".to_string())
        );
        assert_eq!(
            read_git_branch_in_dir(&wt, Some(&allowed)),
            Some("spec/my-wt".to_string())
        );

        // Worktree pointing outside allowed root is rejected
        let escaped_git = outside.join("secret-git");
        let bad_wt = allowed.join("bad-wt");
        std::fs::create_dir_all(&escaped_git).unwrap();
        std::fs::create_dir_all(&bad_wt).unwrap();
        std::fs::write(escaped_git.join("HEAD"), "ref: refs/heads/secret\n").unwrap();
        std::fs::write(
            bad_wt.join(".git"),
            format!("gitdir: {}\n", escaped_git.display()),
        )
        .unwrap();

        assert_eq!(read_git_branch(&bad_wt, Some(&allowed)), None);
        assert_eq!(read_git_branch_in_dir(&bad_wt, Some(&allowed)), None);
    }

    #[test]
    fn non_repo_returns_none_and_stop_at_stops_traversal() {
        let tmp = tempdir().unwrap();
        let outer = tmp.path().join("outer");
        let inner = outer.join("inner");
        let deep = inner.join("deep");
        std::fs::create_dir_all(outer.join(".git")).unwrap();
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::write(outer.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();

        // stop_at = inner stops before reaching outer/.git
        assert_eq!(read_git_branch(&deep, Some(&inner)), None);
        // stop_at = outer finds outer/.git
        assert_eq!(
            read_git_branch(&deep, Some(&outer)),
            Some("main".to_string())
        );

        // Direct check on deep (no .git of its own) returns None
        assert_eq!(read_git_branch_in_dir(&deep, Some(&outer)), None);
        // Direct check on outer returns Some("main")
        assert_eq!(
            read_git_branch_in_dir(&outer, Some(&outer)),
            Some("main".to_string())
        );

        // Non-repo directory
        let plain = tmp.path().join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        assert_eq!(read_git_branch(&plain, Some(tmp.path())), None);
    }
}
