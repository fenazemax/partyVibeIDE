use std::collections::{HashMap, VecDeque};

use crossterm::event::{Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers, MouseEventKind};

use crate::{
    history::History,
    protocol::{
        Account, AccountStatus, MAX_BYTES, Model, ProviderCommand, Request, Response, Session,
        Status,
    },
    text::{Draft, clean},
    theme::{THEMES, Theme},
};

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
    ("/agents", "Agents & accounts", "Ctrl+X A"),
    ("/models", "Choose a model", "Ctrl+X M"),
    ("/usage", "Manage usage", ""),
    ("/themes", "Change theme", "Ctrl+X T"),
    ("/demo", "New local demo", ""),
    ("/inspect", "Ask about files", ""),
    ("/help", "Keyboard guide", ""),
];

pub const HELP: &[(&str, &str)] = &[
    ("Enter", "Send prompt"),
    ("Ctrl+J", "New line"),
    ("Ctrl+U", "Clear draft"),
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
    ("Ctrl+X T", "Change theme"),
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

#[derive(Default)]
pub struct App {
    pub worktree: String,
    pub active: String,
    pub theme: Theme,
    pub account: Option<String>,
    pub model: Option<String>,
    pub model_name: Option<String>,
    pub sessions: Vec<Session>,
    pub history: History,
    pub drafts: HashMap<String, Draft>,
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
    // An asynchronous failure can arrive mid-keystroke. Keep it visible
    // while the user edits their next prompt, until Esc or another action.
    keep_notice: bool,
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

    pub fn requests(&mut self) -> impl Iterator<Item = Request> + '_ {
        let dirty = self.drafts.values().any(|draft| !draft.text.is_empty())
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
            Response::Paste { text } => self.route(Input {
                event: Event::Paste(text),
                acknowledge: true,
            }),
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
                    self.pending = None;
                }
                for session in &mut sessions {
                    session.title = clean(&session.title, false);
                }
                let account_changed = self.account != account;
                self.history.snapshot(messages, more, active == self.active);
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
                // A late response must not reopen a dismissed picker or move
                // the account under an outstanding sign-out confirmation.
                if self.panel != Some(Panel::LoadingAccounts) {
                    return;
                }
                for item in &mut accounts {
                    item.label = clean(&item.label, false);
                }
                self.accounts = accounts;
                self.panel(Panel::Accounts);
            }
            Response::Models {
                account,
                label,
                mut models,
            } => {
                if self.panel != Some(Panel::Login)
                    && !(self.panel == Some(Panel::LoadingModels) && self.models_account == account)
                {
                    return;
                }
                for item in &mut models {
                    item.name = clean(&item.name, false);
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
            _ => None,
        }
        .unwrap_or(0);
    }

    fn switch(&mut self, request: Request) {
        self.outbox.push(request);
        self.switch = Switch::Pending;
    }

    fn accounts(&mut self) {
        self.panel(Panel::LoadingAccounts);
        self.outbox.push(Request::Accounts);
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
            "/demo" => self.switch(Request::Demo),
            "/themes" => self.panel(Panel::Themes),
            "/agents" | "/accounts" => self.accounts(),
            "/models" => match &self.account {
                Some(account) => self.models(account.clone()),
                None => self.accounts(),
            },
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

    fn submit(&mut self) {
        let draft = &self.drafts[&self.active];
        let text = draft.text.trim();
        if text.is_empty() {
            return;
        }
        let inspection = text
            .strip_prefix("/inspect")
            .is_some_and(|s| s.starts_with(char::is_whitespace));
        if text.starts_with('/') && !inspection {
            let builtin = match text {
                "/" => Some("/"),
                "/connect" | "/accounts" => Some("/agents"),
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
                    self.switch(Request::Select {
                        session: self.active.clone(),
                        account: self.models_account.clone(),
                        model: model.slug.clone(),
                    });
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
            _ => 0,
        }
    }

    fn scroll(&mut self, down: bool, count: usize) {
        if self.notice_max > 0 {
            self.notice_offset = if down {
                self.notice_offset
                    .saturating_add(count)
                    .min(self.notice_max)
            } else {
                self.notice_offset.saturating_sub(count)
            };
        } else if let Some(panel) = self.panel {
            let len = self.panel_len(panel);
            if len == 0 {
                return;
            }
            self.selected = if down {
                self.selected.saturating_add(count).min(len - 1)
            } else {
                self.selected.saturating_sub(count)
            };
        } else if let Some(before) = self.history.scroll(down, count) {
            self.outbox.push(Request::Older {
                session: self.active.clone(),
                before,
            });
        }
    }

    fn insert(&mut self, text: &str) {
        if !self.drafts.get_mut(&self.active).unwrap().insert(text) {
            self.notify("Not inserted. 16 KiB prompt limit.");
        }
    }

    pub fn input(&mut self, event: Event) {
        // Desktop inserts Ctrl+Y into the PTY at the exact position of a paste.
        // It can only release a pending edit, never read the system clipboard.
        if let Event::Key(key) = &event
            && key.kind != KeyEventKind::Release
            && matches!(key.code, KeyCode::Char('y' | 'Y'))
            && key.modifiers.contains(KeyModifiers::CONTROL)
        {
            self.outbox.push(Request::Pull);
            return;
        }
        self.route(Input {
            event,
            acknowledge: false,
        });
    }

    fn route(&mut self, input: Input) {
        if !self.active.is_empty() && self.switch != Switch::Pending {
            self.apply(input);
            return;
        }
        match &input.event {
            Event::Key(key) if key.kind != KeyEventKind::Release => {}
            Event::Paste(_) => {}
            _ => return,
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
    }

    fn apply(&mut self, input: Input) {
        self.pasted += usize::from(input.acknowledge);
        match input.event {
            Event::Key(key) if key.kind != KeyEventKind::Release => self.key(key),
            Event::Paste(text) if self.panel.is_none() => {
                self.chord = false;
                if !self.keep_notice {
                    self.notify("");
                }
                self.insert(&text);
            }
            Event::Mouse(mouse) => match mouse.kind {
                MouseEventKind::ScrollUp => self.scroll(false, 3),
                MouseEventKind::ScrollDown => self.scroll(true, 3),
                _ => {}
            },
            _ => {}
        }
    }

    fn key(&mut self, key: KeyEvent) {
        use KeyCode::*;
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        let alt = key.modifiers.contains(KeyModifiers::ALT);
        if self.notice_max > 0 && matches!(key.code, PageUp | PageDown) {
            self.scroll(key.code == PageDown, self.notice_height.max(1));
            return;
        }
        if !self.keep_notice
            || ctrl
            || self.panel.is_some()
            || matches!(key.code, Esc | Char('\x1b') | Enter)
        {
            self.notify("");
        }
        if std::mem::take(&mut self.chord) {
            match key.code {
                Char('l' | 'L') => self.command("/sessions"),
                Char('n' | 'N') => self.command("/new"),
                Char('t' | 'T') => self.command("/themes"),
                Char('a' | 'A') => self.command("/accounts"),
                Char('m' | 'M') => self.command("/models"),
                _ => {}
            }
            return;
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
                    self.panel(Panel::Commands);
                } else {
                    self.panel = (panel == Panel::ConfirmLogout).then_some(Panel::Accounts);
                }
                return;
            }
            match key.code {
                Char('r' | 'R') if panel == Panel::Accounts => {
                    if let Some(a) = self.accounts.get(self.selected)
                        && !a.id.starts_with("cli:")
                    {
                        self.login(Some(a.id.clone()));
                    }
                }
                Char('s' | 'S') | Delete if panel == Panel::Accounts => {
                    if self
                        .accounts
                        .get(self.selected)
                        .is_some_and(|a| !a.id.starts_with("cli:") && a.status != AccountStatus::SignedOut)
                    {
                        self.panel = Some(Panel::ConfirmLogout);
                    }
                }
                Char('y' | 'Y') if panel == Panel::ConfirmLogout && !ctrl && !alt => {
                    self.outbox.push(Request::Logout {
                        account: self.accounts[self.selected].id.clone(),
                    });
                    self.panel(Panel::LoadingAccounts);
                }
                Backspace if panel == Panel::Commands => {
                    self.filter.pop();
                    self.selected = 0;
                }
                Char('u' | 'U') if ctrl && panel == Panel::Commands => {
                    self.filter.clear();
                    self.selected = 0;
                }
                Char(c) if !ctrl && !alt && panel == Panel::Commands => {
                    if self.filter.len() < 48 && !c.is_control() {
                        self.filter.push(c.to_ascii_lowercase());
                        self.selected = 0;
                    }
                }
                Enter => self.choose(),
                Up | Char('k') => self.scroll(false, 1),
                Down | Char('j') => self.scroll(true, 1),
                PageUp => self.scroll(false, page),
                PageDown => self.scroll(true, page),
                Home => self.scroll(false, usize::MAX),
                End => self.scroll(true, usize::MAX),
                _ => {}
            }
            return;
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
            }
            Char('o' | 'O') if ctrl => {
                self.history.toggle_tools_expanded();
            }
            Char('x' | 'X') if ctrl => self.chord = true,
            Char('c' | 'C') if ctrl && shift => {
                if let Some(text) = draft.selected_text().map(str::to_string) {
                    self.outbox.push(Request::Copy { text });
                    self.notify("Copied selection");
                }
            }
            Insert if ctrl => {
                if let Some(text) = draft.selected_text().map(str::to_string) {
                    self.outbox.push(Request::Copy { text });
                    self.notify("Copied selection");
                }
            }
            Char('j' | 'J') if ctrl => self.insert("\n"),
            Char('u' | 'U') if ctrl => draft.clear(),
            Char('a' | 'A') if ctrl => draft.move_line_edge(false, shift),
            Char('e' | 'E') if ctrl => draft.move_line_edge(true, shift),
            Char(c) if !ctrl && !alt || ctrl && alt => self.insert(c.encode_utf8(&mut [0; 4])),
            Enter if alt || ctrl || shift => {
                self.insert("\n")
            }
            Enter => self.submit(),
            Tab => self.insert("\t"),
            Backspace => draft.horizontal(false, true),
            Delete => draft.horizontal(true, true),
            Left => draft.move_horizontal(false, ctrl, shift),
            Right => draft.move_horizontal(true, ctrl, shift),
            Up if !shift && draft.text.is_empty() && !self.history.following() => {
                self.scroll(false, 1);
            }
            Down if !shift && draft.text.is_empty() && !self.history.following() => {
                self.scroll(true, 1);
            }
            Up => draft.move_vertical(false, self.editor_width, shift),
            Down => draft.move_vertical(true, self.editor_width, shift),
            Home if ctrl && !shift => {
                if let Some(before) = self.history.scroll_to_top() {
                    self.outbox.push(Request::Older {
                        session: self.active.clone(),
                        before,
                    });
                }
            }
            Home => draft.move_line_edge(false, shift),
            End if ctrl && !shift => self.history.follow(),
            End if !shift && !self.history.following() => self.history.follow(),
            End => draft.move_line_edge(true, shift),
            PageUp => self.scroll(false, page),
            PageDown => self.scroll(true, page),
            Esc | Char('\x1b') if draft.clear_selection() => {}
            Esc | Char('\x1b') if self.switch_failed() => self.switch = Switch::Idle,
            Esc | Char('\x1b') if self.running() => self.cancel(),
            _ => {}
        }
    }
}
