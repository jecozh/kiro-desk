//! Per-chat agent activity tracker: normalizes ACP session updates for the main
//! agent and its subagents into [`ActivityKind`] / [`OfficeAgent`] projections.
//!
//! Classification mirrors `classifyTool` in `web/src/util/toolRender.ts`. Labels and
//! targets are short, normalized phrases: never message/thought text, tool output,
//! or the full prompt.

use std::collections::HashMap;

use kiro_desk_core::db::now_iso_utc;
use kiro_desk_core::kiro_v3_files::kiro_tool_name;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::protocol::{KiroDeskEventPayload, SubagentStatus, SubagentSummary};

const MAIN_AGENT_ID: &str = "main";
const MAX_TARGET_CHARS: usize = 48;
const MAX_PURPOSE_CHARS: usize = 80;

/// One phase of an agent's work, as shown in the office views.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ActivityKind {
    Thinking,
    Replying,
    Reading,
    Searching,
    Editing,
    Running,
    Fetching,
    Browsing,
    Planning,
    Delegating,
    WaitingPermission,
    WaitingChoice,
    Compacting,
    Idle,
    Done,
    Failed,
    Stopped,
}

/// The visible activity of one agent at a point in time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentActivity {
    pub kind: ActivityKind,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    pub started_at: String,
    pub updated_at: String,
}

/// Whether an office agent is the session's main agent or one of its subagents.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OfficeRole {
    Main,
    Subagent,
}

/// Lifecycle status of an office agent. Main agents use idle/running/waiting and
/// their turn outcomes; subagents use working and their completion outcomes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OfficeAgentStatus {
    Idle,
    Pending,
    Running,
    Working,
    Waiting,
    Completed,
    Failed,
    Stopped,
}

/// One agent shown in the office: the main agent or a subagent of the chat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeAgent {
    pub id: String,
    pub role: OfficeRole,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stage_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    pub status: OfficeAgentStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity: Option<AgentActivity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub purpose: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// A short purpose line for a subagent from the `invoke_sub_agent` call's raw input:
/// its `explanation`, else its `prompt`, trimmed to a single capped line.
pub fn subagent_purpose(raw_input: Option<&Value>) -> Option<String> {
    let input = raw_input?.as_object()?;
    input
        .get("explanation")
        .and_then(Value::as_str)
        .and_then(|s| short_text(s, MAX_PURPOSE_CHARS))
        .or_else(|| {
            input
                .get("prompt")
                .and_then(Value::as_str)
                .and_then(|s| short_text(s, MAX_PURPOSE_CHARS))
        })
}

