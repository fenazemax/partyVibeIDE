mod picker;

use std::borrow::Cow;

use ratatui::{
    Frame,
    layout::Rect,
    style::{Style, Stylize},
    text::{Line, Span},
};
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

use crate::{
    app::{App, LinkHit},
    history,
    markdown::{MdSpan, MdStyle},
    protocol::{MAX_BYTES, Role, Status, ToolStatus, format_size},
    text::Rows,
    theme::Palette,
};

fn row(area: Rect, y: u16) -> Rect {
    Rect::new(area.x, area.y + y, area.width, 1)
}

fn inset(area: Rect, pad: u16) -> Rect {
    Rect::new(area.x + pad, area.y, area.width - pad * 2, area.height)
}

// Keep the end of the last visible cluster intact, including in narrow pickers.
fn fit(text: &str, width: usize) -> Cow<'_, str> {
    if width == 0 {
        return "".into();
    }
    if text.width() <= width {
        return text.into();
    }
    let mut cells = 0;
    for (i, g) in text.grapheme_indices(true) {
        cells += g.width();
        if cells >= width {
            return format!("{}…", &text[..i]).into();
        }
    }
    text.into()
}

fn pair(frame: &mut Frame, area: Rect, left: Line, right: Line) {
    if left.width() + right.width() + 2 <= area.width as usize {
        frame.render_widget(right.right_aligned(), area);
    }
    frame.render_widget(left, area);
}

