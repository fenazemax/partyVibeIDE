use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

use crate::protocol::MAX_BYTES;

// Only text bodies have line breaks, and those are consumed by the layout code.
// In particular no ESC, C1, or bidi override can reach a terminal cell.
pub fn clean(raw: &str, multiline: bool) -> String {
    let mut text = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\r' | '\n' | '\u{2028}' | '\u{2029}' => {
                if c == '\r' && chars.peek() == Some(&'\n') {
                    chars.next();
                }
                text.push(if multiline { '\n' } else { ' ' });
            }
            '\t' => text.push_str("    "),
            '\u{061c}'
            | '\u{200e}'
            | '\u{200f}'
            | '\u{202a}'..='\u{202e}'
            | '\u{2066}'..='\u{206f}' => {}
            _ if c.is_control() => {}
            _ => text.push(c),
        }
    }
    text
}

// Store byte offsets, not copied strings or terminal cells. A trailing newline
// produces an empty final row, including in the editor.
#[derive(Default)]
pub struct Rows {
    width: usize,
    starts: Vec<usize>,
}

impl Rows {
    pub fn layout(&mut self, text: &str, width: usize) {
        let width = width.max(1);
        if width != self.width {
            self.width = width;
            self.starts.clear();
            self.wrap(text, 0);
        }
    }

    pub fn appended(&mut self, text: &str) {
        if self.width != 0 {
            // The first new codepoint may extend the previous grapheme.
            let keep = self.len().saturating_sub(2);
            let start = self.starts[keep];
            self.starts.truncate(keep);
            self.wrap(text, start);
        }
    }

    fn wrap(&mut self, text: &str, start: usize) {
        self.starts.push(start);
        let mut used = 0;
        let mut space = None;
        for (byte, grapheme) in text[start..].grapheme_indices(true) {
            if grapheme == "\n" {
                self.starts.push(start + byte + 1);
                used = 0;
                space = None;
                continue;
            }
            let cells = grapheme.width();
            if used > 0 && used + cells > self.width {
                // Prefer a word break without leaving a mostly empty line
                // before long tokens (paths, code, runs without spaces).
                let (next, consumed) = space
                    .take()
                    .filter(|&(_, column)| grapheme != " " && column >= self.width / 2)
                    .unwrap_or((start + byte, used));
                self.starts.push(next);
                used -= consumed;
            }
            used += cells;
            if grapheme == " " {
                space = Some((start + byte + 1, used));
            }
        }
    }

    pub fn len(&self) -> usize {
        self.starts.len()
    }

    pub fn start(&self, row: usize) -> usize {
        self.starts[row]
    }

    pub fn row_at(&self, byte: usize) -> usize {
        self.starts.partition_point(|&start| start <= byte) - 1
    }

