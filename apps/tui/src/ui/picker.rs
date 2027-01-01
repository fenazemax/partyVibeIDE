use ratatui::{
    Frame,
    layout::Rect,
    style::{Style, Stylize},
    text::{Line, Span},
};

use super::{fit, inset, pair, row};
use crate::{
    app::{App, HELP, Panel},
    protocol::AccountStatus,
    theme::{Palette, THEMES},
};

pub(super) fn draw(frame: &mut Frame, app: &mut App, panel: Panel, area: Rect, p: Palette) {
    if area.height == 0 {
        return;
    }
    let len = app.panel_len(panel);
    let min_rows = if panel == Panel::Commands { 3 } else { 1 };
    let title = u16::from(area.height > min_rows);
    let footer = u16::from(area.height > min_rows + 1);
    let pad = u16::from(area.height as usize >= len + 6);
    let available = area.height - title - footer - 2 * pad;
    let count = len.max(1).min(available.min(16) as usize);
    app.panel_height = count;
    let height = count as u16 + title + footer + 2 * pad;
    let width = area.width.min(64);
    let surface = Rect::new(
        area.x + (area.width - width) / 2,
        area.y + (area.height - height) / 2,
        width,
        height,
    );
    frame
        .buffer_mut()
        .set_style(surface, Style::new().bg(p.raised));
    let inner = inset(surface, 1);
    let (heading, hint) = match panel {
        Panel::Commands => ("Commands", "↑↓ move   Enter run   Esc close"),
        Panel::Sessions => ("Sessions", "↑↓ move   Enter open   Esc close"),
        Panel::Help => ("Keyboard guide", "↑↓ scroll   Esc close"),
        Panel::Themes => ("Themes", "↑↓ preview  Enter apply  Esc back"),
        Panel::LoadingAccounts => ("Agents & Accounts", "Esc back"),
        Panel::Accounts => (
            "Agents & Accounts",
            match app.accounts.get(app.selected) {
                Some(a) if a.id.starts_with("cli:") && a.status == AccountStatus::Ready => {
                    "↵ models   Esc close"
                }
                Some(a) if a.id.starts_with("cli:") => "CLI not found   Esc close",
                Some(a) if a.status == AccountStatus::Ready => "↵ models  R reconnect  S sign out",
                Some(a) if a.status == AccountStatus::Disabled => "Enter reconnect   S sign out",
                _ => "Enter sign in",
            },
        ),
        Panel::Login => ("Continue with ChatGPT", "Esc cancel sign-in"),
        Panel::ConfirmLogout => ("Sign out of ChatGPT?", "Y sign out   Esc back"),
        Panel::LoadingModels => ("Models", "Esc back"),
        Panel::Models => (
            "Models",
            if app.models.is_empty() {
                "Esc back"
            } else if app
                .account
                .as_ref()
                .is_some_and(|id| *id != app.models_account)
                || (app.model.is_none() && !app.history.is_empty())
            {
                "Enter start new session  Esc back"
            } else {
                "↑↓ move   Enter select   Esc back"
            },
        ),
        Panel::Effort => ("Reasoning effort", "↑↓ move   Enter select   Esc back"),
    };
    if title > 0 {
        let header = inset(row(inner, pad), 1);
        let remaining = (header.width as usize).saturating_sub(heading.len() + 2);
        let context = match panel {
            Panel::Commands if app.filter.is_empty() => "Type to filter".fg(p.muted),
            Panel::Commands => Span::raw(fit(&app.filter, remaining)).fg(p.secondary),
            Panel::Models => Span::raw(fit(&app.models_label, remaining)).fg(p.muted),
            Panel::Accounts => "Esc close".fg(p.muted),
            _ if len > count => format!("{}/{}", app.selected + 1, len).fg(p.muted),
            _ => Span::default(),
        };
        pair(frame, header, heading.bold().into(), context.into());
    }
    let first = app
        .selected
        .saturating_sub(count / 2)
        .min(len.saturating_sub(count));
    for i in first..first + count {
        let rect = row(inner, title + pad + (i - first) as u16);
        let selected = i == app.selected && len > 0 && panel != Panel::Help;
        if selected {
            frame
                .buffer_mut()
                .set_style(rect, Style::new().bg(p.selected));
            frame.render_widget("›".bold().fg(p.secondary), rect);
        }
        let fields = Rect::new(rect.x + 2, rect.y, rect.width - 3, 1);
        let (left, right) = entry(app, panel, i, fields.width as usize, p);
        pair(frame, fields, left, right);
    }
    if footer > 0 {
        frame.render_widget(hint.fg(p.muted), inset(row(inner, height - pad - 1), 1));
    }
}