pub fn draw(frame: &mut Frame, app: &mut App) {
    app.link_hits.clear();
    let p = app.display_theme().palette();
    let screen = frame.area();
    let (w, h) = (screen.width, screen.height);
    frame
        .buffer_mut()
        .set_style(screen, Style::new().fg(p.text).bg(p.base));
    if w < 8 || h < 3 {
        frame.render_widget("PartyVibe".fg(p.primary), screen);
        return;
    }
    let Some(session) = app.current() else {
        let text = if app.notice.is_empty() {
            "Connecting…"
        } else {
            &app.notice
        };
        frame.render_widget(
            Line::from(text).centered().fg(p.secondary),
            row(screen, h / 2),
        );
        return;
    };

    let area = inset(screen, (w.saturating_sub(88) / 2).max(u16::from(w >= 22)));
    let header = inset(row(area, u16::from(h >= 24)), 1);
    let width = header.width as usize;
    let label = fit(
        &app.worktree,
        width
            .saturating_sub(session.title.width() + 2)
            .max(width / 2),
    );
    let title_width = if width >= 27 {
        width - label.width() - 2
    } else {
        width
    };
    pair(
        frame,
        header,
        Span::raw(fit(&session.title, title_width)).bold().into(),
        Span::raw(label).fg(p.muted).into(),
    );

    let top = header.y + 1 + u16::from(h >= 12);
    let welcome =
        app.history.is_empty() && !app.running() && app.panel.is_none() && app.notice.is_empty();
    // Reserve a cell for a caret at the end of a full-width draft row.
    app.editor_width = area.width as usize - 4;
    let draft = app.drafts.get_mut(&app.active).unwrap();
    let (cursor, column) = draft.position(app.editor_width);
    let lines = draft.rows.len().min(h.div_ceil(3).clamp(1, 6) as usize) as u16;
    let split = app.model_name.as_ref().is_some_and(|name| {
        h >= 9
            && name.width() + 3 + app.effort.as_str().len() + "  Using ChatGPT plan  /usage".len()
                > area.width as usize - 3
    });
    let context = u16::from(h >= 6) + u16::from(split);
    let has_attachments = !app.active_attachments().is_empty();
    let att_rows = u16::from(has_attachments && h >= 7);
    let pad = u16::from(h >= 15);
    let height = lines + att_rows + context + pad * 2;
    let show_activity = app.running() && app.panel.is_none() && h >= 10 && !welcome;
    let activity_rows = u16::from(show_activity);
    let free = h.saturating_sub(top + height + activity_rows + 1);
    let body = Rect::new(area.x, top, area.width, free);
    let y = if welcome {
        intro(frame, app, body, height + 1, p)
    } else {
        let chat = notice(frame, app, body, p);
        if let Some(panel) = app.panel {
            picker::draw(frame, app, panel, chat, p);
        } else if !app.history.is_empty() && chat.height > 0 {
            transcript(frame, app, inset(chat, 1), p);
        }
        if show_activity {
            activity_bar(frame, app, inset(row(area, top + free), 1), p);
        }
        top + free + activity_rows
    };

    let composer = Rect::new(area.x, y, area.width, height);
    frame
        .buffer_mut()
        .set_style(composer, Style::new().bg(p.raised));
    // Use the entire cell, including terminal line spacing.
    frame.buffer_mut().set_style(
        Rect {
            width: 1,
            ..composer
        },
        Style::new().bg(p.primary),
    );
    if att_rows > 0 {
        let att_area = Rect::new(area.x + 2, y + pad, area.width - 3, 1);
        let chips: String = app
            .active_attachments()
            .iter()
            .enumerate()
            .map(|(idx, att)| format!("[{}: {} ({})]", idx + 1, att.name, format_size(att.size)))
            .collect::<Vec<_>>()
            .join(" ");
        let line = format!("📎 {chips} · /detach");
        frame.render_widget(
            Span::raw(fit(&line, att_area.width as usize)).fg(p.secondary),
            att_area,
        );
    }
    let editor = Rect::new(area.x + 2, y + pad + att_rows, area.width - 3, lines);
    let draft = &app.drafts[&app.active];
    let selection = draft.selection();
    let start = (cursor + 1).saturating_sub(lines as usize);
    let sel_style = Style::new().bg(p.primary).fg(p.base);
    for i in 0..lines {
        let row_idx = start + i as usize;
        let (row_start, row_end) = draft.rows.line_range(&draft.text, row_idx);
        let text = &draft.text[row_start..row_end];
        if draft.text.is_empty() {
            frame.render_widget("Write a message…".fg(p.muted), row(editor, i));
            continue;
        }
        let base_style = if text.starts_with('/') && row_idx == 0 {
            Style::new().fg(p.secondary)
        } else {
            Style::new()
        };
        if let Some((sel_start, sel_end)) = selection
            && sel_start < row_end
            && sel_end > row_start
        {
            let a = sel_start.max(row_start);
            let b = sel_end.min(row_end);
            let mut spans = Vec::with_capacity(3);
            if a > row_start {
                spans.push(Span::styled(&draft.text[row_start..a], base_style));
            }
            spans.push(Span::styled(&draft.text[a..b], sel_style));
            if b < row_end {
                spans.push(Span::styled(&draft.text[b..row_end], base_style));
            }
            frame.render_widget(Line::from(spans), row(editor, i));
        } else {
            frame.render_widget(Span::styled(text, base_style), row(editor, i));
        }
    }
    if context > 0 {
        let area = Rect::new(editor.x, y + height - context, editor.width, context);
        binding(frame, app, area, p);
    }
    footer(frame, app, inset(row(composer, height), 1), p);
    if app.panel.is_none() {
        frame.set_cursor_position((
            editor.x + column.min(app.editor_width) as u16,
            editor.y + (cursor - start) as u16,
        ));
    }
}

