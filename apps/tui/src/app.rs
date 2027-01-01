use std::collections::{HashMap, VecDeque};
use std::time::{SystemTime, UNIX_EPOCH};

use crossterm::event::{
    Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers, MouseButton, MouseEventKind,
};

use crate::{
    history::History,
    protocol::{
        Account, AccountStatus, Attachment, MAX_ATTACHMENTS, MAX_BYTES,
        MAX_TOTAL_ATTACHMENT_BYTES, Model, ProviderCommand, Request, Response, Session, Status,
        SubagentStatus, SubagentTask, format_size, normalize_effort_token,
    },
    text::{Draft, clean},
    theme::{THEMES, Theme},
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SubagentRow {
    Task(String),
    DoneToggle,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PaletteCommand {
    pub name: String,
    pub label: String,
    pub shortcut: String,
    pub badge: String,
    pub is_provider: bool,
}

// The same names drive exact slash commands and the searchable palette.
type Command = (&'static str, &'static str, &'static str);
const COMMANDS: &[Command] = &[
    ("/sessions", "Switch session", "Ctrl+X L"),
    ("/new", "New session", "Ctrl+X N"),
    ("/stop", "Stop reply", "Esc"),
    ("/provider", "Choose provider & model", ""),
    ("/agents", "Agents & accounts", "Ctrl+X A"),
    ("/models", "Choose a model", "Ctrl+X M"),
    ("/effort", "Reasoning effort", "Ctrl+X E"),
    ("/usage", "Manage usage", ""),
    ("/themes", "Change theme", "Ctrl+X T"),
    ("/attach", "Attach file(s)", ""),
    ("/detach", "Remove attachment(s)", ""),
    ("/demo", "New local demo", ""),
    ("/inspect", "Ask about files", ""),
    ("/handoff", "Continue in chat / pty", ""),
    ("/help", "Keyboard guide", ""),
];

pub const HELP: &[(&str, &str)] = &[
    ("Enter", "Send prompt"),
    ("Ctrl+J", "New line"),
    ("Ctrl+U", "Clear draft"),
    ("Ctrl+↑/↓ · Alt+↑/↓", "Prompt history"),
    ("Ctrl+←/→", "Jump by word"),
    ("Shift+Arrows", "Select text"),
    ("Ctrl+Shift+C", "Copy selection"),
    ("PgUp/PgDn", "Scroll history"),
    ("Ctrl+O", "Expand/collapse tool log"),
    ("End", "Follow latest"),
    ("Esc", "Clear selection / stop"),
    ("Ctrl+P", "Search commands"),
    ("Ctrl+X L", "Switch session"),
    ("Ctrl+X N", "New session"),
    ("Ctrl+X A", "Agents & accounts"),
    ("Ctrl+X M", "Choose a model"),
    ("Ctrl+X E", "Reasoning effort"),
    ("Ctrl+X T", "Change theme"),
    ("/provider", "Switch provider/model/effort"),
    ("/effort", "Set reasoning effort"),
    ("/attach", "Attach file(s) or open picker"),
    ("/detach", "Remove last/index/all files"),
    ("/handoff", "Continue session in chat or pty"),
    ("/inspect", "Ask about files"),
    ("", "Approve file reads"),
    ("", "for this turn only."),
];

#[derive(Clone, Copy, PartialEq)]
pub enum Panel {
    Sessions,
    Commands,
    Help,
    Themes,
    LoadingAccounts,
    Accounts,
    Login,
    ConfirmLogout,
    LoadingModels,
    Models,
    Effort,
}

#[derive(Clone, Debug)]
struct PendingProvider {
    provider: String,
    model: Option<String>,
    effort: Option<String>,
    resolved_account: Option<String>,
}

fn match_supported_effort(supported: &[String], raw: &str) -> Option<String> {
    let token = normalize_effort_token(raw)?;
    supported
        .iter()
        .find(|item| item.eq_ignore_ascii_case(&token))
        .cloned()
}

fn resolve_model_effort(
    model: Option<&Model>,
    requested: Option<&str>,
    current: Option<&str>,
) -> Result<Option<String>, String> {
    let Some(m) = model else {
        return Ok(requested.and_then(normalize_effort_token));
    };
    if m.efforts.is_empty() {
        if let Some(req) = requested.filter(|s| !s.is_empty()) {
            return Err(format!(
                "Model {} does not support reasoning effort (got \"{req}\").",
                m.name
            ));
        }
        return Ok(None);
    }
    if let Some(req) = requested.filter(|s| !s.is_empty()) {
        return match_supported_effort(&m.efforts, req)
            .map(Some)
            .ok_or_else(|| {
                format!(
                    "Invalid effort \"{req}\" for {}. Supported: {}.",
                    m.name,
                    m.efforts.join(", ")
                )
            });
    }
    if let Some(cur) = current.filter(|s| !s.is_empty())
        && let Some(matched) = match_supported_effort(&m.efforts, cur)
    {
        return Ok(Some(matched));
    }
    if let Some(def) = m.default_effort.as_deref()
        && let Some(matched) = match_supported_effort(&m.efforts, def)
    {
        return Ok(Some(matched));
    }
    Ok(m.efforts.first().cloned())
}

enum ModelMatchError {
    NotFound,
    Ambiguous(Vec<String>),
}

fn strip_flag_prefix(token: &str) -> &str {
    token.strip_prefix("--").unwrap_or(token)
}

fn match_account<'a>(accounts: &'a [Account], query: &str) -> Option<&'a Account> {
    let q = query.trim().to_ascii_lowercase();
    if q.is_empty() {
        return None;
    }
    if let Some(a) = accounts.iter().find(|a| a.id.to_ascii_lowercase() == q) {
        return Some(a);
    }
    if let Some(a) = accounts.iter().find(|a| {
        a.id.strip_prefix("cli:")
            .is_some_and(|cli| cli.to_ascii_lowercase() == q)
    }) {
        return Some(a);
    }
    if q == "antigravity" {
        if let Some(a) = accounts.iter().find(|a| a.id == "cli:agy") {
            return Some(a);
        }
    }
    if q == "chatgpt" {
        if let Some(a) = accounts
            .iter()
            .find(|a| !a.id.starts_with("cli:") && a.status == AccountStatus::Ready)
        {
            return Some(a);
        }
        return accounts.iter().find(|a| !a.id.starts_with("cli:"));
    }
    if let Some(a) = accounts
        .iter()
        .find(|a| a.label.to_ascii_lowercase() == q)
    {
        return Some(a);
    }
    accounts
        .iter()
        .find(|a| a.label.to_ascii_lowercase().starts_with(&q))
}

fn match_model(models: &[Model], query: &str) -> Result<String, ModelMatchError> {
    let q = query.trim().to_ascii_lowercase();
    if let Some(m) = models.iter().find(|m| m.slug.to_ascii_lowercase() == q) {
        return Ok(m.slug.clone());
    }
    if let Some(m) = models.iter().find(|m| m.name.to_ascii_lowercase() == q) {
        return Ok(m.slug.clone());
    }
    let prefix: Vec<&Model> = models
        .iter()
        .filter(|m| {
            m.slug.to_ascii_lowercase().starts_with(&q)
                || m.name.to_ascii_lowercase().starts_with(&q)
        })
        .collect();
    if prefix.len() == 1 {
        return Ok(prefix[0].slug.clone());
    }
    if prefix.len() > 1 {
        return Err(ModelMatchError::Ambiguous(
            prefix.into_iter().take(4).map(|m| m.slug.clone()).collect(),
        ));
    }
    let contains: Vec<&Model> = models
        .iter()
        .filter(|m| {
            m.slug.to_ascii_lowercase().contains(&q) || m.name.to_ascii_lowercase().contains(&q)
        })
        .collect();
    if contains.len() == 1 {
        return Ok(contains[0].slug.clone());
    }
    if contains.len() > 1 {
        return Err(ModelMatchError::Ambiguous(
            contains
                .into_iter()
                .take(4)
                .map(|m| m.slug.clone())
                .collect(),
        ));
    }
    Err(ModelMatchError::NotFound)
}

fn default_model_slug(models: &[Model]) -> String {
    models
        .iter()
        .find(|m| m.slug == "default")
        .or_else(|| models.first())
        .map(|m| m.slug.clone())
        .unwrap_or_else(|| "default".to_string())
}

struct Input {
    event: Event,
    acknowledge: bool,
}

impl Input {
    fn adds_text(&self) -> bool {
        match &self.event {
            Event::Paste(text) => !text.is_empty(),
            Event::Key(key) => match key.code {
                KeyCode::Char('j' | 'J') | KeyCode::Tab => true,
                KeyCode::Char(_) => {
                    !key.modifiers.contains(KeyModifiers::CONTROL)
                        || key.modifiers.contains(KeyModifiers::ALT)
                }
                KeyCode::Enter => !key.modifiers.is_empty(),
                _ => false,
            },
            _ => false,
        }
    }
}

#[derive(Default, PartialEq)]
enum Switch {
    #[default]
    Idle,
    Pending,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LinkHit {
    pub row: u16,
    pub start_col: u16,
    pub end_col: u16,
    pub url: String,
}

#[derive(Default)]
struct PromptHistoryNav {
    index: Option<usize>,
    saved_draft: String,
}

#[derive(Default)]
pub struct App {
    pub worktree: String,
    pub active: String,
    pub theme: Theme,
    pub account: Option<String>,
    pub model: Option<String>,
    pub model_name: Option<String>,
    pub effort: String,
    pub supported_efforts: Vec<String>,
    pub sessions: Vec<Session>,
    pub history: History,
    pub drafts: HashMap<String, Draft>,
    prompt_nav: HashMap<String, PromptHistoryNav>,
    pub attachments: HashMap<String, Vec<Attachment>>,
    pub editor_width: usize,
    pub panel_height: usize,
    pub panel: Option<Panel>,
    pub selected: usize,
    pub filter: String,
    pub accounts: Vec<Account>,
    pub models: Vec<Model>,
    pub provider_commands: Vec<ProviderCommand>,
    pub models_account: String,
    pub models_label: String,
    pub chord: bool,
    pub notice: String,
    pub notice_offset: usize,
    pub notice_max: usize,
    pub notice_height: usize,
    pub anim_frame: usize,
    pub subagents: Vec<SubagentTask>,
    pub subagents_open: bool,
    pub subagents_focused: bool,
    pub subagents_selected: usize,
    pub subagents_done_expanded: bool,
    pub subagents_expanded_id: Option<String>,
    pub subagents_now_ms: u64,
    pub last_screen_width: u16,
    subagents_dismissed: bool,
    pub link_hits: Vec<LinkHit>,
    pub hovered_link: Option<String>,
    force_clear: bool,
    // An asynchronous failure can arrive mid-keystroke. Keep it visible
    // while the user edits their next prompt, until Esc or another action.
    keep_notice: bool,
    provider_reset_effort: bool,
    pending_provider: Option<PendingProvider>,
    switch: Switch,
    deferred: VecDeque<Input>,
    overflowed: bool,
    pasted: usize,
    pending: Option<(String, u64)>,
    dirty: bool,
    outbox: Vec<Request>,
}

fn palette_rank(query: &str, name: &str, label: &str, extras: &[&str]) -> Option<u8> {
    if query.is_empty() {
        return Some(0);
    }
    let name = name.trim_start_matches('/').to_ascii_lowercase();
    let label = label.to_ascii_lowercase();
    if name == query {
        return Some(0);
    }
    if name.starts_with(query) {
        return Some(1);
    }
    if label.starts_with(query) {
        return Some(2);
    }
    if name.contains(query) {
        return Some(3);
    }
    if label.contains(query) {
        return Some(4);
    }
    if extras
        .iter()
        .any(|text| text.to_ascii_lowercase().contains(query))
    {
        return Some(5);
    }
    None
}

impl App {
    pub fn switch_failed(&self) -> bool {
        self.switch == Switch::Failed
    }

    pub fn display_theme(&self) -> Theme {
        if self.panel == Some(Panel::Themes) {
            THEMES[self.selected]
        } else {
            self.theme
        }
    }

    pub fn is_cli_account(&self) -> bool {
        self.account
            .as_deref()
            .is_some_and(|a| a.starts_with("cli:"))
    }

    pub fn provider_label(&self) -> Option<&'static str> {
        match self.account.as_deref()? {
            "cli:agy" => Some("Antigravity"),
            "cli:opencode" => Some("OpenCode"),
            "cli:claude" => Some("Claude"),
            "cli:codex" => Some("Codex"),
            "cli:kimi" => Some("Kimi"),
            "cli:cursor" => Some("Cursor"),
            a if a.starts_with("cli:") => Some("CLI"),
            _ => None,
        }
    }

    pub fn commands(&self) -> Vec<PaletteCommand> {
        let query = self.filter.trim_start_matches('/').to_ascii_lowercase();
        let is_cli = self.is_cli_account();
        let mut out: Vec<(u8, usize, PaletteCommand)> = Vec::new();
        let mut order = 0usize;
        for &(name, label, key) in COMMANDS {
            if is_cli && name == "/inspect" {
                continue;
            }
            let effective_label = if is_cli && name == "/usage" {
                "Provider usage"
            } else {
                label
            };
            let aliases: &[&str] = if name == "/agents" {
                &["connect", "accounts"]
            } else {
                &[]
            };
            let Some(rank) = palette_rank(&query, name, effective_label, aliases) else {
                continue;
            };
            out.push((
                rank,
                order,
                PaletteCommand {
                    name: name.to_string(),
                    label: effective_label.to_string(),
                    shortcut: key.to_string(),
                    badge: "TUI".to_string(),
                    is_provider: false,
                },
            ));
            order += 1;
        }
        if is_cli {
            for cmd in &self.provider_commands {
                if COMMANDS.iter().any(|(b, _, _)| *b == cmd.name) {
                    continue;
                }
                let extras = [cmd.description.as_str(), cmd.source.as_str()];
                let Some(rank) = palette_rank(&query, &cmd.name, &cmd.description, &extras) else {
                    continue;
                };
                out.push((
                    rank,
                    order,
                    PaletteCommand {
                        name: cmd.name.clone(),
                        label: cmd.description.clone(),
                        shortcut: String::new(),
                        badge: cmd.source.clone(),
                        is_provider: true,
                    },
                ));
                order += 1;
            }
        }
        out.sort_by_key(|(rank, order, _)| (*rank, *order));
        out.into_iter().map(|(_, _, command)| command).collect()
    }

    pub fn current(&self) -> Option<&Session> {
        self.sessions.iter().find(|s| s.id == self.active)
    }

    pub fn running(&self) -> bool {
        self.current().is_some_and(|s| s.busy)
            || self
                .pending
                .as_ref()
                .is_some_and(|(id, _)| id == &self.active)
    }

    pub fn is_pending_send(&self) -> bool {
        self.pending
            .as_ref()
            .is_some_and(|(id, _)| id == &self.active)
            && !self.current().is_some_and(|s| s.busy)
    }

    pub fn tick_animation(&mut self) {
        self.anim_frame = self.anim_frame.wrapping_add(1);
        if !self.subagents.is_empty() {
            self.subagents_now_ms = now_epoch_ms();
        }
    }

    pub fn running_subagent_count(&self) -> usize {
        self.subagents
            .iter()
            .filter(|t| t.status == SubagentStatus::Running)
            .count()
    }

    pub fn clear_subagents(&mut self) {
        self.subagents.clear();
        self.subagents_open = false;
        self.subagents_focused = false;
        self.subagents_dismissed = false;
        self.subagents_selected = 0;
        self.subagents_done_expanded = false;
        self.subagents_expanded_id = None;
    }

    pub fn subagent_rows(&self) -> Vec<SubagentRow> {
        let mut rows = Vec::new();
        for task in &self.subagents {
            if task.status == SubagentStatus::Running {
                rows.push(SubagentRow::Task(task.id.clone()));
            }
        }
        let done_count = self
            .subagents
            .iter()
            .filter(|t| t.status != SubagentStatus::Running)
            .count();
        if done_count > 0 {
            rows.push(SubagentRow::DoneToggle);
            if self.subagents_done_expanded {
                for task in &self.subagents {
                    if task.status != SubagentStatus::Running {
                        rows.push(SubagentRow::Task(task.id.clone()));
                    }
                }
            }
        }
        rows
    }

    pub fn take_force_clear(&mut self) -> bool {
        std::mem::take(&mut self.force_clear)
    }

    pub fn link_at(&self, column: u16, row: u16) -> Option<&str> {
        self.link_hits
            .iter()
            .find(|hit| hit.row == row && column >= hit.start_col && column < hit.end_col)
            .map(|hit| hit.url.as_str())
    }

    pub fn active_attachments(&self) -> &[Attachment] {
        self.attachments
            .get(&self.active)
            .map(Vec::as_slice)
            .unwrap_or(&[])
    }

    pub fn requests(&mut self) -> impl Iterator<Item = Request> + '_ {
        let dirty = self.drafts.values().any(|draft| !draft.text.is_empty())
            || self.attachments.values().any(|list| !list.is_empty())
            || self.deferred.iter().any(Input::adds_text);
        if self.dirty != dirty {
            self.dirty = dirty;
            self.outbox.push(Request::Dirty { dirty });
        }
        // Publish the draft transition before releasing held PTY keys.
        self.outbox
            .extend((0..std::mem::take(&mut self.pasted)).map(|_| Request::Pasted));
        self.outbox.drain(..)
    }

    pub fn receive(&mut self, response: Response) {
        match response {
            Response::Paste { text } => {
                self.route(Input {
                    event: Event::Paste(text),
                    acknowledge: true,
                });
            }
            Response::State {
                worktree,
                active,
                mut sessions,
                messages,
                more,
                accepted,
                theme,
                account,
                model,
                model_name,
                effort,
                supported_efforts,
            } => {
                if active.is_empty() || !sessions.iter().any(|s| s.id == active) {
                    self.fail("Invalid local session state");
                    return;
                }
                let initial = self.active.is_empty();
                if let Some((id, revision)) = &self.pending
                    && accepted.as_ref() == Some(id)
                {
                    if let Some(draft) = self.drafts.get_mut(id)
                        && draft.revision == *revision
                    {
                        draft.clear();
                    }
                    if let Some(list) = self.attachments.get_mut(id) {
                        list.clear();
                    }
                    self.pending = None;
                }
                for session in &mut sessions {
                    session.title = clean(&session.title, false);
                }
                let account_changed = self.account != account;
                let same_session = active == self.active;
                self.history.snapshot(messages, more, same_session);
                if !same_session {
                    self.force_clear = true;
                    self.hovered_link = None;
                    self.clear_subagents();
                }
                self.worktree = clean(&worktree, false);
                self.theme = theme;
                self.account = account;
                if account_changed {
                    self.provider_commands.clear();
                    if self.is_cli_account() {
                        self.outbox.push(Request::Commands);
                    }
                }
                self.model_name = model.as_deref().map(|slug| {
                    let name = model_name.as_deref().filter(|s| !s.trim().is_empty());
                    clean(name.unwrap_or(slug), false)
                });
                self.model = model;
                self.effort = effort.unwrap_or_default();
                self.supported_efforts = supported_efforts;
                self.active = active;
                self.sessions = sessions;
                self.drafts.entry(self.active.clone()).or_default();
                // A send acknowledgment can precede an already requested switch.
                if accepted.is_none() && self.switch == Switch::Pending {
                    self.switch = Switch::Idle;
                }
                if self.panel == Some(Panel::Sessions) {
                    self.selected = self.selected.min(self.sessions.len().saturating_sub(1));
                }
                if initial {
                    self.outbox.push(Request::Ready);
                }
                if self.switch != Switch::Pending && std::mem::take(&mut self.overflowed) {
                    self.notify("Input buffer full during switch. Please re-enter.");
                }
                // Replaying a command may itself initiate another switch.
                while self.switch != Switch::Pending
                    && let Some(input) = self.deferred.pop_front()
                {
                    self.apply(input);
                }
            }
            Response::Theme { name } => self.theme = name,
            Response::Accounts { mut accounts } => {
                for item in &mut accounts {
                    item.label = clean(&item.label, false);
                }
                if let Some(pending) = self.pending_provider.as_mut()
                    && pending.resolved_account.is_none()
                {
                    let query = pending.provider.clone();
                    match match_account(&accounts, &query) {
                        None => {
                            self.pending_provider = None;
                            self.notify(&format!(
                                "Unknown provider \"{query}\". Use /provider to choose interactively."
                            ));
                        }
                        Some(account) if account.status != AccountStatus::Ready => {
                            let msg = if account.id.starts_with("cli:") {
                                format!("{} is not installed on this machine.", account.label)
                            } else {
                                format!("{} is not ready. Use /agents to sign in.", account.label)
                            };
                            self.pending_provider = None;
                            self.notify(&msg);
                        }
                        Some(account) => {
                            let id = account.id.clone();
                            pending.resolved_account = Some(id.clone());
                            self.outbox.push(Request::Models { account: id });
                        }
                    }
                    return;
                }
                // A late response must not reopen a dismissed picker or move
                // the account under an outstanding sign-out confirmation.
                if self.panel != Some(Panel::LoadingAccounts) {
                    return;
                }
                self.accounts = accounts;
                self.panel(Panel::Accounts);
            }
            Response::Models {
                account,
                label,
                mut models,
            } => {
                for item in &mut models {
                    item.name = clean(&item.name, false);
                }
                if self
                    .pending_provider
                    .as_ref()
                    .and_then(|p| p.resolved_account.as_deref())
                    == Some(account.as_str())
                {
                    let pending = self.pending_provider.take().unwrap();
                    let label = clean(&label, false);
                    let (slug, requested_effort) = match pending.model {
                        None => (default_model_slug(&models), pending.effort),
                        Some(raw_model) => match match_model(&models, &raw_model) {
                            Ok(slug) => (slug, pending.effort),
                            Err(ModelMatchError::NotFound) if pending.effort.is_none() => {
                                let def_slug = default_model_slug(&models);
                                let def_model = models.iter().find(|m| m.slug == def_slug);
                                if let Some(m) = def_model
                                    && let Some(eff) = match_supported_effort(&m.efforts, &raw_model)
                                {
                                    (def_slug, Some(eff))
                                } else {
                                    self.notify(&format!(
                                        "Unknown model \"{raw_model}\" for {label}. Use /models to list models."
                                    ));
                                    return;
                                }
                            }
                            Err(ModelMatchError::NotFound) => {
                                self.notify(&format!(
                                    "Unknown model \"{raw_model}\" for {label}. Use /models to list models."
                                ));
                                return;
                            }
                            Err(ModelMatchError::Ambiguous(candidates)) => {
                                self.notify(&format!(
                                    "Ambiguous model \"{raw_model}\" for {label}: {}",
                                    candidates.join(", ")
                                ));
                                return;
                            }
                        },
                    };
                    let matched_model = models.iter().find(|m| m.slug == slug);
                    let resolved_effort = match resolve_model_effort(
                        matched_model,
                        requested_effort.as_deref(),
                        None,
                    ) {
                        Ok(eff) => eff,
                        Err(msg) => {
                            self.notify(&msg);
                            return;
                        }
                    };
                    self.switch(Request::Select {
                        session: self.active.clone(),
                        account,
                        model: slug,
                        effort: resolved_effort,
                        supported_efforts: Some(
                            matched_model
                                .map(|m| m.efforts.clone())
                                .unwrap_or_default(),
                        ),
                        default_effort: matched_model.and_then(|m| m.default_effort.clone()),
                    });
                    return;
                }
                if self.panel != Some(Panel::Login)
                    && !(self.panel == Some(Panel::LoadingModels) && self.models_account == account)
                {
                    return;
                }
                self.models_account = account;
                self.models_label = clean(&label, false);
                self.models = models;
                self.panel(Panel::Models);
            }
            Response::Commands { account, mut commands } => {
                if self.account.as_deref() != Some(account.as_str()) {
                    return;
                }
                for item in &mut commands {
                    item.name = clean(&item.name, false);
                    item.description = clean(&item.description, false);
                    item.source = clean(&item.source, false);
                }
                self.provider_commands = commands;
                if self.panel == Some(Panel::Commands) {
                    let len = self.commands().len();
                    self.selected = self.selected.min(len.saturating_sub(1));
                }
            }
            Response::Notice { message } => {
                self.notify(&message);
                self.keep_notice = true;
            }
            Response::Attached { attachments } => {
                let mut added = 0usize;
                let mut skipped_limit = false;
                let mut skipped_size = false;
                let mut last_label = String::new();
                {
                    let list = self.attachments.entry(self.active.clone()).or_default();
                    let mut total: u64 = list.iter().map(|a| a.size).sum();
                    for mut item in attachments {
                        item.name = clean(&item.name, false);
                        if list.iter().any(|existing| existing.id == item.id) {
                            continue;
                        }
                        if list.len() >= MAX_ATTACHMENTS {
                            skipped_limit = true;
                            break;
                        }
                        if total.saturating_add(item.size) > MAX_TOTAL_ATTACHMENT_BYTES {
                            skipped_size = true;
                            continue;
                        }
                        total = total.saturating_add(item.size);
                        last_label = format!("{} ({})", item.name, format_size(item.size));
                        list.push(item);
                        added += 1;
                    }
                }
                if skipped_size {
                    self.notify("Total attachment size limit (25 MB) exceeded.");
                    self.keep_notice = true;
                } else if skipped_limit {
                    self.notify(&format!("Maximum {MAX_ATTACHMENTS} attachments per message."));
                    self.keep_notice = true;
                } else if added == 1 {
                    self.notify(&format!("Attached {last_label}"));
                } else if added > 1 {
                    self.notify(&format!("Attached {added} files"));
                }
            }
            Response::Delta {
                session,
                id,
                run,
                seq,
                text,
                status,
            } => {
                // Only the active transcript has a snapshot to validate against.
                // Background sessions report ordered activity until reopened.
                if session == self.active && !self.history.delta(id, &run, seq, &text, status) {
                    return;
                }
                if let Some(s) = self.sessions.iter_mut().find(|s| s.id == session) {
                    s.busy = status == Status::Streaming;
                }
                if session == self.active && status != Status::Streaming {
                    self.clear_subagents();
                }
            }
            Response::Tool {
                session,
                id,
                run,
                tool,
            } => {
                if session == self.active {
                    self.history.upsert_tool(id, &run, tool);
                }
            }
            Response::Subagents { session, tasks } => {
                if session == self.active {
                    self.subagents_now_ms = now_epoch_ms();
                    let has_running = tasks.iter().any(|t| t.status == SubagentStatus::Running);
                    self.subagents = tasks;
                    if self.subagents.is_empty() {
                        self.clear_subagents();
                    } else {
                        if has_running && !self.subagents_dismissed && self.last_screen_width >= 90 {
                            self.subagents_open = true;
                        }
                        let max_idx = self.subagent_rows().len().saturating_sub(1);
                        self.subagents_selected = self.subagents_selected.min(max_idx);
                    }
                }
            }
            Response::Older {
                session,
                messages,
                more,
            } => {
                if session == self.active {
                    self.history.prepend(messages, more);
                }
            }
            Response::Error { message } => self.fail(&message),
        }
    }

    fn notify(&mut self, message: &str) {
        self.notice = clean(message, true);
        self.notice_offset = 0;
        self.notice_max = 0;
        self.keep_notice = false;
    }

    fn fail(&mut self, message: &str) {
        self.pending = None;
        self.pending_provider = None;
        self.provider_reset_effort = false;
        // PTY input may still arrive after the queued batch is discarded.
        // Only a requested switch puts the destination of that input in doubt.
        if self.switch == Switch::Pending {
            self.switch = Switch::Failed;
        }
        self.history.loading = false;
        if matches!(
            self.panel,
            Some(Panel::Login | Panel::LoadingAccounts | Panel::LoadingModels)
        ) {
            self.panel = None;
        }
        self.notify(message);
        self.keep_notice = true;
        // Never replay a failed switch's keystrokes against the old session.
        if !self.deferred.is_empty() || self.overflowed {
            self.pasted += self.deferred.drain(..).filter(|i| i.acknowledge).count();
            self.overflowed = false;
            self.notice.push_str(" • Queued input discarded");
        }
    }

    fn panel(&mut self, panel: Panel) {
        self.panel = Some(panel);
        self.hovered_link = None;
        self.filter.clear();
        self.selected = match panel {
            Panel::Sessions => self.sessions.iter().position(|s| s.id == self.active),
            Panel::Themes => THEMES.iter().position(|&t| t == self.theme),
            Panel::Accounts => self
                .accounts
                .iter()
                .position(|a| Some(&a.id) == self.account.as_ref()),
            Panel::Models if Some(&self.models_account) == self.account.as_ref() => self
                .models
                .iter()
                .position(|m| Some(&m.slug) == self.model.as_ref()),
            Panel::Effort => self
                .supported_efforts
                .iter()
                .position(|e| e == &self.effort),
            _ => None,
        }
        .unwrap_or(0);
    }

    fn switch(&mut self, request: Request) {
        self.outbox.push(request);
        self.switch = Switch::Pending;
    }

    fn accounts(&mut self) {
        self.pending_provider = None;
        self.panel(Panel::LoadingAccounts);
        self.outbox.push(Request::Accounts);
    }

    fn open_effort_picker(&mut self) {
        if self.account.is_none() || self.model.is_none() {
            self.notify("Choose a provider first with /provider.");
            return;
        }
        if self.running() || self.pending.is_some() {
            self.notify("Stop the reply before changing effort.");
            return;
        }
        if self.supported_efforts.is_empty() {
            self.notify("This model does not support reasoning effort.");
            return;
        }
        self.panel(Panel::Effort);
    }

    fn set_effort(&mut self, effort: String) {
        if self.account.is_none() || self.model.is_none() {
            self.notify("Choose a provider first with /provider.");
            return;
        }
        if self.running() || self.pending.is_some() {
            self.notify("Stop the reply before changing effort.");
            return;
        }
        if self.supported_efforts.is_empty() {
            self.notify("This model does not support reasoning effort.");
            return;
        }
        let Some(canonical) = match_supported_effort(&self.supported_efforts, &effort) else {
            self.notify(&format!(
                "Invalid effort. Supported: {}.",
                self.supported_efforts.join(", ")
            ));
            return;
        };
        if canonical == self.effort {
            self.notify(&format!("Effort is already {canonical}."));
            return;
        }
        self.switch(Request::Effort {
            session: self.active.clone(),
            effort: canonical,
        });
    }

    fn submit_provider_args(&mut self, args: &str) {
        let tokens: Vec<&str> = args.split_whitespace().collect();
        if tokens.is_empty() {
            self.provider_reset_effort = true;
            self.accounts();
            return;
        }
        if tokens.len() > 3 {
            self.notify("Usage: /provider --<provider> [--<model>] [--<effort>]");
            return;
        }
        let cleaned: Vec<&str> = tokens.into_iter().map(strip_flag_prefix).collect();
        if cleaned.iter().any(|t| t.is_empty()) {
            self.notify("Usage: /provider --<provider> [--<model>] [--<effort>]");
            return;
        }
        let provider = cleaned[0].to_string();
        let (model, effort) = match cleaned.as_slice() {
            [_] => (None, None),
            [_, second] => (Some((*second).to_string()), None),
            [_, second, third] => match normalize_effort_token(third) {
                Some(eff) => (Some((*second).to_string()), Some(eff)),
                None => {
                    self.notify("Invalid effort format.");
                    return;
                }
            },
            _ => unreachable!(),
        };
        self.panel = None;
        self.provider_reset_effort = false;
        self.pending_provider = Some(PendingProvider {
            provider,
            model,
            effort,
            resolved_account: None,
        });
        self.notify("Switching provider…");
        self.outbox.push(Request::Accounts);
    }

    fn submit_effort_args(&mut self, args: &str) {
        let tokens: Vec<&str> = args.split_whitespace().collect();
        if tokens.is_empty() {
            self.open_effort_picker();
            return;
        }
        if tokens.len() != 1 {
            if self.supported_efforts.is_empty() {
                self.notify("This model does not support reasoning effort.");
            } else {
                self.notify(&format!(
                    "Usage: /effort <{}>",
                    self.supported_efforts.join("|")
                ));
            }
            return;
        }
        self.set_effort(tokens[0].to_string());
    }

    fn models(&mut self, account: String) {
        self.panel(Panel::LoadingModels);
        self.models_account = account.clone();
        self.outbox.push(Request::Models { account });
    }

    fn login(&mut self, account: Option<String>) {
        self.panel(Panel::Login);
        self.outbox.push(Request::Login { account });
    }

    fn cancel(&mut self) {
        if self.running() {
            if self.is_pending_send() {
                self.pending = None;
            }
            self.outbox.push(Request::Cancel {
                session: self.active.clone(),
            });
        } else {
            self.notify("No reply in progress");
        }
    }

    fn command(&mut self, name: &str) {
        match name {
            "/" => {
                self.panel(Panel::Commands);
                if self.is_cli_account() && self.provider_commands.is_empty() {
                    self.outbox.push(Request::Commands);
                }
            }
            "/sessions" => self.panel(Panel::Sessions),
            "/help" => self.panel(Panel::Help),
            "/stop" => self.cancel(),
            "/new" => self.switch(Request::New),
            "/handoff" => {
                if self.drafts[&self.active].text.is_empty() {
                    self.insert("/handoff ");
                }
                self.notify("Usage: /handoff chat | /handoff pty");
            }
            "/handoff chat" => self.handoff("chat"),
            "/handoff pty" => self.handoff("pty"),
            "/demo" => self.switch(Request::Demo),
            "/themes" => self.panel(Panel::Themes),
            "/provider" => {
                self.provider_reset_effort = true;
                self.accounts();
            }
            "/agents" | "/accounts" => {
                self.provider_reset_effort = false;
                self.accounts();
            }
            "/models" => {
                self.provider_reset_effort = false;
                match &self.account {
                    Some(account) => self.models(account.clone()),
                    None => self.accounts(),
                }
            }
            "/effort" => self.open_effort_picker(),
            "/attach" => self.outbox.push(Request::Attach { path: None }),
            "/detach" => self.detach_args(""),
            "/usage" => self.outbox.push(Request::Usage),
            "/inspect" if self.model.is_none() => {
                self.notify("Connect ChatGPT first with /connect.")
            }
            "/inspect" if self.drafts[&self.active].text.is_empty() => {
                self.insert("/inspect ");
                self.notify("Ask about files. You approve access for this turn.");
            }
            "/inspect" => {
                self.notify("Start a prompt with /inspect to request file access for one turn.")
            }
            _ => {}
        }
    }

    fn handoff(&mut self, target: &str) {
        let normalized = match target.trim().to_ascii_lowercase().as_str() {
            "chat" | "chatui" => "chat",
            "pty" | "term" | "terminal" => "pty",
            _ => {
                self.notify("Usage: /handoff chat | /handoff pty");
                return;
            }
        };
        if self.active.is_empty() {
            self.notify("No active session to hand off.");
            return;
        }
        self.outbox.push(Request::Handoff {
            session: self.active.clone(),
            target: normalized.to_string(),
        });
        let label = if normalized == "chat" { "ChatUI" } else { "Terminal" };
        self.notify(&format!("Continuing session in {label}…"));
    }

    fn detach_args(&mut self, args: &str) {
        let arg = args.trim();
        let Some(list) = self.attachments.get_mut(&self.active) else {
            self.notify("No attachments in draft.");
            return;
        };
        if list.is_empty() {
            self.notify("No attachments in draft.");
            return;
        }
        if arg.eq_ignore_ascii_case("all") {
            let count = list.len();
            list.clear();
            self.notify(&format!("Removed {count} attachment(s)."));
            return;
        }
        if arg.is_empty() {
            if let Some(removed) = list.pop() {
                self.notify(&format!("Removed {}.", removed.name));
            }
            return;
        }
        match arg.parse::<usize>() {
            Ok(idx) if idx >= 1 && idx <= list.len() => {
                let removed = list.remove(idx - 1);
                self.notify(&format!("Removed {}.", removed.name));
            }
            _ => self.notify("Usage: /detach [number|all]"),
        }
    }

    fn submit(&mut self) {
        self.reset_prompt_nav();
        let draft = &self.drafts[&self.active];
        let text = draft.text.trim();
        let draft_attachments = self.active_attachments().to_vec();
        if text.is_empty() && draft_attachments.is_empty() {
            return;
        }
        let inspection = text
            .strip_prefix("/inspect")
            .is_some_and(|s| s.starts_with(char::is_whitespace));
        if text.starts_with('/') && !inspection {
            if let Some(rest) = text.strip_prefix("/attach")
                && (rest.is_empty() || rest.starts_with(char::is_whitespace))
            {
                let raw_path = rest.trim().to_string();
                self.drafts.get_mut(&self.active).unwrap().clear();
                self.outbox.push(Request::Attach {
                    path: (!raw_path.is_empty()).then_some(raw_path),
                });
                return;
            }
            if let Some(rest) = text.strip_prefix("/detach")
                && (rest.is_empty() || rest.starts_with(char::is_whitespace))
            {
                let args = rest.to_string();
                self.drafts.get_mut(&self.active).unwrap().clear();
                self.detach_args(&args);
                return;
            }
            if let Some(rest) = text.strip_prefix("/provider")
                && (rest.is_empty() || rest.starts_with(char::is_whitespace))
            {
                let args = rest.to_string();
                self.drafts.get_mut(&self.active).unwrap().clear();
                self.submit_provider_args(&args);
                return;
            }
            if let Some(rest) = text.strip_prefix("/effort")
                && (rest.is_empty() || rest.starts_with(char::is_whitespace))
            {
                let args = rest.to_string();
                self.drafts.get_mut(&self.active).unwrap().clear();
                self.submit_effort_args(&args);
                return;
            }
            if let Some(rest) = text.strip_prefix("/handoff")
                && (rest.is_empty() || rest.starts_with(char::is_whitespace))
            {
                let args = rest.to_string();
                self.drafts.get_mut(&self.active).unwrap().clear();
                self.handoff(&args);
                return;
            }
            let builtin = match text {
                "/" => Some("/"),
                "/connect" | "/accounts" | "/agent" => Some("/agents"),
                "/model" => Some("/models"),
                "/session" => Some("/sessions"),
                "/theme" => Some("/themes"),
                "/inspect" if !self.is_cli_account() => {
                    self.notify("Add a question after /inspect. File access requires approval.");
                    return;
                }
                _ => COMMANDS
                    .iter()
                    .find(|(name, _, _)| *name == text && !(self.is_cli_account() && *name == "/inspect"))
                    .map(|(name, _, _)| *name),
            };
            if let Some(command) = builtin {
                self.drafts.get_mut(&self.active).unwrap().clear();
                self.command(command);
                return;
            }
            if !self.is_cli_account() {
                self.notify("Unknown command. Use Ctrl+P to find a command.");
                return;
            }
            // For CLI providers, unknown slash commands are forwarded directly to the provider.
        }
        if self.switch_failed() {
            self.notify("Switch failed. Check this session before sending.");
            self.keep_notice = true;
        } else if inspection && (self.account.is_none() || self.model.is_none()) {
            self.notify("Use /connect first. /inspect requires ChatGPT.");
        } else if self.pending.is_some() || self.running() {
            self.notify("Reply in progress. Esc to stop.");
        } else {
            self.pending = Some((self.active.clone(), draft.revision));
            self.outbox.push(Request::Send {
                session: self.active.clone(),
                text: draft.text.clone(),
                attachments: draft_attachments,
            });
        }
    }

    fn choose(&mut self) {
        let Some(panel) = self.panel else { return };
        if self.panel_len(panel) == 0 {
            return;
        }
        self.panel = None;
        match panel {
            Panel::Sessions => {
                if let Some(session) = self.sessions.get(self.selected)
                    && session.id != self.active
                {
                    self.switch(Request::Open {
                        session: session.id.clone(),
                    });
                }
            }
            Panel::Commands => {
                if let Some(cmd) = self.commands().into_iter().nth(self.selected) {
                    if cmd.is_provider {
                        if self.switch_failed() {
                            self.notify("Switch failed. Check this session before sending.");
                            self.keep_notice = true;
                        } else if self.pending.is_some() || self.running() {
                            self.notify("Reply in progress. Esc to stop.");
                        } else {
                            let revision = self.drafts[&self.active].revision;
                            self.pending = Some((self.active.clone(), revision));
                            self.outbox.push(Request::Send {
                                session: self.active.clone(),
                                text: cmd.name,
                                attachments: Vec::new(),
                            });
                        }
                    } else {
                        self.command(&cmd.name);
                    }
                }
            }
            Panel::Themes => {
                self.outbox.push(Request::Theme {
                    name: THEMES[self.selected],
                });
            }
            Panel::Accounts => match self.accounts.get(self.selected) {
                Some(a) if a.status == AccountStatus::Ready => self.models(a.id.clone()),
                Some(a) if a.id.starts_with("cli:") => {
                    let msg = format!("{} is not installed on this machine.", a.label);
                    self.notify(&msg);
                }
                account => self.login(account.map(|a| a.id.clone())),
            },
            Panel::Models => {
                if let Some(model) = self.models.get(self.selected) {
                    let reset = std::mem::take(&mut self.provider_reset_effort);
                    let current_effort = if reset || self.account.as_deref() != Some(self.models_account.as_str()) {
                        None
                    } else {
                        Some(self.effort.as_str())
                    };
                    let effort = resolve_model_effort(Some(model), None, current_effort)
                        .ok()
                        .flatten();
                    self.switch(Request::Select {
                        session: self.active.clone(),
                        account: self.models_account.clone(),
                        model: model.slug.clone(),
                        effort,
                        supported_efforts: Some(model.efforts.clone()),
                        default_effort: model.default_effort.clone(),
                    });
                }
            }
            Panel::Effort => {
                if let Some(effort) = self.supported_efforts.get(self.selected).cloned()
                    && effort != self.effort
                {
                    self.set_effort(effort);
                }
            }
            _ => {}
        }
    }

    pub fn panel_len(&self, panel: Panel) -> usize {
        match panel {
            Panel::Sessions => self.sessions.len(),
            Panel::Commands => self.commands().len(),
            Panel::Help => HELP.len(),
            Panel::Themes => THEMES.len(),
            Panel::Accounts => self.accounts.len() + 1,
            Panel::Models => self.models.len(),
            Panel::Effort => self.supported_efforts.len(),
            _ => 0,
        }
    }

    fn scroll(&mut self, down: bool, count: usize) -> bool {
        if self.notice_max > 0 {
            let prev = self.notice_offset;
            self.notice_offset = if down {
                self.notice_offset
                    .saturating_add(count)
                    .min(self.notice_max)
            } else {
                self.notice_offset.saturating_sub(count)
            };
            self.notice_offset != prev
        } else if let Some(panel) = self.panel {
            let len = self.panel_len(panel);
            if len == 0 {
                return false;
            }
            let prev = self.selected;
            self.selected = if down {
                self.selected.saturating_add(count).min(len - 1)
            } else {
                self.selected.saturating_sub(count)
            };
            self.selected != prev
        } else {
            let outcome = self.history.scroll(down, count);
            if let Some(before) = outcome.load_before {
                self.outbox.push(Request::Older {
                    session: self.active.clone(),
                    before,
                });
            }
            if outcome.changed {
                self.hovered_link = None;
            }
            outcome.changed
        }
    }

    fn reset_prompt_nav(&mut self) {
        if let Some(nav) = self.prompt_nav.get_mut(&self.active) {
            nav.index = None;
            nav.saved_draft.clear();
        }
    }

    fn navigate_prompt_history(&mut self, older: bool) -> bool {
        let prompts = self.history.user_prompts();
        if prompts.is_empty() {
            return false;
        }
        let active = self.active.clone();
        let current_text = self
            .drafts
            .get(&active)
            .map(|d| d.text.clone())
            .unwrap_or_default();
        let nav = self.prompt_nav.entry(active.clone()).or_default();
        let replacement = if older {
            let next_idx = match nav.index {
                None => {
                    nav.saved_draft = current_text;
                    prompts.len() - 1
                }
                Some(0) => return false,
                Some(idx) => (idx - 1).min(prompts.len() - 1),
            };
            nav.index = Some(next_idx);
            prompts[next_idx].clone()
        } else {
            let Some(idx) = nav.index else {
                return false;
            };
            if idx + 1 < prompts.len() {
                let next_idx = idx + 1;
                nav.index = Some(next_idx);
                prompts[next_idx].clone()
            } else {
                nav.index = None;
                std::mem::take(&mut nav.saved_draft)
            }
        };
        if let Some(draft) = self.drafts.get_mut(&active) {
            draft.replace(&replacement);
            true
        } else {
            false
        }
    }

    fn insert(&mut self, text: &str) {
        self.reset_prompt_nav();
        if !self.drafts.get_mut(&self.active).unwrap().insert(text) {
            self.notify("Not inserted. 16 KiB prompt limit.");
        }
    }

    /// Handles a terminal input event and returns `true` if the UI state changed
    /// and requires a redraw.
    pub fn input(&mut self, event: Event) -> bool {
        // Desktop inserts Ctrl+Y into the PTY at the exact position of a paste.
        // It can only release a pending edit, never read the system clipboard.
        if let Event::Key(key) = &event
            && key.kind != KeyEventKind::Release
            && matches!(key.code, KeyCode::Char('y' | 'Y'))
            && key.modifiers.contains(KeyModifiers::CONTROL)
        {
            self.outbox.push(Request::Pull);
            return false;
        }
        self.route(Input {
            event,
            acknowledge: false,
        })
    }

    fn route(&mut self, input: Input) -> bool {
        if !self.active.is_empty() && self.switch != Switch::Pending {
            return self.apply(input);
        }
        match &input.event {
            Event::Key(key) if key.kind != KeyEventKind::Release => {}
            Event::Paste(_) => {}
            _ => return false,
        }
        // Drop the entire batch on overflow: a partial command followed by
        // Enter is not necessarily the command the user intended.
        if self.overflowed
            || self.deferred.len() >= 256
            || matches!(&input.event, Event::Paste(text) if text.len() > MAX_BYTES * 2)
        {
            self.overflowed = true;
            self.pasted += usize::from(input.acknowledge)
                + self.deferred.drain(..).filter(|i| i.acknowledge).count();
        } else {
            self.deferred.push_back(input);
        }
        false
    }

    fn apply(&mut self, input: Input) -> bool {
        self.pasted += usize::from(input.acknowledge);
        match input.event {
            Event::Key(key) if key.kind != KeyEventKind::Release => self.key(key),
            Event::Paste(text) if self.panel.is_none() => {
                self.chord = false;
                if !self.keep_notice {
                    self.notify("");
                }
                self.insert(&text);
                true
            }
            Event::Resize(_, _) => {
                self.force_clear = true;
                self.hovered_link = None;
                true
            }
            Event::Mouse(mouse) => match mouse.kind {
                MouseEventKind::ScrollUp => self.scroll(false, 3),
                MouseEventKind::ScrollDown => self.scroll(true, 3),
                MouseEventKind::Moved if self.panel.is_none() => {
                    let next = self
                        .link_at(mouse.column, mouse.row)
                        .map(str::to_string);
                    if next != self.hovered_link {
                        self.hovered_link = next;
                        true
                    } else {
                        false
                    }
                }
                MouseEventKind::Down(MouseButton::Left) if self.panel.is_none() => {
                    if let Some(url) = self.link_at(mouse.column, mouse.row).map(str::to_string) {
                        self.outbox.push(Request::OpenLink { url });
                    }
                    false
                }
                _ => false,
            },
            _ => false,
        }
    }

    fn key(&mut self, key: KeyEvent) -> bool {
        use KeyCode::*;
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        let alt = key.modifiers.contains(KeyModifiers::ALT);
        if self.notice_max > 0 && matches!(key.code, PageUp | PageDown) {
            return self.scroll(key.code == PageDown, self.notice_height.max(1));
        }
        let mut changed = false;
        if !self.keep_notice
            || ctrl
            || self.panel.is_some()
            || matches!(key.code, Esc | Char('\x1b') | Enter)
        {
            if !self.notice.is_empty() {
                changed = true;
            }
            self.notify("");
        }
        if std::mem::take(&mut self.chord) {
            match key.code {
                Char('l' | 'L') => self.command("/sessions"),
                Char('n' | 'N') => self.command("/new"),
                Char('t' | 'T') => self.command("/themes"),
                Char('a' | 'A') => self.command("/accounts"),
                Char('m' | 'M') => self.command("/models"),
                Char('e' | 'E') => self.command("/effort"),
                _ => {}
            }
            return true;
        }
        if let Some(panel) = self.panel {
            let page = self.panel_height.saturating_sub(1).max(1);
            let close = matches!(key.code, Esc | Char('\x1b'))
                || (panel != Panel::Commands && key.code == Char('q'));
            let palette = ctrl && matches!(key.code, Char('p' | 'P'));
            if close || palette {
                if panel == Panel::Login {
                    self.outbox.push(Request::AbortLogin);
                }
                if palette && panel != Panel::Commands {
                    self.provider_reset_effort = false;
                    self.panel(Panel::Commands);
                } else {
                    if panel != Panel::ConfirmLogout {
                        self.provider_reset_effort = false;
                    }
                    self.panel = (panel == Panel::ConfirmLogout).then_some(Panel::Accounts);
                }
                return true;
            }
            match key.code {
                Char('r' | 'R') if panel == Panel::Accounts => {
                    if let Some(a) = self.accounts.get(self.selected)
                        && !a.id.starts_with("cli:")
                    {
                        self.login(Some(a.id.clone()));
                        return true;
                    }
                    return changed;
                }
                Char('s' | 'S') | Delete if panel == Panel::Accounts => {
                    if self
                        .accounts
                        .get(self.selected)
                        .is_some_and(|a| !a.id.starts_with("cli:") && a.status != AccountStatus::SignedOut)
                    {
                        self.panel = Some(Panel::ConfirmLogout);
                        return true;
                    }
                    return changed;
                }
                Char('y' | 'Y') if panel == Panel::ConfirmLogout && !ctrl && !alt => {
                    self.outbox.push(Request::Logout {
                        account: self.accounts[self.selected].id.clone(),
                    });
                    self.panel(Panel::LoadingAccounts);
                    return true;
                }
                Backspace if panel == Panel::Commands => {
                    self.filter.pop();
                    self.selected = 0;
                    return true;
                }
                Char('u' | 'U') if ctrl && panel == Panel::Commands => {
                    self.filter.clear();
                    self.selected = 0;
                    return true;
                }
                Char(c) if !ctrl && !alt && panel == Panel::Commands => {
                    if self.filter.len() < 48 && !c.is_control() {
                        self.filter.push(c.to_ascii_lowercase());
                        self.selected = 0;
                        return true;
                    }
                    return changed;
                }
                Enter => {
                    self.choose();
                    return true;
                }
                Up | Char('k') => return self.scroll(false, 1) || changed,
                Down | Char('j') => return self.scroll(true, 1) || changed,
                PageUp => return self.scroll(false, page) || changed,
                PageDown => return self.scroll(true, page) || changed,
                Home => return self.scroll(false, usize::MAX) || changed,
                End => return self.scroll(true, usize::MAX) || changed,
                _ => return changed,
            }
        }
        if self.subagents_focused && !self.subagents.is_empty() {
            let rows = self.subagent_rows();
            match key.code {
                Char('a' | 'A') if ctrl => {
                    self.subagents_open = false;
                    self.subagents_focused = false;
                    self.subagents_dismissed = true;
                    return true;
                }
                Esc | Char('\x1b') => {
                    self.subagents_focused = false;
                    if self.last_screen_width < 90 {
                        self.subagents_open = false;
                        self.subagents_dismissed = true;
                    }
                    return true;
                }
                Up | Char('k') => {
                    self.subagents_selected = self.subagents_selected.saturating_sub(1);
                    return true;
                }
                Down | Char('j') => {
                    if !rows.is_empty() {
                        self.subagents_selected =
                            (self.subagents_selected + 1).min(rows.len() - 1);
                    }
                    return true;
                }
                Enter | Char(' ') => {
                    if let Some(row) = rows.get(self.subagents_selected) {
                        match row {
                            SubagentRow::DoneToggle => {
                                self.subagents_done_expanded = !self.subagents_done_expanded;
                                let next_len = self.subagent_rows().len();
                                self.subagents_selected =
                                    self.subagents_selected.min(next_len.saturating_sub(1));
                            }
                            SubagentRow::Task(id) => {
                                if self.subagents_expanded_id.as_deref() == Some(id.as_str()) {
                                    self.subagents_expanded_id = None;
                                } else {
                                    self.subagents_expanded_id = Some(id.clone());
                                }
                            }
                        }
                    }
                    return true;
                }
                _ => return changed,
            }
        }
        let page = self.history.height.saturating_sub(1).max(1);
        let shift = key.modifiers.contains(KeyModifiers::SHIFT);
        let draft = self.drafts.get_mut(&self.active).unwrap();
        match key.code {
            Char('p' | 'P') if ctrl => {
                self.panel(Panel::Commands);
                if self.is_cli_account() && self.provider_commands.is_empty() {
                    self.outbox.push(Request::Commands);
                }
                true
            }
            Char('o' | 'O') if ctrl => {
                self.history.toggle_tools_expanded();
                true
            }
            Char('x' | 'X') if ctrl => {
                self.chord = true;
                true
            }
            Char('c' | 'C') if ctrl && shift => {
                if let Some(text) = draft.selected_text().map(str::to_string) {
                    self.outbox.push(Request::Copy { text });
                    self.notify("Copied selection");
                    return true;
                }
                changed
            }
            Insert if ctrl => {
                if let Some(text) = draft.selected_text().map(str::to_string) {
                    self.outbox.push(Request::Copy { text });
                    self.notify("Copied selection");
                    return true;
                }
                changed
            }
            Char('j' | 'J') if ctrl => {
                self.insert("\n");
                true
            }
            Char('u' | 'U') if ctrl => {
                draft.clear();
                self.reset_prompt_nav();
                true
            }
            Char('a' | 'A') if ctrl => {
                if !shift && !self.subagents.is_empty() {
                    if !self.subagents_open {
                        self.subagents_open = true;
                        self.subagents_focused = true;
                        self.subagents_dismissed = false;
                    } else if !self.subagents_focused {
                        self.subagents_focused = true;
                    } else {
                        self.subagents_open = false;
                        self.subagents_focused = false;
                        self.subagents_dismissed = true;
                    }
                    return true;
                }
                draft.move_line_edge(false, shift);
                true
            }
            Char('e' | 'E') if ctrl => {
                draft.move_line_edge(true, shift);
                true
            }
            Char(c) if !ctrl && !alt || ctrl && alt => {
                self.insert(c.encode_utf8(&mut [0; 4]));
                true
            }
            Enter if alt || ctrl || shift => {
                self.insert("\n");
                true
            }
            Enter => {
                self.submit();
                true
            }
            Tab => {
                self.insert("\t");
                true
            }
            Backspace => {
                if draft.text.is_empty()
                    && self
                        .attachments
                        .get(&self.active)
                        .is_some_and(|list| !list.is_empty())
                {
                    self.detach_args("");
                } else {
                    draft.horizontal(false, true);
                    self.reset_prompt_nav();
                }
                true
            }
            Delete => {
                draft.horizontal(true, true);
                self.reset_prompt_nav();
                true
            }
            Left => {
                draft.move_horizontal(false, ctrl, shift);
                true
            }
            Right => {
                draft.move_horizontal(true, ctrl, shift);
                true
            }
            Up if (ctrl || alt) && !shift => self.navigate_prompt_history(true) || changed,
            Down if (ctrl || alt) && !shift => self.navigate_prompt_history(false) || changed,
            Up if !shift && draft.text.is_empty() && !self.history.following() => {
                self.scroll(false, 1) || changed
            }
            Down if !shift && draft.text.is_empty() && !self.history.following() => {
                self.scroll(true, 1) || changed
            }
            Up => {
                draft.move_vertical(false, self.editor_width, shift);
                true
            }
            Down => {
                draft.move_vertical(true, self.editor_width, shift);
                true
            }
            Home if ctrl && !shift => {
                let outcome = self.history.scroll_to_top();
                if let Some(before) = outcome.load_before {
                    self.outbox.push(Request::Older {
                        session: self.active.clone(),
                        before,
                    });
                }
                if outcome.changed {
                    self.hovered_link = None;
                }
                outcome.changed || changed
            }
            Home => {
                draft.move_line_edge(false, shift);
                true
            }
            End if ctrl && !shift => {
                let moved = self.history.follow();
                if moved {
                    self.hovered_link = None;
                }
                moved || changed
            }
            End if !shift && !self.history.following() => {
                let moved = self.history.follow();
                if moved {
                    self.hovered_link = None;
                }
                moved || changed
            }
            End => {
                draft.move_line_edge(true, shift);
                true
            }
            PageUp => self.scroll(false, page) || changed,
            PageDown => self.scroll(true, page) || changed,
            Esc | Char('\x1b') if draft.clear_selection() => true,
            Esc | Char('\x1b') if self.switch_failed() => {
                self.switch = Switch::Idle;
                true
            }
            Esc | Char('\x1b') if self.running() => {
                self.cancel();
                true
            }
            _ => changed,
        }
    }
}