/// Normalizes a tool call into `(kind, label, target)`.
pub fn classify_tool_call(
    name: Option<&str>,
    title: Option<&str>,
    kind: Option<&str>,
    raw_input: Option<&Value>,
) -> (ActivityKind, String, Option<String>) {
    let input = raw_input.and_then(Value::as_object);
    match classify_tool(name, title, kind, input) {
        ToolCategory::Subtask => {
            let name = delegating_name(input, title);
            match name {
                Some(name) => (
                    ActivityKind::Delegating,
                    format!("Delegating: {name}"),
                    Some(name),
                ),
                None => (
                    ActivityKind::Delegating,
                    "Delegating a task".to_string(),
                    None,
                ),
            }
        }
        ToolCategory::Read => {
            let target = read_target(input);
            let label = match &target {
                Some(target) => format!("Reading {target}"),
                None => "Reading files".to_string(),
            };
            (ActivityKind::Reading, label, target)
        }
        ToolCategory::Grep => {
            let target = grep_target(input);
            (
                ActivityKind::Searching,
                "Searching the code".to_string(),
                target,
            )
        }
        ToolCategory::Write => {
            let target = input
                .and_then(|m| m.get("path"))
                .and_then(Value::as_str)
                .and_then(basename);
            let label = match &target {
                Some(target) => format!("Editing {target}"),
                None => "Editing a file".to_string(),
            };
            (ActivityKind::Editing, label, target)
        }
        ToolCategory::Shell => (
            ActivityKind::Running,
            "Running a command".to_string(),
            shell_target(input),
        ),
        ToolCategory::WebFetch => {
            let target = input
                .and_then(|m| m.get("url"))
                .and_then(Value::as_str)
                .and_then(host_of);
            let label = match &target {
                Some(host) => format!("Fetching {host}"),
                None => "Fetching a page".to_string(),
            };
            (ActivityKind::Fetching, label, target)
        }
        ToolCategory::WebSearch => (
            ActivityKind::Browsing,
            "Searching the web".to_string(),
            None,
        ),
        ToolCategory::Todo => (
            ActivityKind::Planning,
            "Updating the task list".to_string(),
            None,
        ),
        ToolCategory::Introspect => {
            let target = input.and_then(|m| {
                m.get("query")
                    .and_then(Value::as_str)
                    .and_then(|s| short_text(s, MAX_TARGET_CHARS))
                    .or_else(|| m.get("doc_path").and_then(Value::as_str).and_then(basename))
            });
            (
                ActivityKind::Searching,
                "Looking something up".to_string(),
                target,
            )
        }
        ToolCategory::Generic => {
            let label = title
                .and_then(|t| short_text(t, MAX_TARGET_CHARS))
                .or_else(|| name.and_then(|n| short_text(n, MAX_TARGET_CHARS)))
                .unwrap_or_else(|| "Running a tool".to_string());
            (ActivityKind::Running, label, None)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ToolCategory {
    Shell,
    Write,
    Read,
    Grep,
    Todo,
    WebFetch,
    WebSearch,
    Introspect,
    Subtask,
    Generic,
}

/// Mirrors `classifyTool` in `web/src/util/toolRender.ts`, with `invoke_sub_agent`
/// added for kiro's subagent tool call.
fn classify_tool(
    name: Option<&str>,
    title: Option<&str>,
    kind: Option<&str>,
    input: Option<&Map<String, Value>>,
) -> ToolCategory {
    if let Some(name) = name {
        return match name {
            "invoke_sub_agent" => ToolCategory::Subtask,
            "shell" => ToolCategory::Shell,
            "write" | "strReplace" => ToolCategory::Write,
            "read" => ToolCategory::Read,
            "grep" => ToolCategory::Grep,
            "todo_list" => ToolCategory::Todo,
            "web_fetch" => ToolCategory::WebFetch,
            "web_search" => ToolCategory::WebSearch,
            "introspect" => ToolCategory::Introspect,
            _ => ToolCategory::Generic,
        };
    }
    let has = |key: &str| input.is_some_and(|m| m.contains_key(key));
    let s = |key: &str| input.and_then(|m| m.get(key)).and_then(Value::as_str);
    let cmd = s("command");

    if title == Some("todo_list")
        || has("tasks")
        || has("task_list_description")
        || has("completed_task_ids")
        || has("remove_task_ids")
        || cmd.is_some_and(|cmd| matches!(cmd, "complete" | "add" | "remove" | "list"))
    {
        return ToolCategory::Todo;
    }
    if kind == Some("read")
        || input
            .and_then(|m| m.get("operations"))
            .is_some_and(Value::is_array)
        || title == Some("read")
    {
        return ToolCategory::Read;
    }
    if title == Some("grep") || (s("pattern").is_some() && !has("operations")) {
        return ToolCategory::Grep;
    }
    if kind == Some("search") && title != Some("web_search") {
        return ToolCategory::Grep;
    }
    if kind == Some("edit")
        || matches!(title, Some("write" | "strReplace"))
        || (matches!(cmd, Some("create" | "strReplace" | "insert")) && s("path").is_some())
        || (s("oldStr").is_some() && s("newStr").is_some())
    {
        return ToolCategory::Write;
    }
    if kind == Some("execute") || title == Some("shell") || cmd.is_some() {
        return ToolCategory::Shell;
    }
    if s("url").is_some() {
        return ToolCategory::WebFetch;
    }
    if s("query").is_some() && (kind == Some("search") || title == Some("web_search")) {
        return ToolCategory::WebSearch;
    }
    if title == Some("introspect") || s("doc_path").is_some() {
        return ToolCategory::Introspect;
    }
    ToolCategory::Generic
}

fn read_target(input: Option<&Map<String, Value>>) -> Option<String> {
    let input = input?;
    if let Some(path) = input.get("path").and_then(Value::as_str).and_then(basename) {
        return Some(path);
    }
    let operations = input.get("operations").and_then(Value::as_array)?;
    for op in operations {
        let Some(op) = op.as_object() else {
            continue;
        };
        if let Some(path) = op.get("path").and_then(Value::as_str).and_then(basename) {
            return Some(path);
        }
        if let Some(path) = op
            .get("image_paths")
            .and_then(Value::as_array)
            .and_then(|paths| paths.first())
            .and_then(Value::as_str)
            .and_then(basename)
        {
            return Some(path);
        }
    }
    None
}

fn grep_target(input: Option<&Map<String, Value>>) -> Option<String> {
    let input = input?;
    let pattern = input
        .get("pattern")
        .and_then(Value::as_str)
        .and_then(|s| short_text(s, MAX_TARGET_CHARS));
    let query = input
        .get("query")
        .and_then(Value::as_str)
        .and_then(|s| short_text(s, MAX_TARGET_CHARS));
    pattern
        .or(query)
        .or_else(|| input.get("path").and_then(Value::as_str).and_then(basename))
}

fn shell_target(input: Option<&Map<String, Value>>) -> Option<String> {
    let command = input?.get("command")?.as_str()?;
    let line = command
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())?;
    short_text(line, MAX_TARGET_CHARS)
}

fn delegating_name(input: Option<&Map<String, Value>>, title: Option<&str>) -> Option<String> {
    input
        .and_then(|m| m.get("name"))
        .and_then(Value::as_str)
        .and_then(|s| short_text(s, MAX_TARGET_CHARS))
        .or_else(|| title.and_then(|t| short_text(t, MAX_TARGET_CHARS)))
}

fn basename(path: &str) -> Option<String> {
    let path = path.trim();
    if path.is_empty() {
        return None;
    }
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    short_text(name, MAX_TARGET_CHARS)
}

fn host_of(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    if let Ok(parsed) = url::Url::parse(raw)
        && let Some(host) = parsed.host_str()
        && !host.is_empty()
    {
        return short_text(host, MAX_TARGET_CHARS);
    }
    let (_, rest) = raw.split_once("://").unwrap_or(("", raw));
    let host = rest
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("")
        .rsplit('@')
        .next()
        .unwrap_or("");
    short_text(host, MAX_TARGET_CHARS)
}

fn short_text(raw: &str, max: usize) -> Option<String> {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return None;
    }
    Some(cap_chars(&collapsed, max))
}

fn cap_chars(value: &str, max: usize) -> String {
    if value.chars().count() <= max {
        return value.to_string();
    }
    let mut out: String = value.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn kiro_meta(update: &Value) -> Option<&Map<String, Value>> {
    update
        .get("_meta")
        .and_then(Value::as_object)
        .and_then(|m| m.get("kiro"))
        .and_then(Value::as_object)
}

#[derive(Debug, Clone)]
struct AgentSlot {
    agent: OfficeAgent,
    active_tool_call: Option<String>,
}

impl AgentSlot {
    fn observe_update(&mut self, update: &Value, at: &str) -> bool {
        let update_kind = update
            .get("sessionUpdate")
            .and_then(Value::as_str)
            .unwrap_or("");
        match update_kind {
            "agent_thought_chunk" => {
                self.active_tool_call = None;
                self.set_activity(ActivityKind::Thinking, "Thinking", None, None, at)
            }
            "agent_message_chunk" => {
                self.active_tool_call = None;
                self.set_activity(ActivityKind::Replying, "Writing a reply", None, None, at)
            }
            "tool_call" => {
                let tool_call_id = update
                    .get("toolCallId")
                    .and_then(Value::as_str)
                    .filter(|id| !id.is_empty());
                let title = update.get("title").and_then(Value::as_str);
                let kind = update.get("kind").and_then(Value::as_str);
                let raw_input = update.get("rawInput");
                let name = kiro_tool_name(title, kiro_meta(update));
                let (activity_kind, label, target) =
                    classify_tool_call(name.as_deref(), title, kind, raw_input);
                self.active_tool_call = tool_call_id.map(str::to_string);
                self.set_activity(
                    activity_kind,
                    &label,
                    target,
                    tool_call_id.map(str::to_string),
                    at,
                )
            }
            "tool_call_update" => {
                let Some(tool_call_id) = update
                    .get("toolCallId")
                    .and_then(Value::as_str)
                    .filter(|id| !id.is_empty())
                else {
                    return false;
                };
                if self.active_tool_call.as_deref() != Some(tool_call_id) {
                    return false;
                }
                match update.get("status").and_then(Value::as_str) {
                    Some("completed") => {
                        self.active_tool_call = None;
                        self.set_activity(ActivityKind::Thinking, "Thinking", None, None, at)
                    }
                    Some("failed") => {
                        self.active_tool_call = None;
                        let target = self
                            .agent
                            .activity
                            .as_ref()
                            .and_then(|activity| activity.target.clone());
                        self.set_activity(
                            ActivityKind::Failed,
                            "Tool failed",
                            target,
                            Some(tool_call_id.to_string()),
                            at,
                        )
                    }
                    _ => false,
                }
            }
            _ => false,
        }
    }

    fn set_activity(
        &mut self,
        kind: ActivityKind,
        label: &str,
        target: Option<String>,
        tool_call_id: Option<String>,
        at: &str,
    ) -> bool {
        let same_shape = self.agent.activity.as_ref().is_some_and(|current| {
            current.kind == kind
                && current.label == label
                && current.target.as_deref() == target.as_deref()
        });
        if same_shape {
            let mut tool_changed = false;
            if let Some(current) = self.agent.activity.as_mut() {
                tool_changed = current.tool_call_id != tool_call_id;
                current.tool_call_id = tool_call_id;
                current.updated_at = at.to_string();
            }
            self.agent.updated_at = at.to_string();
            return tool_changed;
        }
        self.agent.activity = Some(AgentActivity {
            kind,
            label: label.to_string(),
            target,
            tool_call_id,
            started_at: at.to_string(),
            updated_at: at.to_string(),
        });
        self.agent.updated_at = at.to_string();
        true
    }

    fn set_status(&mut self, status: OfficeAgentStatus, at: &str) -> bool {
        if self.agent.status == status {
            return false;
        }
        self.agent.status = status;
        self.agent.updated_at = at.to_string();
        true
    }
}

fn main_slot(at: &str) -> AgentSlot {
    AgentSlot {
        agent: OfficeAgent {
            id: MAIN_AGENT_ID.to_string(),
            role: OfficeRole::Main,
            name: "Agent".to_string(),
            stage_name: None,
            tool_call_id: None,
            status: OfficeAgentStatus::Idle,
            activity: Some(AgentActivity {
                kind: ActivityKind::Idle,
                label: "Idle".to_string(),
                target: None,
                tool_call_id: None,
                started_at: at.to_string(),
                updated_at: at.to_string(),
            }),
            purpose: None,
            created_at: at.to_string(),
            updated_at: at.to_string(),
        },
        active_tool_call: None,
    }
}

fn subagent_summary(slot: &AgentSlot) -> SubagentSummary {
    let agent = &slot.agent;
    let status = match agent.status {
        OfficeAgentStatus::Pending => SubagentStatus::Pending,
        OfficeAgentStatus::Completed => SubagentStatus::Completed,
        OfficeAgentStatus::Failed | OfficeAgentStatus::Stopped => SubagentStatus::Failed,
        _ => SubagentStatus::Working,
    };
    let activity = match agent.status {
        OfficeAgentStatus::Working => agent
            .activity
            .as_ref()
            .map(|activity| activity.label.clone()),
        OfficeAgentStatus::Stopped => Some("Stopped".to_string()),
        _ => None,
    };
    SubagentSummary {
        session_id: agent.id.clone(),
        stage_name: agent.name.clone(),
        tool_call_id: agent.tool_call_id.clone(),
        status,
        activity,
        created_at: agent.created_at.clone(),
        updated_at: agent.updated_at.clone(),
    }
}

/// Tracks the main agent and its subagents for one live chat.
///
/// Mutating methods return `true` only when the visible projection changed, so repeated
/// chunks of the same kind/label never trigger an event.
#[derive(Debug, Clone)]
pub struct ActivityTracker {
    main: AgentSlot,
    subagents: HashMap<String, AgentSlot>,
    compaction_resume: Option<OfficeAgentStatus>,
}

impl Default for ActivityTracker {
    fn default() -> Self {
        Self::new()
    }
}

impl ActivityTracker {
    pub fn new() -> Self {
        Self::new_at(&now_iso_utc())
    }

    fn new_at(at: &str) -> Self {
        Self {
            main: main_slot(at),
            subagents: HashMap::new(),
            compaction_resume: None,
        }
    }

    /// Sets the main agent's display name from the session's current agent mode.
    pub fn set_main_name(&mut self, name: &str) -> bool {
        let name = name.trim();
        if name.is_empty() || self.main.agent.name == name {
            return false;
        }
        self.main.agent.name = name.to_string();
        self.main.agent.updated_at = now_iso_utc();
        true
    }

    /// Observes one of the main agent's own ACP session updates.
    pub fn observe_main(&mut self, update: &Value) -> bool {
        self.observe_main_at(update, &now_iso_utc())
    }

    fn observe_main_at(&mut self, update: &Value, at: &str) -> bool {
        let changed = self.main.observe_update(update, at);
        let inactive = matches!(
            self.main.agent.status,
            OfficeAgentStatus::Idle
                | OfficeAgentStatus::Completed
                | OfficeAgentStatus::Failed
                | OfficeAgentStatus::Stopped
        );
        let status_changed = if inactive {
            self.main.set_status(OfficeAgentStatus::Running, at)
        } else {
            false
        };
        changed || status_changed
    }

    /// Observes one of a subagent's isolated ACP session updates.
    pub fn observe_subagent(&mut self, subagent_id: &str, update: &Value) -> bool {
        self.observe_subagent_at(subagent_id, update, &now_iso_utc())
    }

    fn observe_subagent_at(&mut self, subagent_id: &str, update: &Value, at: &str) -> bool {
        let Some(slot) = self.subagents.get_mut(subagent_id) else {
            return false;
        };
        if !matches!(
            slot.agent.status,
            OfficeAgentStatus::Working | OfficeAgentStatus::Pending
        ) {
            return false;
        }
        slot.observe_update(update, at)
    }

    /// Records a subagent started by its parent `invoke_sub_agent` tool call.
    pub fn subagent_started(
        &mut self,
        subagent_id: &str,
        tool_call_id: &str,
        name: &str,
        purpose: Option<&str>,
    ) -> bool {
        self.subagent_started_at(subagent_id, tool_call_id, name, purpose, &now_iso_utc())
    }

    fn subagent_started_at(
        &mut self,
        subagent_id: &str,
        tool_call_id: &str,
        name: &str,
        purpose: Option<&str>,
        at: &str,
    ) -> bool {
        if self.subagents.contains_key(subagent_id) {
            return false;
        }
        let trimmed = name.trim();
        let name = if trimmed.is_empty() {
            subagent_id
        } else {
            trimmed
        };
        let agent = OfficeAgent {
            id: subagent_id.to_string(),
            role: OfficeRole::Subagent,
            name: name.to_string(),
            stage_name: Some(name.to_string()),
            tool_call_id: Some(tool_call_id.to_string()),
            status: OfficeAgentStatus::Working,
            activity: None,
            purpose: purpose
                .map(str::trim)
                .filter(|purpose| !purpose.is_empty())
                .map(str::to_string),
            created_at: at.to_string(),
            updated_at: at.to_string(),
        };
        self.subagents.insert(
            subagent_id.to_string(),
            AgentSlot {
                agent,
                active_tool_call: None,
            },
        );
        true
    }

    /// Marks the subagent started by `tool_call_id` as completed or failed.
    pub fn subagent_finished(&mut self, tool_call_id: &str, ok: bool) -> bool {
        self.subagent_finished_at(tool_call_id, ok, &now_iso_utc())
    }

    fn subagent_finished_at(&mut self, tool_call_id: &str, ok: bool, at: &str) -> bool {
        for slot in self.subagents.values_mut() {
            if slot.agent.tool_call_id.as_deref() != Some(tool_call_id)
                || slot.agent.status != OfficeAgentStatus::Working
            {
                continue;
            }
            slot.active_tool_call = None;
            slot.agent.status = if ok {
                OfficeAgentStatus::Completed
            } else {
                OfficeAgentStatus::Failed
            };
            slot.agent.activity = Some(AgentActivity {
                kind: if ok {
                    ActivityKind::Done
                } else {
                    ActivityKind::Failed
                },
                label: if ok { "Done" } else { "Failed" }.to_string(),
                target: None,
                tool_call_id: None,
                started_at: at.to_string(),
                updated_at: at.to_string(),
            });
            slot.agent.updated_at = at.to_string();
            return true;
        }
        false
    }

    /// Called when the parent turn ends: any subagent still marked working was stopped with it.
    pub fn subagents_turn_ended(&mut self) -> bool {
        self.subagents_turn_ended_at(&now_iso_utc())
    }

    fn subagents_turn_ended_at(&mut self, at: &str) -> bool {
        let mut changed = false;
        for slot in self.subagents.values_mut() {
            if slot.agent.status != OfficeAgentStatus::Working {
                continue;
            }
            slot.active_tool_call = None;
            slot.agent.status = OfficeAgentStatus::Stopped;
            slot.agent.activity = Some(AgentActivity {
                kind: ActivityKind::Stopped,
                label: "Stopped".to_string(),
                target: None,
                tool_call_id: None,
                started_at: at.to_string(),
                updated_at: at.to_string(),
            });
            slot.agent.updated_at = at.to_string();
            changed = true;
        }
        changed
    }

    pub fn turn_started(&mut self) -> bool {
        self.turn_started_at(&now_iso_utc())
    }

    fn turn_started_at(&mut self, at: &str) -> bool {
        self.main.active_tool_call = None;
        self.compaction_resume = None;
        let mut changed = self.main.set_status(OfficeAgentStatus::Running, at);
        changed |= self
            .main
            .set_activity(ActivityKind::Thinking, "Thinking", None, None, at);
        changed
    }

    pub fn turn_ended(&mut self, stop_reason: &str) -> bool {
        self.turn_ended_at(stop_reason, &now_iso_utc())
    }

    fn turn_ended_at(&mut self, stop_reason: &str, at: &str) -> bool {
        self.main.active_tool_call = None;
        self.compaction_resume = None;
        let (status, kind, label) = if matches!(stop_reason, "cancelled" | "interrupted") {
            (OfficeAgentStatus::Stopped, ActivityKind::Stopped, "Stopped")
        } else {
            (OfficeAgentStatus::Completed, ActivityKind::Done, "Done")
        };
        let mut changed = self.main.set_status(status, at);
        changed |= self.main.set_activity(kind, label, None, None, at);
        changed
    }

    pub fn turn_error(&mut self) -> bool {
        self.turn_error_at(&now_iso_utc())
    }

    fn turn_error_at(&mut self, at: &str) -> bool {
        self.main.active_tool_call = None;
        self.compaction_resume = None;
        let mut changed = self.main.set_status(OfficeAgentStatus::Failed, at);
        changed |= self
            .main
            .set_activity(ActivityKind::Failed, "Failed", None, None, at);
        changed
    }

    pub fn process_exited(&mut self) -> bool {
        self.process_exited_at(&now_iso_utc())
    }

    fn process_exited_at(&mut self, at: &str) -> bool {
        self.main.active_tool_call = None;
        self.compaction_resume = None;
        let mid_work = matches!(
            self.main.agent.status,
            OfficeAgentStatus::Running | OfficeAgentStatus::Waiting
        );
        let (status, kind, label) = if mid_work {
            (OfficeAgentStatus::Stopped, ActivityKind::Stopped, "Stopped")
        } else {
            (OfficeAgentStatus::Idle, ActivityKind::Idle, "Idle")
        };
        let mut changed = self.main.set_status(status, at);
        changed |= self.main.set_activity(kind, label, None, None, at);
        changed
    }

    pub fn permission_waiting(&mut self) -> bool {
        self.permission_waiting_at(&now_iso_utc())
    }

    fn permission_waiting_at(&mut self, at: &str) -> bool {
        let mut changed = self.main.set_status(OfficeAgentStatus::Waiting, at);
        changed |= self.main.set_activity(
            ActivityKind::WaitingPermission,
            "Waiting for your approval",
            None,
            None,
            at,
        );
        changed
    }

    pub fn permission_settled(&mut self) -> bool {
        self.permission_settled_at(&now_iso_utc())
    }

    fn permission_settled_at(&mut self, at: &str) -> bool {
        if self.main.agent.activity.as_ref().map(|a| a.kind)
            != Some(ActivityKind::WaitingPermission)
        {
            return false;
        }
        self.resume_after_wait(at)
    }

    pub fn choice_waiting(&mut self) -> bool {
        self.choice_waiting_at(&now_iso_utc())
    }

    fn choice_waiting_at(&mut self, at: &str) -> bool {
        let mut changed = self.main.set_status(OfficeAgentStatus::Waiting, at);
        changed |= self.main.set_activity(
            ActivityKind::WaitingChoice,
            "Waiting for your answer",
            None,
            None,
            at,
        );
        changed
    }

    pub fn choice_settled(&mut self) -> bool {
        self.choice_settled_at(&now_iso_utc())
    }

    fn choice_settled_at(&mut self, at: &str) -> bool {
        if self.main.agent.activity.as_ref().map(|a| a.kind) != Some(ActivityKind::WaitingChoice) {
            return false;
        }
        self.resume_after_wait(at)
    }

    fn resume_after_wait(&mut self, at: &str) -> bool {
        let mut changed = self.main.set_status(OfficeAgentStatus::Running, at);
        changed |= self
            .main
            .set_activity(ActivityKind::Thinking, "Thinking", None, None, at);
        changed
    }

    pub fn compaction_started(&mut self) -> bool {
        self.compaction_started_at(&now_iso_utc())
    }

    fn compaction_started_at(&mut self, at: &str) -> bool {
        if self.main.agent.activity.as_ref().map(|a| a.kind) == Some(ActivityKind::Compacting) {
            return false;
        }
        self.compaction_resume = Some(self.main.agent.status);
        let mut changed = self.main.set_status(OfficeAgentStatus::Running, at);
        changed |= self.main.set_activity(
            ActivityKind::Compacting,
            "Compacting the conversation",
            None,
            None,
            at,
        );
        changed
    }

    pub fn compaction_finished(&mut self) -> bool {
        self.compaction_finished_at(&now_iso_utc())
    }

    fn compaction_finished_at(&mut self, at: &str) -> bool {
        if self.main.agent.activity.as_ref().map(|a| a.kind) != Some(ActivityKind::Compacting) {
            self.compaction_resume = None;
            return false;
        }
        let previous = self
            .compaction_resume
            .take()
            .unwrap_or(OfficeAgentStatus::Idle);
        let (status, kind, label) = if previous == OfficeAgentStatus::Running {
            (
                OfficeAgentStatus::Running,
                ActivityKind::Thinking,
                "Thinking",
            )
        } else {
            (OfficeAgentStatus::Idle, ActivityKind::Idle, "Idle")
        };
        let mut changed = self.main.set_status(status, at);
        changed |= self.main.set_activity(kind, label, None, None, at);
        changed
    }

    /// Applies a recorded chat event's main-agent lifecycle effect. Subagent updates
    /// arrive through `observe_subagent` instead, never through the event store.
    pub fn apply_event(&mut self, payload: &KiroDeskEventPayload) -> bool {
        let at = now_iso_utc();
        match payload {
            KiroDeskEventPayload::SessionUpdate { update } => self.observe_main_at(update, &at),
            KiroDeskEventPayload::TurnStarted { .. } => self.turn_started_at(&at),
            KiroDeskEventPayload::TurnEnded { stop_reason, .. } => {
                self.turn_ended_at(stop_reason, &at)
            }
            KiroDeskEventPayload::TurnError { .. } => self.turn_error_at(&at),
            KiroDeskEventPayload::ProcessExited { .. } => self.process_exited_at(&at),
            KiroDeskEventPayload::PermissionWaiting { .. } => self.permission_waiting_at(&at),
            KiroDeskEventPayload::PermissionSettled { .. } => self.permission_settled_at(&at),
            KiroDeskEventPayload::ChoiceWaiting { .. } => self.choice_waiting_at(&at),
            KiroDeskEventPayload::ChoiceSettled { .. } => self.choice_settled_at(&at),
            KiroDeskEventPayload::Compaction { params } => {
                if params.status.status_type == "started" {
                    self.compaction_started_at(&at)
                } else {
                    self.compaction_finished_at(&at)
                }
            }
            _ => false,
        }
    }

    /// Main agent first, then subagents sorted by `created_at` ascending.
    pub fn snapshot(&self) -> Vec<OfficeAgent> {
        let mut out = Vec::with_capacity(self.subagents.len() + 1);
        out.push(self.main.agent.clone());
        let mut subs: Vec<&AgentSlot> = self.subagents.values().collect();
        subs.sort_by(|a, b| {
            a.agent
                .created_at
                .cmp(&b.agent.created_at)
                .then_with(|| a.agent.id.cmp(&b.agent.id))
        });
        out.extend(subs.into_iter().map(|slot| slot.agent.clone()));
        out
    }

    /// Snapshot of all tracked subagents sorted by `created_at` ascending.
    pub fn subagents(&self) -> Vec<SubagentSummary> {
        let mut slots: Vec<&AgentSlot> = self.subagents.values().collect();
        slots.sort_by(|a, b| {
            a.agent
                .created_at
                .cmp(&b.agent.created_at)
                .then_with(|| a.agent.id.cmp(&b.agent.id))
        });
        slots.into_iter().map(subagent_summary).collect()
    }

    pub fn subagent(&self, subagent_id: &str) -> Option<SubagentSummary> {
        self.subagents.get(subagent_id).map(subagent_summary)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const T0: &str = "2026-01-01T00:00:00.000Z";
    const T1: &str = "2026-01-01T00:00:01.000Z";
    const T2: &str = "2026-01-01T00:00:02.000Z";
    const T3: &str = "2026-01-01T00:00:03.000Z";

    fn activity_of(update: &Value) -> AgentActivity {
        let mut tracker = ActivityTracker::new_at(T0);
        assert!(tracker.observe_main_at(update, T1));
        tracker.snapshot()[0].activity.clone().unwrap()
    }

    fn tool_call(title: &str, kind: &str, raw_input: Value) -> Value {
        json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tc-1",
            "title": title,
            "kind": kind,
            "status": "in_progress",
            "rawInput": raw_input,
        })
    }

    #[test]
    fn main_thought_and_message_chunks_dedupe() {
        let mut tracker = ActivityTracker::new_at(T0);
        let thought_a = json!({
            "sessionUpdate": "agent_thought_chunk",
            "content": { "type": "text", "text": "SECRET_THOUGHT_A" },
        });
        let thought_b = json!({
            "sessionUpdate": "agent_thought_chunk",
            "content": { "type": "text", "text": "SECRET_THOUGHT_B" },
        });
        let message_a = json!({
            "sessionUpdate": "agent_message_chunk",
            "content": { "type": "text", "text": "SECRET_MESSAGE_A" },
        });
        let message_b = json!({
            "sessionUpdate": "agent_message_chunk",
            "content": { "type": "text", "text": "SECRET_MESSAGE_B" },
        });

        assert!(tracker.observe_main_at(&thought_a, T1));
        assert!(!tracker.observe_main_at(&thought_b, T2));

        let activity = tracker.snapshot()[0].activity.clone().unwrap();
        assert_eq!(activity.kind, ActivityKind::Thinking);
        assert_eq!(activity.label, "Thinking");
        assert_eq!(activity.target, None);
        assert_eq!(activity.started_at, T1);
        // Repeated chunks bump timestamps but never change the projection.
        assert_eq!(activity.updated_at, T2);

        assert!(tracker.observe_main_at(&message_a, T3));
        assert!(!tracker.observe_main_at(&message_b, T3));
        let activity = tracker.snapshot()[0].activity.clone().unwrap();
        assert_eq!(activity.kind, ActivityKind::Replying);
        assert_eq!(activity.label, "Writing a reply");
        assert_eq!(activity.started_at, T3);

        let serialized = serde_json::to_string(&tracker.snapshot()).unwrap();
        assert!(!serialized.contains("SECRET_"));
    }

    #[test]
    fn classifies_read_and_operations() {
        let mut tracker = ActivityTracker::new_at(T0);
        assert!(tracker.observe_main_at(
            &tool_call("Read file", "read", json!({ "path": "src/lib/main.rs" })),
            T1
        ));
        let activity = tracker.snapshot()[0].activity.clone().unwrap();
        assert_eq!(activity.kind, ActivityKind::Reading);
        assert_eq!(activity.label, "Reading main.rs");
        assert_eq!(activity.target.as_deref(), Some("main.rs"));
        assert_eq!(activity.tool_call_id.as_deref(), Some("tc-1"));

        let via_ops = tool_call(
            "Read images",
            "other",
            json!({
                "operations": [{ "image_paths": ["assets/screens/home.png"] }]
            }),
        );
        let activity = activity_of(&via_ops);
        assert_eq!(activity.kind, ActivityKind::Reading);
        assert_eq!(activity.label, "Reading home.png");
        assert_eq!(activity.target.as_deref(), Some("home.png"));

        let no_target = activity_of(&json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tc-2",
            "title": "Read README.md",
            "kind": "read",
        }));
        assert_eq!(no_target.kind, ActivityKind::Reading);
        assert_eq!(no_target.label, "Reading files");
        assert_eq!(no_target.target, None);
    }

    #[test]
    fn classifies_search_and_web_search() {
        let grep = activity_of(&tool_call(
            "Search code",
            "search",
            json!({ "pattern": "agentSubtaskId", "path": "src/manager.rs" }),
        ));
        assert_eq!(grep.kind, ActivityKind::Searching);
        assert_eq!(grep.label, "Searching the code");
        assert_eq!(grep.target.as_deref(), Some("agentSubtaskId"));

        // kind 'search' with a pattern is code search; web_search uses `query`.
        let semantic = activity_of(&tool_call(
            "semantic_search",
            "search",
            json!({ "query": "office" }),
        ));
        assert_eq!(semantic.kind, ActivityKind::Searching);
        assert_eq!(semantic.label, "Searching the code");

        let web = activity_of(&tool_call(
            "web_search",
            "other",
            json!({ "query": "rust url crate" }),
        ));
        assert_eq!(web.kind, ActivityKind::Browsing);
        assert_eq!(web.label, "Searching the web");
        assert_eq!(web.target, None);
    }

    #[test]
    fn classifies_editing_and_shell() {
        let edit = activity_of(&tool_call(
            "Edit file",
            "edit",
            json!({ "path": "web/src/app.ts" }),
        ));
        assert_eq!(edit.kind, ActivityKind::Editing);
        assert_eq!(edit.label, "Editing app.ts");
        assert_eq!(edit.target.as_deref(), Some("app.ts"));

        let str_replace = activity_of(&tool_call(
            "strReplace",
            "other",
            json!({ "oldStr": "a", "newStr": "b" }),
        ));
        assert_eq!(str_replace.kind, ActivityKind::Editing);
        assert_eq!(str_replace.label, "Editing a file");
        assert_eq!(str_replace.target, None);

        let long_command = "cargo test --workspace --all-targets -- --nocapture\nsecond line";
        let shell = activity_of(&tool_call(
            "Run tests",
            "execute",
            json!({ "command": long_command }),
        ));
        assert_eq!(shell.kind, ActivityKind::Running);
        assert_eq!(shell.label, "Running a command");
        let target = shell.target.expect("command preview");
        assert_eq!(target.chars().count(), MAX_TARGET_CHARS);
        assert!(target.ends_with('…'));
        assert!(target.starts_with("cargo test --workspace"));
        assert!(!target.contains('\n'));
    }

    #[test]
    fn classifies_fetch_todo_introspect_and_delegation() {
        let fetch = activity_of(&tool_call(
            "Fetch docs",
            "fetch",
            json!({ "url": "https://docs.example.com:8443/page?q=1" }),
        ));
        assert_eq!(fetch.kind, ActivityKind::Fetching);
        assert_eq!(fetch.label, "Fetching docs.example.com");
        assert_eq!(fetch.target.as_deref(), Some("docs.example.com"));

        let todo = activity_of(&tool_call(
            "todo_list",
            "other",
            json!({ "tasks": [{ "task_description": "ship it" }] }),
        ));
        assert_eq!(todo.kind, ActivityKind::Planning);
        assert_eq!(todo.label, "Updating the task list");
        assert_eq!(todo.target, None);

        let introspect = activity_of(&tool_call(
            "introspect",
            "other",
            json!({ "query": "session/load" }),
        ));
        assert_eq!(introspect.kind, ActivityKind::Searching);
        assert_eq!(introspect.label, "Looking something up");
        assert_eq!(introspect.target.as_deref(), Some("session/load"));

        let delegate = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tc-sub",
            "title": "Research agent",
            "status": "in_progress",
            "rawInput": { "name": "researcher", "prompt": "SECRET_PROMPT" },
            "_meta": { "kiro": { "kind": "agent-subtask", "agentSubtaskId": "sub-1" } },
        });
        let delegate = activity_of(&delegate);
        assert_eq!(delegate.kind, ActivityKind::Delegating);
        assert_eq!(delegate.label, "Delegating: researcher");
        assert_eq!(delegate.target.as_deref(), Some("researcher"));
        assert_eq!(delegate.tool_call_id.as_deref(), Some("tc-sub"));
    }

    #[test]
    fn classifies_fallback_title_and_named_tools() {
        // A bare title keeps the subagent tool-call phrasing used by SubagentSummary.
        let fallback = activity_of(&json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "sub-tc-99",
            "title": "Reading main.rs",
            "status": "in_progress",
        }));
        assert_eq!(fallback.kind, ActivityKind::Running);
        assert_eq!(fallback.label, "Reading main.rs");
        assert_eq!(fallback.target, None);

        let bare = activity_of(&json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tc-x",
            "kind": "other",
            "rawInput": { "unknown": true },
        }));
        assert_eq!(bare.kind, ActivityKind::Running);
        assert_eq!(bare.label, "Running a tool");

        // A named MCP tool is generic, like classifyTool's `if (tool.name) return 'generic'`.
        let named = activity_of(&json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tc-mcp",
            "title": "@custom/read",
            "kind": "read",
            "rawInput": { "path": "should-not-be-read.rs" },
            "_meta": { "kiro": { "serverName": "custom" } },
        }));
        assert_eq!(named.kind, ActivityKind::Running);
        assert_eq!(named.label, "@custom/read");
        assert_eq!(named.target, None);
    }

    #[test]
    fn tool_call_update_completes_to_thinking_and_marks_failures() {
        let mut tracker = ActivityTracker::new_at(T0);
        assert!(tracker.observe_main_at(
            &tool_call("Read file", "read", json!({ "path": "src/x.rs" })),
            T1
        ));
        let completed = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tc-1",
            "status": "completed",
            "rawOutput": { "SECRET_OUTPUT": true },
        });
        assert!(tracker.observe_main_at(&completed, T2));
        let activity = tracker.snapshot()[0].activity.clone().unwrap();
        assert_eq!(activity.kind, ActivityKind::Thinking);
        assert_eq!(activity.label, "Thinking");
        assert_eq!(activity.tool_call_id, None);
        // Duplicate completion or an update for another call is ignored.
        assert!(!tracker.observe_main_at(&completed, T2));
        assert!(!tracker.observe_main_at(
            &json!({
                "sessionUpdate": "tool_call_update",
                "toolCallId": "other",
                "status": "completed",
            }),
            T2
        ));

        assert!(tracker.observe_main_at(
            &tool_call("Run tests", "execute", json!({ "command": "npm test" })),
            T2
        ));
        let failed = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tc-1",
            "status": "failed",
        });
        assert!(tracker.observe_main_at(&failed, T3));
        let activity = tracker.snapshot()[0].activity.clone().unwrap();
        assert_eq!(activity.kind, ActivityKind::Failed);
        assert_eq!(activity.label, "Tool failed");
        assert_eq!(activity.target.as_deref(), Some("npm test"));
        assert_eq!(activity.tool_call_id.as_deref(), Some("tc-1"));
        // The next update moves on.
        assert!(tracker.observe_main_at(
            &json!({
                "sessionUpdate": "agent_thought_chunk",
                "content": { "type": "text", "text": "retrying" },
            }),
            T3
        ));
        assert_eq!(
            tracker.snapshot()[0].activity.as_ref().unwrap().kind,
            ActivityKind::Thinking
        );
    }

    #[test]
    fn subagent_lifecycle_and_summary_stay_compatible() {
        let mut tracker = ActivityTracker::new_at(T0);
        assert!(tracker.subagent_started_at(
            "sub-1",
            "tc-1",
            "researcher",
            Some("Find the parser"),
            T1
        ));
        assert!(!tracker.subagent_started_at("sub-1", "tc-1", "researcher", None, T2));

        let snapshot = tracker.snapshot();
        assert_eq!(snapshot.len(), 2);
        assert_eq!(snapshot[0].id, "main");
        assert_eq!(snapshot[0].role, OfficeRole::Main);
        assert_eq!(snapshot[1].id, "sub-1");
        assert_eq!(snapshot[1].role, OfficeRole::Subagent);
        assert_eq!(snapshot[1].name, "researcher");
        assert_eq!(snapshot[1].stage_name.as_deref(), Some("researcher"));
        assert_eq!(snapshot[1].tool_call_id.as_deref(), Some("tc-1"));
        assert_eq!(snapshot[1].status, OfficeAgentStatus::Working);
        assert_eq!(snapshot[1].purpose.as_deref(), Some("Find the parser"));
        assert_eq!(snapshot[1].activity, None);

        let summary = &tracker.subagents()[0];
        assert_eq!(summary.session_id, "sub-1");
        assert_eq!(summary.stage_name, "researcher");
        assert_eq!(summary.tool_call_id.as_deref(), Some("tc-1"));
        assert_eq!(summary.status, SubagentStatus::Working);
        assert_eq!(summary.activity, None);

        // Thought/message chunks drive the subagent's activity, deduped per kind.
        let thought = json!({
            "sessionUpdate": "agent_thought_chunk",
            "content": { "type": "text", "text": "SECRET_SUBAGENT_THOUGHT" },
        });
        assert!(tracker.observe_subagent_at("sub-1", &thought, T2));
        assert!(!tracker.observe_subagent_at("sub-1", &thought, T2));
        assert_eq!(
            tracker.subagent("sub-1").unwrap().activity.as_deref(),
            Some("Thinking")
        );
        assert!(tracker.observe_subagent_at(
            "sub-1",
            &json!({
                "sessionUpdate": "agent_message_chunk",
                "content": { "type": "text", "text": "SECRET_SUBAGENT_MESSAGE" },
            }),
            T2
        ));
        assert_eq!(
            tracker.subagent("sub-1").unwrap().activity.as_deref(),
            Some("Writing a reply")
        );
        assert!(!tracker.observe_subagent_at("unknown", &thought, T2));

        let sub_tool = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "sub-tc-99",
            "title": "Reading main.rs",
            "status": "in_progress",
        });
        assert!(tracker.observe_subagent_at("sub-1", &sub_tool, T3));
        assert!(!tracker.observe_subagent_at("sub-1", &sub_tool, T3));
        assert_eq!(
            tracker.subagent("sub-1").unwrap().activity.as_deref(),
            Some("Reading main.rs")
        );
        assert_eq!(
            tracker.snapshot()[1].activity.as_ref().unwrap().kind,
            ActivityKind::Running
        );

        // Its own completion returns to thinking.
        assert!(tracker.observe_subagent_at(
            "sub-1",
            &json!({
                "sessionUpdate": "tool_call_update",
                "toolCallId": "sub-tc-99",
                "status": "completed",
            }),
            T3
        ));
        assert_eq!(
            tracker.snapshot()[1].activity.as_ref().unwrap().kind,
            ActivityKind::Thinking
        );

        // Parent finishes the subagent tool call.
        assert!(tracker.subagent_finished_at("tc-1", true, T3));
        assert!(!tracker.subagent_finished_at("tc-1", true, T3));
        let snapshot = tracker.snapshot();
        assert_eq!(snapshot[1].status, OfficeAgentStatus::Completed);
        assert_eq!(
            snapshot[1].activity.as_ref().unwrap().kind,
            ActivityKind::Done
        );
        let final_summary = tracker.subagent("sub-1").unwrap();
        assert_eq!(final_summary.status, SubagentStatus::Completed);
        assert_eq!(final_summary.activity, None);
        // Updates after finishing are ignored.
        assert!(!tracker.observe_subagent_at("sub-1", &thought, T3));

        // A second subagent still working is stopped when the turn ends.
        assert!(tracker.subagent_started_at("sub-2", "tc-2", "lint", None, T2));
        assert!(tracker.subagents_turn_ended_at(T3));
        assert!(!tracker.subagents_turn_ended_at(T3));
        let list = tracker.subagents();
        let lint = list.iter().find(|s| s.session_id == "sub-2").unwrap();
        assert_eq!(lint.status, SubagentStatus::Failed);
        assert_eq!(lint.activity.as_deref(), Some("Stopped"));
        let lint_agent = tracker
            .snapshot()
            .into_iter()
            .find(|a| a.id == "sub-2")
            .unwrap();
        assert_eq!(lint_agent.status, OfficeAgentStatus::Stopped);
        assert_eq!(
            lint_agent.activity.as_ref().unwrap().kind,
            ActivityKind::Stopped
        );

        let serialized = serde_json::to_string(&tracker.snapshot()).unwrap();
        assert!(!serialized.contains("SECRET_"));
        assert!(!serialized.contains("Reading main.rs"), "{serialized}");
    }

    #[test]
    fn subagent_failed_finish_maps_to_failed_summary() {
        let mut tracker = ActivityTracker::new_at(T0);
        assert!(tracker.subagent_started_at("sub-1", "tc-1", "builder", None, T1));
        assert!(tracker.subagent_finished_at("tc-1", false, T2));
        let summary = tracker.subagent("sub-1").unwrap();
        assert_eq!(summary.status, SubagentStatus::Failed);
        assert_eq!(summary.activity, None);
        let agent = &tracker.snapshot()[1];
        assert_eq!(agent.status, OfficeAgentStatus::Failed);
        assert_eq!(agent.activity.as_ref().unwrap().kind, ActivityKind::Failed);
    }

    #[test]
    fn main_lifecycle_states() {
        let mut tracker = ActivityTracker::new_at(T0);
        let main = &tracker.snapshot()[0];
        assert_eq!(main.status, OfficeAgentStatus::Idle);
        assert_eq!(main.activity.as_ref().unwrap().kind, ActivityKind::Idle);
        assert_eq!(main.activity.as_ref().unwrap().label, "Idle");

        assert!(tracker.turn_started_at(T1));
        let main = &tracker.snapshot()[0];
        assert_eq!(main.status, OfficeAgentStatus::Running);
        assert_eq!(main.activity.as_ref().unwrap().kind, ActivityKind::Thinking);

        assert!(tracker.permission_waiting_at(T1));
        assert!(!tracker.permission_waiting_at(T1));
        let main = &tracker.snapshot()[0];
        assert_eq!(main.status, OfficeAgentStatus::Waiting);
        assert_eq!(
            main.activity.as_ref().unwrap().kind,
            ActivityKind::WaitingPermission
        );
        assert_eq!(
            main.activity.as_ref().unwrap().label,
            "Waiting for your approval"
        );
        assert!(tracker.permission_settled_at(T2));
        assert!(!tracker.permission_settled_at(T2));
        let main = &tracker.snapshot()[0];
        assert_eq!(main.status, OfficeAgentStatus::Running);
        assert_eq!(main.activity.as_ref().unwrap().kind, ActivityKind::Thinking);

        assert!(tracker.choice_waiting_at(T2));
        let main = &tracker.snapshot()[0];
        assert_eq!(main.status, OfficeAgentStatus::Waiting);
        assert_eq!(
            main.activity.as_ref().unwrap().kind,
            ActivityKind::WaitingChoice
        );
        assert_eq!(
            main.activity.as_ref().unwrap().label,
            "Waiting for your answer"
        );
        assert!(tracker.choice_settled_at(T3));
        assert!(!tracker.choice_settled_at(T3));
        assert_eq!(
            tracker.snapshot()[0].activity.as_ref().unwrap().kind,
            ActivityKind::Thinking
        );

        assert!(tracker.compaction_started_at(T3));
        assert!(!tracker.compaction_started_at(T3));
        let main = &tracker.snapshot()[0];
        assert_eq!(main.status, OfficeAgentStatus::Running);
        assert_eq!(
            main.activity.as_ref().unwrap().kind,
            ActivityKind::Compacting
        );
        assert_eq!(
            main.activity.as_ref().unwrap().label,
            "Compacting the conversation"
        );
        assert!(tracker.compaction_finished_at(T3));
        assert!(!tracker.compaction_finished_at(T3));
        let main = &tracker.snapshot()[0];
        assert_eq!(main.status, OfficeAgentStatus::Running);
        assert_eq!(main.activity.as_ref().unwrap().kind, ActivityKind::Thinking);

        assert!(tracker.turn_ended_at("end_turn", T3));
        let main = &tracker.snapshot()[0];
        assert_eq!(main.status, OfficeAgentStatus::Completed);
        assert_eq!(main.activity.as_ref().unwrap().kind, ActivityKind::Done);
        assert_eq!(main.activity.as_ref().unwrap().label, "Done");

        assert!(tracker.turn_started_at(T3));
        assert!(tracker.turn_ended_at("cancelled", T3));
        let main = &tracker.snapshot()[0];
        assert_eq!(main.status, OfficeAgentStatus::Stopped);
        assert_eq!(main.activity.as_ref().unwrap().kind, ActivityKind::Stopped);

        assert!(tracker.turn_started_at(T3));
        assert!(tracker.turn_error_at(T3));
        let main = &tracker.snapshot()[0];
        assert_eq!(main.status, OfficeAgentStatus::Failed);
        assert_eq!(main.activity.as_ref().unwrap().kind, ActivityKind::Failed);

        // Idle process exit returns to idle.
        assert!(tracker.process_exited_at(T3));
        let main = &tracker.snapshot()[0];
        assert_eq!(main.status, OfficeAgentStatus::Idle);
        assert_eq!(main.activity.as_ref().unwrap().kind, ActivityKind::Idle);

        // Process exit mid-turn marks the work stopped.
        assert!(tracker.turn_started_at(T3));
        assert!(tracker.process_exited_at(T3));
        let main = &tracker.snapshot()[0];
        assert_eq!(main.status, OfficeAgentStatus::Stopped);
        assert_eq!(main.activity.as_ref().unwrap().kind, ActivityKind::Stopped);

        // Compaction while idle returns to idle afterwards.
        assert!(tracker.compaction_started_at(T3));
        assert!(tracker.compaction_finished_at(T3));
        let main = &tracker.snapshot()[0];
        assert_eq!(main.status, OfficeAgentStatus::Idle);
        assert_eq!(main.activity.as_ref().unwrap().kind, ActivityKind::Idle);
    }

    #[test]
    fn apply_event_wires_main_lifecycle() {
        let mut tracker = ActivityTracker::new_at(T0);
        assert!(tracker.apply_event(&KiroDeskEventPayload::TurnStarted {
            prompt: Vec::new(),
            attachments: None,
        }));
        assert_eq!(tracker.snapshot()[0].status, OfficeAgentStatus::Running);

        assert!(tracker.apply_event(&KiroDeskEventPayload::ChoiceWaiting {
            tool_call_id: "tc-choice".to_string(),
        }));
        assert_eq!(
            tracker.snapshot()[0].activity.as_ref().unwrap().kind,
            ActivityKind::WaitingChoice
        );
        assert!(tracker.apply_event(&KiroDeskEventPayload::ChoiceSettled {
            tool_call_id: "tc-choice".to_string(),
            client_id: None,
        }));
        assert_eq!(
            tracker.snapshot()[0].activity.as_ref().unwrap().kind,
            ActivityKind::Thinking
        );

        assert!(
            tracker.apply_event(&KiroDeskEventPayload::PermissionWaiting {
                permission: crate::protocol::PendingPermission {
                    request_id: "r-1".to_string(),
                    tool_call_id: Some("tc-1".to_string()),
                    title: "Run shell".to_string(),
                    kind: None,
                    options: Vec::new(),
                },
            })
        );
        assert_eq!(
            tracker.snapshot()[0].activity.as_ref().unwrap().kind,
            ActivityKind::WaitingPermission
        );
        assert!(
            tracker.apply_event(&KiroDeskEventPayload::PermissionSettled {
                request_id: "r-1".to_string(),
            })
        );
        assert_eq!(
            tracker.snapshot()[0].activity.as_ref().unwrap().kind,
            ActivityKind::Thinking
        );

        let compaction = |status_type: &str| KiroDeskEventPayload::Compaction {
            params: crate::protocol::KiroCompactionStatusParams {
                session_id: "sess-1".to_string(),
                status: crate::protocol::CompactionStatus {
                    status_type: status_type.to_string(),
                },
                summary: None,
            },
        };
        assert!(tracker.apply_event(&compaction("started")));
        assert_eq!(
            tracker.snapshot()[0].activity.as_ref().unwrap().kind,
            ActivityKind::Compacting
        );
        assert!(tracker.apply_event(&compaction("completed")));
        assert_eq!(
            tracker.snapshot()[0].activity.as_ref().unwrap().kind,
            ActivityKind::Thinking
        );

        assert!(
            !tracker.apply_event(&KiroDeskEventPayload::SubagentsChanged {
                subagents: Vec::new(),
            })
        );
        assert!(tracker.apply_event(&KiroDeskEventPayload::TurnEnded {
            stop_reason: "end_turn".to_string(),
            stats: None,
        }));
        assert_eq!(tracker.snapshot()[0].status, OfficeAgentStatus::Completed);

        assert!(tracker.apply_event(&KiroDeskEventPayload::TurnStarted {
            prompt: Vec::new(),
            attachments: None,
        }));
        assert!(tracker.apply_event(&KiroDeskEventPayload::TurnError {
            message: "boom".to_string(),
        }));
        assert_eq!(tracker.snapshot()[0].status, OfficeAgentStatus::Failed);

        assert!(tracker.apply_event(&KiroDeskEventPayload::ProcessExited {
            code: Some(1),
            signal: None,
        }));
        assert_eq!(tracker.snapshot()[0].status, OfficeAgentStatus::Idle);
    }

    #[test]
    fn purpose_prefers_explanation_then_truncated_prompt() {
        let with_explanation = json!({
            "name": "researcher",
            "explanation": "Find\n  every   mention of the tracker",
            "prompt": "ignored",
        });
        assert_eq!(
            subagent_purpose(Some(&with_explanation)).as_deref(),
            Some("Find every mention of the tracker")
        );

        let long_prompt = "x".repeat(200);
        let with_prompt = json!({ "name": "builder", "prompt": long_prompt });
        let purpose = subagent_purpose(Some(&with_prompt)).unwrap();
        assert_eq!(purpose.chars().count(), MAX_PURPOSE_CHARS);
        assert!(purpose.ends_with('…'));

        assert_eq!(subagent_purpose(Some(&json!({ "name": "empty" }))), None);
        assert_eq!(subagent_purpose(None), None);
    }

    #[test]
    fn office_agent_serializes_camel_case_and_omits_none() {
        let mut tracker = ActivityTracker::new_at(T0);
        assert!(tracker.set_main_name("Kiro Desk"));
        assert!(!tracker.set_main_name("Kiro Desk"));
        assert!(tracker.subagent_started_at("sub-1", "tc-1", "researcher", Some("dig"), T1));
        assert!(tracker.observe_main_at(
            &tool_call("Read file", "read", json!({ "path": "src/x.rs" })),
            T2
        ));

        let value = serde_json::to_value(tracker.snapshot()).unwrap();
        let main = &value[0];
        assert_eq!(main["id"], "main");
        assert_eq!(main["role"], "main");
        assert_eq!(main["name"], "Kiro Desk");
        assert_eq!(main["status"], "running");
        assert_eq!(main["activity"]["kind"], "reading");
        assert_eq!(main["activity"]["label"], "Reading x.rs");
        assert_eq!(main["activity"]["target"], "x.rs");
        assert_eq!(main["activity"]["toolCallId"], "tc-1");
        assert_eq!(main["activity"]["startedAt"], T2);
        assert_eq!(main["activity"]["updatedAt"], T2);
        assert_eq!(main["createdAt"], T0);
        assert!(main.get("stageName").is_none());
        assert!(main.get("purpose").is_none());

        let sub = &value[1];
        assert_eq!(sub["role"], "subagent");
        assert_eq!(sub["stageName"], "researcher");
        assert_eq!(sub["toolCallId"], "tc-1");
        assert_eq!(sub["purpose"], "dig");
        assert_eq!(sub["status"], "working");
    }
}