// Group the opening prompt, wordmark and shortcuts around the same visual
// center. Once there is a transcript, the composer stays at the bottom.
fn intro(frame: &mut Frame, app: &App, area: Rect, composer: u16, p: Palette) -> u16 {
    let h = area.height;
    let logo = if h >= 7 && area.width >= 28 {
        3
    } else {
        h.min(1)
    };
    let before = u16::from(h >= 3);
    let after = u16::from(h >= 8) + u16::from(h >= 18);
    let count = (h - logo - before - after).min(3);
    let y = (h - logo - before - after - count) / 2;
    let wordmark = vec!["Party".bold(), "Vibe".bold().fg(p.secondary)];
    if logo == 3 {
        let mut center = vec!["▃ ▆ █ █ █ ▆ ▃   ".fg(p.primary)];
        center.extend(wordmark);
        for (i, line) in [
            Line::from("    ▄ █   ▄              ".fg(p.secondary)),
            Line::from(center),
            Line::from("  ▀   █ ▀                ".fg(p.primary)),
        ]
        .into_iter()
        .enumerate()
        {
            frame.render_widget(line.centered(), row(area, y + i as u16));
        }
    } else if logo == 1 {
        frame.render_widget(Line::from(wordmark).centered(), row(area, y));
    }

    let first = if app.is_cli_account() {
        ("/usage", "Check provider usage")
    } else if app.model.is_some() {
        ("/inspect", "Ask about files")
    } else if area.width < 34 {
        ("/connect", "Use ChatGPT")
    } else {
        ("/connect", "Continue with ChatGPT")
    };
    let actions = [
        first,
        ("/sessions", "Resume a session"),
        ("/themes", "Change theme"),
    ];
    let editor = area.y + y + logo + before;
    let width = area.width.min(12 + first.1.len().max(16) as u16);
    let hints = Rect::new(
        area.x + (area.width - width) / 2,
        editor + composer + after,
        width,
        count,
    );
    for (i, (key, action)) in actions.into_iter().take(count as usize).enumerate() {
        let line = Line::from(vec![
            format!("{key:<12}").fg(p.secondary),
            action.fg(p.muted),
        ]);
        frame.render_widget(line, row(hints, i as u16));
    }
    editor
}

fn binding(frame: &mut Frame, app: &App, area: Rect, p: Palette) {
    let Some(name) = &app.model_name else {
        let detail = if area.width >= 29 {
            "  Simulated replies"
        } else {
            "  Simulated"
        };
        frame.render_widget(
            Line::from(vec![
                "Local demo".bold().fg(p.secondary),
                detail.fg(p.muted),
            ]),
            row(area, 0),
        );
        return;
    };
    let plan_label = match app.provider_label() {
        Some(provider) => format!("{provider} CLI"),
        None => "Using ChatGPT plan".to_string(),
    };
    let model_effort = format!("{name} · {}", app.effort.as_str());
    let mut plan = vec![plan_label.fg(p.muted), "  /usage".fg(p.secondary)];
    if area.height == 2 {
        frame.render_widget(
            Span::raw(fit(&model_effort, area.width.into()))
                .bold()
                .fg(p.secondary),
            row(area, 0),
        );
        frame.render_widget(Line::from(plan), row(area, 1));
    } else {
        plan.insert(0, format!("{model_effort}  ").bold().fg(p.secondary));
        frame.render_widget(Line::from(plan), area);
    }
}

fn activity_bar(frame: &mut Frame, app: &App, area: Rect, p: Palette) {
    if area.width < 12 {
        return;
    }
    // Smooth PartyVibe wave pulse in theme colors.
    const CELLS: [&str; 8] = ["▁", "▂", "▃", "▄", "▅", "▆", "▄", "▂"];
    let frame_idx = app.anim_frame;
    let mut left_spans = Vec::with_capacity(8);
    for pos in 0..5usize {
        let phase = (frame_idx + pos * 2) % CELLS.len();
        let color = if phase == 4 || phase == 5 {
            p.primary
        } else if phase == 2 || phase == 3 || phase == 6 {
            p.secondary
        } else {
            p.muted
        };
        left_spans.push(Span::styled(CELLS[phase], Style::new().fg(color)));
    }
    left_spans.push(Span::raw(" "));

    let status_text: Cow<'_, str> = if let Some(tool) = app.history.running_tool() {
        format!("Working · ⚙ {}", tool.name).into()
    } else if app.is_pending_send() {
        "Thinking…".into()
    } else {
        "Working…".into()
    };
    let right = Line::from(vec![
        Span::styled("Esc", Style::new().fg(p.primary).bold()),
        Span::styled(" to interrupt", Style::new().fg(p.muted)),
    ]);
    let max_left = (area.width as usize).saturating_sub(right.width() + 8);
    left_spans.push(Span::styled(
        fit(&status_text, max_left).into_owned(),
        Style::new().fg(p.secondary).bold(),
    ));
    pair(frame, area, Line::from(left_spans), right);
}

