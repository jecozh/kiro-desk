//! Confined PTY terminal sessions over `/ws/chats/{id}/terminal`.
//!
//! Each connection spawns a login shell in the chat's working directory after the usual
//! `file_root` confinement check. Output is streamed as binary WebSocket frames; the client
//! sends JSON control frames (`{"type":"input","data":...}`, `{"type":"resize","cols":N,"rows":M}`)
//! or raw binary input. The child is killed and reaped when the socket closes.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as AxumPath, State};
use axum::http::HeaderMap;
use axum::http::header::COOKIE;
use axum::response::Response;
use futures_util::{SinkExt, StreamExt};
use kiro_desk_core::confined_file::{ConfineFailure, RequireKind, resolve_chat_path};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::state::AppState;

pub const DEFAULT_MAX_PTY_SESSIONS: usize = 4;

const READ_BUFFER_BYTES: usize = 16 * 1024;
const OUTPUT_CHANNEL_CAPACITY: usize = 64;
/// Small window to accumulate PTY reads before sending a frame; input still flows meanwhile.
const OUTPUT_COALESCE_WINDOW: Duration = Duration::from_millis(2);
const MAX_COALESCED_FRAME_BYTES: usize = 64 * 1024;
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(20);
const WS_MAX_MESSAGE_BYTES: usize = 16 * 1024 * 1024;
const MAX_COLS: u64 = 1000;
const MAX_ROWS: u64 = 500;

/// Per-server cap on concurrent PTY sessions. A slot is held for the lifetime of a socket.
pub struct PtyManager {
    max_sessions: usize,
    active: AtomicUsize,
    shell: Option<PathBuf>,
}

impl PtyManager {
    pub fn new(max_sessions: usize) -> Self {
        Self::with_options(max_sessions, None)
    }

    /// `shell` overrides `$SHELL`; tests use it to pick a predictable shell.
    pub fn with_options(max_sessions: usize, shell: Option<PathBuf>) -> Self {
        Self {
            max_sessions: max_sessions.max(1),
            active: AtomicUsize::new(0),
            shell,
        }
    }

    pub fn max_sessions(&self) -> usize {
        self.max_sessions
    }

    pub fn active_sessions(&self) -> usize {
        self.active.load(Ordering::Acquire)
    }

    fn try_acquire(self: &Arc<Self>) -> Option<PtySessionSlot> {
        let mut current = self.active.load(Ordering::Acquire);
        loop {
            if current >= self.max_sessions {
                return None;
            }
            match self.active.compare_exchange_weak(
                current,
                current + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => {
                    return Some(PtySessionSlot {
                        manager: Arc::clone(self),
                    });
                }
                Err(actual) => current = actual,
            }
        }
    }
}

struct PtySessionSlot {
    manager: Arc<PtyManager>,
}

impl Drop for PtySessionSlot {
    fn drop(&mut self) {
        self.manager.active.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Resolves a chat's cwd past symlinks and requires it to stay inside `file_root`.
pub fn confine_terminal_cwd(cwd: &Path, file_root: &Path) -> Result<PathBuf, ConfineFailure> {
    resolve_chat_path(cwd, file_root, Some(""), RequireKind::Directory)
        .map(|resolved| resolved.real)
        .map_err(|failure| {
            if failure.status == 404 && std::fs::metadata(cwd).is_ok_and(|meta| meta.is_dir()) {
                ConfineFailure::new(403, "Workspace folder is outside the allowed root")
            } else {
                failure
            }
        })
}

fn cookie_header(headers: &HeaderMap) -> Option<&str> {
    headers.get(COOKIE).and_then(|value| value.to_str().ok())
}

/// `GET /ws/chats/{id}/terminal`
pub async fn terminal_ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let authorized = !state.auth_enabled() || state.has_valid_session(cookie_header(&headers));
    ws.max_message_size(WS_MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| handle_terminal_socket(socket, state, authorized, id))
}

async fn send_terminal_json(
    sink: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    value: &Value,
) -> bool {
    sink.send(Message::Text(value.to_string().into()))
        .await
        .is_ok()
}

async fn close_terminal_with_error(
    sink: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    code: u16,
    reason: &'static str,
    error_message: impl Into<String>,
) {
    let message = error_message.into();
    let _ = send_terminal_json(sink, &json!({ "type": "error", "message": message })).await;
    let _ = sink
        .send(Message::Close(Some(CloseFrame {
            code,
            reason: reason.into(),
        })))
        .await;
    let _ = sink.close().await;
}

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
    reader: Box<dyn Read + Send>,
    writer: Box<dyn Write + Send>,
}

