use serde::{Deserialize, Serialize};

pub const MAX_BYTES: usize = 16_384;

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Request {
    Hello { version: u8, token: String },
    Ready,
    Pull,
    Pasted,
    New,
    Open { session: String },
    Send { session: String, text: String },
    Cancel { session: String },
    Older { session: String, before: u64 },
    Dirty { dirty: bool },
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
    },
    Delta {
        session: String,
        id: u64,
        run: String,
        seq: u64,
        text: String,
        status: Status,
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
pub struct Session {
    pub id: String,
    pub title: String,
    pub busy: bool,
}

#[derive(Deserialize)]
pub struct Message {
    pub id: u64,
    pub run: String,
    pub seq: u64,
    pub role: Role,
    pub text: String,
    pub status: Status,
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
