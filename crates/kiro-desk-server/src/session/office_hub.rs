//! Shared office hub: the live, multi-session projection pushed over `/ws/office`.
//!
//! `OfficeHub` keeps one [`OfficeSessionView`] per live session and broadcasts a full
//! snapshot whenever the set changes. Snapshots are ordered by `chatId` so a client's
//! scene keeps a stable layout while agents move.

use std::collections::BTreeMap;
use std::sync::RwLock;

use tokio::sync::broadcast;

use crate::protocol::{OfficeSessionView, OfficeSessionsResponse};

/// Buffered snapshots per subscriber; a lagging client is resynced with the latest one.
const OFFICE_CHANNEL_CAPACITY: usize = 64;

/// Holds every live session's office view and publishes full snapshots on change.
pub struct OfficeHub {
    sessions: RwLock<BTreeMap<String, OfficeSessionView>>,
    tx: broadcast::Sender<OfficeSessionsResponse>,
}

impl Default for OfficeHub {
    fn default() -> Self {
        Self::new()
    }
}

impl OfficeHub {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(OFFICE_CHANNEL_CAPACITY);
        Self {
            sessions: RwLock::new(BTreeMap::new()),
            tx,
        }
    }

    /// Inserts or updates a session's view, publishing a snapshot only when it changed.
    pub fn upsert(&self, chat_id: &str, view: OfficeSessionView) {
        let mut sessions = self.sessions.write().expect("office hub rwlock poisoned");
        if sessions.get(chat_id) == Some(&view) {
            return;
        }
        sessions.insert(chat_id.to_string(), view);
        self.publish_locked(&sessions);
    }

    /// Removes a session from the office, publishing a snapshot only when it was present.
    pub fn remove(&self, chat_id: &str) {
        let mut sessions = self.sessions.write().expect("office hub rwlock poisoned");
        if sessions.remove(chat_id).is_none() {
            return;
        }
        self.publish_locked(&sessions);
    }

    /// Full snapshot of the live sessions, ordered by `chatId`.
    pub fn snapshot(&self) -> OfficeSessionsResponse {
        let sessions = self.sessions.read().expect("office hub rwlock poisoned");
        snapshot_locked(&sessions)
    }

    /// Subscribes and captures the current snapshot atomically, so an update cannot fall
    /// between the snapshot and the live updates.
    pub fn subscribe_with_snapshot(
        &self,
    ) -> (
        OfficeSessionsResponse,
        broadcast::Receiver<OfficeSessionsResponse>,
    ) {
        let sessions = self.sessions.read().expect("office hub rwlock poisoned");
        let snapshot = snapshot_locked(&sessions);
        let rx = self.tx.subscribe();
        (snapshot, rx)
    }

    fn publish_locked(&self, sessions: &BTreeMap<String, OfficeSessionView>) {
        if self.tx.receiver_count() == 0 {
            return;
        }
        let _ = self.tx.send(snapshot_locked(sessions));
    }
}

fn snapshot_locked(sessions: &BTreeMap<String, OfficeSessionView>) -> OfficeSessionsResponse {
    OfficeSessionsResponse {
        sessions: sessions.values().cloned().collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::WaitingFor;
    use tokio::sync::broadcast::error::TryRecvError;

    fn view(chat_id: &str, title: &str) -> OfficeSessionView {
        OfficeSessionView {
            chat_id: chat_id.to_string(),
            title: Some(title.to_string()),
            project_id: None,
            running: false,
            waiting_for: None,
            agents: Vec::new(),
        }
    }

    #[test]
    fn snapshot_is_sorted_by_chat_id_and_serializes_camel_case() {
        let hub = OfficeHub::new();
        hub.upsert("b", view("b", "Bee"));
        hub.upsert("a", view("a", "Ay"));

        let snapshot = hub.snapshot();
        let ids: Vec<&str> = snapshot
            .sessions
            .iter()
            .map(|s| s.chat_id.as_str())
            .collect();
        assert_eq!(ids, ["a", "b"]);

        let json = serde_json::to_value(&snapshot).unwrap();
        let first = &json["sessions"][0];
        assert_eq!(first["chatId"], "a");
        assert_eq!(first["title"], "Ay");
        assert_eq!(first["running"], false);
        assert!(first.get("projectId").is_none());
        assert!(first.get("waitingFor").is_none());
        assert_eq!(first["agents"], serde_json::json!([]));
    }

    #[test]
    fn view_serializes_waiting_for_and_project_in_camel_case() {
        let mut v = view("c", "See");
        v.title = None;
        v.project_id = Some("proj-1".to_string());
        v.running = true;
        v.waiting_for = Some(WaitingFor::Permission);

        let json = serde_json::to_value(&v).unwrap();
        assert!(json.get("title").is_none());
        assert_eq!(json["projectId"], "proj-1");
        assert_eq!(json["waitingFor"], "permission");
        assert_eq!(json["running"], true);
    }

    #[test]
    fn upsert_and_remove_publish_full_snapshots_only_on_change() {
        let hub = OfficeHub::new();
        let (initial, mut rx) = hub.subscribe_with_snapshot();
        assert!(initial.sessions.is_empty());

        hub.upsert("a", view("a", "A"));
        let first = rx.try_recv().expect("insert publishes a snapshot");
        assert_eq!(first.sessions.len(), 1);
        assert_eq!(first.sessions[0].chat_id, "a");

        hub.upsert("a", view("a", "A"));
        assert!(matches!(rx.try_recv(), Err(TryRecvError::Empty)));

        hub.upsert("b", view("b", "B"));
        let second = rx.try_recv().expect("change publishes a snapshot");
        let ids: Vec<&str> = second.sessions.iter().map(|s| s.chat_id.as_str()).collect();
        assert_eq!(ids, ["a", "b"]);

        hub.remove("a");
        let third = rx.try_recv().expect("removal publishes a snapshot");
        assert_eq!(third.sessions.len(), 1);
        assert_eq!(third.sessions[0].chat_id, "b");

        hub.remove("a");
        assert!(matches!(rx.try_recv(), Err(TryRecvError::Empty)));
    }

    #[test]
    fn upsert_without_subscribers_updates_map_but_skips_publish() {
        let hub = OfficeHub::new();
        assert_eq!(hub.tx.receiver_count(), 0);
        hub.upsert("a", view("a", "A"));
        assert_eq!(hub.snapshot().sessions.len(), 1);

        // A late subscriber sees the current state with no replay of skipped publishes.
        let (initial, mut rx) = hub.subscribe_with_snapshot();
        assert_eq!(initial.sessions.len(), 1);
        assert!(matches!(rx.try_recv(), Err(TryRecvError::Empty)));
    }

    #[test]
    fn subscribe_with_snapshot_captures_latest_and_receives_later_updates() {
        let hub = OfficeHub::new();
        hub.upsert("a", view("a", "A"));
        let (initial, mut rx) = hub.subscribe_with_snapshot();
        assert_eq!(initial.sessions[0].title.as_deref(), Some("A"));

        hub.upsert("a", view("a", "A2"));
        let update = rx.try_recv().expect("update after subscribe");
        assert_eq!(update.sessions[0].title.as_deref(), Some("A2"));
    }
}
