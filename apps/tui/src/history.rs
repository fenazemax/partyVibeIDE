use std::collections::VecDeque;

use crate::{
    markdown::{MdLine, MdSpan, render_markdown},
    protocol::{Message, Role, Status, ToolCall, ToolStatus, format_size},
    text::{Rows, clean},
};

const MAX_TOOL_OUTPUT_LINES: usize = 12;

#[derive(Clone)]
pub struct ToolRenderLine {
    pub status: ToolStatus,
    pub text: String,
    pub is_output: bool,
}

fn clean_tool(mut tool: ToolCall) -> ToolCall {
    tool.name = clean(&tool.name, false);
    tool.summary = clean(&tool.summary, false);
    tool.output = clean(&tool.output, true);
    tool
}

fn format_duration(ms: Option<u64>) -> String {
    let Some(ms) = ms else {
        return String::new();
    };
    if ms < 1000 {
        format!(" {ms}ms")
    } else {
        format!(" {:.1}s", ms as f64 / 1000.0)
    }
}

fn build_collapsed_summary(tools: &[ToolCall], width: usize) -> Vec<ToolRenderLine> {
    let total = tools.len();
    let running = tools
        .iter()
        .filter(|t| t.status == ToolStatus::Running)
        .count();
    let errors = tools
        .iter()
        .filter(|t| t.status == ToolStatus::Error)
        .count();
    let done = total - running - errors;

    let status = if errors > 0 {
        ToolStatus::Error
    } else if running > 0 {
        ToolStatus::Running
    } else {
        ToolStatus::Done
    };

    let summary = if let Some(active) = tools
        .iter()
        .rev()
        .find(|t| t.status == ToolStatus::Running)
    {
        let detail = if active.summary.is_empty() {
            active.name.clone()
        } else {
            format!("{}: {}", active.name, active.summary)
        };
        if total == 1 {
            format!("⚙ running: {detail} · ctrl + o to expand")
        } else if errors > 0 {
            format!("⚙ running: {detail} ({done} done, {errors} error) · ctrl + o to expand")
        } else {
            format!("⚙ running: {detail} ({total} commands) · ctrl + o to expand")
        }
    } else if errors > 0 && done > 0 {
        format!("⚙ {done} done, {errors} error · ctrl + o to expand")
    } else if errors > 0 {
        let word = if errors == 1 { "command" } else { "commands" };
        format!("⚙ {errors} {word} · error · ctrl + o to expand")
    } else {
        let word = if total == 1 { "command" } else { "commands" };
        format!("⚙ {total} {word} · done · ctrl + o to expand")
    };

    let w = width.max(8);
    let mut rows = Rows::default();
    rows.layout(&summary, w);
    (0..rows.len())
        .map(|r| ToolRenderLine {
            status,
            text: rows.line(&summary, r).to_string(),
            is_output: false,
        })
        .collect()
}

fn build_tool_lines(tools: &[ToolCall], width: usize, expanded: bool) -> Vec<ToolRenderLine> {
    if tools.is_empty() {
        return Vec::new();
    }
    if !expanded {
        return build_collapsed_summary(tools, width);
    }
    let w = width.max(8);
    let mut out = Vec::new();
    for tool in tools {
        let icon = match tool.status {
            ToolStatus::Running => "⟳",
            ToolStatus::Done => "✓",
            ToolStatus::Error => "✗",
        };
        let dur = format_duration(tool.duration_ms);
        let header = if tool.summary.is_empty() {
            format!("{icon} {}{dur}", tool.name)
        } else {
            format!("{icon} {}: {}{dur}", tool.name, tool.summary)
        };
        let mut hrows = Rows::default();
        hrows.layout(&header, w);
        for r in 0..hrows.len() {
            out.push(ToolRenderLine {
                status: tool.status,
                text: hrows.line(&header, r).to_string(),
                is_output: false,
            });
        }
        if !tool.output.is_empty() {
            let mut orows = Rows::default();
            let out_w = w.saturating_sub(2).max(4);
            orows.layout(&tool.output, out_w);
            let shown = orows.len().min(MAX_TOOL_OUTPUT_LINES);
            for r in 0..shown {
                out.push(ToolRenderLine {
                    status: tool.status,
                    text: format!("  {}", orows.line(&tool.output, r)),
                    is_output: true,
                });
            }
            if orows.len() > MAX_TOOL_OUTPUT_LINES || tool.truncated {
                out.push(ToolRenderLine {
                    status: tool.status,
                    text: "  … (output truncated)".to_string(),
                    is_output: true,
                });
            }
        }
    }
    out.push(ToolRenderLine {
        status: ToolStatus::Done,
        text: "  ctrl + o to collapse".to_string(),
        is_output: true,
    });
    out
}

