use ratatui::{
    Frame,
    layout::Rect,
    style::{Color, Style, Stylize},
    text::{Line, Span},
    widgets::{Block, BorderType, Clear},
};

use crate::{
    app::{App, COMMANDS, HELP, Panel},
    history,
    protocol::{MAX_BYTES, Role, Status},
};

const BASE: Color = Color::Rgb(14, 16, 26);
const SURFACE: Color = Color::Rgb(26, 30, 46);
const SELECTED: Color = Color::Rgb(46, 47, 76);
const TEXT: Color = Color::Rgb(233, 235, 249);
const MUTED: Color = Color::Rgb(155, 164, 194);
const MINT: Color = Color::Rgb(106, 231, 191);
const IRIS: Color = Color::Rgb(187, 163, 255);
const AMBER: Color = Color::Rgb(255, 195, 119);

fn row(area: Rect, y: u16) -> Rect {
    Rect::new(area.x, area.y + y, area.width, 1)
}

fn card(color: Color) -> Block<'static> {
    Block::bordered()
        .border_type(BorderType::Rounded)
        .border_style(Style::new().fg(color))
        .bg(SURFACE)
}

pub fn draw(frame: &mut Frame, app: &mut App) {
    let area = frame.area();
    let (w, h) = (area.width, area.height);
    app.panel_height = h.saturating_sub(2) as usize;
    frame
        .buffer_mut()
        .set_style(area, Style::new().fg(TEXT).bg(BASE));
    if w < 8 || h < 3 {
        frame.render_widget("Demo".fg(MINT), area);
        return;
    }

    let header_height = if h >= 9 { 2 } else { 1 };
    header(frame, app, Rect::new(0, 0, w, header_height));
    if app.active.is_empty() {
        let message = if app.notice.is_empty() {
            "Connecting…"
        } else {
            &app.notice
        };
        frame.render_widget(Line::from(message).centered().fg(AMBER), row(area, h / 2));
        return;
    }

    let bordered = h >= 12 && w >= 22;
    let inset = u16::from(bordered);
    // Reserve the last cell for the caret at the end of a full line.
    app.editor_width = (w - 4 - 2 * inset) as usize;
    let draft = app.drafts.get_mut(&app.active).unwrap();
    let (cursor_row, column) = draft.position(app.editor_width);
    let editor_height = draft.rows.len().min((h / 3).clamp(1, 6) as usize) as u16;
    let editor = Rect::new(
        0,
        h - 1 - editor_height - 2 * inset,
        w,
        editor_height + 2 * inset,
    );
    let chat = Rect::new(1, header_height, w - 2, editor.y - header_height);
    if app.history.is_empty() {
        welcome(frame, chat);
    } else {
        transcript(frame, app, chat);
    }

    let label = if app.history.loading {
        " Fetching history… "
    } else if !app.history.following() {
        " ↑ History · End for latest "
    } else if app.running() {
        " Replying · Esc to stop "
    } else {
        " Prompt "
    };
    if bordered {
        frame.render_widget(card(IRIS).title(label.bold()), editor);
    } else {
        frame
            .buffer_mut()
            .set_style(editor, Style::new().bg(SURFACE));
    }
    let draft = &app.drafts[&app.active];
    let start = (cursor_row + 1).saturating_sub(editor_height as usize);
    let x = editor.x + inset + 3;
    let y = editor.y + inset;
    for i in 0..editor_height {
        let line = draft.rows.line(&draft.text, start + i as usize);
        let mark = if i == 0 && start == 0 { " › " } else { "   " };
        let content = if draft.text.is_empty() {
            "Type a message or /help".fg(MUTED)
        } else {
            Span::raw(line)
        };
        frame.render_widget(
            Line::from(vec![mark.bold().fg(MINT), content]),
            Rect::new(editor.x + inset, y + i, w - 2 * inset, 1),
        );
    }
    footer(frame, app, row(area, h - 1));
    if let Some(panel) = app.panel {
        overlay(frame, app, panel);
    } else {
        frame.set_cursor_position((
            x + column.min(app.editor_width) as u16,
            y + (cursor_row - start) as u16,
        ));
    }
}

fn header(frame: &mut Frame, app: &App, area: Rect) {
    let width = area.width;
    let demo = match width {
        0..=12 => "DEMO",
        13..=56 => " LOCAL DEMO ",
        _ => " LOCAL DEMO · SIMULATED ",
    };
    let badge = demo.chars().count() as u16;
    frame
        .buffer_mut()
        .set_style(row(area, 0), Style::new().bg(SURFACE));
    let mut brand = vec![" ▂▆▃ ".fg(MINT)];
    if width >= 27 {
        brand.push("PartyVibe".bold().fg(TEXT));
        if width >= 43 {
            brand.push("  /  ".fg(IRIS));
            brand.push(Span::raw(&app.worktree).fg(MUTED));
        }
    }
    frame.render_widget(Line::from(brand), Rect::new(0, 0, width - badge, 1));
    frame.render_widget(
        demo.fg(BASE).bg(MINT).bold(),
        Rect::new(width - badge, 0, badge, 1),
    );
    if area.height > 1
        && let Some(session) = app.current()
    {
        let status = if session.busy {
            " ● ".fg(AMBER)
        } else {
            " ◇ ".fg(IRIS)
        };
        frame.render_widget(
            Line::from(vec![status, Span::raw(&session.title).bold()]),
            row(area, 1),
        );
    }
}