#[cfg(test)]
mod subagent_tests {
    use super::*;

    fn app_with_active_session(width: u16) -> App {
        let mut app = App::default();
        app.last_screen_width = width;
        app.receive(Response::State {
            worktree: "demo".into(),
            active: "s1".into(),
            sessions: vec![Session {
                id: "s1".into(),
                title: "Main".into(),
                busy: true,
            }],
            messages: vec![crate::protocol::Message {
                id: 1,
                run: "r1".into(),
                seq: 0,
                role: crate::protocol::Role::Assistant,
                text: String::new(),
                status: Status::Streaming,
                model: None,
                tools: vec![],
                attachments: vec![],
            }],
            more: false,
            accepted: None,
            theme: Theme::default(),
            account: None,
            model: None,
            model_name: None,
            effort: None,
            supported_efforts: vec![],
        });
        app
    }

    fn sample_tasks() -> Vec<SubagentTask> {
        vec![
            SubagentTask {
                id: "sub-1".into(),
                title: "Auditor".into(),
                role: Some("general".into()),
                model: Some("gpt-5.2".into()),
                status: SubagentStatus::Running,
                started_at: 1000,
                completed_at: None,
                activity: Some("grep tests".into()),
                description: Some("Check test suite".into()),
                result_snippet: None,
            },
            SubagentTask {
                id: "sub-2".into(),
                title: "Planner".into(),
                role: Some("explore".into()),
                model: Some("claude-sonnet-4".into()),
                status: SubagentStatus::Completed,
                started_at: 1000,
                completed_at: Some(5000),
                activity: None,
                description: Some("Inspect routes".into()),
                result_snippet: Some("Found 4 routes".into()),
            },
        ]
    }