struct Entry {
    message: Message,
    prompt_text: String,
    rows: Rows,
    md_width: usize,
    md_len: usize,
    md_lines: Vec<MdLine>,
    tool_width: usize,
    tool_expanded: bool,
    tool_lines: Vec<ToolRenderLine>,
}

impl Entry {
    fn new(mut message: Message) -> Self {
        let cleaned_text = clean(&message.text, true);
        let prompt_text = cleaned_text.clone();
        if !message.attachments.is_empty() {
            let summary = message
                .attachments
                .iter()
                .map(|a| format!("📎 {} ({})", clean(&a.name, false), format_size(a.size)))
                .collect::<Vec<_>>()
                .join("  ");
            message.text = if cleaned_text.is_empty() {
                summary
            } else {
                format!("{summary}\n{cleaned_text}")
            };
        } else {
            message.text = cleaned_text;
        }
        message.model = message.model.map(|name| clean(&name, false));
        message.tools = message.tools.into_iter().map(clean_tool).collect();
        Self {
            message,
            prompt_text,
            rows: Rows::default(),
            md_width: 0,
            md_len: 0,
            md_lines: Vec::new(),
            tool_width: 0,
            tool_expanded: false,
            tool_lines: Vec::new(),
        }
    }

    fn is_markdown(&self) -> bool {
        self.message.role == Role::Assistant
    }

    fn layout_markdown(&mut self, width: usize) {
        let w = width.max(1);
        if self.md_width != w || self.md_len != self.message.text.len() {
            self.md_width = w;
            self.md_len = self.message.text.len();
            self.md_lines = render_markdown(&self.message.text, w);
        }
    }

    fn layout_tools(&mut self, width: usize, expanded: bool) {
        let w = width.max(1);
        if self.tool_width != w || self.tool_expanded != expanded {
            self.tool_width = w;
            self.tool_expanded = expanded;
            self.tool_lines = build_tool_lines(&self.message.tools, w, expanded);
        }
    }

    fn invalidate_tools(&mut self) {
        self.tool_width = 0;
    }

    fn body_rows(&mut self, width: usize) -> usize {
        if self.message.text.is_empty() && !self.message.tools.is_empty() {
            return 0;
        }
        if self.is_markdown() {
            self.layout_markdown(width);
            return self.md_lines.len();
        }
        self.rows.layout(&self.message.text, width);
        self.rows.len()
    }

    fn height(&mut self, width: usize, expanded: bool) -> usize {
        self.layout_tools(width, expanded);
        let body = self.body_rows(width);
        1 + self.tool_lines.len() + body + 1 // speaker, tools, body, spacer
    }
}