fn md_span_style(style: MdStyle, p: Palette) -> Style {
    match style {
        MdStyle::Normal => Style::new().fg(p.text),
        MdStyle::Bold => Style::new().fg(p.text).bold(),
        MdStyle::Italic => Style::new().fg(p.text).italic(),
        MdStyle::BoldItalic => Style::new().fg(p.text).bold().italic(),
        MdStyle::Strike => Style::new().fg(p.muted).crossed_out(),
        MdStyle::InlineCode => Style::new().fg(p.secondary).bg(p.raised),
        MdStyle::CodeBlock => Style::new().fg(p.text).bg(p.raised),
        MdStyle::CodeLang => Style::new().fg(p.muted).bg(p.raised).italic(),
        MdStyle::Heading(1) => Style::new().fg(p.primary).bold(),
        MdStyle::Heading(2) => Style::new().fg(p.secondary).bold(),
        MdStyle::Heading(_) => Style::new().fg(p.text).bold(),
        MdStyle::QuoteBar => Style::new().fg(p.primary),
        MdStyle::QuoteText => Style::new().fg(p.muted).italic(),
        MdStyle::ListMarker => Style::new().fg(p.secondary).bold(),
        MdStyle::Rule => Style::new().fg(p.muted),
        MdStyle::Link => Style::new().fg(p.primary).underlined(),
        MdStyle::TableBorder => Style::new().fg(p.muted),
        MdStyle::TableHeader => Style::new().fg(p.secondary).bold(),
    }
}

fn render_rich_line<'a>(
    spans: &'a [MdSpan],
    p: Palette,
    area: Rect,
    row_y: u16,
    hits: &mut Vec<LinkHit>,
) -> Line<'a> {
    let mut out = Vec::with_capacity(spans.len());
    let mut col = area.x;
    let max_col = area.x.saturating_add(area.width);
    for span in spans {
        let w = span.text.width() as u16;
        if let Some(url) = &span.url
            && w > 0
            && col < max_col
        {
            hits.push(LinkHit {
                row: row_y,
                start_col: col,
                end_col: col.saturating_add(w).min(max_col),
                url: url.clone(),
            });
        }
        col = col.saturating_add(w);
        out.push(Span::styled(span.text.as_str(), md_span_style(span.style, p)));
    }
    Line::from(out)
}

fn transcript(frame: &mut Frame, app: &mut App, area: Rect, p: Palette) {
    use history::Line::{Rich, Speaker, Text, Tool};
    let mut hits = Vec::new();
    let lines = app.history.visible(area.width.into(), area.height.into());
    for (i, line) in lines.into_iter().enumerate() {
        let row_rect = row(area, i as u16);
        let line = match line {
            Speaker(Role::User, _, _) => Line::from("You".bold().fg(p.muted)),
            Speaker(Role::Assistant, status, model) => {
                let state = match status {
                    Status::Streaming => "  streaming".fg(p.secondary),
                    Status::Cancelled => "  cancelled".fg(p.muted),
                    Status::Interrupted => "  interrupted".fg(p.warning),
                    Status::Complete => Span::default(),
                };
                let width = (area.width as usize).saturating_sub(state.width());
                let name = fit(model.unwrap_or("Local demo"), width);
                Line::from(vec![Span::raw(name).bold().fg(p.secondary), state])
            }
            Tool(status, text, is_output) => {
                let style = if is_output {
                    if status == ToolStatus::Error {
                        Style::new().fg(p.warning)
                    } else {
                        Style::new().fg(p.muted)
                    }
                } else {
                    match status {
                        ToolStatus::Running => Style::new().fg(p.secondary).bold(),
                        ToolStatus::Done => Style::new().fg(p.muted),
                        ToolStatus::Error => Style::new().fg(p.warning).bold(),
                    }
                };
                Line::from(Span::styled(text, style))
            }
            Text(text) => Line::from(text),
            Rich(spans) => render_rich_line(spans, p, area, row_rect.y, &mut hits),
        };
        frame.render_widget(line, row_rect);
    }
    app.link_hits = hits;
}