fn welcome(frame: &mut Frame, area: Rect) {
    let mut lines = vec![Line::from(vec![
        "▁▃▆▃ ".fg(MINT),
        "PartyVibe".fg(TEXT).bold(),
        " ▅▇▂▁".fg(IRIS),
    ])];
    if area.height >= 3 {
        let subtitle = if area.width >= 42 {
            "Simulated replies · No model connected"
        } else {
            "Simulated replies"
        };
        lines.push(Line::from(subtitle).fg(MUTED));
    }
    if area.height >= 7 && area.width >= 32 {
        lines.push(Line::default());
        lines.push(Line::from(vec![
            "/sessions".fg(MINT),
            "  Switch   ".fg(MUTED),
            "/new".fg(MINT),
            "  Start".fg(MUTED),
        ]));
    }
    let offset = area.height.saturating_sub(lines.len() as u16) / 2;
    for (i, line) in lines.into_iter().take(area.height as usize).enumerate() {
        frame.render_widget(line.centered(), row(area, offset + i as u16));
    }
}

fn transcript(frame: &mut Frame, app: &mut App, area: Rect) {
    use history::Line::{Speaker, Text};
    for (i, line) in app
        .history
        .visible(area.width.into(), area.height.into())
        .into_iter()
        .enumerate()
    {
        let line = match line {
            Speaker(Role::User, _) => Line::from("› You".fg(MINT).bold()),
            Speaker(Role::Assistant, status) => {
                let state = match status {
                    Status::Streaming => "  ▸ streaming".fg(AMBER),
                    Status::Cancelled => "  cancelled".fg(MUTED),
                    Status::Interrupted => "  interrupted".fg(AMBER),
                    Status::Complete => "  simulated".fg(MUTED),
                };
                Line::from(vec!["◆ PartyVibe".fg(IRIS).bold(), state])
            }
            Text(text) => Line::from(text),
        };
        frame.render_widget(line, row(area, i as u16));
    }
}

fn footer(frame: &mut Frame, app: &App, area: Rect) {
    let bytes = app.drafts[&app.active].text.len();
    let line = if !app.notice.is_empty() {
        Line::from(app.notice.as_str()).fg(AMBER)
    } else if app.chord {
        Line::from(" Ctrl+X   L Sessions   N New   Esc Back").fg(MINT)
    } else if bytes > MAX_BYTES * 9 / 10 {
        Line::from(format!(" {bytes}/{MAX_BYTES} bytes")).fg(AMBER)
    } else {
        let mut hints = Vec::new();
        let mut remaining = area.width as usize;
        let primary = if !app.history.following() {
            ("End", "Latest")
        } else if app.running() {
            ("Esc", "Stop")
        } else {
            ("Enter", "Send")
        };
        for (key, action) in [
            primary,
            ("^P", "Commands"),
            ("^J", "New line"),
            ("PgUp", "History"),
            ("^X L", "Sessions"),
        ] {
            let width = key.len() + action.len() + 3;
            if width > remaining && !hints.is_empty() {
                break;
            }
            hints.push(format!(" {key} ").fg(MINT));
            hints.push(format!("{action} ").fg(MUTED));
            remaining = remaining.saturating_sub(width);
        }
        Line::from(hints)
    };
    frame.render_widget(line, area);
}

fn overlay(frame: &mut Frame, app: &App, panel: Panel) {
    let (title, len) = match panel {
        Panel::Sessions => ("Sessions", app.sessions.len()),
        Panel::Commands => ("Commands", COMMANDS.len()),
        Panel::Help => ("Keyboard guide", HELP.len()),
    };
    let screen = frame.area();
    let width = screen.width.min(58);
    let count = len.min(app.panel_height);
    let height = count as u16 + 2;
    let area = Rect::new(
        (screen.width - width) / 2,
        (screen.height - height) / 2,
        width,
        height,
    );
    let first = app.selected.saturating_sub(count / 2).min(len - count);
    let panel_card = card(MINT)
        .title(format!(" {title} ").bold())
        .title_bottom(" ↑↓ Move · Enter Select · Esc Back ".fg(MUTED));
    let inner = panel_card.inner(area);
    frame.render_widget(Clear, area);
    frame.render_widget(panel_card, area);
    for i in first..first + count {
        let highlight = i == app.selected && panel != Panel::Help;
        let mut spans = vec![if highlight {
            " › ".fg(MINT)
        } else {
            "   ".into()
        }];
        match panel {
            Panel::Help => spans.push(HELP[i].into()),
            Panel::Commands => {
                spans.push(format!("{:<12}", COMMANDS[i].0).fg(IRIS).bold());
                spans.push(COMMANDS[i].1.into());
            }
            Panel::Sessions => {
                let session = &app.sessions[i];
                spans.push(if session.id == app.active {
                    "◆ ".fg(MINT)
                } else {
                    "  ".into()
                });
                if session.busy {
                    spans.push("busy  ".fg(AMBER));
                }
                if app
                    .drafts
                    .get(&session.id)
                    .is_some_and(|d| !d.text.is_empty())
                {
                    spans.push("draft  ".fg(IRIS));
                }
                spans.push(Span::raw(&session.title));
            }
        }
        let rect = row(inner, (i - first) as u16);
        if highlight {
            frame
                .buffer_mut()
                .set_style(rect, Style::new().bg(SELECTED));
        }
        frame.render_widget(Line::from(spans), rect);
    }
}
