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
    app::{App, LinkHit, SubagentRow},
    history,
    markdown::{MdSpan, MdStyle},
    protocol::{MAX_BYTES, Role, Status, SubagentStatus, SubagentTask, ToolStatus, format_size},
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
    app.last_screen_width = w;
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

    let show_subagents_side =
        !app.subagents.is_empty() && app.subagents_open && app.panel.is_none() && w >= 90;
    let show_subagents_overlay =
        !app.subagents.is_empty() && app.subagents_open && app.panel.is_none() && w < 90;
    let side_width: u16 = if show_subagents_side { 34 } else { 0 };
    let main_screen = Rect::new(screen.x, screen.y, w.saturating_sub(side_width), h);
    let mw = main_screen.width;
    let area = inset(
        main_screen,
        (mw.saturating_sub(88) / 2).max(u16::from(mw >= 22)),
    );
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
        let effort_extra = if app.effort.is_empty() {
            0
        } else {
            3 + app.effort.len()
        };
        h >= 9
            && name.width() + effort_extra + "  Using ChatGPT plan  /usage".len()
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
    if show_subagents_side {
        let side_area = Rect::new(screen.x + main_screen.width, screen.y, side_width, h);
        subagents_panel(frame, app, side_area, p, false);
    } else if show_subagents_overlay && body.height >= 6 && area.width >= 28 {
        let ov_w = area.width.min(46);
        let ov_h = body.height.min(18);
        let ov_x = area.x + (area.width.saturating_sub(ov_w)) / 2;
        let ov_y = body.y + (body.height.saturating_sub(ov_h)) / 2;
        let ov_area = Rect::new(ov_x, ov_y, ov_w, ov_h);
        subagents_panel(frame, app, ov_area, p, true);
    }
    if app.panel.is_none() && !app.subagents_focused {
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
    let model_effort = if app.effort.is_empty() {
        name.clone()
    } else {
        format!("{name} · {}", app.effort)
    };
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

    let status_text: Cow<'_, str> = if !app.subagents.is_empty() && app.last_screen_width < 90 {
        let active_n = app.running_subagent_count();
        let total_n = app.subagents.len();
        if active_n > 0 {
            format!("Working · {active_n}/{total_n} agents [Ctrl+A]").into()
        } else {
            format!("Working · {total_n} agents [Ctrl+A]").into()
        }
    } else if let Some(tool) = app.history.running_tool() {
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

fn format_subagent_mmss(started_at: u64, now_ms: u64, completed_at: Option<u64>) -> String {
    let end = completed_at.unwrap_or(now_ms);
    let total_sec = end.saturating_sub(started_at) / 1000;
    format!("{:02}:{:02}", total_sec / 60, total_sec % 60)
}

fn short_model(model: &str) -> String {
    let trimmed = model.trim();
    let short = trimmed.rsplit('/').next().unwrap_or(trimmed);
    short.to_string()
}

fn subagent_activity(task: &SubagentTask) -> Cow<'_, str> {
    if let Some(act) = task.activity.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        return act.into();
    }
    match task.status {
        SubagentStatus::Running => task
            .description
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("thinking")
            .into(),
        SubagentStatus::Completed => "done".into(),
        SubagentStatus::Error => task
            .result_snippet
            .as_deref()
            .and_then(|s| s.lines().next())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("error")
            .into(),
        SubagentStatus::Cancelled => "cancelled".into(),
    }
}