/// Accumulates adjacent PTY reads so bursts travel as fewer, larger frames.
struct PendingOutput {
    bytes: Vec<u8>,
}

impl PendingOutput {
    fn new() -> Self {
        Self {
            bytes: Vec::with_capacity(MAX_COALESCED_FRAME_BYTES),
        }
    }

    fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    fn len(&self) -> usize {
        self.bytes.len()
    }

    fn push(&mut self, chunk: &[u8]) {
        self.bytes.extend_from_slice(chunk);
    }

    fn take(&mut self) -> Vec<u8> {
        self.bytes.split_off(0)
    }
}

fn shell_command(cwd: &Path, shell_override: Option<&Path>) -> CommandBuilder {
    #[cfg(unix)]
    let mut cmd = {
        let shell = shell_override
            .map(Path::to_path_buf)
            .or_else(|| std::env::var_os("SHELL").map(PathBuf::from))
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or_else(|| PathBuf::from("/bin/sh"));
        let mut cmd = CommandBuilder::new(shell);
        cmd.arg("-l");
        cmd
    };
    #[cfg(windows)]
    let mut cmd = {
        let shell = shell_override
            .map(Path::to_path_buf)
            .or_else(|| std::env::var_os("COMSPEC").map(PathBuf::from))
            .unwrap_or_else(|| PathBuf::from("cmd.exe"));
        CommandBuilder::new(shell)
    };

    cmd.cwd(cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd
}

fn spawn_shell(manager: &PtyManager, cwd: &Path) -> Result<PtySession, String> {
    let pair = native_pty_system()
        .openpty(PtySize::default())
        .map_err(|err| format!("Failed to open PTY: {err}"))?;
    let mut child = pair
        .slave
        .spawn_command(shell_command(cwd, manager.shell.as_deref()))
        .map_err(|err| format!("Failed to start shell: {err}"))?;
    drop(pair.slave);

    let reader = match pair.master.try_clone_reader() {
        Ok(reader) => reader,
        Err(err) => {
            let _ = child.kill();
            return Err(format!("Failed to read PTY: {err}"));
        }
    };
    let writer = match pair.master.take_writer() {
        Ok(writer) => writer,
        Err(err) => {
            let _ = child.kill();
            return Err(format!("Failed to write PTY: {err}"));
        }
    };
    Ok(PtySession {
        master: pair.master,
        child,
        reader,
        writer,
    })
}

fn clamp_pty_size(cols: u64, rows: u64) -> PtySize {
    PtySize {
        cols: cols.clamp(1, MAX_COLS) as u16,
        rows: rows.clamp(1, MAX_ROWS) as u16,
        pixel_width: 0,
        pixel_height: 0,
    }
}

enum ClientMessage {
    Input(Vec<u8>),
    Resize(PtySize),
}

fn parse_client_text(raw: &str) -> Result<ClientMessage, String> {
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw) else {
        return Ok(ClientMessage::Input(raw.as_bytes().to_vec()));
    };
    match map.get("type").and_then(Value::as_str) {
        Some("input") => {
            let data = map
                .get("data")
                .and_then(Value::as_str)
                .ok_or_else(|| "input requires a string data field".to_string())?;
            Ok(ClientMessage::Input(data.as_bytes().to_vec()))
        }
        Some("resize") => {
            let cols = map
                .get("cols")
                .and_then(Value::as_u64)
                .ok_or_else(|| "resize requires cols and rows".to_string())?;
            let rows = map
                .get("rows")
                .and_then(Value::as_u64)
                .ok_or_else(|| "resize requires cols and rows".to_string())?;
            Ok(ClientMessage::Resize(clamp_pty_size(cols, rows)))
        }
        Some(other) => Err(format!("Unknown message type: {other}")),
        None => Ok(ClientMessage::Input(raw.as_bytes().to_vec())),
    }
}

async fn terminate_child(mut child: Box<dyn Child + Send + Sync>) {
    #[cfg(unix)]
    if let Some(pid) = child.process_id() {
        // Signal the shell's process group so its foreground jobs go with it.
        unsafe {
            libc::kill(-(pid as i32), libc::SIGHUP);
        }
    }
    let _ = child.kill();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = child.wait();
    })
    .await;
}

