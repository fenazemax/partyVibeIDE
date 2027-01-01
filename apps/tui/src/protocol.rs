use serde::{Deserialize, Serialize};

use crate::theme::Theme;

pub const MAX_BYTES: usize = 16_384;
pub const MAX_ATTACHMENTS: usize = 6;
pub const MAX_TOTAL_ATTACHMENT_BYTES: u64 = 25 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Attachment {
    pub id: String,
    pub name: String,
    pub size: u64,
    pub mime: String,
}

pub fn format_size(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{bytes} B")
    } else if bytes < 1024 * 1024 {
        let kb = bytes as f64 / 1024.0;
        if bytes < 10 * 1024 {
            format!("{kb:.1} KB")
        } else {
            format!("{kb:.0} KB")
        }
    } else {
        let mb = bytes as f64 / (1024.0 * 1024.0);
        format!("{mb:.1} MB")
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Effort {
    Low,
    #[default]
    Medium,
    High,
    Xhigh,
}

pub const EFFORTS: [Effort; 4] = [Effort::Low, Effort::Medium, Effort::High, Effort::Xhigh];

impl Effort {
    pub fn as_str(self) -> &'static str {
        match self {
            Effort::Low => "low",
            Effort::Medium => "medium",
            Effort::High => "high",
            Effort::Xhigh => "xhigh",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        let token = raw.trim();
        let value = token.strip_prefix("--").unwrap_or(token);
        match value.to_ascii_lowercase().as_str() {
            "low" => Some(Effort::Low),
            "medium" => Some(Effort::Medium),
            "high" => Some(Effort::High),
            "xhigh" => Some(Effort::Xhigh),
            _ => None,
        }
    }
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Request {
    Hello {
        version: u8,
        token: String,
    },
    Ready,
    Pull,
    Pasted,
    New,
    Demo,
    Theme {
        name: Theme,
    },
    Accounts,
    Login {
        #[serde(skip_serializing_if = "Option::is_none")]
        account: Option<String>,
    },
    AbortLogin,
    Logout {
        account: String,
    },
    Models {
        account: String,
    },
    Select {
        session: String,
        account: String,
        model: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        effort: Option<Effort>,
    },
    Effort {
        session: String,
        effort: Effort,
    },
    Usage,
    Commands,
    Open {
        session: String,
    },
    Send {
        session: String,
        text: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<Attachment>,
    },
    Attach {
        #[serde(skip_serializing_if = "Option::is_none")]
        path: Option<String>,
    },
    Cancel {
        session: String,
    },
    Older {
        session: String,
        before: u64,
    },
    Dirty {
        dirty: bool,
    },
    Copy {
        text: String,
    },
    OpenLink {
        url: String,
    },
    Handoff {
        session: String,
        target: String,
    },
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Response {
    Paste {
        text: String,
    },
    State {
        worktree: String,
        active: String,
        sessions: Vec<Session>,
        messages: Vec<Message>,
        more: bool,
        accepted: Option<String>,
        #[serde(default)]
        theme: Theme,
        account: Option<String>,
        model: Option<String>,
        #[serde(rename = "modelName")]
        model_name: Option<String>,
        #[serde(default)]
        effort: Option<Effort>,
    },
    Theme {
        name: Theme,
    },
    Accounts {
        accounts: Vec<Account>,
    },
    Models {
        account: String,
        label: String,
        models: Vec<Model>,
    },
    Commands {
        account: String,
        commands: Vec<ProviderCommand>,
    },
    Notice {
        message: String,
    },
    Attached {
        attachments: Vec<Attachment>,
    },
    Delta {
        session: String,
        id: u64,
        run: String,
        seq: u64,
        text: String,
        status: Status,
    },
    Tool {
        session: String,
        id: u64,
        run: String,
        tool: ToolCall,
    },
    Subagents {
        session: String,
        tasks: Vec<SubagentTask>,
    },
    Older {
        session: String,
        messages: Vec<Message>,
        more: bool,
    },
    Error {
        message: String,
    },
}

#[derive(Deserialize)]
pub struct Account {
    pub id: String,
    pub label: String,
    pub status: AccountStatus,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum AccountStatus {
    Ready,
    Disabled,
    SignedOut,
}

#[derive(Deserialize)]
pub struct Model {
    pub slug: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct ProviderCommand {
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub source: String,
}

#[derive(Deserialize)]
pub struct Session {
    pub id: String,
    pub title: String,
    pub busy: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ToolStatus {
    Running,
    Done,
    Error,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct ToolCall {
    #[serde(rename = "callId")]
    pub call_id: String,
    pub name: String,
    #[serde(default)]
    pub summary: String,
    pub status: ToolStatus,
    #[serde(default)]
    pub output: String,
    #[serde(default)]
    pub truncated: bool,
    #[serde(rename = "durationMs")]
    pub duration_ms: Option<u64>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SubagentStatus {
    Running,
    Completed,
    Error,
    Cancelled,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct SubagentTask {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    pub status: SubagentStatus,
    #[serde(rename = "startedAt")]
    pub started_at: u64,
    #[serde(rename = "completedAt", default)]
    pub completed_at: Option<u64>,
    #[serde(default)]
    pub activity: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(rename = "resultSnippet", default)]
    pub result_snippet: Option<String>,
}

#[derive(Deserialize)]
pub struct Message {
    pub id: u64,
    pub run: String,
    pub seq: u64,
    pub role: Role,
    pub text: String,
    pub status: Status,
    pub model: Option<String>,
    #[serde(default)]
    pub tools: Vec<ToolCall>,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Streaming,
    Complete,
    Cancelled,
    Interrupted,
}