fn subagents_panel(frame: &mut Frame, app: &App, area: Rect, p: Palette, overlay: bool) {
    if area.width < 16 || area.height < 4 {
        return;
    }
    let bg = if overlay { p.raised } else { p.base };
    frame.buffer_mut().set_style(area, Style::new().fg(p.text).bg(bg));
    // Left separator border for side column or frame border for overlay
    if !overlay {
        for y in area.y..area.y + area.height {
            frame.render_widget("│".fg(p.muted).bg(bg), Rect::new(area.x, y, 1, 1));
        }
    }
    let inner = Rect::new(
        area.x + 2,
        area.y + 1,
        area.width.saturating_sub(3),
        area.height.saturating_sub(2),
    );
    if inner.width < 12 || inner.height < 2 {
        return;
    }

    // Header: ── agents ──────── N active
    let active_count = app.running_subagent_count();
    let right_hdr = format!("{active_count} active");
    let left_hdr = "── agents ";
    let dashes = (inner.width as usize)
        .saturating_sub(left_hdr.width() + right_hdr.width() + 1);
    let hdr_style = if app.subagents_focused {
        Style::new().fg(p.primary).bold()
    } else {
        Style::new().fg(p.secondary).bold()
    };
    let header_line = Line::from(vec![
        Span::styled(left_hdr, hdr_style),
        Span::styled("─".repeat(dashes), Style::new().fg(p.muted)),
        Span::raw(" "),
        Span::styled(right_hdr, Style::new().fg(p.muted)),
    ]);
    frame.render_widget(header_line, row(inner, 0));

    let rows = app.subagent_rows();
    let spinner = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧"][app.anim_frame % 8];
    let mut y: u16 = 1;
    let max_y = inner.height.saturating_sub(1);
    let card_w = (inner.width as usize).saturating_sub(3);

    for (idx, item) in rows.iter().enumerate() {
        if y >= max_y {
            break;
        }
        let is_selected = app.subagents_focused && idx == app.subagents_selected;
        match item {
            SubagentRow::DoneToggle => {
                let done_all: Vec<&SubagentTask> = app
                    .subagents
                    .iter()
                    .filter(|t| t.status != SubagentStatus::Running)
                    .collect();
                let ok_n = done_all
                    .iter()
                    .filter(|t| t.status == SubagentStatus::Completed)
                    .count();
                let err_n = done_all
                    .iter()
                    .filter(|t| t.status == SubagentStatus::Error)
                    .count();
                let arrow = if app.subagents_done_expanded { "▾" } else { "▸" };
                let mut spans = vec![
                    Span::styled(
                        format!("{arrow} Done {} ", done_all.len()),
                        if is_selected {
                            Style::new().fg(p.primary).bold()
                        } else {
                            Style::new().fg(p.muted)
                        },
                    ),
                    Span::styled(format!("✓{ok_n}"), Style::new().fg(p.secondary)),
                ];
                if err_n > 0 {
                    spans.push(Span::styled(format!(" ✗{err_n}"), Style::new().fg(p.warning)));
                }
                frame.render_widget(Line::from(spans), row(inner, y));
                y += 1;
            }
            SubagentRow::Task(id) => {
                let Some(task) = app.subagents.iter().find(|t| t.id == *id) else {
                    continue;
                };
                if y + 2 > max_y {
                    break;
                }
                let is_last = idx + 1 == rows.len()
                    || matches!(rows.get(idx + 1), Some(SubagentRow::DoneToggle));
                let (dot_color, icon) = match task.status {
                    SubagentStatus::Running => (p.primary, spinner),
                    SubagentStatus::Completed => (p.secondary, "✓"),
                    SubagentStatus::Error => (p.warning, "✗"),
                    SubagentStatus::Cancelled => (p.muted, "×"),
                };
                let bar_style = if is_selected {
                    Style::new().fg(p.primary).bold()
                } else {
                    Style::new().fg(dot_color)
                };
                let card_bg = if is_selected { p.selected } else { p.raised };
                let role_name = task.role.as_deref().unwrap_or(&task.title);
                let timer = format_subagent_mmss(
                    task.started_at,
                    app.subagents_now_ms,
                    task.completed_at,
                );
                let head_label = match task.model.as_deref().map(short_model).filter(|m| !m.is_empty()) {
                    Some(m) => format!("{icon} {role_name} · {m}"),
                    None => format!("{icon} {role_name}"),
                };
                let max_head = card_w.saturating_sub(timer.len() + 3);
                let head_fit = fit(&head_label, max_head);
                let pad_spaces = card_w.saturating_sub(head_fit.width() + timer.len() + 2);
                let line1 = Line::from(vec![
                    Span::styled("●", Style::new().fg(dot_color)),
                    Span::styled("─", Style::new().fg(p.muted)),
                    Span::styled("▌", bar_style),
                    Span::styled(
                        format!(" {head_fit}{}", " ".repeat(pad_spaces)),
                        Style::new().fg(p.text).bg(card_bg).bold(),
                    ),
                    Span::styled(
                        format!("{timer} "),
                        Style::new().fg(p.muted).bg(card_bg),
                    ),
                ]);
                frame.render_widget(line1, row(inner, y));
                y += 1;

                let act = subagent_activity(task);
                let act_fit = fit(&act, card_w.saturating_sub(2));
                let act_pad = card_w.saturating_sub(act_fit.width() + 2);
                let rail_ch = if is_last { " " } else { "│" };
                let line2 = Line::from(vec![
                    Span::styled(rail_ch, Style::new().fg(p.muted)),
                    Span::raw(" "),
                    Span::styled("▌", bar_style),
                    Span::styled(
                        format!(" {act_fit}{} ", " ".repeat(act_pad)),
                        Style::new().fg(p.secondary).bg(card_bg),
                    ),
                ]);
                frame.render_widget(line2, row(inner, y));
                y += 1;

                if app.subagents_expanded_id.as_deref() == Some(task.id.as_str()) {
                    let detail = task
                        .result_snippet
                        .as_deref()
                        .or(task.description.as_deref())
                        .unwrap_or("");
                    for dline in detail.lines().take(3) {
                        if y >= max_y {
                            break;
                        }
                        let dfit = fit(dline.trim(), card_w.saturating_sub(2));
                        let dpad = card_w.saturating_sub(dfit.width() + 2);
                        let dl = Line::from(vec![
                            Span::styled(rail_ch, Style::new().fg(p.muted)),
                            Span::raw(" "),
                            Span::styled("▌", Style::new().fg(p.muted)),
                            Span::styled(
                                format!(" {dfit}{} ", " ".repeat(dpad)),
                                Style::new().fg(p.muted).bg(card_bg),
                            ),
                        ]);
                        frame.render_widget(dl, row(inner, y));
                        y += 1;
                    }
                }
                if !is_last && y < max_y {
                    frame.render_widget("│".fg(p.muted), row(inner, y));
                    y += 1;
                }
            }
        }
    }

    let hint = if app.subagents_focused {
        "↑↓ select · Enter details · Esc back · Ctrl+A hide"
    } else {
        "Ctrl+A focus/hide"
    };
    frame.render_widget(
        Span::styled(fit(hint, inner.width as usize), Style::new().fg(p.muted)),
        row(inner, inner.height.saturating_sub(1)),
    );
}