    pub fn line<'a>(&self, text: &'a str, row: usize) -> &'a str {
        let (start, end) = self.line_range(text, row);
        &text[start..end]
    }

    pub fn line_range(&self, text: &str, row: usize) -> (usize, usize) {
        let start = self.start(row);
        let mut end = self.starts.get(row + 1).copied().unwrap_or(text.len());
        while end > start && text.as_bytes()[end - 1] == b'\n' {
            end -= 1;
        }
        (start, end)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum CharClass {
    Whitespace,
    Word,
    Punct,
}

fn classify_grapheme(g: &str) -> CharClass {
    if g.chars().all(char::is_whitespace) {
        CharClass::Whitespace
    } else if g.chars().any(|c| c.is_alphanumeric() || c == '_') {
        CharClass::Word
    } else {
        CharClass::Punct
    }
}

fn word_boundary(text: &str, cursor: usize, right: bool) -> usize {
    if right {
        let mut iter = text[cursor..].grapheme_indices(true).peekable();
        // Skip leading whitespace if starting on whitespace
        while let Some(&(_, g)) = iter.peek() {
            if classify_grapheme(g) == CharClass::Whitespace {
                iter.next();
            } else {
                break;
            }
        }
        let Some(&(_, first)) = iter.peek() else {
            return text.len();
        };
        let target = classify_grapheme(first);
        while let Some(&(_, g)) = iter.peek() {
            if classify_grapheme(g) == target {
                iter.next();
            } else {
                break;
            }
        }
        iter.peek()
            .map_or(text.len(), |&(offset, _)| cursor + offset)
    } else {
        let mut iter = text[..cursor].grapheme_indices(true).rev().peekable();
        while let Some(&(_, g)) = iter.peek() {
            if classify_grapheme(g) == CharClass::Whitespace {
                iter.next();
            } else {
                break;
            }
        }
        let Some(&(_, first)) = iter.peek() else {
            return 0;
        };
        let target = classify_grapheme(first);
        let mut pos = cursor;
        while let Some(&(offset, g)) = iter.peek() {
            if classify_grapheme(g) == target {
                pos = offset;
                iter.next();
            } else {
                break;
            }
        }
        pos
    }
}

#[derive(Default)]
pub struct Draft {
    pub text: String,
    pub revision: u64,
    pub rows: Rows,
    cursor: usize,
    anchor: Option<usize>,
    preferred_column: Option<usize>,
}

impl Draft {
    pub fn selection(&self) -> Option<(usize, usize)> {
        let anchor = self.anchor?;
        if anchor == self.cursor {
            None
        } else {
            Some((anchor.min(self.cursor), anchor.max(self.cursor)))
        }
    }

    pub fn selected_text(&self) -> Option<&str> {
        self.selection().map(|(start, end)| &self.text[start..end])
    }

    pub fn clear_selection(&mut self) -> bool {
        let had = self.selection().is_some();
        self.anchor = None;
        had
    }

    fn delete_selection(&mut self) -> bool {
        let Some((start, end)) = self.selection() else {
            self.anchor = None;
            return false;
        };
        self.text.drain(start..end);
        self.anchor = None;
        self.changed(start);
        true
    }

    pub fn insert(&mut self, raw: &str) -> bool {
        let text = clean(raw, true);
        let sel_len = self.selection().map_or(0, |(a, b)| b - a);
        if self.text.len() - sel_len + text.len() > MAX_BYTES {
            return false;
        }
        if !text.is_empty() {
            if let Some((start, end)) = self.selection() {
                self.text.drain(start..end);
                self.anchor = None;
                self.text.insert_str(start, &text);
                self.changed(start + text.len());
            } else {
                self.anchor = None;
                self.text.insert_str(self.cursor, &text);
                self.changed(self.cursor + text.len());
            }
        }
        true
    }

    pub fn replace(&mut self, raw: &str) {
        let mut text = clean(raw, true);
        if text.len() > MAX_BYTES {
            let mut end = MAX_BYTES;
            while end > 0 && !text.is_char_boundary(end) {
                end -= 1;
            }
            text.truncate(end);
        }
        self.text = text;
        let end = self.text.len();
        self.changed(end);
    }

    fn changed(&mut self, byte: usize) {
        self.revision += 1;
        self.preferred_column = None;
        self.anchor = None;
        self.rows.width = 0;
        // Editing next to combining marks or a joiner can merge two clusters.
        self.cursor = if byte == self.text.len() {
            byte
        } else {
            self.text
                .grapheme_indices(true)
                .find(|(start, _)| *start >= byte)
                .map_or(self.text.len(), |(start, _)| start)
        };
    }

    pub fn clear(&mut self) {
        self.text.clear();
        self.changed(0);
    }

    pub fn horizontal(&mut self, right: bool, delete: bool) {
        if delete && self.delete_selection() {
            return;
        }
        if !delete {
            self.move_horizontal(right, false, false);
            return;
        }
        let next = if right {
            self.cursor
                + self.text[self.cursor..]
                    .graphemes(true)
                    .next()
                    .map_or(0, str::len)
        } else {
            self.text[..self.cursor]
                .grapheme_indices(true)
                .next_back()
                .map_or(0, |(i, _)| i)
        };
        self.preferred_column = None;
        if next != self.cursor {
            let first = self.cursor.min(next);
            self.text.drain(first..self.cursor.max(next));
            self.changed(first);
        }
    }

    pub fn move_horizontal(&mut self, right: bool, word: bool, select: bool) {
        self.preferred_column = None;
        if !select && !word && let Some((start, end)) = self.selection() {
            self.cursor = if right { end } else { start };
            self.anchor = None;
            return;
        }
        if select {
            self.anchor.get_or_insert(self.cursor);
        } else {
            self.anchor = None;
        }
        let next = if word {
            word_boundary(&self.text, self.cursor, right)
        } else if right {
            self.cursor
                + self.text[self.cursor..]
                    .graphemes(true)
                    .next()
                    .map_or(0, str::len)
        } else {
            self.text[..self.cursor]
                .grapheme_indices(true)
                .next_back()
                .map_or(0, |(i, _)| i)
        };
        self.cursor = next;
        if self.anchor == Some(self.cursor) {
            self.anchor = None;
        }
    }

    pub fn line_edge(&mut self, end: bool) {
        self.move_line_edge(end, false);
    }

    pub fn move_line_edge(&mut self, end: bool, select: bool) {
        self.preferred_column = None;
        if select {
            self.anchor.get_or_insert(self.cursor);
        } else {
            self.anchor = None;
        }
        self.cursor = if end {
            self.cursor
                + self.text[self.cursor..]
                    .find('\n')
                    .unwrap_or(self.text.len() - self.cursor)
        } else {
            self.text[..self.cursor].rfind('\n').map_or(0, |i| i + 1)
        };
        if self.anchor == Some(self.cursor) {
            self.anchor = None;
        }
    }

    pub fn position(&mut self, width: usize) -> (usize, usize) {
        self.rows.layout(&self.text, width);
        let row = self.rows.row_at(self.cursor);
        let column = self.text[self.rows.start(row)..self.cursor].width();
        (row, column)
    }

    pub fn vertical(&mut self, down: bool, width: usize) {
        self.move_vertical(down, width, false);
    }

    pub fn move_vertical(&mut self, down: bool, width: usize, select: bool) {
        let (row, column) = self.position(width);
        let target = if down { row + 1 } else { row.wrapping_sub(1) };
        if target >= self.rows.len() {
            if !select {
                self.anchor = None;
            }
            return;
        }
        if select {
            self.anchor.get_or_insert(self.cursor);
        } else {
            self.anchor = None;
        }
        let desired = *self.preferred_column.get_or_insert(column);
        let mut used = 0;
        self.cursor = self.rows.start(target);
        for grapheme in self.rows.line(&self.text, target).graphemes(true) {
            used += grapheme.width();
            let next = self.cursor + grapheme.len();
            if used > desired || self.rows.starts.get(target + 1) == Some(&next) {
                break;
            }
            self.cursor = next;
        }
        if self.anchor == Some(self.cursor) {
            self.anchor = None;
        }
    }
}