pub enum Line<'a> {
    Speaker(Role, Status, Option<&'a str>),
    Tool(ToolStatus, &'a str, bool),
    Text(&'a str),
    Rich(&'a [MdSpan]),
}

#[derive(Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
struct Anchor {
    index: usize,
    line: usize,
}

#[derive(Clone, Copy)]
enum Position {
    Speaker,
    Tool(usize),
    Text(usize),
    MdRow(usize),
    Spacer,
}

#[derive(Clone, Copy)]
struct Pin {
    index: usize,
    position: Position,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ScrollOutcome {
    pub changed: bool,
    pub load_before: Option<u64>,
}

#[derive(Default)]
pub struct History {
    entries: VecDeque<Entry>,
    width: usize,
    pub height: usize,
    // None follows the tail. Otherwise pin the *top* row, not a distance
    // from the bottom that moves as tokens arrive.
    top: Option<Pin>,
    pub more: bool,
    pub loading: bool,
    tools_expanded: bool,
}

impl History {
    pub fn snapshot(&mut self, messages: Vec<Message>, more: bool, same_session: bool) {
        // After a send the snapshot contains only the newest page. Keep the
        // already paged-in prefix if it overlaps that snapshot.
        let pinned = self
            .top
            .filter(|_| same_session)
            .map(|top| (self.entries[top.index].message.id, top.position));
        if same_session
            && more
            && let Some(first) = messages.first()
            && let Ok(index) = self
                .entries
                .binary_search_by_key(&first.id, |e| e.message.id)
        {
            self.entries.truncate(index);
        } else {
            self.entries.clear();
            self.more = more;
            self.loading = false;
        }
        self.entries.extend(messages.into_iter().map(Entry::new));
        self.top = pinned.and_then(|(id, position)| {
            let index = self
                .entries
                .binary_search_by_key(&id, |e| e.message.id)
                .ok()?;
            Some(Pin { index, position })
        });
    }

    pub fn prepend(&mut self, messages: Vec<Message>, more: bool) {
        self.loading = false;
        self.more = more;
        for message in messages.into_iter().rev() {
            if self
                .entries
                .front()
                .is_some_and(|e| e.message.id <= message.id)
            {
                continue;
            }
            self.entries.push_front(Entry::new(message));
            if let Some(top) = &mut self.top {
                top.index += 1;
            }
        }
    }

    pub fn delta(&mut self, id: u64, run: &str, seq: u64, text: &str, status: Status) -> bool {
        let Ok(index) = self.entries.binary_search_by_key(&id, |e| e.message.id) else {
            return false;
        };
        let entry = &mut self.entries[index];
        let message = &mut entry.message;
        if message.role != Role::Assistant
            || message.run != run
            || seq <= message.seq
            || message.status != Status::Streaming
        {
            return false;
        }
        message.seq = seq;
        message.status = status;
        if status != Status::Streaming {
            let final_tool = if status == Status::Complete {
                ToolStatus::Done
            } else {
                ToolStatus::Error
            };
            let mut changed = false;
            for t in &mut message.tools {
                if t.status == ToolStatus::Running {
                    t.status = final_tool;
                    changed = true;
                }
            }
            if changed {
                entry.tool_width = 0;
            }
        }
        if !text.is_empty() {
            let is_md = message.role == Role::Assistant;
            message.text.push_str(&clean(text, true));
            if is_md {
                entry.md_width = 0;
            } else {
                entry.rows.appended(&message.text);
            }
        }
        true
    }

    pub fn upsert_tool(&mut self, id: u64, run: &str, tool: ToolCall) -> bool {
        let Ok(index) = self.entries.binary_search_by_key(&id, |e| e.message.id) else {
            return false;
        };
        let entry = &mut self.entries[index];
        if entry.message.role != Role::Assistant || entry.message.run != run {
            return false;
        }
        let cleaned = clean_tool(tool);
        if let Some(existing) = entry
            .message
            .tools
            .iter_mut()
            .find(|t| t.call_id == cleaned.call_id)
        {
            *existing = cleaned;
        } else {
            entry.message.tools.push(cleaned);
        }
        entry.invalidate_tools();
        true
    }

    pub fn running_tool(&self) -> Option<&ToolCall> {
        self.entries
            .back()
            .and_then(|e| {
                e.message
                    .tools
                    .iter()
                    .rev()
                    .find(|t| t.status == ToolStatus::Running)
            })
    }

    pub fn has_tools(&self) -> bool {
        self.entries.iter().any(|e| !e.message.tools.is_empty())
    }

    pub fn user_prompts(&self) -> Vec<String> {
        let mut prompts: Vec<String> = Vec::new();
        for entry in &self.entries {
            if entry.message.role != Role::User {
                continue;
            }
            if entry.prompt_text.trim().is_empty() {
                continue;
            }
            if prompts.last().map(String::as_str) == Some(entry.prompt_text.as_str()) {
                continue;
            }
            prompts.push(entry.prompt_text.clone());
        }
        prompts
    }

    pub fn tools_expanded(&self) -> bool {
        self.tools_expanded
    }

    pub fn toggle_tools_expanded(&mut self) -> bool {
        self.tools_expanded = !self.tools_expanded;
        for entry in &mut self.entries {
            entry.invalidate_tools();
        }
        self.tools_expanded
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn following(&self) -> bool {
        self.top.is_none()
    }

    pub fn follow(&mut self) -> bool {
        self.top.take().is_some()
    }

    pub fn scroll_to_top(&mut self) -> ScrollOutcome {
        if self.is_empty() {
            return ScrollOutcome::default();
        }
        let before = self.anchor();
        let was_following = self.following();
        let tail = self.tail();
        let top = Anchor::default();
        self.top = (top < tail).then_some(Pin {
            index: 0,
            position: Position::Speaker,
        });
        let load_before = if self.more && !self.loading {
            self.loading = true;
            Some(self.entries[0].message.id)
        } else {
            None
        };
        let after = self.anchor();
        ScrollOutcome {
            changed: after != before || self.following() != was_following || load_before.is_some(),
            load_before,
        }
    }

    // Resolve the original pinned byte at each width. Re-pinning the start
    // of each rewrapped row would drift toward the beginning on every resize.
    fn anchor(&mut self) -> Anchor {
        let Some(Pin { index, position }) = self.top else {
            return self.tail();
        };
        let expanded = self.tools_expanded;
        let entry = &mut self.entries[index];
        let height = entry.height(self.width, expanded);
        let tlen = entry.tool_lines.len();
        let line = match position {
            Position::Speaker => 0,
            Position::Tool(offset) => 1 + offset.min(tlen.saturating_sub(1)),
            Position::Text(byte) => {
                if entry.body_rows(self.width) == 0 {
                    1 + tlen
                } else {
                    1 + tlen + entry.rows.row_at(byte)
                }
            }
            Position::MdRow(row) => {
                let body = entry.body_rows(self.width);
                if body == 0 {
                    1 + tlen
                } else {
                    1 + tlen + row.min(body - 1)
                }
            }
            Position::Spacer => height - 1,
        };
        Anchor { index, line }
    }

    // Only lay out the visible entries, even after a resize or a long scrollback.
    fn tail(&mut self) -> Anchor {
        // On tiny panes spend the final spacer row on actual content.
        let expanded = self.tools_expanded;
        let mut remaining = self.height + usize::from(self.height < 4);
        for (index, entry) in self.entries.iter_mut().enumerate().rev() {
            let height = entry.height(self.width, expanded);
            if remaining <= height {
                return Anchor {
                    index,
                    line: height - remaining,
                };
            }
            remaining -= height;
        }
        Anchor::default()
    }

    /// Returns whether the visible scroll state changed and an optional
    /// exclusive message cursor when another page is needed.
    pub fn scroll(&mut self, down: bool, count: usize) -> ScrollOutcome {
        if self.is_empty() || (down && self.following()) {
            return ScrollOutcome::default();
        }
        let expanded = self.tools_expanded;
        let before = self.anchor();
        let was_following = self.following();
        let mut top = before;
        for _ in 0..count {
            if down {
                top.line += 1;
                if top.line >= self.entries[top.index].height(self.width, expanded) {
                    if top.index + 1 == self.entries.len() {
                        break;
                    }
                    top.index += 1;
                    top.line = 0;
                }
            } else if top.line > 0 {
                top.line -= 1;
            } else if top.index > 0 {
                top.index -= 1;
                top.line = self.entries[top.index].height(self.width, expanded) - 1;
            } else {
                break;
            }
        }
        let tail = self.tail();
        self.top = (top < tail).then(|| {
            let entry = &mut self.entries[top.index];
            let height = entry.height(self.width, expanded);
            let tlen = entry.tool_lines.len();
            let position = if top.line == 0 {
                Position::Speaker
            } else if top.line <= tlen {
                Position::Tool(top.line - 1)
            } else if top.line == height - 1 {
                Position::Spacer
            } else if entry.is_markdown() {
                Position::MdRow(top.line - 1 - tlen)
            } else {
                Position::Text(entry.rows.start(top.line - 1 - tlen))
            };
            Pin {
                index: top.index,
                position,
            }
        });
        let load_before = if !down && top.index <= 1 && self.more && !self.loading {
            self.loading = true;
            Some(self.entries[0].message.id)
        } else {
            None
        };
        let after = self.anchor();
        ScrollOutcome {
            changed: after != before || self.following() != was_following || load_before.is_some(),
            load_before,
        }
    }

    pub fn visible(&mut self, width: usize, height: usize) -> Vec<Line<'_>> {
        self.height = height;
        self.width = width;
        let expanded = self.tools_expanded;
        let top = self.anchor();
        let mut lines = Vec::with_capacity(height);
        for (index, entry) in self.entries.range_mut(top.index..).enumerate() {
            let first = if index == 0 { top.line } else { 0 };
            let total = entry.height(width, expanded);
            let tlen = entry.tool_lines.len();
            let body = entry.body_rows(width);
            let end = total.min(first + height - lines.len());
            for line in first..end {
                lines.push(if line == 0 {
                    Line::Speaker(
                        entry.message.role,
                        entry.message.status,
                        entry.message.model.as_deref(),
                    )
                } else if line <= tlen {
                    let tl = &entry.tool_lines[line - 1];
                    Line::Tool(tl.status, &tl.text, tl.is_output)
                } else if line > tlen + body {
                    Line::Text("")
                } else if entry.is_markdown() {
                    Line::Rich(&entry.md_lines[line - 1 - tlen].spans)
                } else {
                    Line::Text(entry.rows.line(&entry.message.text, line - 1 - tlen))
                });
            }
            if lines.len() >= height {
                break;
            }
        }
        lines
    }
}
