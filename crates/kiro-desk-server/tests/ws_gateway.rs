//! Real-TCP WebSocket gateway and `notify` DirWatchers integration tests
//! using `axum::serve` and `tokio-tungstenite`.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use kiro_desk_core::config::Config;
use kiro_desk_core::db::Database;
use kiro_desk_server::acp::KiroSpawnConfig;
use kiro_desk_server::protocol::{OfficeSessionView, PromptContentBlock};
use kiro_desk_server::pty::{DEFAULT_MAX_PTY_SESSIONS, PtyManager};
use kiro_desk_server::session::{CreateChatOptions, SessionManagerOptions};
use kiro_desk_server::{AppState, build_router};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::net::TcpListener;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message as WsMsg;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

const STREAM_MOCK_ACP: &str = r#"
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const sessionsDir = process.env.MOCK_SESSIONS_DIR;
let nextNum = 1;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function notify(method, params) {
  send({ jsonrpc: '2.0', method, params });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  } else if (msg.method === 'session/new') {
    const sid = `sess_ws_${nextNum++}`;
    const cwd = msg.params.cwd;
    if (sessionsDir) {
      const dir = path.join(sessionsDir, 'ws-test', sid);
      fs.mkdirSync(dir, { recursive: true });
      const now = new Date().toISOString();
      fs.writeFileSync(
        path.join(dir, 'session.json'),
        JSON.stringify({
          id: sid,
          title: 'WS Chat',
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
  } else if (msg.method === 'session/prompt') {
    const sid = msg.params.sessionId;
    notify('session/update', {
      sessionId: sid,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Hello ' },
      },
    });
    notify('session/update', {
      sessionId: sid,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'from WS!' },
      },
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
});
"#;

struct WsTestServer {
    _tmp: TempDir,
    addr: SocketAddr,
    workspace_dir: PathBuf,
    state: Arc<AppState>,
    shutdown_tx: Option<tokio::sync::oneshot::Sender<()>>,
}

impl WsTestServer {
    async fn start(token: &str) -> Self {
        Self::start_with_pty(token, Arc::new(PtyManager::new(DEFAULT_MAX_PTY_SESSIONS))).await
    }

    async fn start_with_pty(token: &str, pty: Arc<PtyManager>) -> Self {
        let tmp = TempDir::new().expect("tempdir");
        let root = tmp.path();
        let file_root = root.join("file_root");
        let workspace_dir = file_root.join("ws");
        let data_dir = root.join("data");
        let sessions_dir = root.join("kiro_home").join("sessions");

        for d in [&file_root, &workspace_dir, &data_dir, &sessions_dir] {
            std::fs::create_dir_all(d).expect("mkdir");
        }

        let script = root.join("mock_ws_acp.mjs");
        std::fs::write(&script, STREAM_MOCK_ACP).expect("write mock script");

        let config = Config {
            host: "127.0.0.1".to_string(),
            port: 0,
            token: token.to_string(),
            kiro_bin: "nonexistent-kiro".to_string(),
            default_cwd: workspace_dir.clone(),
            max_live_sessions: 4,
            default_agent: "kiro-desk".to_string(),
            file_root,
            kiro_sessions_dir: sessions_dir.clone(),
            kiro_desk_data_dir: data_dir.clone(),
            web_dist: root.join("no-web-dist"),
            max_upload_bytes: 1024 * 1024,
            config_file: data_dir.join("config.json"),
        };

        let db = Arc::new(Database::open(&data_dir).expect("open db"));
        let spawn = KiroSpawnConfig {
            bin: "node".to_string(),
            args: vec![script.to_string_lossy().into_owned()],
            env: vec![(
                "MOCK_SESSIONS_DIR".to_string(),
                sessions_dir.to_string_lossy().into_owned(),
            )],
        };
        let opts = SessionManagerOptions {
            spawn_config: Some(spawn),
            ..SessionManagerOptions::default()
        };

        let mut raw_state = AppState::with_manager_options(config, db, opts);
        raw_state.ws_debounce_ms = 50;
        raw_state.pty = pty;
        let state = Arc::new(raw_state);
        let app = build_router(Arc::clone(&state));

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("local_addr");
        let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();

        tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            })
            .await;
        });

        Self {
            _tmp: tmp,
            addr,
            workspace_dir,
            state,
            shutdown_tx: Some(shutdown_tx),
        }
    }

    async fn create_chat(&self) -> String {
        let detail = self
            .state
            .manager
            .create_chat(CreateChatOptions {
                cwd: Some(self.workspace_dir.to_string_lossy().into_owned()),
                ..CreateChatOptions::default()
            })
            .await
            .expect("create chat");
        detail.summary.chat_id
    }

    fn ws_url(&self, path_and_query: &str) -> String {
        format!("ws://{}{path_and_query}", self.addr)
    }
}