    #[test]
    fn subagents_auto_open_on_wide_navigate_and_clear_on_turn_end() {
        let mut app = app_with_active_session(120);
        app.receive(Response::Subagents {
            session: "s1".into(),
            tasks: sample_tasks(),
        });
        assert!(app.subagents_open);
        assert_eq!(app.running_subagent_count(), 1);
        assert_eq!(app.subagent_rows().len(), 2); // 1 running + DoneToggle

        // Ctrl+A focuses the panel
        let ctrl_a = Event::Key(KeyEvent::new(KeyCode::Char('a'), KeyModifiers::CONTROL));
        assert!(app.input(ctrl_a));
        assert!(app.subagents_focused);

        // Enter expands first card details
        assert!(app.input(Event::Key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))));
        assert_eq!(app.subagents_expanded_id.as_deref(), Some("sub-1"));

        // Down selects DoneToggle, Enter expands completed subagents
        assert!(app.input(Event::Key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE))));
        assert!(app.input(Event::Key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))));
        assert!(app.subagents_done_expanded);
        assert_eq!(app.subagent_rows().len(), 3);

        // Esc unfocuses but keeps wide column open
        assert!(app.input(Event::Key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE))));
        assert!(!app.subagents_focused);
        assert!(app.subagents_open);

        // Turn completion clears subagents automatically
        app.receive(Response::Delta {
            session: "s1".into(),
            id: 1,
            run: "r1".into(),
            seq: 1,
            text: "Done".into(),
            status: Status::Complete,
        });
        assert!(app.subagents.is_empty());
        assert!(!app.subagents_open);
    }

    #[test]
    fn subagents_narrow_overlay_opens_and_closes_on_esc() {
        let mut app = app_with_active_session(72);
        app.receive(Response::Subagents {
            session: "s1".into(),
            tasks: sample_tasks(),
        });
        assert!(!app.subagents_open);

        // Ctrl+A opens & focuses narrow overlay
        assert!(app.input(Event::Key(KeyEvent::new(
            KeyCode::Char('a'),
            KeyModifiers::CONTROL
        ))));
        assert!(app.subagents_open);
        assert!(app.subagents_focused);

        // Esc closes narrow overlay
        assert!(app.input(Event::Key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE))));
        assert!(!app.subagents_focused);
        assert!(!app.subagents_open);
    }
}
