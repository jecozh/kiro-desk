//! Comprehensive HTTP integration tests for all Axum REST routes, auth middleware,
//! path/symlink confinement, git operations, multipart uploads, and static SPA fallback.

use std::path::{Path, PathBuf};
use std::process::Command as StdCommand;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::header::{
    CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_SECURITY_POLICY, CONTENT_TYPE, COOKIE, ETAG,
    IF_NONE_MATCH, RETRY_AFTER, SET_COOKIE,
};
use axum::http::{Method, Request, StatusCode};
use http_body_util::BodyExt;
use kiro_desk_core::config::Config;
use kiro_desk_core::db::Database;
use kiro_desk_server::acp::KiroSpawnConfig;
use kiro_desk_server::session::SessionManagerOptions;
use kiro_desk_server::{AppState, build_router};
use serde_json::{Value, json};
use tempfile::TempDir;
use tower::ServiceExt;

/// Minimal mock ACP Node script for creating chats without a real `kiro-cli`.
const MINIMAL_MOCK_ACP: &str = r#"
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const sessionsDir = process.env.MOCK_SESSIONS_DIR;
let nextNum = 1;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  } else if (msg.method === 'session/new') {
    const sid = `sess_http_${nextNum++}`;
    const cwd = msg.params.cwd;
    if (sessionsDir) {
      const dir = path.join(sessionsDir, 'ws-http', sid);
      fs.mkdirSync(dir, { recursive: true });
      const now = new Date().toISOString();
      fs.writeFileSync(
        path.join(dir, 'session.json'),
        JSON.stringify({
          id: sid,
          title: 'HTTP Test Chat',
          agentMode: 'kiro-desk',
          modelId: 'claude-sonnet-4',
          workspacePaths: [cwd],
          createdAt: now,
          lastModifiedAt: now,
        }),
      );
      fs.writeFileSync(path.join(dir, 'messages.jsonl'), '');
    }
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: sid,
        modes: {
          currentModeId: 'kiro-desk',
          availableModes: [{ id: 'kiro-desk', name: 'Kiro Desk' }],
        },
        configOptions: [],
      },
    });
  } else if (msg.method === 'session/load') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: msg.params.sessionId,
        modes: { currentModeId: 'kiro-desk', availableModes: [] },
        configOptions: [],
      },
    });
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
});
"#;

struct TestEnv {
    _tmp: TempDir,
    file_root: PathBuf,
    data_dir: PathBuf,
    sessions_dir: PathBuf,
    outside_dir: PathBuf,
    web_dist: PathBuf,
    state: Arc<AppState>,
    app: Router,
}

impl TestEnv {
    fn new(token: &str) -> Self {
        Self::with_upload_limit(token, 10 * 1024 * 1024)
    }

    fn with_upload_limit(token: &str, max_upload_bytes: u64) -> Self {
        let tmp = TempDir::new().expect("tempdir");
        let root = tmp.path();
        let file_root = root.join("file_root");
        let default_cwd = file_root.join("workspace");
        let data_dir = root.join("data");
        let kiro_home = root.join("kiro_home");
        let sessions_dir = kiro_home.join("sessions");
        let outside_dir = root.join("outside");
        let web_dist = root.join("web_dist");

        for d in [
            &file_root,
            &default_cwd,
            &data_dir,
            &sessions_dir,
            &outside_dir,
            &web_dist,
        ] {
            std::fs::create_dir_all(d).expect("mkdir");
        }

        let mock_script = root.join("mock_acp.mjs");
        std::fs::write(&mock_script, MINIMAL_MOCK_ACP).expect("write mock acp");

        let config = Config {
            host: "127.0.0.1".to_string(),
            port: 0,
            token: token.to_string(),
            kiro_bin: "nonexistent-kiro-bin-for-test".to_string(),
            default_cwd: default_cwd.clone(),
            max_live_sessions: 4,
            default_agent: "kiro-desk".to_string(),
            file_root: file_root.clone(),
            kiro_sessions_dir: sessions_dir.clone(),
            kiro_desk_data_dir: data_dir.clone(),
            web_dist: web_dist.clone(),
            max_upload_bytes,
            config_file: data_dir.join("config.json"),
        };

        let db = Arc::new(Database::open(&data_dir).expect("open db"));
        let spawn = KiroSpawnConfig {
            bin: "node".to_string(),
            args: vec![mock_script.to_string_lossy().into_owned()],
            env: vec![(
                "MOCK_SESSIONS_DIR".to_string(),
                sessions_dir.to_string_lossy().into_owned(),
            )],
        };
        let opts = SessionManagerOptions {
            spawn_config: Some(spawn),
            ..SessionManagerOptions::default()
        };

        let state = Arc::new(AppState::with_manager_options(config, db, opts));
        let app = build_router(Arc::clone(&state));

        Self {
            _tmp: tmp,
            file_root,
            data_dir,
            sessions_dir,
            outside_dir,
            web_dist,
            state,
            app,
        }
    }

    async fn send(&self, req: Request<Body>) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
        let resp = self.app.clone().oneshot(req).await.expect("oneshot");
        let status = resp.status();
        let headers = resp.headers().clone();
        let bytes = resp
            .into_body()
            .collect()
            .await
            .expect("collect body")
            .to_bytes()
            .to_vec();
        (status, headers, bytes)
    }

    async fn json_req(
        &self,
        method: Method,
        uri: &str,
        cookie: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, axum::http::HeaderMap, Value) {
        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(c) = cookie {
            builder = builder.header(COOKIE, c);
        }
        let req = match body {
            Some(v) => builder
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(v.to_string()))
                .expect("req"),
            None => builder.body(Body::empty()).expect("req"),
        };
        let (status, headers, bytes) = self.send(req).await;
        let parsed = serde_json::from_slice(&bytes)
            .unwrap_or_else(|_| json!({ "_raw": String::from_utf8_lossy(&bytes).into_owned() }));
        (status, headers, parsed)
    }

    fn cookie_from_login(&self) -> String {
        self.state
            .mint_local_session_cookie(Some("TestAgent/1.0"))
            .expect("mint cookie")
            .cookie_header
    }
}

fn extract_sid_cookie(headers: &axum::http::HeaderMap) -> Option<String> {
    let raw = headers.get(SET_COOKIE)?.to_str().ok()?;
    let pair = raw.split(';').next()?.trim();
    Some(pair.to_string())
}