impl Drop for WsTestServer {
    fn drop(&mut self) {
        self.state.manager.dispose_all();
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

async fn next_json(
    stream: &mut tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >,
) -> Value {
    let deadline = Duration::from_secs(5);
    loop {
        let msg = tokio::time::timeout(deadline, stream.next())
            .await
            .expect("timed out waiting for WS message")
            .expect("WS stream ended")
            .expect("WS error");
        if let WsMsg::Text(text) = msg {
            return serde_json::from_str(&text).expect("valid JSON");
        }
    }
}

#[tokio::test]
async fn unauthorized_ws_closes_with_1008_policy_violation() {
    let srv = WsTestServer::start("secret-ws-token").await;
    let chat_id = srv.create_chat().await;

    for path in [
        format!("/ws?chatId={chat_id}&cursor=0"),
        format!("/ws/chats/{chat_id}?after=0"),
        "/ws/office".to_string(),
    ] {
        let (mut ws, _) = connect_async(srv.ws_url(&path))
            .await
            .expect("connect unauthorized ws");

        let mut saw_error = false;
        let mut close_code = None;
        for _ in 0..5 {
            match tokio::time::timeout(Duration::from_secs(3), ws.next()).await {
                Ok(Some(Ok(WsMsg::Text(text)))) => {
                    let v: Value = serde_json::from_str(&text).unwrap();
                    if v["type"] == "error" && v["message"] == "Unauthorized" {
                        saw_error = true;
                    }
                }
                Ok(Some(Ok(WsMsg::Close(frame)))) => {
                    close_code = frame.map(|f| f.code);
                    break;
                }
                _ => break,
            }
        }
        assert!(saw_error, "expected Unauthorized error frame for {path}");
        assert_eq!(
            close_code,
            Some(CloseCode::Policy),
            "expected close code 1008 for {path}"
        );
    }
}

#[tokio::test]
async fn authenticated_ws_ping_pong_watch_paths_streaming_replay_and_resync() {
    let srv = WsTestServer::start("secret-ws-token").await;
    let chat_id = srv.create_chat().await;
    let cookie = srv
        .state
        .mint_local_session_cookie(Some("WS-Test/1.0"))
        .expect("mint cookie")
        .cookie_header;

    // 1. Connect to `/ws?chatId=...&cursor=0` with valid session cookie
    let mut req = srv
        .ws_url(&format!("/ws?chatId={chat_id}&cursor=0"))
        .into_client_request()
        .unwrap();
    req.headers_mut().insert("Cookie", cookie.parse().unwrap());
    let (mut ws, _) = connect_async(req).await.expect("connect authed ws");

    // Expect replay_complete
    let first = next_json(&mut ws).await;
    assert_eq!(first["type"], "replay_complete");

    // 2. Ping -> Pong
    ws.send(WsMsg::Text(json!({ "type": "ping" }).to_string().into()))
        .await
        .unwrap();
    let pong = next_json(&mut ws).await;
    assert_eq!(pong["type"], "pong");

    // 3. watch_paths -> emits fs_changed on file creation inside workspace
    ws.send(WsMsg::Text(
        json!({ "type": "watch_paths", "paths": ["", "../escape"] })
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    // Give the watcher task a brief moment to register the OS watch before writing.
    tokio::time::sleep(Duration::from_millis(100)).await;
    std::fs::write(srv.workspace_dir.join("watched_new.txt"), "hello notify").unwrap();

    let mut saw_fs_changed = false;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while tokio::time::Instant::now() < deadline {
        if let Ok(Some(Ok(WsMsg::Text(text)))) =
            tokio::time::timeout(Duration::from_millis(500), ws.next()).await
        {
            let v: Value = serde_json::from_str(&text).unwrap();
            if v["type"] == "fs_changed" && v["path"] == "" {
                saw_fs_changed = true;
                break;
            }
        }
    }
    assert!(saw_fs_changed, "expected fs_changed for watched root dir");

    // 4. Send prompt and observe streamed events + ack
    ws.send(WsMsg::Text(
        json!({
            "type": "prompt",
            "content": [{ "type": "text", "text": "say hello" }]
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();

    let mut seqs = Vec::new();
    let mut text_chunks = String::new();
    let mut saw_turn_ended = false;
    let mut saw_ack = false;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while (!saw_turn_ended || !saw_ack) && tokio::time::Instant::now() < deadline {
        let v = next_json(&mut ws).await;
        match v["type"].as_str() {
            Some("event") => {
                let seq = v["event"]["seq"].as_u64().unwrap();
                seqs.push(seq);
                let payload = &v["event"]["payload"];
                match payload["kind"].as_str() {
                    Some("session_update") => {
                        if let Some(t) = payload["update"]["content"]["text"].as_str() {
                            text_chunks.push_str(t);
                        }
                    }
                    Some("turn_ended") => saw_turn_ended = true,
                    _ => {}
                }
            }
            Some("ack") if v["action"] == "prompt" => {
                assert_eq!(v["ok"], true);
                saw_ack = true;
            }
            _ => {}
        }
    }
    assert!(saw_turn_ended);
    assert!(saw_ack);
    assert_eq!(text_chunks, "Hello from WS!");
    assert!(seqs.len() >= 3);
    let _ = ws.close(None).await;

    // 5. Reconnect on `/ws/chats/{id}?after=<first_seq>` -> replays strictly after cursor
    let mid_cursor = seqs[0];
    let mut req2 = srv
        .ws_url(&format!("/ws/chats/{chat_id}?after={mid_cursor}"))
        .into_client_request()
        .unwrap();
    req2.headers_mut().insert("Cookie", cookie.parse().unwrap());
    let (mut ws2, _) = connect_async(req2).await.expect("connect replay ws");

    let mut replayed_seqs = Vec::new();
    loop {
        let v = next_json(&mut ws2).await;
        if v["type"] == "event" {
            replayed_seqs.push(v["event"]["seq"].as_u64().unwrap());
        } else if v["type"] == "replay_complete" {
            break;
        }
    }
    assert!(
        replayed_seqs.iter().all(|&s| s > mid_cursor),
        "replayed seqs must be > {mid_cursor}, got {replayed_seqs:?}"
    );
    assert_eq!(replayed_seqs.last(), seqs.last());
    let _ = ws2.close(None).await;

    // 6. Stale cursor (> head) triggers `resync` + `replay_complete`
    let mut req3 = srv
        .ws_url(&format!("/ws?chatId={chat_id}&cursor=99999"))
        .into_client_request()
        .unwrap();
    req3.headers_mut().insert("Cookie", cookie.parse().unwrap());
    let (mut ws3, _) = connect_async(req3).await.expect("connect resync ws");
    let resync = next_json(&mut ws3).await;
    assert_eq!(resync["type"], "resync");
    let rc = next_json(&mut ws3).await;
    assert_eq!(rc["type"], "replay_complete");
    let _ = ws3.close(None).await;
}

async fn next_office_snapshot(
    ws: &mut tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >,
    mut pred: impl FnMut(&Value) -> bool,
) -> Value {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        assert!(
            !remaining.is_zero(),
            "timed out waiting for office snapshot"
        );
        let msg = tokio::time::timeout(remaining, ws.next())
            .await
            .expect("office snapshot timeout")
            .expect("WS stream ended")
            .expect("WS error");
        let WsMsg::Text(text) = msg else { continue };
        let v: Value = serde_json::from_str(&text).expect("valid JSON");
        if v["type"] == "office_snapshot" && pred(&v) {
            return v;
        }
    }
}

#[tokio::test]
async fn office_ws_streams_initial_snapshot_updates_ping_pong_and_removal() {
    let srv = WsTestServer::start("secret-ws-token").await;
    let cookie = srv
        .state
        .mint_local_session_cookie(Some("WS-Office/1.0"))
        .expect("mint cookie")
        .cookie_header;

    let mut req = srv.ws_url("/ws/office").into_client_request().unwrap();
    req.headers_mut().insert("Cookie", cookie.parse().unwrap());
    let (mut ws, _) = connect_async(req).await.expect("connect office ws");

    let initial = next_json(&mut ws).await;
    assert_eq!(initial["type"], "office_snapshot");
    assert_eq!(initial["sessions"], json!([]));

    // ping -> pong
    ws.send(WsMsg::Text(json!({ "type": "ping" }).to_string().into()))
        .await
        .unwrap();
    let pong = next_json(&mut ws).await;
    assert_eq!(pong["type"], "pong");

    // Opening a live chat pushes a snapshot containing it.
    let chat_id = srv.create_chat().await;
    let opened = next_office_snapshot(&mut ws, |v| {
        v["sessions"]
            .as_array()
            .is_some_and(|list| list.iter().any(|s| s["chatId"] == chat_id.as_str()))
    })
    .await;
    let view = opened["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["chatId"] == chat_id.as_str())
        .unwrap();
    assert_eq!(view["running"], false);
    assert_eq!(view["title"], "WS Chat");
    assert_eq!(view["agents"].as_array().unwrap().len(), 1);
    assert_eq!(view["agents"][0]["id"], "main");
    assert_eq!(view["agents"][0]["role"], "main");

    // A running turn pushes activity updates, then a final non-running snapshot.
    srv.state
        .manager
        .run_prompt(
            &chat_id,
            vec![PromptContentBlock::Text {
                text: "say hello".to_string(),
            }],
            None,
            false,
        )
        .await
        .expect("run prompt");

    let mut saw_running = false;
    let mut saw_replying = false;
    let mut saw_final = false;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while !saw_final {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        assert!(!remaining.is_zero(), "timed out waiting for office updates");
        let msg = tokio::time::timeout(remaining, ws.next())
            .await
            .expect("office update timeout")
            .expect("WS stream ended")
            .expect("WS error");
        let WsMsg::Text(text) = msg else { continue };
        let v: Value = serde_json::from_str(&text).expect("valid JSON");
        assert_eq!(
            v["type"], "office_snapshot",
            "unexpected office message: {v}"
        );
        let Some(view) = v["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["chatId"] == chat_id.as_str())
        else {
            continue;
        };
        saw_running |= view["running"] == true;
        if view["agents"][0]["activity"]["kind"] == "replying" {
            saw_replying = true;
        }
        if saw_running && view["running"] == false && view["agents"][0]["status"] == "completed" {
            saw_final = true;
        }
    }
    assert!(saw_running, "expected a running snapshot");
    assert!(saw_replying, "expected a replying activity snapshot");

    // Deleting the chat pushes a snapshot without it.
    srv.state
        .manager
        .delete_chat(&chat_id)
        .await
        .expect("delete");
    let removed = next_office_snapshot(&mut ws, |v| {
        v["sessions"]
            .as_array()
            .is_some_and(|list| list.iter().all(|s| s["chatId"] != chat_id.as_str()))
    })
    .await;
    assert_eq!(removed["sessions"], json!([]));
    let _ = ws.close(None).await;
}

#[tokio::test]
async fn office_ws_resyncs_with_latest_snapshot_after_lag() {
    let srv = WsTestServer::start("secret-ws-token").await;
    let cookie = srv
        .state
        .mint_local_session_cookie(Some("WS-Office/1.0"))
        .expect("mint cookie")
        .cookie_header;

    let mut req = srv.ws_url("/ws/office").into_client_request().unwrap();
    req.headers_mut().insert("Cookie", cookie.parse().unwrap());
    let (mut ws, _) = connect_async(req).await.expect("connect office ws");
    let initial = next_json(&mut ws).await;
    assert_eq!(initial["type"], "office_snapshot");

    // Publish more snapshots than the hub buffer holds without yielding, so the
    // connection's receiver lags and must resync from the hub's latest snapshot.
    let hub = srv.state.manager.office_hub();
    let mut view = OfficeSessionView {
        chat_id: "chat-lag".to_string(),
        title: None,
        project_id: None,
        running: false,
        waiting_for: None,
        agents: Vec::new(),
    };
    for i in 0..100u32 {
        view.title = Some(format!("title-{i}"));
        hub.upsert("chat-lag", view.clone());
    }
    hub.remove("chat-lag");

    let latest = next_office_snapshot(&mut ws, |_| true).await;
    assert_eq!(
        latest["sessions"],
        json!([]),
        "lagged receiver must resync from the latest snapshot"
    );
    let _ = ws.close(None).await;
}

type WsStream =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn connect_terminal(srv: &WsTestServer, chat_id: &str, cookie: Option<&str>) -> WsStream {
    let mut req = srv
        .ws_url(&format!("/ws/chats/{chat_id}/terminal"))
        .into_client_request()
        .unwrap();
    if let Some(cookie) = cookie {
        req.headers_mut().insert("Cookie", cookie.parse().unwrap());
    }
    connect_async(req).await.expect("connect terminal ws").0
}

async fn send_terminal_input(ws: &mut WsStream, data: &str) {
    ws.send(WsMsg::Text(
        json!({ "type": "input", "data": data }).to_string().into(),
    ))
    .await
    .unwrap();
}

async fn wait_for_terminal_output(ws: &mut WsStream, needle: &str, timeout: Duration) -> String {
    let deadline = tokio::time::Instant::now() + timeout;
    let mut out = String::new();
    while !out.contains(needle) {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        assert!(
            !remaining.is_zero(),
            "timed out waiting for {needle:?} in terminal output: {out:?}"
        );
        match tokio::time::timeout(remaining, ws.next()).await {
            Ok(Some(Ok(WsMsg::Binary(bytes)))) => out.push_str(&String::from_utf8_lossy(&bytes)),
            Ok(Some(Ok(WsMsg::Text(text)))) => out.push_str(&text),
            Ok(Some(Ok(WsMsg::Ping(_)))) | Ok(Some(Ok(WsMsg::Pong(_)))) => {}
            other => panic!("terminal closed while waiting for {needle:?}: {other:?}; got {out:?}"),
        }
    }
    out
}

async fn expect_terminal_close(ws: &mut WsStream) -> (Option<String>, Option<CloseCode>) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let mut error = None;
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        assert!(!remaining.is_zero(), "timed out waiting for terminal close");
        match tokio::time::timeout(remaining, ws.next()).await {
            Ok(Some(Ok(WsMsg::Text(text)))) => {
                let value: Value = serde_json::from_str(&text).expect("valid JSON error frame");
                if value["type"] == "error" {
                    error = value["message"].as_str().map(str::to_string);
                }
            }
            Ok(Some(Ok(WsMsg::Close(frame)))) => return (error, frame.map(|f| f.code)),
            Ok(Some(Ok(_))) => {}
            other => panic!("expected terminal close, got {other:?}"),
        }
    }
}

async fn wait_pty_active(srv: &WsTestServer, expected: usize, timeout: Duration) {
    let deadline = tokio::time::Instant::now() + timeout;
    while srv.state.pty.active_sessions() != expected {
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for {} active PTY sessions (now {})",
            expected,
            srv.state.pty.active_sessions()
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
async fn terminal_ws_rejects_unauthenticated_with_1008() {
    let srv = WsTestServer::start("secret-ws-token").await;
    let chat_id = srv.create_chat().await;

    let mut ws = connect_terminal(&srv, &chat_id, None).await;
    let (error, code) = expect_terminal_close(&mut ws).await;
    assert_eq!(error.as_deref(), Some("Unauthorized"));
    assert_eq!(code, Some(CloseCode::Policy));
    assert_eq!(srv.state.pty.active_sessions(), 0);
}

#[cfg(unix)]
#[tokio::test]
async fn terminal_ws_rejects_cwd_escaping_file_root_through_symlink() {
    let srv = WsTestServer::start("secret-ws-token").await;
    let chat_id = srv.create_chat().await;
    let cookie = srv
        .state
        .mint_local_session_cookie(Some("WS-Terminal/1.0"))
        .expect("mint cookie")
        .cookie_header;

    let outside = srv._tmp.path().join("outside-terminal");
    std::fs::create_dir_all(&outside).expect("mkdir outside");
    let real_workspace = srv.workspace_dir.with_file_name("ws-real");
    std::fs::rename(&srv.workspace_dir, &real_workspace).expect("move workspace");
    std::os::unix::fs::symlink(&outside, &srv.workspace_dir).expect("symlink workspace");

    let mut ws = connect_terminal(&srv, &chat_id, Some(&cookie)).await;
    let (error, code) = expect_terminal_close(&mut ws).await;
    assert_eq!(code, Some(CloseCode::Policy));
    assert!(
        error
            .unwrap_or_default()
            .contains("outside the allowed root"),
        "expected a confinement rejection"
    );
    assert_eq!(srv.state.pty.active_sessions(), 0);
}

#[cfg(unix)]
#[tokio::test]
async fn terminal_ws_spawns_shell_in_cwd_resizes_and_enforces_cap() {
    let pty = Arc::new(PtyManager::with_options(1, Some(PathBuf::from("/bin/sh"))));
    let srv = WsTestServer::start_with_pty("secret-ws-token", pty).await;
    let chat_id = srv.create_chat().await;
    let cookie = srv
        .state
        .mint_local_session_cookie(Some("WS-Terminal/1.0"))
        .expect("mint cookie")
        .cookie_header;

    let mut ws = connect_terminal(&srv, &chat_id, Some(&cookie)).await;
    ws.send(WsMsg::Text(
        json!({ "type": "resize", "cols": 100, "rows": 30 })
            .to_string()
            .into(),
    ))
    .await
    .unwrap();

    send_terminal_input(&mut ws, "pwd\r").await;
    let canonical = std::fs::canonicalize(&srv.workspace_dir).expect("canonical workspace");
    wait_for_terminal_output(
        &mut ws,
        &canonical.to_string_lossy(),
        Duration::from_secs(5),
    )
    .await;

    send_terminal_input(&mut ws, "stty size\r").await;
    wait_for_terminal_output(&mut ws, "30 100", Duration::from_secs(5)).await;
    assert_eq!(srv.state.pty.active_sessions(), 1);

    let mut second = connect_terminal(&srv, &chat_id, Some(&cookie)).await;
    let (error, code) = expect_terminal_close(&mut second).await;
    assert_eq!(code, Some(CloseCode::Again));
    assert!(
        error
            .unwrap_or_default()
            .contains("Too many open terminals")
    );
    assert_eq!(srv.state.pty.active_sessions(), 1);

    let _ = ws.close(None).await;
    wait_pty_active(&srv, 0, Duration::from_secs(5)).await;

    let mut third = connect_terminal(&srv, &chat_id, Some(&cookie)).await;
    send_terminal_input(&mut third, "echo READY_AFTER_RELEASE\r").await;
    wait_for_terminal_output(&mut third, "READY_AFTER_RELEASE", Duration::from_secs(5)).await;
    let _ = third.close(None).await;
    wait_pty_active(&srv, 0, Duration::from_secs(5)).await;
}

#[cfg(unix)]
fn process_alive(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    let rc = unsafe { libc::kill(pid, 0) };
    rc == 0 || std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
}

#[cfg(unix)]
#[tokio::test]
async fn terminal_ws_kills_child_process_when_client_closes() {
    let pty = Arc::new(PtyManager::with_options(2, Some(PathBuf::from("/bin/sh"))));
    let srv = WsTestServer::start_with_pty("secret-ws-token", pty).await;
    let chat_id = srv.create_chat().await;
    let cookie = srv
        .state
        .mint_local_session_cookie(Some("WS-Terminal/1.0"))
        .expect("mint cookie")
        .cookie_header;

    let mut ws = connect_terminal(&srv, &chat_id, Some(&cookie)).await;
    let pid_file = srv.workspace_dir.join("shell.pid");
    let command = format!("echo $$ > '{}'\r", pid_file.display());
    send_terminal_input(&mut ws, &command).await;

    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let pid = loop {
        if let Ok(text) = std::fs::read_to_string(&pid_file)
            && let Ok(pid) = text.trim().parse::<i32>()
        {
            break pid;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for shell pid file"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    };
    assert!(process_alive(pid), "shell should be running before close");

    let _ = ws.close(None).await;
    wait_pty_active(&srv, 0, Duration::from_secs(5)).await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while process_alive(pid) {
        assert!(
            tokio::time::Instant::now() < deadline,
            "shell process {pid} survived terminal close"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}
