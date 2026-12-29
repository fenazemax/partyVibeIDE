use pulldown_cmark::{CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

use crate::text::clean;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MdStyle {
    Normal,
    Bold,
    Italic,
    BoldItalic,
    Strike,
    InlineCode,
    CodeBlock,
    CodeLang,
    Heading(u8),
    QuoteBar,
    QuoteText,
    ListMarker,
    Rule,
    Link,
    TableBorder,
    TableHeader,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MdSpan {
    pub text: String,
    pub style: MdStyle,
    pub url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MdLine {
    pub spans: Vec<MdSpan>,
}

impl MdLine {
    pub fn empty() -> Self {
        Self { spans: Vec::new() }
    }
}

pub fn sanitize_url(raw: &str) -> Option<String> {
    let cleaned = clean(raw, false);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("mailto:")
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

#[derive(Clone)]
struct InlineRun {
    text: String,
    style: MdStyle,
    url: Option<String>,
}

#[derive(Clone, Copy)]
struct ListState {
    ordered: bool,
    next_index: u64,
}

struct TableState {
    in_head: bool,
    header: Vec<String>,
    rows: Vec<Vec<String>>,
    current_row: Vec<String>,
    current_cell: String,
}

impl TableState {
    fn new() -> Self {
        Self {
            in_head: false,
            header: Vec::new(),
            rows: Vec::new(),
            current_row: Vec::new(),
            current_cell: String::new(),
        }
    }
}

struct Renderer {
    width: usize,
    lines: Vec<MdLine>,
    buf: Vec<InlineRun>,
    strong: usize,
    emphasis: usize,
    strike: usize,
    heading: Option<u8>,
    quote_depth: usize,
    lists: Vec<ListState>,
    item_prefix: Option<(String, MdStyle)>,
    in_code_block: bool,
    code_buf: String,
    code_lang: String,
    link_url: Option<String>,
    table: Option<TableState>,
}

impl Renderer {
    fn new(width: usize) -> Self {
        Self {
            width: width.max(1),
            lines: Vec::new(),
            buf: Vec::new(),
            strong: 0,
            emphasis: 0,
            strike: 0,
            heading: None,
            quote_depth: 0,
            lists: Vec::new(),
            item_prefix: None,
            in_code_block: false,
            code_buf: String::new(),
            code_lang: String::new(),
            link_url: None,
            table: None,
        }
    }

    fn current_style(&self) -> MdStyle {
        if self.link_url.is_some() {
            return MdStyle::Link;
        }
        if let Some(level) = self.heading {
            return MdStyle::Heading(level);
        }
        if self.strike > 0 {
            return MdStyle::Strike;
        }
        if self.strong > 0 && self.emphasis > 0 {
            return MdStyle::BoldItalic;
        }
        if self.strong > 0 {
            return MdStyle::Bold;
        }
        if self.emphasis > 0 {
            return MdStyle::Italic;
        }
        if self.quote_depth > 0 {
            return MdStyle::QuoteText;
        }
        MdStyle::Normal
    }

    fn push_blank_if_needed(&mut self) {
        if let Some(last) = self.lines.last()
            && !last.spans.is_empty()
        {
            self.lines.push(MdLine::empty());
        }
    }

    fn push_text(&mut self, raw: &str) {
        let text = clean(raw, false);
        if text.is_empty() {
            return;
        }
        if let Some(table) = self.table.as_mut() {
            table.current_cell.push_str(&text);
            return;
        }
        let style = self.current_style();
        if let Some(url) = &self.link_url {
            self.buf.push(InlineRun {
                text,
                style,
                url: Some(url.clone()),
            });
            return;
        }
        // Detect bare http(s):// autolinks in normal text runs.
        for (segment, auto_url) in split_autolinks(&text) {
            if segment.is_empty() {
                continue;
            }
            if let Some(url) = auto_url {
                self.buf.push(InlineRun {
                    text: segment.to_string(),
                    style: MdStyle::Link,
                    url: Some(url),
                });
            } else {
                self.buf.push(InlineRun {
                    text: segment.to_string(),
                    style,
                    url: None,
                });
            }
        }
    }

    fn push_inline_code(&mut self, raw: &str) {
        let text = clean(raw, false);
        if text.is_empty() {
            return;
        }
        if let Some(table) = self.table.as_mut() {
            table.current_cell.push_str(&text);
            return;
        }
        let style = if self.link_url.is_some() {
            MdStyle::Link
        } else {
            MdStyle::InlineCode
        };
        self.buf.push(InlineRun {
            text,
            style,
            url: self.link_url.clone(),
        });
    }

    fn make_prefixes(&mut self) -> (Vec<MdSpan>, Vec<MdSpan>) {
        let mut first = Vec::new();
        let mut cont = Vec::new();
        for _ in 0..self.quote_depth {
            first.push(MdSpan {
                text: "│ ".to_string(),
                style: MdStyle::QuoteBar,
                url: None,
            });
            cont.push(MdSpan {
                text: "│ ".to_string(),
                style: MdStyle::QuoteBar,
                url: None,
            });
        }
        if !self.lists.is_empty() {
            let indent_levels = self.lists.len().saturating_sub(1);
            if indent_levels > 0 {
                let pad = "  ".repeat(indent_levels);
                first.push(MdSpan {
                    text: pad.clone(),
                    style: MdStyle::Normal,
                    url: None,
                });
                cont.push(MdSpan {
                    text: pad,
                    style: MdStyle::Normal,
                    url: None,
                });
            }
            if let Some((marker, marker_style)) = self.item_prefix.take() {
                let pad_w = marker.width();
                first.push(MdSpan {
                    text: marker,
                    style: marker_style,
                    url: None,
                });
                cont.push(MdSpan {
                    text: " ".repeat(pad_w),
                    style: MdStyle::Normal,
                    url: None,
                });
            } else {
                first.push(MdSpan {
                    text: "  ".to_string(),
                    style: MdStyle::Normal,
                    url: None,
                });
                cont.push(MdSpan {
                    text: "  ".to_string(),
                    style: MdStyle::Normal,
                    url: None,
                });
            }
        }
        (first, cont)
    }

    fn flush_paragraph(&mut self) {
        if self.buf.is_empty() && self.item_prefix.is_none() {
            return;
        }
        let runs = std::mem::take(&mut self.buf);
        let (first_prefix, cont_prefix) = self.make_prefixes();
        let wrapped = wrap_runs(&runs, self.width, &first_prefix, &cont_prefix);
        self.lines.extend(wrapped);
    }

    fn flush_code_block(&mut self) {
        let code = clean(&std::mem::take(&mut self.code_buf), true);
        let lang = clean(&std::mem::take(&mut self.code_lang), false);
        let lang = lang.trim().to_string();

        let mut base_prefix = Vec::new();
        for _ in 0..self.quote_depth {
            base_prefix.push(MdSpan {
                text: "│ ".to_string(),
                style: MdStyle::QuoteBar,
                url: None,
            });
        }
        if !self.lists.is_empty() {
            base_prefix.push(MdSpan {
                text: "  ".repeat(self.lists.len()),
                style: MdStyle::Normal,
                url: None,
            });
        }
        let base_w: usize = base_prefix.iter().map(|s| s.text.width()).sum();
        let inner_w = self.width.saturating_sub(base_w + 2).max(1);

        if !lang.is_empty() {
            let mut spans = base_prefix.clone();
            spans.push(MdSpan {
                text: format!("  {lang}"),
                style: MdStyle::CodeLang,
                url: None,
            });
            self.lines.push(MdLine { spans });
        }

        let trimmed = code.strip_suffix('\n').unwrap_or(&code);
        for raw_line in trimmed.split('\n') {
            if raw_line.is_empty() {
                let mut spans = base_prefix.clone();
                spans.push(MdSpan {
                    text: "  ".to_string(),
                    style: MdStyle::CodeBlock,
                    url: None,
                });
                self.lines.push(MdLine { spans });
                continue;
            }
            for chunk in wrap_plain_code(raw_line, inner_w) {
                let mut spans = base_prefix.clone();
                spans.push(MdSpan {
                    text: format!("  {chunk}"),
                    style: MdStyle::CodeBlock,
                    url: None,
                });
                self.lines.push(MdLine { spans });
            }
        }
    }

    fn flush_table(&mut self) {
        let Some(table) = self.table.take() else {
            return;
        };
        let cols = table
            .header
            .len()
            .max(table.rows.iter().map(Vec::len).max().unwrap_or(0));
        if cols == 0 {
            return;
        }
        let mut widths = vec![1usize; cols];
        for (i, cell) in table.header.iter().enumerate() {
            widths[i] = widths[i].max(cell.width());
        }
        for row in &table.rows {
            for (i, cell) in row.iter().enumerate() {
                widths[i] = widths[i].max(cell.width());
            }
        }
        // Fit column widths to available width, accounting for " │ " separators.
        let sep_w = 3 * cols.saturating_sub(1);
        let avail = self.width.saturating_sub(sep_w).max(cols);
        let mut total: usize = widths.iter().sum();
        while total > avail {
            let Some((idx, _)) = widths.iter().enumerate().max_by_key(|&(_, &w)| w) else {
                break;
            };
            if widths[idx] <= 3 {
                break;
            }
            widths[idx] -= 1;
            total -= 1;
        }

        let render_row = |cells: &[String], style: MdStyle| -> MdLine {
            let mut spans = Vec::new();
            for (i, &col_w) in widths.iter().enumerate() {
                if i > 0 {
                    spans.push(MdSpan {
                        text: " │ ".to_string(),
                        style: MdStyle::TableBorder,
                        url: None,
                    });
                }
                let text = cells.get(i).map(String::as_str).unwrap_or("");
                let fitted = fit_cell(text, col_w);
                spans.push(MdSpan {
                    text: fitted,
                    style,
                    url: None,
                });
            }
            MdLine { spans }
        };

        if !table.header.is_empty() {
            self.lines.push(render_row(&table.header, MdStyle::TableHeader));
            let mut sep = String::new();
            for (i, &col_w) in widths.iter().enumerate() {
                if i > 0 {
                    sep.push_str("─┼─");
                }
                sep.push_str(&"─".repeat(col_w));
            }
            self.lines.push(MdLine {
                spans: vec![MdSpan {
                    text: sep,
                    style: MdStyle::TableBorder,
                    url: None,
                }],
            });
        }
        for row in &table.rows {
            self.lines.push(render_row(row, MdStyle::Normal));
        }
    }

    fn process(&mut self, event: Event<'_>) {
        match event {
            Event::Start(tag) => match tag {
                Tag::Paragraph => {}
                Tag::Heading { level, .. } => {
                    self.flush_paragraph();
                    self.push_blank_if_needed();
                    self.heading = Some(heading_level_num(level));
                }
                Tag::BlockQuote(_) => {
                    self.flush_paragraph();
                    self.push_blank_if_needed();
                    self.quote_depth += 1;
                }
                Tag::CodeBlock(kind) => {
                    self.flush_paragraph();
                    self.push_blank_if_needed();
                    self.in_code_block = true;
                    self.code_buf.clear();
                    self.code_lang = match kind {
                        CodeBlockKind::Fenced(lang) => lang.to_string(),
                        CodeBlockKind::Indented => String::new(),
                    };
                }
                Tag::List(start) => {
                    self.flush_paragraph();
                    if self.lists.is_empty() {
                        self.push_blank_if_needed();
                    }
                    self.lists.push(ListState {
                        ordered: start.is_some(),
                        next_index: start.unwrap_or(1),
                    });
                }
                Tag::Item => {
                    self.flush_paragraph();
                    if let Some(list) = self.lists.last_mut() {
                        let marker = if list.ordered {
                            let idx = list.next_index;
                            list.next_index += 1;
                            format!("{idx}. ")
                        } else {
                            "• ".to_string()
                        };
                        self.item_prefix = Some((marker, MdStyle::ListMarker));
                    }
                }
                Tag::Emphasis => self.emphasis += 1,
                Tag::Strong => self.strong += 1,
                Tag::Strikethrough => self.strike += 1,
                Tag::Link { dest_url, .. } => {
                    self.link_url = sanitize_url(&dest_url);
                }
                Tag::Table(_) => {
                    self.flush_paragraph();
                    self.push_blank_if_needed();
                    self.table = Some(TableState::new());
                }
                Tag::TableHead => {
                    if let Some(table) = self.table.as_mut() {
                        table.in_head = true;
                        table.current_row.clear();
                    }
                }
                Tag::TableRow => {
                    if let Some(table) = self.table.as_mut() {
                        table.current_row.clear();
                    }
                }
                Tag::TableCell => {
                    if let Some(table) = self.table.as_mut() {
                        table.current_cell.clear();
                    }
                }
                _ => {}
            },
            Event::End(tag) => match tag {
                TagEnd::Paragraph => {
                    self.flush_paragraph();
                    if self.lists.is_empty() {
                        self.push_blank_if_needed();
                    }
                }
                TagEnd::Heading(_) => {
                    self.flush_paragraph();
                    self.heading = None;
                    self.push_blank_if_needed();
                }
                TagEnd::BlockQuote(_) => {
                    self.flush_paragraph();
                    self.quote_depth = self.quote_depth.saturating_sub(1);
                    if self.quote_depth == 0 {
                        self.push_blank_if_needed();
                    }
                }
                TagEnd::CodeBlock => {
                    self.in_code_block = false;
                    self.flush_code_block();
                    self.push_blank_if_needed();
                }
                TagEnd::List(_) => {
                    self.flush_paragraph();
                    self.lists.pop();
                    if self.lists.is_empty() {
                        self.push_blank_if_needed();
                    }
                }
                TagEnd::Item => {
                    self.flush_paragraph();
                }
                TagEnd::Emphasis => self.emphasis = self.emphasis.saturating_sub(1),
                TagEnd::Strong => self.strong = self.strong.saturating_sub(1),
                TagEnd::Strikethrough => self.strike = self.strike.saturating_sub(1),
                TagEnd::Link => {
                    self.link_url = None;
                }
                TagEnd::TableCell => {
                    if let Some(table) = self.table.as_mut() {
                        let cell = std::mem::take(&mut table.current_cell);
                        table.current_row.push(cell.trim().to_string());
                    }
                }
                TagEnd::TableHead => {
                    if let Some(table) = self.table.as_mut() {
                        table.header = std::mem::take(&mut table.current_row);
                        table.in_head = false;
                    }
                }
                TagEnd::TableRow => {
                    if let Some(table) = self.table.as_mut() {
                        let row = std::mem::take(&mut table.current_row);
                        if !table.in_head {
                            table.rows.push(row);
                        }
                    }
                }
                TagEnd::Table => {
                    self.flush_table();
                    self.push_blank_if_needed();
                }
                _ => {}
            },
            Event::Text(text) => {
                if self.in_code_block {
                    self.code_buf.push_str(&text);
                } else {
                    self.push_text(&text);
                }
            }
            Event::Code(code) => {
                self.push_inline_code(&code);
            }
            Event::SoftBreak | Event::HardBreak => {
                if self.in_code_block {
                    self.code_buf.push('\n');
                } else {
                    self.flush_paragraph();
                }
            }
            Event::Rule => {
                self.flush_paragraph();
                self.push_blank_if_needed();
                self.lines.push(MdLine {
                    spans: vec![MdSpan {
                        text: "─".repeat(self.width.min(48)),
                        style: MdStyle::Rule,
                        url: None,
                    }],
                });
                self.push_blank_if_needed();
            }
            Event::TaskListMarker(checked) => {
                let box_str = if checked { "☑ " } else { "☐ " };
                self.item_prefix = Some((box_str.to_string(), MdStyle::ListMarker));
            }
            Event::Html(html) | Event::InlineHtml(html) => {
                if self.in_code_block {
                    self.code_buf.push_str(&html);
                } else {
                    self.push_text(&html);
                }
            }
            _ => {}
        }
    }

    fn finish(mut self) -> Vec<MdLine> {
        if self.in_code_block {
            self.flush_code_block();
        }
        self.flush_paragraph();
        if self.table.is_some() {
            self.flush_table();
        }
        while self.lines.last().is_some_and(|l| l.spans.is_empty()) {
            self.lines.pop();
        }
        if self.lines.is_empty() {
            self.lines.push(MdLine::empty());
        }
        self.lines
    }
}

fn heading_level_num(level: HeadingLevel) -> u8 {
    match level {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

fn fit_cell(text: &str, width: usize) -> String {
    let w = text.width();
    if w <= width {
        return format!("{text}{}", " ".repeat(width - w));
    }
    if width == 0 {
        return String::new();
    }
    let mut out = String::new();
    let mut used = 0;
    for g in text.graphemes(true) {
        let gw = g.width();
        if used + gw >= width {
            out.push('…');
            used += 1;
            break;
        }
        out.push_str(g);
        used += gw;
    }
    if used < width {
        out.push_str(&" ".repeat(width - used));
    }
    out
}

fn wrap_plain_code(line: &str, width: usize) -> Vec<String> {
    let width = width.max(1);
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut used = 0;
    for g in line.graphemes(true) {
        let gw = g.width();
        if used > 0 && used + gw > width {
            out.push(std::mem::take(&mut cur));
            used = 0;
        }
        cur.push_str(g);
        used += gw;
    }
    out.push(cur);
    out
}

fn split_autolinks(text: &str) -> Vec<(&str, Option<String>)> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(pos) = find_http_start(rest) {
        if pos > 0 {
            out.push((&rest[..pos], None));
        }
        let after = &rest[pos..];
        let raw_end = after
            .find(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"' | '\''))
            .unwrap_or(after.len());
        let mut url_end = raw_end;
        while url_end > 0 {
            let last = after[..url_end].chars().next_back().unwrap();
            if matches!(last, '.' | ',' | ';' | ':' | '!' | '?') {
                url_end -= last.len_utf8();
            } else if last == ')'
                && after[..url_end].matches(')').count() > after[..url_end].matches('(').count()
            {
                url_end -= 1;
            } else if last == ']'
                && after[..url_end].matches(']').count() > after[..url_end].matches('[').count()
            {
                url_end -= 1;
            } else {
                break;
            }
        }
        let candidate = &after[..url_end];
        if let Some(valid) = sanitize_url(candidate)
            && valid.len() > "https://".len()
        {
            out.push((candidate, Some(valid)));
            rest = &after[url_end..];
        } else {
            let step = raw_end.max(1);
            out.push((&after[..step], None));
            rest = &after[step..];
        }
    }
    if !rest.is_empty() {
        out.push((rest, None));
    }
    out
}

fn find_http_start(s: &str) -> Option<usize> {
    let a = s.find("https://");
    let b = s.find("http://");
    match (a, b) {
        (Some(x), Some(y)) => Some(x.min(y)),
        (Some(x), None) | (None, Some(x)) => Some(x),
        (None, None) => None,
    }
}

fn push_span_merged(spans: &mut Vec<MdSpan>, text: &str, style: MdStyle, url: &Option<String>) {
    if text.is_empty() {
        return;
    }
    if let Some(last) = spans.last_mut()
        && last.style == style
        && last.url == *url
    {
        last.text.push_str(text);
        return;
    }
    spans.push(MdSpan {
        text: text.to_string(),
        style,
        url: url.clone(),
    });
}

fn wrap_runs(
    runs: &[InlineRun],
    total_width: usize,
    first_prefix: &[MdSpan],
    cont_prefix: &[MdSpan],
) -> Vec<MdLine> {
    let total_width = total_width.max(1);
    let first_w: usize = first_prefix.iter().map(|s| s.text.width()).sum();
    let cont_w: usize = cont_prefix.iter().map(|s| s.text.width()).sum();

    let mut lines: Vec<MdLine> = Vec::new();
    let mut cur_spans: Vec<MdSpan> = first_prefix.to_vec();
    let mut cur_w = first_w;
    let mut limit = total_width.max(first_w + 1);

    // Tokenize into alternating whitespace and non-whitespace runs so word wrapping preserves styles.
    let mut tokens: Vec<(&str, MdStyle, &Option<String>, bool)> = Vec::new();
    for run in runs {
        let mut idx = 0;
        let bytes = run.text.as_bytes();
        while idx < bytes.len() {
            let rest = &run.text[idx..];
            let first_ch = rest.chars().next().unwrap();
            let is_ws = first_ch.is_whitespace();
            let len = rest
                .char_indices()
                .find(|&(_, c)| c.is_whitespace() != is_ws)
                .map_or(rest.len(), |(i, _)| i);
            tokens.push((&rest[..len], run.style, &run.url, is_ws));
            idx += len;
        }
    }

    let start_new_line = |lines: &mut Vec<MdLine>,
                          cur_spans: &mut Vec<MdSpan>,
                          cur_w: &mut usize,
                          limit: &mut usize| {
        lines.push(MdLine {
            spans: std::mem::take(cur_spans),
        });
        *cur_spans = cont_prefix.to_vec();
        *cur_w = cont_w;
        *limit = total_width.max(cont_w + 1);
    };

    for (tok, style, url, is_ws) in tokens {
        let tok_w = tok.width();
        let line_content_w = cur_w.saturating_sub(if lines.is_empty() { first_w } else { cont_w });
        if is_ws {
            if line_content_w == 0 {
                continue;
            }
            if cur_w + tok_w <= limit {
                push_span_merged(&mut cur_spans, tok, style, url);
                cur_w += tok_w;
            } else {
                start_new_line(&mut lines, &mut cur_spans, &mut cur_w, &mut limit);
            }
            continue;
        }

        if cur_w + tok_w <= limit {
            push_span_merged(&mut cur_spans, tok, style, url);
            cur_w += tok_w;
            continue;
        }

        // Word doesn't fit on current line: wrap to new line first if current line already has content.
        if line_content_w > 0 {
            start_new_line(&mut lines, &mut cur_spans, &mut cur_w, &mut limit);
            if cur_w + tok_w <= limit {
                push_span_merged(&mut cur_spans, tok, style, url);
                cur_w += tok_w;
                continue;
            }
        }

        // Token itself is wider than a full line: break by grapheme without losing any characters.
        for g in tok.graphemes(true) {
            let gw = g.width();
            let content_w = cur_w.saturating_sub(if lines.is_empty() { first_w } else { cont_w });
            if content_w > 0 && cur_w + gw > limit {
                start_new_line(&mut lines, &mut cur_spans, &mut cur_w, &mut limit);
            }
            push_span_merged(&mut cur_spans, g, style, url);
            cur_w += gw;
        }
    }

    lines.push(MdLine { spans: cur_spans });
    lines
}

pub fn render_markdown(raw: &str, width: usize) -> Vec<MdLine> {
    if raw.is_empty() {
        return vec![MdLine::empty()];
    }
    let options = Options::ENABLE_TABLES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS;
    let parser = Parser::new_ext(raw, options);
    let mut renderer = Renderer::new(width);
    for event in parser {
        renderer.process(event);
    }
    renderer.finish()
}