#[tokio::test]
async fn auth_health_login_rate_limit_devices_and_logout() {
    let env = TestEnv::new("super-secret-token");

    // /api/health works without auth
    let (status, _, body) = env.json_req(Method::GET, "/api/health", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");
    assert_eq!(body["liveSessions"], 0);

    // Protected routes reject unauthenticated requests with 401
    for path in [
        "/api/chats",
        "/api/projects",
        "/api/settings",
        "/api/devices",
    ] {
        let (st, _, err) = env.json_req(Method::GET, path, None, None).await;
        assert_eq!(
            st,
            StatusCode::UNAUTHORIZED,
            "path {path} must require auth"
        );
        assert!(err["error"].as_str().unwrap().contains("Unauthorized"));
    }

    // Wrong token -> 401
    let (st, _, err) = env
        .json_req(
            Method::POST,
            "/api/login",
            None,
            Some(json!({ "token": "wrong" })),
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    assert_eq!(err["error"], "Invalid token");

    // Valid login -> 200 + HttpOnly SameSite=Lax cookie
    let (st, headers, ok) = env
        .json_req(
            Method::POST,
            "/api/login",
            None,
            Some(json!({ "token": "super-secret-token" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(ok["ok"], true);
    let set_cookie = headers.get(SET_COOKIE).unwrap().to_str().unwrap();
    assert!(set_cookie.contains("kiro-desk.sid="));
    assert!(set_cookie.contains("HttpOnly"));
    assert!(set_cookie.contains("SameSite=Lax"));
    let cookie = extract_sid_cookie(&headers).unwrap();

    // Authenticated request succeeds and /api/settings never leaks token
    let (st, _, settings) = env
        .json_req(Method::GET, "/api/settings", Some(&cookie), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(settings["server"]["authEnabled"], true);
    assert!(settings["server"].get("token").is_none());

    // Devices list marks current session
    let (st, _, devs) = env
        .json_req(Method::GET, "/api/devices", Some(&cookie), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    let list = devs["devices"].as_array().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["current"], true);
    let dev_id = list[0]["id"].as_str().unwrap().to_string();

    // Second login + revoke first device
    let cookie2 = env.cookie_from_login();
    let (st, _, rev) = env
        .json_req(
            Method::DELETE,
            &format!("/api/devices/{dev_id}"),
            Some(&cookie2),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(rev["ok"], true);

    // Revoked cookie is now rejected
    let (st, _, _) = env
        .json_req(Method::GET, "/api/devices", Some(&cookie), None)
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // Logout revokes cookie2
    let (st, _, _) = env
        .json_req(Method::POST, "/api/logout", Some(&cookie2), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    let (st, _, _) = env
        .json_req(Method::GET, "/api/devices", Some(&cookie2), None)
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // Rate limit: 10 failed attempts -> 11th returns 429 + Retry-After
    for _ in 0..10 {
        let (st, _, _) = env
            .json_req(
                Method::POST,
                "/api/login",
                None,
                Some(json!({ "token": "bad-token" })),
            )
            .await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);
    }
    let (st, headers, limited) = env
        .json_req(
            Method::POST,
            "/api/login",
            None,
            Some(json!({ "token": "super-secret-token" })),
        )
        .await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);
    assert!(headers.get(RETRY_AFTER).is_some());
    assert!(
        limited["error"]
            .as_str()
            .unwrap()
            .contains("Too many attempts")
    );
}

#[tokio::test]
async fn projects_crud_and_steering_docs_confinement() {
    let env = TestEnv::new("tok");
    let cookie = env.cookie_from_login();

    let proj_dir = env.file_root.join("my-project");
    std::fs::create_dir_all(&proj_dir).unwrap();

    // Reject outside file_root with 403
    let (st, _, _) = env
        .json_req(
            Method::POST,
            "/api/projects",
            Some(&cookie),
            Some(json!({ "cwd": env.outside_dir.to_string_lossy() })),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // Reject missing folder with 400
    let (st, _, _) = env
        .json_req(
            Method::POST,
            "/api/projects",
            Some(&cookie),
            Some(json!({ "cwd": env.file_root.join("missing").to_string_lossy() })),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Reject symlink escaping file_root with 403
    #[cfg(unix)]
    {
        let escape_link = env.file_root.join("escape-proj");
        std::os::unix::fs::symlink(&env.outside_dir, &escape_link).unwrap();
        let (st, _, _) = env
            .json_req(
                Method::POST,
                "/api/projects",
                Some(&cookie),
                Some(json!({ "cwd": escape_link.to_string_lossy() })),
            )
            .await;
        assert_eq!(st, StatusCode::FORBIDDEN);
    }

    // Create valid project
    let (st, _, created) = env
        .json_req(
            Method::POST,
            "/api/projects",
            Some(&cookie),
            Some(json!({ "cwd": proj_dir.to_string_lossy(), "name": "Demo Project" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let project_id = created["projectId"].as_str().unwrap().to_string();
    assert_eq!(created["name"], "Demo Project");

    // Rename project
    let (st, _, _) = env
        .json_req(
            Method::PATCH,
            &format!("/api/projects/{project_id}"),
            Some(&cookie),
            Some(json!({ "name": "Renamed Project" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    // PUT valid AGENTS.md and .kiro/steering/rules.md
    let (st, _, doc1) = env
        .json_req(
            Method::PUT,
            &format!("/api/projects/{project_id}/docs"),
            Some(&cookie),
            Some(json!({ "path": "AGENTS.md", "content": "# Rules\nBe concise." })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(doc1["exists"], true);
    assert_eq!(doc1["content"], "# Rules\nBe concise.");

    let (st, _, doc2) = env
        .json_req(
            Method::PUT,
            &format!("/api/projects/{project_id}/docs"),
            Some(&cookie),
            Some(json!({ "path": ".kiro/steering/rules.md", "content": "Always test." })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(doc2["name"], ".kiro/steering/rules.md");
    assert_eq!(doc2["exists"], true);

    // GET lists both docs
    let (st, _, docs_list) = env
        .json_req(
            Method::GET,
            &format!("/api/projects/{project_id}/docs"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let docs = docs_list["docs"].as_array().unwrap();
    assert_eq!(docs.len(), 2);

    // Reject path traversal & non-whitelisted paths with 400
    for bad in [
        "../secret.md",
        "README.md",
        ".kiro/steering/../secret.md",
        ".kiro/steering/nested/a.md",
        ".kiro/steering/rules.txt",
        "/etc/passwd",
    ] {
        let (st, _, _) = env
            .json_req(
                Method::PUT,
                &format!("/api/projects/{project_id}/docs"),
                Some(&cookie),
                Some(json!({ "path": bad, "content": "nope" })),
            )
            .await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "must reject doc path {bad}");
    }

    // Reject symlink escape on steering doc with 403
    #[cfg(unix)]
    {
        let outside_secret = env.outside_dir.join("secret.md");
        std::fs::write(&outside_secret, "TOP SECRET").unwrap();
        let link = proj_dir.join(".kiro/steering/leak.md");
        std::os::unix::fs::symlink(&outside_secret, &link).unwrap();

        let (st, _, _) = env
            .json_req(
                Method::PUT,
                &format!("/api/projects/{project_id}/docs"),
                Some(&cookie),
                Some(json!({ "path": ".kiro/steering/leak.md", "content": "overwrite" })),
            )
            .await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        assert_eq!(
            std::fs::read_to_string(&outside_secret).unwrap(),
            "TOP SECRET"
        );

        // GET /docs does not leak outside file content
        let (st, _, docs_after) = env
            .json_req(
                Method::GET,
                &format!("/api/projects/{project_id}/docs"),
                Some(&cookie),
                None,
            )
            .await;
        assert_eq!(st, StatusCode::OK);
        let leak_entry = docs_after["docs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|d| d["name"] == ".kiro/steering/leak.md")
            .unwrap();
        assert_eq!(leak_entry["exists"], false);
        assert!(leak_entry.get("content").is_none());
    }

    // Delete project
    let (st, _, _) = env
        .json_req(
            Method::DELETE,
            &format!("/api/projects/{project_id}"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn chats_crud_search_analytics_git_and_external_sessions() {
    let env = TestEnv::new("tok");
    let cookie = env.cookie_from_login();

    // Initialize a real git repo inside file_root
    let repo = env.file_root.join("git-repo");
    std::fs::create_dir_all(&repo).unwrap();
    let run_git = |args: &[&str]| {
        let out = StdCommand::new("git")
            .args(args)
            .current_dir(&repo)
            .env("GIT_AUTHOR_NAME", "Test")
            .env("GIT_AUTHOR_EMAIL", "test@example.com")
            .env("GIT_COMMITTER_NAME", "Test")
            .env("GIT_COMMITTER_EMAIL", "test@example.com")
            .output()
            .expect("run git");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    };
    run_git(&["init", "-q"]);
    run_git(&["config", "user.name", "Test"]);
    run_git(&["config", "user.email", "test@example.com"]);
    run_git(&["config", "commit.gpgsign", "false"]);
    std::fs::write(repo.join("hello.txt"), "initial\n").unwrap();
    run_git(&["add", "hello.txt"]);
    run_git(&["commit", "-q", "-m", "initial commit"]);

    // Create chat in git repo
    let (st, _, detail) = env
        .json_req(
            Method::POST,
            "/api/chats",
            Some(&cookie),
            Some(json!({ "cwd": repo.to_string_lossy() })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let chat_id = detail["summary"]["chatId"].as_str().unwrap().to_string();

    // Rename, pin, permission-mode
    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/rename"),
            Some(&cookie),
            Some(json!({ "title": "Git Work" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/pin"),
            Some(&cookie),
            Some(json!({ "pinned": true })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    let (st, _, pm) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/permission-mode"),
            Some(&cookie),
            Some(json!({ "mode": "ask_shell" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(pm["mode"], "ask_shell");

    // List chats reflects rename + pin
    let (st, _, list) = env
        .json_req(Method::GET, "/api/chats", Some(&cookie), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    let chats = list["chats"].as_array().unwrap();
    assert_eq!(chats.len(), 1);
    assert_eq!(chats[0]["title"], "Git Work");
    assert_eq!(chats[0]["pinned"], true);

    // Search & Usage analytics
    let (st, _, sr) = env
        .json_req(
            Method::GET,
            "/api/chats/search?q=hello",
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(sr["hits"].is_array());

    let (st, _, analytics) = env
        .json_req(
            Method::GET,
            "/api/analytics/usage?days=7",
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(analytics["days"], 7);

    // Git workflow: untracked + modified -> status -> diff -> stage -> unstage -> discard -> commit
    std::fs::write(repo.join("new.txt"), "line1\nline2\n").unwrap();
    std::fs::write(repo.join("hello.txt"), "modified\n").unwrap();

    let (st, _, gstatus) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/git/status"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(gstatus["isRepo"], true);
    let files = gstatus["files"].as_array().unwrap();
    assert!(
        files
            .iter()
            .any(|f| f["path"] == "new.txt" && f["untracked"] == true)
    );
    assert!(
        files
            .iter()
            .any(|f| f["path"] == "hello.txt" && f["worktree"] == "M")
    );

    // Untracked diff produces synthetic add diff
    let (st, _, diff_new) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/git/diff?path=new.txt&staged=0"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(diff_new["diff"].as_str().unwrap().contains("+line1"));

    // Reject path traversal in git diff & git stage
    let (st, _, _) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/git/diff?path=../outside.txt"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/git/stage"),
            Some(&cookie),
            Some(json!({ "paths": ["../escape.txt"] })),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Stage -> Unstage -> Discard new.txt -> Stage & Commit hello.txt
    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/git/stage"),
            Some(&cookie),
            Some(json!({ "paths": ["new.txt", "hello.txt"] })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    let (st, _, staged_diff) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/git/diff?path=hello.txt&staged=1"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(staged_diff["diff"].as_str().unwrap().contains("+modified"));

    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/git/unstage"),
            Some(&cookie),
            Some(json!({ "paths": ["new.txt"] })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/git/discard"),
            Some(&cookie),
            Some(json!({ "paths": ["new.txt"] })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(!repo.join("new.txt").exists());

    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/git/commit"),
            Some(&cookie),
            Some(json!({ "message": "update hello" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    let (st, _, clean_status) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/git/status"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(clean_status["files"].as_array().unwrap().is_empty());

    // External session discovery + transcript + adopt
    let ext_sid = "sess_ext_12345";
    let ext_dir = env.sessions_dir.join("ws-ext").join(ext_sid);
    std::fs::create_dir_all(&ext_dir).unwrap();
    let now = "2026-01-01T00:00:00.000Z";
    std::fs::write(
        ext_dir.join("session.json"),
        json!({
            "id": ext_sid,
            "title": "External Session",
            "agentMode": "vibe",
            "modelId": "claude-sonnet-4",
            "workspacePaths": [repo.to_string_lossy()],
            "createdAt": now,
            "lastModifiedAt": now
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        ext_dir.join("messages.jsonl"),
        format!(
            "{}\n",
            json!({
                "id": "m1",
                "timestamp": now,
                "payload": { "type": "user", "content": [{ "type": "text", "text": "hi external" }] }
            })
        ),
    )
    .unwrap();

    let (st, _, ext_list) = env
        .json_req(Method::GET, "/api/external-sessions", Some(&cookie), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(ext_list["total"], 1);

    let (st, _, ext_tx) = env
        .json_req(
            Method::GET,
            &format!("/api/external-sessions/{ext_sid}/transcript?offset=0&limit=10"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(ext_tx["total"], 1);

    let (st, _, adopted) = env
        .json_req(
            Method::POST,
            &format!("/api/external-sessions/{ext_sid}/adopt"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(adopted["summary"]["sessionId"], ext_sid);

    // Adopting again returns 409 with chatId
    let (st, _, conflict) = env
        .json_req(
            Method::POST,
            &format!("/api/external-sessions/{ext_sid}/adopt"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::CONFLICT);
    assert!(conflict["chatId"].is_string());

    // Delete chat
    let (st, _, _) = env
        .json_req(
            Method::DELETE,
            &format!("/api/chats/{chat_id}"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    env.state.manager.dispose_all();
}

#[tokio::test]
async fn workspace_confinement_fs_routes_and_multipart_uploads() {
    let env = TestEnv::with_upload_limit("tok", 2048);
    let cookie = env.cookie_from_login();

    let ws = env.file_root.join("ws-files");
    let shared = env.file_root.join("shared");
    std::fs::create_dir_all(ws.join("sub")).unwrap();
    std::fs::create_dir_all(ws.join(".git")).unwrap();
    std::fs::create_dir_all(&shared).unwrap();

    std::fs::write(ws.join("note.txt"), "hello world").unwrap();
    std::fs::write(ws.join("page.html"), "<h1>Hi</h1>").unwrap();
    std::fs::write(ws.join("sub/code.rs"), "fn main() {}").unwrap();
    std::fs::write(ws.join(".git/HEAD"), "ref: refs/heads/main").unwrap();
    std::fs::write(ws.join("raw.bin"), b"\x00\x01\x02\x03hello_bin").unwrap();
    std::fs::write(shared.join("in_root.txt"), "shared ok").unwrap();
    std::fs::write(env.outside_dir.join("secret.txt"), "secret").unwrap();

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(shared.join("in_root.txt"), ws.join("ok_link.txt")).unwrap();
        std::os::unix::fs::symlink(env.outside_dir.join("secret.txt"), ws.join("bad_link.txt"))
            .unwrap();
    }

    let (st, _, detail) = env
        .json_req(
            Method::POST,
            "/api/chats",
            Some(&cookie),
            Some(json!({ "cwd": ws.to_string_lossy() })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let chat_id = detail["summary"]["chatId"].as_str().unwrap().to_string();

    // Tree lists directories first, includes valid symlink, excludes escaping symlink
    let (st, _, tree) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/tree"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let entries = tree["entries"].as_array().unwrap();
    assert_eq!(entries[0]["type"], "directory");
    assert!(!entries.iter().any(|e| e["name"] == "bad_link.txt"));
    #[cfg(unix)]
    assert!(entries.iter().any(|e| e["name"] == "ok_link.txt"));

    // BFS file index ignores .git and supports filter
    let (st, _, files) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/files?q=code"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(files["files"], json!(["sub/code.rs"]));
    assert_eq!(files["directories"], json!([]));
    assert_eq!(files["truncated"], false);

    // Folders matching the filter come back alongside files; ignored folders stay out
    let (st, _, listed) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/files?q=sub"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(listed["files"], json!(["sub/code.rs"]));
    assert_eq!(listed["directories"], json!(["sub"]));

    let (st, _, ignored) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/files?q=git"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(ignored["directories"], json!([]));

    // Preview text, raw HTML (CSP sandbox), binary hexdump, and traversal/symlink checks
    let req_preview = |path_q: &str| {
        Request::builder()
            .method(Method::GET)
            .uri(format!("/api/chats/{chat_id}/preview?{path_q}"))
            .header(COOKIE, &cookie)
            .body(Body::empty())
            .unwrap()
    };

    let (st, _, body) = env.send(req_preview("path=note.txt")).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(String::from_utf8_lossy(&body), "hello world");

    let (st, headers, _) = env.send(req_preview("path=page.html&raw=1")).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        headers.get(CONTENT_SECURITY_POLICY).unwrap(),
        "sandbox allow-scripts allow-forms"
    );

    let (st, _, body) = env.send(req_preview("path=raw.bin")).await;
    assert_eq!(st, StatusCode::OK);
    assert!(String::from_utf8_lossy(&body).contains("hexdump:"));

    // ../ traversal rejected with 400
    let (st, _, _) = env.send(req_preview("path=../shared/in_root.txt")).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Symlink inside file_root allowed; symlink outside file_root rejected with 404
    #[cfg(unix)]
    {
        let (st, _, body) = env.send(req_preview("path=ok_link.txt")).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(String::from_utf8_lossy(&body), "shared ok");

        let (st, _, _) = env.send(req_preview("path=bad_link.txt")).await;
        assert_eq!(st, StatusCode::NOT_FOUND);
    }

    // Download sets Content-Disposition attachment
    let (st, headers, body) = env
        .send(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/chats/{chat_id}/download?path=note.txt"))
                .header(COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(String::from_utf8_lossy(&body), "hello world");
    assert!(
        headers
            .get(CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("attachment;")
    );

    // Image preview ETag 304 check
    std::fs::write(ws.join("pixel.png"), [0x89u8, 0x50, 0x4e, 0x47]).unwrap();
    let (st, headers, _) = env.send(req_preview("path=pixel.png")).await;
    assert_eq!(st, StatusCode::OK);
    let etag = headers.get(ETAG).unwrap().to_str().unwrap().to_string();
    let (st, _, _) = env
        .send(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/chats/{chat_id}/preview?path=pixel.png"))
                .header(COOKIE, &cookie)
                .header(IF_NONE_MATCH, &etag)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(st, StatusCode::NOT_MODIFIED);

    // /api/fs/dirs and /api/fs/file confinement
    let (st, _, dirs) = env
        .json_req(
            Method::GET,
            &format!("/api/fs/dirs?path={}/", env.file_root.to_string_lossy()),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(!dirs["entries"].as_array().unwrap().is_empty());

    let (st, _, _) = env
        .json_req(
            Method::GET,
            &format!(
                "/api/fs/file?path={}",
                env.outside_dir.join("secret.txt").to_string_lossy()
            ),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // Multipart upload: text + binary triage + size cap 413
    let boundary = "----KiroTestBoundary";
    let mut mp = Vec::new();
    mp.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"hello.txt\"\r\nContent-Type: text/plain\r\n\r\nhello upload\r\n"
        )
        .as_bytes(),
    );
    mp.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"blob.bin\"\r\nContent-Type: application/octet-stream\r\n\r\n"
        )
        .as_bytes(),
    );
    mp.extend_from_slice(b"\x00\x01readable_string_123\x00\x02");
    mp.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let (st, _, body) = env
        .send(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/chats/{chat_id}/uploads"))
                .header(COOKIE, &cookie)
                .header(
                    CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(mp))
                .unwrap(),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let up: Value = serde_json::from_slice(&body).unwrap();
    let uploaded = up["files"].as_array().unwrap();
    assert_eq!(uploaded.len(), 2);
    assert_eq!(uploaded[0]["kind"], "text");
    assert_eq!(uploaded[1]["kind"], "binary");
    assert!(uploaded[1]["triage"]["sha256"].as_str().unwrap().len() == 64);
    assert!(
        uploaded[1]["triage"]["strings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s == "readable_string_123")
    );

    // Uploaded file under data_dir is readable via /api/fs/file
    let uploaded_path = uploaded[0]["path"].as_str().unwrap();
    assert!(Path::new(uploaded_path).starts_with(&env.data_dir));
    let (st, _, preview_bytes) = env
        .send(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/fs/file?path={uploaded_path}"))
                .header(COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(String::from_utf8_lossy(&preview_bytes), "hello upload");

    // Oversized upload (> 2048 bytes) rejected with 413
    let big = vec![b'A'; 3000];
    let mut mp_big = Vec::new();
    mp_big.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"big.txt\"\r\nContent-Type: text/plain\r\n\r\n"
        )
        .as_bytes(),
    );
    mp_big.extend_from_slice(&big);
    mp_big.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    let (st, _, _) = env
        .send(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/chats/{chat_id}/uploads"))
                .header(COOKIE, &cookie)
                .header(
                    CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(mp_big))
                .unwrap(),
        )
        .await;
    assert_eq!(st, StatusCode::PAYLOAD_TOO_LARGE);

    env.state.manager.dispose_all();
}

#[tokio::test]
async fn tools_mcp_skills_push_and_static_spa_fallback() {
    let env = TestEnv::new("tok");
    let cookie = env.cookie_from_login();

    // MCP server CRUD (env values never leaked, only envKeys)
    let (st, _, _) = env
        .json_req(
            Method::POST,
            "/api/tools/mcp",
            Some(&cookie),
            Some(json!({
                "name": "demo-mcp",
                "command": "node",
                "args": ["server.js"],
                "env": { "API_KEY": "super-secret-key" }
            })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    let (st, _, tools) = env
        .json_req(Method::GET, "/api/tools", Some(&cookie), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    let servers = tools["mcpServers"].as_array().unwrap();
    assert_eq!(servers.len(), 1);
    assert_eq!(servers[0]["name"], "demo-mcp");
    assert_eq!(servers[0]["envKeys"], json!(["API_KEY"]));
    assert!(!tools.to_string().contains("super-secret-key"));

    let (st, _, _) = env
        .json_req(
            Method::PUT,
            "/api/tools/mcp/demo-mcp",
            Some(&cookie),
            Some(json!({ "disabled": true })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    let (st, _, _) = env
        .json_req(
            Method::DELETE,
            "/api/tools/mcp/demo-mcp",
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    // Push config / subscribe / unsubscribe
    let (st, _, pcfg) = env
        .json_req(Method::GET, "/api/push/config", Some(&cookie), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(pcfg["supported"], true);
    assert!(!pcfg["publicKey"].as_str().unwrap().is_empty());
    assert_eq!(pcfg["subscribed"], false);

    let (st, _, _) = env
        .json_req(
            Method::POST,
            "/api/push/subscribe",
            Some(&cookie),
            Some(json!({
                "endpoint": "https://push.example.com/sub/1",
                "keys": { "p256dh": "abc", "auth": "def" }
            })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    let (st, _, pcfg2) = env
        .json_req(
            Method::GET,
            "/api/push/config?endpoint=https%3A%2F%2Fpush.example.com%2Fsub%2F1",
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(pcfg2["subscribed"], true);

    let (st, _, _) = env
        .json_req(
            Method::DELETE,
            "/api/push/subscribe?endpoint=https%3A%2F%2Fpush.example.com%2Fsub%2F1",
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    // Static assets & SPA fallback
    std::fs::create_dir_all(env.web_dist.join("icons")).unwrap();
    std::fs::write(env.web_dist.join("index.html"), "<html>SPA</html>").unwrap();
    std::fs::write(env.web_dist.join("manifest.json"), "{\"name\":\"Kiro\"}").unwrap();
    std::fs::write(env.web_dist.join("icons/icon.png"), b"\x89PNG").unwrap();

    // SPA client route -> index.html
    let (st, headers, body) = env
        .send(
            Request::builder()
                .method(Method::GET)
                .uri("/c/abc-123")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(String::from_utf8_lossy(&body), "<html>SPA</html>");
    assert!(
        headers
            .get(CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("text/html")
    );

    // Missing /assets/* and missing files with extension -> 404 (never index.html)
    for missing in ["/assets/missing.js", "/missing.css"] {
        let (st, _, _) = env
            .send(
                Request::builder()
                    .method(Method::GET)
                    .uri(missing)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
        assert_eq!(st, StatusCode::NOT_FOUND, "{missing} must 404");
    }

    // /manifest.json and /icons/* carry Cache-Control: public, max-age=300
    let (st, headers, _) = env
        .send(
            Request::builder()
                .method(Method::GET)
                .uri("/manifest.json")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(headers.get(CACHE_CONTROL).unwrap(), "public, max-age=300");

    let (st, headers, _) = env
        .send(
            Request::builder()
                .method(Method::GET)
                .uri("/icons/icon.png")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(headers.get(CACHE_CONTROL).unwrap(), "public, max-age=300");
}

#[tokio::test]
async fn fs_dirs_fuzzy_ranking_entry_branches_and_confinement() {
    let env = TestEnv::new("tok");
    let cookie = env.cookie_from_login();

    let parent = env.file_root.join("picker");
    for name in [
        "desk",
        "desk-app",
        "kiro-desk",
        "d_e_s_k",
        "plain-dir",
        ".hidden-desk",
    ] {
        std::fs::create_dir_all(parent.join(name)).unwrap();
    }
    // Make kiro-desk a git repo on a nested branch and plain-dir a non-repo
    std::fs::create_dir_all(parent.join("kiro-desk/.git")).unwrap();
    std::fs::write(
        parent.join("kiro-desk/.git/HEAD"),
        "ref: refs/heads/feat/picker-ui\n",
    )
    .unwrap();

    // Unauthenticated request rejected with 401
    let (st, _, _) = env
        .json_req(
            Method::GET,
            &format!("/api/fs/dirs?path={}/", parent.to_string_lossy()),
            None,
            None,
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // Outside file_root rejected with 403
    let (st, _, _) = env
        .json_req(
            Method::GET,
            &format!("/api/fs/dirs?path={}/", env.outside_dir.to_string_lossy()),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // Substring + ranking order: exact > prefix > substring > fuzzy > dotfile
    let (st, _, res) = env
        .json_req(
            Method::GET,
            &format!("/api/fs/dirs?path={}/desk", parent.to_string_lossy()),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let entries: Vec<String> = res["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| {
            Path::new(v.as_str().unwrap())
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    assert_eq!(
        entries,
        vec!["desk", "desk-app", "kiro-desk", "d_e_s_k", ".hidden-desk"]
    );

    // entryBranches contains git repo folder and omits non-git folders
    let kiro_desk_path = parent.join("kiro-desk").to_string_lossy().into_owned();
    let plain_path = parent.join("plain-dir").to_string_lossy().into_owned();
    assert_eq!(res["entryBranches"][&kiro_desk_path], "feat/picker-ui");
    assert!(res["entryBranches"].get(&plain_path).is_none());

    // Fuzzy acronym query ("kd") matches "kiro-desk"
    let (st, _, fuzzy_res) = env
        .json_req(
            Method::GET,
            &format!("/api/fs/dirs?path={}/kd", parent.to_string_lossy()),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let fuzzy_entries: Vec<String> = fuzzy_res["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| {
            Path::new(v.as_str().unwrap())
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    assert_eq!(fuzzy_entries, vec!["kiro-desk"]);
    assert_eq!(
        fuzzy_res["entryBranches"][&kiro_desk_path],
        "feat/picker-ui"
    );
}

#[tokio::test]
async fn project_git_and_chat_detail_git_branch() {
    let env = TestEnv::new("tok");
    let cookie = env.cookie_from_login();

    let git_dir = env.file_root.join("repo-proj");
    let plain_dir = env.file_root.join("plain-proj");
    std::fs::create_dir_all(git_dir.join(".git")).unwrap();
    std::fs::create_dir_all(&plain_dir).unwrap();
    std::fs::write(
        git_dir.join(".git/HEAD"),
        "ref: refs/heads/feat/branch-pill\n",
    )
    .unwrap();

    // Create git and non-git projects
    let (st, _, git_proj) = env
        .json_req(
            Method::POST,
            "/api/projects",
            Some(&cookie),
            Some(json!({ "cwd": git_dir.to_string_lossy(), "name": "Git Proj" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let git_proj_id = git_proj["projectId"].as_str().unwrap().to_string();

    let (st, _, plain_proj) = env
        .json_req(
            Method::POST,
            "/api/projects",
            Some(&cookie),
            Some(json!({ "cwd": plain_dir.to_string_lossy(), "name": "Plain Proj" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let plain_proj_id = plain_proj["projectId"].as_str().unwrap().to_string();

    // Auth required
    let (st, _, _) = env
        .json_req(
            Method::GET,
            &format!("/api/projects/{git_proj_id}/git"),
            None,
            None,
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // Git project returns isRepo: true + branch
    let (st, _, res) = env
        .json_req(
            Method::GET,
            &format!("/api/projects/{git_proj_id}/git"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["isRepo"], true);
    assert_eq!(res["branch"], "feat/branch-pill");

    // Non-git project returns isRepo: false without branch
    let (st, _, res) = env
        .json_req(
            Method::GET,
            &format!("/api/projects/{plain_proj_id}/git"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["isRepo"], false);
    assert!(res.get("branch").is_none());

    // Unknown project returns 404
    let (st, _, _) = env
        .json_req(
            Method::GET,
            "/api/projects/00000000-0000-0000-0000-000000000000/git",
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // Chat detail endpoints populate summary.gitBranch; list_chats leaves it unset
    let (st, _, created) = env
        .json_req(
            Method::POST,
            "/api/chats",
            Some(&cookie),
            Some(json!({ "cwd": git_dir.to_string_lossy() })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(created["summary"]["gitBranch"], "feat/branch-pill");
    let chat_id = created["summary"]["chatId"].as_str().unwrap().to_string();

    let (st, _, detail) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(detail["summary"]["gitBranch"], "feat/branch-pill");

    let (st, _, list) = env
        .json_req(Method::GET, "/api/chats", Some(&cookie), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(list["chats"][0].get("gitBranch").is_none());

    // Update branch on disk and reload chat
    std::fs::write(git_dir.join(".git/HEAD"), "ref: refs/heads/release/v2\n").unwrap();
    let (st, _, reloaded) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/reload"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(reloaded["summary"]["gitBranch"], "release/v2");

    env.state.manager.dispose_all();
}

#[tokio::test]
async fn chat_workflows_scans_project_global_dedup_and_confinement() {
    let env = TestEnv::new("tok");
    let cookie = env.cookie_from_login();

    let ws = env.file_root.join("wf-proj");
    std::fs::create_dir_all(ws.join(".kiro/prompts")).unwrap();
    std::fs::create_dir_all(ws.join(".agents/workflows")).unwrap();
    std::fs::create_dir_all(ws.join(".agents/skills/shared-skill")).unwrap();
    std::fs::create_dir_all(ws.join(".kiro/skills/local-skill")).unwrap();

    // Project prompts: valid .md and ignored .md.deprecated
    std::fs::write(
        ws.join(".kiro/prompts/plan-with-team.md"),
        "---\nname: plan-with-team\ndescription: Project planning prompt\n---\n# Body\n",
    )
    .unwrap();
    std::fs::write(
        ws.join(".kiro/prompts/old.md.deprecated"),
        "---\nname: old\ndescription: Should be skipped\n---\n",
    )
    .unwrap();

    // Project workflow without frontmatter -> fallback name & description from heading
    std::fs::write(
        ws.join(".agents/workflows/deploy-check.md"),
        "# Verify deployment readiness\nDetails here.\n",
    )
    .unwrap();

    // Project skills
    std::fs::write(
        ws.join(".agents/skills/shared-skill/SKILL.md"),
        "---\nname: shared-skill\ndescription: Project override skill\n---\n",
    )
    .unwrap();
    std::fs::write(
        ws.join(".kiro/skills/local-skill/SKILL.md"),
        "---\ndescription: Local kiro skill\n---\n",
    )
    .unwrap();

    // Escaping symlink in .kiro/prompts must be ignored
    #[cfg(unix)]
    {
        let secret = env.outside_dir.join("leak.md");
        std::fs::write(&secret, "---\nname: secret-leak\ndescription: nope\n---\n").unwrap();
        std::os::unix::fs::symlink(&secret, ws.join(".kiro/prompts/leak.md")).unwrap();
    }

    // Global prompts, workflows, and skills under kiro_home (parent of sessions_dir)
    let kiro_home = env.sessions_dir.parent().unwrap();
    std::fs::create_dir_all(kiro_home.join("prompts")).unwrap();
    std::fs::create_dir_all(kiro_home.join("workflows")).unwrap();
    std::fs::create_dir_all(kiro_home.join("skills/shared-skill")).unwrap();
    std::fs::create_dir_all(kiro_home.join("skills/global-only")).unwrap();

    // Duplicate workflow name with different case -> project must win
    std::fs::write(
        kiro_home.join("prompts/plan-with-team.md"),
        "---\nname: Plan-With-Team\ndescription: Global prompt should lose\n---\n",
    )
    .unwrap();
    std::fs::write(
        kiro_home.join("workflows/global-wf.md"),
        "---\nname: global-wf\ndescription: Global workflow\n---\n",
    )
    .unwrap();
    std::fs::write(
        kiro_home.join("skills/shared-skill/SKILL.md"),
        "---\nname: shared-skill\ndescription: Global skill should lose\n---\n",
    )
    .unwrap();
    std::fs::write(
        kiro_home.join("skills/global-only/SKILL.md"),
        "---\nname: global-only\ndescription: Only global skill\n---\n",
    )
    .unwrap();

    let (st, _, created) = env
        .json_req(
            Method::POST,
            "/api/chats",
            Some(&cookie),
            Some(json!({ "cwd": ws.to_string_lossy() })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let chat_id = created["summary"]["chatId"].as_str().unwrap().to_string();

    // Auth required
    let (st, _, _) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/workflows"),
            None,
            None,
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // Unknown chat returns 404
    let (st, _, _) = env
        .json_req(
            Method::GET,
            "/api/chats/nonexistent-chat-id/workflows",
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // Fetch workflows
    let (st, _, res) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/workflows"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let items = res["workflows"].as_array().unwrap();

    let names: Vec<&str> = items.iter().map(|w| w["name"].as_str().unwrap()).collect();
    // Order: project workflows (alpha), global workflows, project skills (alpha), global skills
    assert_eq!(
        names,
        vec![
            "deploy-check",
            "plan-with-team",
            "global-wf",
            "local-skill",
            "shared-skill",
            "global-only"
        ]
    );

    // Deprecated & symlink-escaping entries must be absent
    assert!(!names.contains(&"old"));
    assert!(!names.contains(&"secret-leak"));

    // Check individual fields & project override priority
    let deploy = items.iter().find(|w| w["name"] == "deploy-check").unwrap();
    assert_eq!(deploy["description"], "Verify deployment readiness");
    assert_eq!(deploy["source"], "project-workflow");
    assert_eq!(deploy["kind"], "workflow");
    assert_eq!(deploy["relativePath"], ".agents/workflows/deploy-check.md");

    let plan = items
        .iter()
        .find(|w| w["name"] == "plan-with-team")
        .unwrap();
    assert_eq!(plan["description"], "Project planning prompt");
    assert_eq!(plan["source"], "project-prompt");
    assert_eq!(plan["relativePath"], ".kiro/prompts/plan-with-team.md");

    let shared = items.iter().find(|w| w["name"] == "shared-skill").unwrap();
    assert_eq!(shared["description"], "Project override skill");
    assert_eq!(shared["source"], "project-skill");
    assert_eq!(shared["kind"], "skill");
    assert_eq!(
        shared["relativePath"],
        ".agents/skills/shared-skill/SKILL.md"
    );

    let global_wf = items.iter().find(|w| w["name"] == "global-wf").unwrap();
    assert_eq!(global_wf["source"], "global-workflow");
    assert!(global_wf.get("relativePath").is_none());

    let global_skill = items.iter().find(|w| w["name"] == "global-only").unwrap();
    assert_eq!(global_skill["source"], "global-skill");
    assert_eq!(global_skill["kind"], "skill");
    assert!(global_skill.get("relativePath").is_none());

    env.state.manager.dispose_all();
}

#[tokio::test]
async fn office_route_requires_auth_and_returns_live_and_dormant_snapshots() {
    let env = TestEnv::new("tok");

    // Protected like every other /api route.
    let (st, _, err) = env
        .json_req(Method::GET, "/api/chats/unknown/office", None, None)
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    assert!(err["error"].as_str().unwrap().contains("Unauthorized"));

    let cookie = env.cookie_from_login();

    // Unknown chat follows the existing 404 error shape.
    let (st, _, err) = env
        .json_req(
            Method::GET,
            "/api/chats/unknown/office",
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    assert!(err["error"].as_str().unwrap().contains("Unknown chat"));

    // Create a chat -> live snapshot from the activity tracker.
    let (st, _, detail) = env
        .json_req(Method::POST, "/api/chats", Some(&cookie), Some(json!({})))
        .await;
    assert_eq!(st, StatusCode::OK);
    let chat_id = detail["summary"]["chatId"].as_str().unwrap().to_string();

    let (st, _, live) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/office"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(live["live"], true);
    let agents = live["agents"].as_array().unwrap();
    assert_eq!(agents.len(), 1);
    assert_eq!(agents[0]["id"], "main");
    assert_eq!(agents[0]["role"], "main");
    assert_eq!(agents[0]["name"], "Kiro Desk");
    assert_eq!(agents[0]["status"], "idle");
    assert!(agents[0]["createdAt"].is_string());
    assert!(agents[0]["updatedAt"].is_string());
    assert_eq!(agents[0]["activity"]["kind"], "idle");
    assert!(agents[0].get("rawInput").is_none());
    assert!(!live.to_string().contains("rawInput"));

    // Stop the process -> static dormant snapshot.
    env.state.manager.dispose_all_and_wait().await;
    let (st, _, dormant) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/office"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(dormant["live"], false);
    let agents = dormant["agents"].as_array().unwrap();
    assert_eq!(agents.len(), 1);
    assert_eq!(agents[0]["id"], "main");
    assert_eq!(agents[0]["role"], "main");
    assert_eq!(agents[0]["name"], "kiro-desk");
    assert_eq!(agents[0]["status"], "completed");
    assert!(agents[0].get("activity").is_none());
    assert!(agents[0].get("purpose").is_none());
    assert!(agents[0]["createdAt"].is_string());
    assert!(agents[0]["updatedAt"].is_string());

    env.state.manager.dispose_all();
}

#[tokio::test]
async fn office_hub_route_requires_auth_and_lists_live_sessions() {
    let env = TestEnv::new("tok");

    let (st, _, err) = env.json_req(Method::GET, "/api/office", None, None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    assert!(err["error"].as_str().unwrap().contains("Unauthorized"));

    let cookie = env.cookie_from_login();
    let (st, _, empty) = env
        .json_req(Method::GET, "/api/office", Some(&cookie), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(empty["sessions"], json!([]));

    // A live chat in a project appears with title, project, running and agents.
    let proj_dir = env.file_root.join("office-proj");
    std::fs::create_dir_all(&proj_dir).unwrap();
    let (st, _, project) = env
        .json_req(
            Method::POST,
            "/api/projects",
            Some(&cookie),
            Some(json!({ "cwd": proj_dir.to_string_lossy(), "name": "Office Proj" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let project_id = project["projectId"].as_str().unwrap().to_string();

    let (st, _, detail) = env
        .json_req(
            Method::POST,
            "/api/chats",
            Some(&cookie),
            Some(json!({ "projectId": project_id })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let chat_id = detail["summary"]["chatId"].as_str().unwrap().to_string();

    let (st, _, list) = env
        .json_req(Method::GET, "/api/office", Some(&cookie), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    let sessions = list["sessions"].as_array().unwrap();
    let view = sessions
        .iter()
        .find(|s| s["chatId"] == chat_id.as_str())
        .expect("live chat in office");
    assert_eq!(view["projectId"], project_id);
    assert_eq!(view["running"], false);
    assert!(view["title"].as_str().is_some_and(|t| !t.is_empty()));
    assert!(view.get("waitingFor").is_none());
    let agents = view["agents"].as_array().unwrap();
    assert_eq!(agents.len(), 1);
    assert_eq!(agents[0]["id"], "main");
    assert_eq!(agents[0]["role"], "main");
    assert_eq!(agents[0]["status"], "idle");
    assert!(!list.to_string().contains("rawInput"));
    assert!(!list.to_string().contains("rawOutput"));

    // Renaming is reflected in the next snapshot.
    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/rename"),
            Some(&cookie),
            Some(json!({ "title": "Office Renamed" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let (_, _, renamed) = env
        .json_req(Method::GET, "/api/office", Some(&cookie), None)
        .await;
    assert!(
        renamed["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| { s["chatId"] == chat_id.as_str() && s["title"] == "Office Renamed" })
    );

    // Ephemeral chats stay out of the shared office.
    let (st, _, ephemeral) = env
        .json_req(
            Method::POST,
            "/api/chats",
            Some(&cookie),
            Some(json!({ "ephemeral": true })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let ephemeral_id = ephemeral["summary"]["chatId"].as_str().unwrap().to_string();
    let (_, _, after_ephemeral) = env
        .json_req(Method::GET, "/api/office", Some(&cookie), None)
        .await;
    assert!(
        after_ephemeral["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s["chatId"] != ephemeral_id.as_str())
    );

    // Deleting the chat removes it from the office.
    let (st, _, _) = env
        .json_req(
            Method::DELETE,
            &format!("/api/chats/{chat_id}"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let (_, _, after_delete) = env
        .json_req(Method::GET, "/api/office", Some(&cookie), None)
        .await;
    assert!(
        after_delete["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s["chatId"] != chat_id.as_str())
    );

    env.state.manager.dispose_all();
}

#[tokio::test]
async fn chat_archive_and_icon_persist_and_block_acp_spawn() {
    let env = TestEnv::new("tok");
    let cookie = env.cookie_from_login();

    let (st, _, created) = env
        .json_req(Method::POST, "/api/chats", Some(&cookie), Some(json!({})))
        .await;
    assert_eq!(st, StatusCode::OK);
    let chat_id = created["summary"]["chatId"].as_str().unwrap().to_string();

    // Both routes require authentication.
    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/archive"),
            None,
            Some(json!({ "archived": true })),
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/icon"),
            None,
            Some(json!({ "icon": "🦀" })),
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // Invalid bodies and unknown chats.
    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/archive"),
            Some(&cookie),
            Some(json!({ "archived": "yes" })),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _, _) = env
        .json_req(
            Method::POST,
            "/api/chats/unknown-chat/archive",
            Some(&cookie),
            Some(json!({ "archived": true })),
        )
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _, _) = env
        .json_req(
            Method::POST,
            "/api/chats/unknown-chat/icon",
            Some(&cookie),
            Some(json!({ "icon": "x" })),
        )
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // Icon validation and persistence.
    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/icon"),
            Some(&cookie),
            Some(json!({ "icon": "🦀" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    for bad in [
        json!({}),
        json!({ "icon": 42 }),
        json!({ "icon": "" }),
        json!({ "icon": "bad icon" }),
        json!({ "icon": "a/b" }),
        json!({ "icon": "x".repeat(33) }),
    ] {
        let (st, _, _) = env
            .json_req(
                Method::POST,
                &format!("/api/chats/{chat_id}/icon"),
                Some(&cookie),
                Some(bad),
            )
            .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
    }
    let (_, _, list) = env
        .json_req(Method::GET, "/api/chats", Some(&cookie), None)
        .await;
    let row = list["chats"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["chatId"] == chat_id.as_str())
        .unwrap();
    assert_eq!(row["icon"], "🦀");
    assert!(row.get("archived").is_none());

    // Archiving persists in list/detail, drops the live process, and hides the chat
    // from the office without spawning a replacement.
    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/archive"),
            Some(&cookie),
            Some(json!({ "archived": true })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let (_, _, list) = env
        .json_req(Method::GET, "/api/chats", Some(&cookie), None)
        .await;
    let row = list["chats"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["chatId"] == chat_id.as_str())
        .unwrap();
    assert_eq!(row["archived"], true);
    let (_, _, detail) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(detail["summary"]["archived"], true);
    assert_eq!(env.state.manager.live_count(), 0);
    let (_, _, office) = env
        .json_req(Method::GET, "/api/office", Some(&cookie), None)
        .await;
    assert!(
        office["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s["chatId"] != chat_id.as_str())
    );

    let (st, _, err) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/prompt"),
            Some(&cookie),
            Some(json!({ "prompt": [{ "type": "text", "text": "hello" }] })),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(err["error"].as_str().unwrap().contains("archived"));
    assert_eq!(env.state.manager.live_count(), 0);

    // Unarchiving restores the interactive state, and null clears the icon.
    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/archive"),
            Some(&cookie),
            Some(json!({ "archived": false })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/icon"),
            Some(&cookie),
            Some(json!({ "icon": null })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let (_, _, list) = env
        .json_req(Method::GET, "/api/chats", Some(&cookie), None)
        .await;
    let row = list["chats"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["chatId"] == chat_id.as_str())
        .unwrap();
    assert!(row.get("archived").is_none());
    assert!(row.get("icon").is_none());

    // Persisted across an immediate DB read (files keep 0600 on Unix).
    let row = env
        .state
        .db
        .get_chat(&chat_id)
        .expect("get chat")
        .expect("chat row");
    assert!(!row.archived);
    assert_eq!(row.icon, None);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(env.data_dir.join("kiro-desk.db"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);
    }

    env.state.manager.dispose_all();
}

#[tokio::test]
async fn workspace_fs_mutations_are_confined() {
    let env = TestEnv::new("tok");
    let cookie = env.cookie_from_login();

    let ws = env.file_root.join("fs-ws");
    let shared = env.file_root.join("fs-shared");
    let outside = env.outside_dir.join("fs-outside");
    std::fs::create_dir_all(ws.join("docs")).unwrap();
    std::fs::create_dir_all(&shared).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(shared.join("ok.txt"), "ok").unwrap();
    std::fs::write(outside.join("secret.txt"), "secret").unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(shared.join("ok.txt"), ws.join("ok_link.txt")).unwrap();
        std::os::unix::fs::symlink(&outside, ws.join("escape_dir")).unwrap();
        std::os::unix::fs::symlink(outside.join("secret.txt"), ws.join("escape.txt")).unwrap();
    }

    let (st, _, created) = env
        .json_req(
            Method::POST,
            "/api/chats",
            Some(&cookie),
            Some(json!({ "cwd": ws.to_string_lossy() })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let chat_id = created["summary"]["chatId"].as_str().unwrap().to_string();

    let fs_post = |path: &str, body: Value| {
        let uri = format!("/api/chats/{chat_id}/fs/{path}");
        let env_ref = &env;
        let cookie_ref = &cookie;
        async move {
            env_ref
                .json_req(Method::POST, &uri, Some(cookie_ref), Some(body))
                .await
        }
    };

    // Auth required.
    let (st, _, _) = env
        .json_req(
            Method::POST,
            &format!("/api/chats/{chat_id}/fs/create"),
            None,
            Some(json!({ "parentPath": "", "name": "x", "kind": "file" })),
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // Create file and directory; duplicate conflicts.
    let (st, _, res) = fs_post(
        "create",
        json!({ "parentPath": "", "name": "notes.txt", "kind": "file" }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["path"], "notes.txt");
    assert!(ws.join("notes.txt").is_file());

    let (st, _, _) = fs_post(
        "create",
        json!({ "parentPath": "", "name": "notes.txt", "kind": "file" }),
    )
    .await;
    assert_eq!(st, StatusCode::CONFLICT);

    let (st, _, res) = fs_post(
        "create",
        json!({ "parentPath": "", "name": "scripts", "kind": "directory" }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["path"], "scripts");
    assert!(ws.join("scripts").is_dir());

    let (st, _, res) = fs_post(
        "create",
        json!({ "parentPath": "scripts", "name": "run.sh", "kind": "file" }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["path"], "scripts/run.sh");
    assert!(ws.join("scripts/run.sh").is_file());

    // Bad names, kinds, and escaping parents.
    for body in [
        json!({ "parentPath": "", "name": "x", "kind": "symlink" }),
        json!({ "parentPath": "", "name": "../evil.txt", "kind": "file" }),
        json!({ "parentPath": "", "name": "a/b.txt", "kind": "file" }),
        json!({ "parentPath": "", "name": "a\\b.txt", "kind": "file" }),
        json!({ "parentPath": "", "name": "..", "kind": "file" }),
        json!({ "parentPath": "../outside", "name": "evil.txt", "kind": "file" }),
    ] {
        let (st, _, _) = fs_post("create", body).await;
        assert!(
            st == StatusCode::BAD_REQUEST || st == StatusCode::FORBIDDEN,
            "unexpected status {st}"
        );
    }
    #[cfg(unix)]
    {
        let (st, _, _) = fs_post(
            "create",
            json!({ "parentPath": "escape_dir", "name": "evil.txt", "kind": "file" }),
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, _, _) = fs_post(
            "create",
            json!({ "parentPath": "", "name": "escape.txt", "kind": "file" }),
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        assert!(!outside.join("evil.txt").exists());
    }

    // Rename: happy path, conflicts, missing, and escapes.
    let (st, _, res) = fs_post(
        "rename",
        json!({ "path": "notes.txt", "newName": "renamed.txt" }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["path"], "renamed.txt");
    assert!(!ws.join("notes.txt").exists());
    assert!(ws.join("renamed.txt").is_file());

    let (st, _, _) = fs_post(
        "rename",
        json!({ "path": "renamed.txt", "newName": "scripts" }),
    )
    .await;
    assert_eq!(st, StatusCode::CONFLICT);
    let (st, _, _) = fs_post(
        "rename",
        json!({ "path": "missing.txt", "newName": "other.txt" }),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    for (path, new_name) in [
        ("../outside/secret.txt", "stolen.txt"),
        ("renamed.txt", "../escape.txt"),
        ("renamed.txt", "nested/x.txt"),
        ("renamed.txt", ".."),
    ] {
        let (st, _, _) = fs_post("rename", json!({ "path": path, "newName": new_name })).await;
        assert!(
            st == StatusCode::BAD_REQUEST || st == StatusCode::FORBIDDEN,
            "unexpected status {st} for {path} -> {new_name}"
        );
    }
    let (st, _, _) = fs_post("rename", json!({ "path": "", "newName": "x.txt" })).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _, _) = fs_post("rename", json!({ "path": ".", "newName": "x.txt" })).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    #[cfg(unix)]
    {
        let (st, _, _) = fs_post(
            "rename",
            json!({ "path": "escape.txt", "newName": "moved.txt" }),
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        let (st, _, _) = fs_post(
            "rename",
            json!({ "path": "renamed.txt", "newName": "escape.txt" }),
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        assert!(outside.join("secret.txt").is_file());
    }

    // Delete: recursive directory, file, missing, root refusal, and escapes.
    let (st, _, _) = fs_post(
        "create",
        json!({ "parentPath": "scripts", "name": "nested.txt", "kind": "file" }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let (st, _, _) = fs_post("delete", json!({ "path": "scripts" })).await;
    assert_eq!(st, StatusCode::OK);
    assert!(!ws.join("scripts").exists());

    let (st, _, _) = fs_post("delete", json!({ "path": "renamed.txt" })).await;
    assert_eq!(st, StatusCode::OK);
    assert!(!ws.join("renamed.txt").exists());

    let (st, _, _) = fs_post("delete", json!({ "path": "missing.txt" })).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    for path in ["", ".", "../outside/secret.txt"] {
        let (st, _, _) = fs_post("delete", json!({ "path": path })).await;
        assert!(
            st == StatusCode::BAD_REQUEST || st == StatusCode::FORBIDDEN,
            "unexpected status {st} for delete {path}"
        );
    }
    assert!(ws.is_dir());
    assert!(outside.join("secret.txt").is_file());
    #[cfg(unix)]
    {
        let (st, _, _) = fs_post("delete", json!({ "path": "escape.txt" })).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        assert!(outside.join("secret.txt").is_file());
    }

    env.state.manager.dispose_all();
}

#[tokio::test]
async fn git_status_reports_per_file_numstat_and_untracked_line_stats() {
    let env = TestEnv::new("tok");
    let cookie = env.cookie_from_login();

    let repo = env.file_root.join("git-stats");
    std::fs::create_dir_all(&repo).unwrap();
    let run_git = |args: &[&str]| {
        let out = StdCommand::new("git")
            .args(args)
            .current_dir(&repo)
            .env("GIT_AUTHOR_NAME", "Test")
            .env("GIT_AUTHOR_EMAIL", "test@example.com")
            .env("GIT_COMMITTER_NAME", "Test")
            .env("GIT_COMMITTER_EMAIL", "test@example.com")
            .output()
            .expect("run git");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    };
    run_git(&["init", "-q"]);
    run_git(&["config", "user.name", "Test"]);
    run_git(&["config", "user.email", "test@example.com"]);
    run_git(&["config", "commit.gpgsign", "false"]);

    std::fs::write(repo.join("a.txt"), "one\ntwo\nthree\n").unwrap();
    std::fs::write(repo.join("b.txt"), "keep\n").unwrap();
    run_git(&["add", "a.txt", "b.txt"]);
    run_git(&["commit", "-q", "-m", "initial"]);

    // Unstaged edit to a.txt: -1 +1. Staged edit to b.txt: +1. Untracked text file: +2.
    std::fs::write(repo.join("a.txt"), "one\nthree\nfour\n").unwrap();
    std::fs::write(repo.join("b.txt"), "keep\nadded\n").unwrap();
    run_git(&["add", "b.txt"]);
    std::fs::write(repo.join("new.txt"), "n1\nn2\n").unwrap();
    std::fs::write(repo.join("blob.bin"), b"\x00\x01\x02binary").unwrap();

    let (st, _, created) = env
        .json_req(
            Method::POST,
            "/api/chats",
            Some(&cookie),
            Some(json!({ "cwd": repo.to_string_lossy() })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let chat_id = created["summary"]["chatId"].as_str().unwrap().to_string();

    let (st, _, status) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/git/status"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(status["isRepo"], true);
    let files = status["files"].as_array().unwrap();
    let file = |path: &str| {
        files
            .iter()
            .find(|f| f["path"] == path)
            .unwrap_or_else(|| panic!("missing file {path}"))
    };
    assert_eq!(file("a.txt")["additions"], 1);
    assert_eq!(file("a.txt")["deletions"], 1);
    assert_eq!(file("b.txt")["additions"], 1);
    assert_eq!(file("b.txt")["deletions"], 0);
    assert_eq!(file("new.txt")["untracked"], true);
    assert_eq!(file("new.txt")["additions"], 2);
    assert_eq!(file("new.txt")["deletions"], 0);
    // Binary untracked files are not line-counted.
    assert!(file("blob.bin").get("additions").is_none());
    assert_eq!(status["totalAdditions"], 4);
    assert_eq!(status["totalDeletions"], 1);

    env.state.manager.dispose_all();
}

#[tokio::test]
async fn kiro_config_aggregates_project_and_global_without_secrets() {
    let env = TestEnv::new("tok");
    let cookie = env.cookie_from_login();

    let ws = env.file_root.join("config-proj");
    std::fs::create_dir_all(ws.join(".kiro/agents")).unwrap();
    std::fs::create_dir_all(ws.join(".kiro/skills/local-skill")).unwrap();
    std::fs::create_dir_all(ws.join(".kiro/steering")).unwrap();
    std::fs::create_dir_all(ws.join(".kiro/settings")).unwrap();

    // Project agents: metadata stack + inferred stack + escaping symlink.
    std::fs::write(
        ws.join(".kiro/agents/rust-reviewer.json"),
        json!({
            "name": "rust-reviewer",
            "description": "Reviews Rust code",
            "stack": "Rust",
            "env": { "API_TOKEN": "secret-token-123" },
            "apiKey": "top-secret-key"
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        ws.join(".kiro/agents/react-dev.json"),
        json!({ "name": "react-dev", "description": "Builds React UIs" }).to_string(),
    )
    .unwrap();
    let outside_agent = env.outside_dir.join("leak-agent.json");
    std::fs::write(
        &outside_agent,
        json!({ "name": "leak-agent", "description": "Should be skipped" }).to_string(),
    )
    .unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside_agent, ws.join(".kiro/agents/leak.json")).unwrap();

    // Project skill, steering rule, and MCP config.
    std::fs::write(
        ws.join(".kiro/skills/local-skill/SKILL.md"),
        "---\nname: local-skill\ndescription: Local skill\n---\nBody\n",
    )
    .unwrap();
    std::fs::write(
        ws.join(".kiro/steering/style.md"),
        "---\nname: style\ndescription: House style\ninclusion: always\n---\nUse tabs.\n",
    )
    .unwrap();
    let outside_steering = env.outside_dir.join("leak.md");
    std::fs::write(&outside_steering, "---\nname: leak\n---\n").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside_steering, ws.join(".kiro/steering/leak.md")).unwrap();
    std::fs::write(
        ws.join(".kiro/settings/mcp.json"),
        json!({
            "mcpServers": {
                "proj-mcp": {
                    "command": "node",
                    "args": ["server.js"],
                    "env": { "SECRET_ENV": "mcp-secret-value" },
                    "disabled": true
                }
            }
        })
        .to_string(),
    )
    .unwrap();

    // Global config under kiro_home (parent of sessions_dir).
    let kiro_home = env.sessions_dir.parent().unwrap();
    std::fs::create_dir_all(kiro_home.join("agents")).unwrap();
    std::fs::create_dir_all(kiro_home.join("skills/global-skill")).unwrap();
    std::fs::create_dir_all(kiro_home.join("steering")).unwrap();
    std::fs::create_dir_all(kiro_home.join("settings")).unwrap();
    std::fs::write(
        kiro_home.join("agents/global-agent.json"),
        json!({ "name": "global-agent", "description": "Global helper", "stack": "shared" })
            .to_string(),
    )
    .unwrap();
    // Duplicate name: project definition wins.
    std::fs::write(
        kiro_home.join("agents/rust-reviewer.json"),
        json!({ "name": "rust-reviewer", "description": "Global duplicate" }).to_string(),
    )
    .unwrap();
    std::fs::write(
        kiro_home.join("skills/global-skill/SKILL.md"),
        "---\nname: global-skill\ndescription: Global skill\n---\n",
    )
    .unwrap();
    std::fs::write(
        kiro_home.join("steering/global-rule.md"),
        "---\nname: global-rule\ndescription: Global rule\n---\n",
    )
    .unwrap();
    std::fs::write(
        kiro_home.join("settings/mcp.json"),
        json!({
            "mcpServers": {
                "global-mcp": {
                    "url": "https://example.test/mcp",
                    "env": { "GLOBAL_TOKEN": "global-secret-token" }
                }
            }
        })
        .to_string(),
    )
    .unwrap();

    let (st, _, created) = env
        .json_req(
            Method::POST,
            "/api/chats",
            Some(&cookie),
            Some(json!({ "cwd": ws.to_string_lossy() })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let chat_id = created["summary"]["chatId"].as_str().unwrap().to_string();

    // Auth required and unknown chats 404.
    let (st, _, _) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/kiro-config"),
            None,
            None,
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, _, _) = env
        .json_req(
            Method::GET,
            "/api/chats/unknown-chat/kiro-config",
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    let (st, _, body) = env
        .json_req(
            Method::GET,
            &format!("/api/chats/{chat_id}/kiro-config"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    // No secret environment values or API keys leak anywhere in the response.
    let serialized = body.to_string();
    for secret in [
        "secret-token-123",
        "top-secret-key",
        "mcp-secret-value",
        "global-secret-token",
    ] {
        assert!(!serialized.contains(secret), "leaked secret: {secret}");
    }

    // Agents: project metadata stack, inferred stack, global agent; duplicate & escape excluded.
    let agents = body["agents"].as_array().unwrap();
    assert_eq!(agents.len(), 3);
    let rust = agents
        .iter()
        .find(|a| a["name"] == "rust-reviewer")
        .unwrap();
    assert_eq!(rust["scope"], "project");
    assert_eq!(rust["stack"], "Rust");
    assert_eq!(rust["group"], "Rust");
    assert_eq!(rust["description"], "Reviews Rust code");
    assert_eq!(rust["relativePath"], ".kiro/agents/rust-reviewer.json");
    assert_eq!(rust["config"]["apiKey"], "[redacted]");
    assert_eq!(rust["config"]["env"]["API_TOKEN"], "[redacted]");
    let react = agents.iter().find(|a| a["name"] == "react-dev").unwrap();
    assert_eq!(react["stack"], "react");
    assert_eq!(react["group"], "react");
    let global = agents.iter().find(|a| a["name"] == "global-agent").unwrap();
    assert_eq!(global["scope"], "global");
    assert_eq!(global["group"], "shared");
    assert!(global.get("relativePath").is_none());
    assert!(!agents.iter().any(|a| a["name"] == "leak-agent"));

    // Skills: project + global.
    let skills = body["skills"].as_array().unwrap();
    let local = skills.iter().find(|s| s["name"] == "local-skill").unwrap();
    assert_eq!(local["scope"], "project");
    assert_eq!(local["description"], "Local skill");
    assert_eq!(local["relativePath"], ".kiro/skills/local-skill/SKILL.md");
    let global_skill = skills.iter().find(|s| s["name"] == "global-skill").unwrap();
    assert_eq!(global_skill["scope"], "global");

    // Steering rules: project + global, escape skipped.
    let steering = body["steering"].as_array().unwrap();
    let style = steering.iter().find(|s| s["name"] == "style").unwrap();
    assert_eq!(style["scope"], "project");
    assert_eq!(style["inclusion"], "always");
    assert_eq!(style["relativePath"], ".kiro/steering/style.md");
    assert!(
        steering
            .iter()
            .any(|s| s["name"] == "global-rule" && s["scope"] == "global")
    );
    assert!(!steering.iter().any(|s| s["name"] == "leak"));

    // MCP servers: project + global, env keys exposed but not values.
    let servers = body["mcpServers"].as_array().unwrap();
    let proj = servers.iter().find(|s| s["name"] == "proj-mcp").unwrap();
    assert_eq!(proj["scope"], "project");
    assert_eq!(proj["command"], "node");
    assert_eq!(proj["args"], json!(["server.js"]));
    assert_eq!(proj["envKeys"], json!(["SECRET_ENV"]));
    assert_eq!(proj["disabled"], true);
    let glob = servers.iter().find(|s| s["name"] == "global-mcp").unwrap();
    assert_eq!(glob["scope"], "global");
    assert_eq!(glob["url"], "https://example.test/mcp");
    assert_eq!(glob["envKeys"], json!(["GLOBAL_TOKEN"]));

    env.state.manager.dispose_all();
}