async fn handle_terminal_socket(
    socket: WebSocket,
    state: Arc<AppState>,
    authorized: bool,
    chat_id: String,
) {
    let (mut sink, mut stream) = socket.split();

    if !authorized {
        close_terminal_with_error(&mut sink, 1008, "Unauthorized", "Unauthorized").await;
        return;
    }

    // Resolve before taking a slot, so a rejected chat cannot exhaust the pool.
    let cwd = match state.manager.get_chat_cwd(&chat_id).await {
        Ok(cwd) => cwd,
        Err(_) => {
            close_terminal_with_error(&mut sink, 1008, "Chat not found", "Chat not found").await;
            return;
        }
    };
    let cwd = match confine_terminal_cwd(&cwd, &state.config.file_root) {
        Ok(cwd) => cwd,
        Err(failure) => {
            close_terminal_with_error(&mut sink, 1008, "Forbidden", failure.error).await;
            return;
        }
    };

    let Some(slot) = state.pty.try_acquire() else {
        close_terminal_with_error(
            &mut sink,
            1013,
            "Terminal limit reached",
            "Too many open terminals; close one and try again",
        )
        .await;
        return;
    };

    let session = match spawn_shell(&state.pty, &cwd) {
        Ok(session) => session,
        Err(message) => {
            close_terminal_with_error(&mut sink, 1011, "PTY failed", message).await;
            return;
        }
    };
    let PtySession {
        master,
        child,
        reader,
        mut writer,
    } = session;

    let (out_tx, mut out_rx) = mpsc::channel::<Vec<u8>>(OUTPUT_CHANNEL_CAPACITY);
    let reader_task = tokio::task::spawn_blocking(move || {
        let mut reader = reader;
        let mut buf = vec![0u8; READ_BUFFER_BYTES];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if out_tx.blocking_send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
    });

    let mut heartbeat = tokio::time::interval(HEARTBEAT_INTERVAL);
    heartbeat.tick().await;
    let mut alive = true;
    let mut pending_out = PendingOutput::new();
    let mut flush_scheduled = false;
    let flush_timer = tokio::time::sleep(OUTPUT_COALESCE_WINDOW);
    tokio::pin!(flush_timer);

    loop {
        tokio::select! {
            chunk = out_rx.recv() => {
                match chunk {
                    Some(bytes) => {
                        if pending_out.is_empty() {
                            flush_timer
                                .as_mut()
                                .reset(tokio::time::Instant::now() + OUTPUT_COALESCE_WINDOW);
                            flush_scheduled = true;
                        }
                        pending_out.push(&bytes);
                        while pending_out.len() < MAX_COALESCED_FRAME_BYTES {
                            match out_rx.try_recv() {
                                Ok(next) => pending_out.push(&next),
                                Err(mpsc::error::TryRecvError::Empty)
                                | Err(mpsc::error::TryRecvError::Disconnected) => break,
                            }
                        }
                        if pending_out.len() >= MAX_COALESCED_FRAME_BYTES {
                            flush_scheduled = false;
                            if sink.send(Message::Binary(pending_out.take().into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    None => {
                        if !pending_out.is_empty()
                            && sink.send(Message::Binary(pending_out.take().into())).await.is_err()
                        {
                            break;
                        }
                        let _ = sink
                            .send(Message::Close(Some(CloseFrame {
                                code: 1000,
                                reason: "Session ended".into(),
                            })))
                            .await;
                        break;
                    }
                }
            }

            _ = &mut flush_timer, if flush_scheduled => {
                flush_scheduled = false;
                if !pending_out.is_empty()
                    && sink.send(Message::Binary(pending_out.take().into())).await.is_err()
                {
                    break;
                }
            }

            _ = heartbeat.tick() => {
                if !alive {
                    let _ = sink.close().await;
                    break;
                }
                alive = false;
                if sink.send(Message::Ping(Vec::new().into())).await.is_err() {
                    break;
                }
            }

            incoming = stream.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        alive = true;
                        match parse_client_text(&text) {
                            Ok(ClientMessage::Input(bytes)) => {
                                if writer.write_all(&bytes).and_then(|_| writer.flush()).is_err() {
                                    break;
                                }
                            }
                            Ok(ClientMessage::Resize(size)) => {
                                let _ = master.resize(size);
                            }
                            Err(message) => {
                                let _ = send_terminal_json(
                                    &mut sink,
                                    &json!({ "type": "error", "message": message }),
                                ).await;
                            }
                        }
                    }
                    Some(Ok(Message::Binary(bytes))) => {
                        alive = true;
                        if writer.write_all(&bytes).and_then(|_| writer.flush()).is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        alive = true;
                        if sink.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Pong(_))) => {
                        alive = true;
                    }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                }
            }
        }
    }

    drop(writer);
    drop(master);
    terminate_child(child).await;
    let _ = tokio::time::timeout(Duration::from_secs(1), reader_task).await;
    drop(slot);
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn slot_cap_rejects_extra_sessions_and_releases_on_drop() {
        let manager = Arc::new(PtyManager::new(1));
        let first = manager.try_acquire().expect("first slot");
        assert!(
            manager.try_acquire().is_none(),
            "cap must reject a second slot"
        );
        assert_eq!(manager.active_sessions(), 1);
        drop(first);
        assert_eq!(manager.active_sessions(), 0);
        let again = manager.try_acquire().expect("slot released");
        drop(again);
    }

    #[test]
    fn parses_input_resize_and_raw_text() {
        match parse_client_text(r#"{"type":"input","data":"ls\r"}"#).unwrap() {
            ClientMessage::Input(bytes) => assert_eq!(bytes, b"ls\r"),
            _ => panic!("expected input"),
        }
        match parse_client_text(r#"{"type":"resize","cols":120,"rows":40}"#).unwrap() {
            ClientMessage::Resize(size) => {
                assert_eq!(size.cols, 120);
                assert_eq!(size.rows, 40);
            }
            _ => panic!("expected resize"),
        }
        match parse_client_text("echo hi").unwrap() {
            ClientMessage::Input(bytes) => assert_eq!(bytes, b"echo hi"),
            _ => panic!("expected raw input"),
        }
        assert!(parse_client_text(r#"{"type":"resize","cols":10}"#).is_err());
        assert!(parse_client_text(r#"{"type":"bogus"}"#).is_err());
        let clamped = clamp_pty_size(0, 99_999);
        assert_eq!(clamped.cols, 1);
        assert_eq!(clamped.rows, MAX_ROWS as u16);
    }

    #[test]
    fn pending_output_coalesces_chunks_in_order_without_loss() {
        let mut pending = PendingOutput::new();
        assert!(pending.is_empty());
        pending.push(b"hel");
        pending.push(b"lo ");
        assert_eq!(pending.len(), 6);
        assert_eq!(pending.take(), b"hello ");
        assert!(pending.is_empty());

        let mut pending = PendingOutput::new();
        let chunk = vec![b'x'; 4096];
        let chunks = MAX_COALESCED_FRAME_BYTES / chunk.len();
        for _ in 0..chunks - 1 {
            pending.push(&chunk);
            assert!(pending.len() < MAX_COALESCED_FRAME_BYTES);
        }
        pending.push(&chunk);
        assert!(pending.len() >= MAX_COALESCED_FRAME_BYTES);
        assert_eq!(pending.take().len(), chunks * chunk.len());
        assert!(pending.is_empty());
    }

    #[test]
    fn confines_cwd_and_rejects_missing_or_escaped_directories() {
        let tmp = TempDir::new().expect("tempdir");
        let file_root = tmp.path().join("root");
        let workspace = file_root.join("ws");
        std::fs::create_dir_all(&workspace).expect("mkdir");
        let resolved = confine_terminal_cwd(&workspace, &file_root).expect("inside root");
        assert_eq!(resolved, std::fs::canonicalize(&workspace).unwrap());

        let missing = file_root.join("gone");
        let err = confine_terminal_cwd(&missing, &file_root).expect_err("missing dir");
        assert_eq!(err.status, 404);

        #[cfg(unix)]
        {
            let outside = tmp.path().join("outside");
            std::fs::create_dir_all(&outside).expect("mkdir outside");
            let link = file_root.join("escape");
            std::os::unix::fs::symlink(&outside, &link).expect("symlink");
            let err = confine_terminal_cwd(&link, &file_root).expect_err("symlink escape");
            assert_eq!(err.status, 403);

            let sibling = tmp.path().join("sibling");
            std::fs::create_dir_all(&sibling).expect("mkdir sibling");
            let err = confine_terminal_cwd(&sibling, &file_root).expect_err("outside root");
            assert_eq!(err.status, 403);
        }
    }
}