fn entry(app: &App, panel: Panel, i: usize, width: usize, p: Palette) -> (Line<'_>, Line<'_>) {
    let mut right = Span::default();
    let left = match panel {
        Panel::Commands => {
            if let Some(cmd) = app.commands().into_iter().nth(i) {
                if !cmd.shortcut.is_empty() && (width >= 38 || cmd.shortcut == "Esc") {
                    right = Span::raw(cmd.shortcut).fg(p.muted);
                } else if cmd.is_provider && !cmd.badge.is_empty() && width >= 34 {
                    right = Span::raw(format!("[{}]", cmd.badge)).fg(p.secondary);
                }
                let name_col = format!("{:<12}", cmd.name);
                let detail_w = width.saturating_sub(name_col.len() + right.width() + 2);
                Line::from(vec![
                    Span::raw(name_col).fg(p.secondary),
                    Span::raw(fit(&cmd.label, detail_w).into_owned()),
                ])
            } else {
                Line::from("No matching commands".fg(p.muted))
            }
        }
        Panel::Help => {
            let (key, action) = HELP[i];
            Line::from(vec![format!("{key:<12}").fg(p.secondary), action.into()])
        }
        Panel::Themes => {
            let theme = THEMES[i];
            if theme == app.theme {
                right = "current".fg(p.muted);
            }
            Line::from(theme.label())
        }
        Panel::Sessions => {
            let session = &app.sessions[i];
            let mut spans = Vec::new();
            if session.id == app.active {
                spans.push("✓ ".fg(p.secondary));
            }
            if session.busy {
                spans.push("busy  ".fg(p.secondary));
            }
            if app
                .drafts
                .get(&session.id)
                .is_some_and(|d| !d.text.is_empty())
            {
                spans.push("draft  ".fg(p.muted));
            }
            let used = spans.iter().map(Span::width).sum();
            spans.push(Span::raw(fit(&session.title, width.saturating_sub(used))));
            Line::from(spans)
        }
        Panel::LoadingAccounts => Line::from("Loading agents & accounts…".fg(p.muted)),
        Panel::Accounts => {
            if let Some(account) = app.accounts.get(i) {
                let active = Some(&account.id) == app.account.as_ref();
                right = match account.status {
                    AccountStatus::Ready if active => "current".fg(p.secondary),
                    AccountStatus::Ready => "ready".fg(p.muted),
                    AccountStatus::Disabled if account.id.starts_with("cli:") => {
                        "not found".fg(p.warning)
                    }
                    AccountStatus::Disabled => "disabled".fg(p.warning),
                    AccountStatus::SignedOut => "signed out".fg(p.muted),
                };
                let space = width.saturating_sub(right.width() + 2);
                let label = Span::raw(fit(&account.label, space));
                Line::from(if active {
                    label.bold().fg(p.secondary)
                } else {
                    label
                })
            } else {
                Line::from("Continue with ChatGPT".fg(p.secondary))
            }
        }
        Panel::Login => Line::from("Finish sign-in in your browser.".fg(p.muted)),
        Panel::ConfirmLogout => {
            Line::from(Span::raw(fit(&app.accounts[app.selected].label, width)))
        }
        Panel::LoadingModels => Line::from("Loading models…".fg(p.muted)),
        Panel::Models => {
            if let Some(model) = app.models.get(i) {
                if app.account.as_ref() == Some(&app.models_account)
                    && app.model.as_ref() == Some(&model.slug)
                {
                    right = "current".fg(p.secondary);
                }
                let space = width.saturating_sub(right.width() + 2);
                Line::from(Span::raw(fit(&model.name, space)))
            } else {
                Line::from("No models available.".fg(p.muted))
            }
        }
        Panel::Effort => {
            if let Some(effort) = app.supported_efforts.get(i) {
                if effort == &app.effort {
                    right = "current".fg(p.secondary);
                }
                Line::from(effort.as_str())
            } else {
                Line::from("No effort levels available.".fg(p.muted))
            }
        }
    };
    (left, right.into())
}