// Notices share space with the transcript and never sit behind a modal. A
// notice taller than the available space gets its own temporary page controls.
fn notice(frame: &mut Frame, app: &mut App, area: Rect, p: Palette) -> Rect {
    if app.notice.is_empty() || area.height == 0 {
        return area;
    }
    let mut rows = Rows::default();
    rows.layout(&app.notice, area.width as usize - 3);
    let reserve = if app.panel.is_some() { 4 } else { 2 };
    let available = area.height.saturating_sub(reserve).max(1);
    let count = rows.len().min(available as usize);
    app.notice_height = count;
    app.notice_max = rows.len() - count;
    app.notice_offset = app.notice_offset.min(app.notice_max);
    let height = area.height - count as u16;
    for i in 0..count {
        let text = rows.line(&app.notice, app.notice_offset + i);
        let line = Line::from(vec![" ".bg(p.secondary), " ".into(), Span::raw(text)]);
        frame.render_widget(line, row(area, height + i as u16));
    }
    Rect { height, ..area }
}

fn footer(frame: &mut Frame, app: &App, area: Rect, p: Palette) {
    let draft = &app.drafts[&app.active].text;
    let bytes = draft.len();
    if app.switch_failed() && app.panel.is_none() {
        let hint = if app.notice_max > 0 {
            "Esc resume here   PgUp/PgDn notice"
        } else {
            "Esc resume sending in this session"
        };
        frame.render_widget(hint.fg(p.secondary), area);
    } else if app.notice_max > 0 {
        frame.render_widget("PgUp/PgDn  Read notice   Esc close".fg(p.secondary), area);
    } else if app.chord {
        frame.render_widget(
            "L list N new A acct M model E effort T theme".fg(p.secondary),
            area,
        );
    } else if bytes > MAX_BYTES * 9 / 10 {
        frame.render_widget(format!("{bytes}/{MAX_BYTES} bytes").fg(p.warning), area);
    } else if app.panel.is_some() {
        if !draft.is_empty() {
            frame.render_widget("Draft".fg(p.muted), area);
        }
    } else if let Some(url) = &app.hovered_link {
        let label = format!("↗ {}", fit(url, (area.width as usize).saturating_sub(2)));
        frame.render_widget(Span::styled(label, Style::new().fg(p.primary)), area);
    } else {
        let (key, label): (&str, Cow<'_, str>) = if app.history.loading {
            ("", "Loading history…".into())
        } else if !app.history.following() {
            ("↑ history · End", "to follow".into())
        } else if app.running() {
            ("Esc", "to interrupt".into())
        } else if draft.starts_with('/') && !draft.starts_with("/inspect ") {
            ("Enter", "run".into())
        } else {
            ("Enter", "send".into())
        };
        let mut hints = vec![key.fg(p.text), format!(" {label}").fg(p.muted)];
        if app.history.has_tools() && area.width >= 56 {
            let toggle_hint = if app.history.tools_expanded() {
                "   ctrl + o to collapse"
            } else {
                "   ctrl + o to expand"
            };
            hints.push(toggle_hint.fg(p.muted));
        } else if area.width >= 54 {
            hints.extend(["   Ctrl+J".fg(p.text), " new line".fg(p.muted)]);
        }
        let commands = Line::from(vec!["Ctrl+P".fg(p.text), " commands".fg(p.muted)]);
        pair(frame, area, Line::from(hints), commands);
    }
}
