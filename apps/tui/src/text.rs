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
        let end = self.starts.get(row + 1).copied().unwrap_or(text.len());
        text[self.start(row)..end].trim_end_matches('\n')
    }
}

#[derive(Default)]
pub struct Draft {
    pub text: String,
    pub revision: u64,
    pub rows: Rows,
    cursor: usize,
    preferred_column: Option<usize>,
}

impl Draft {
    pub fn insert(&mut self, raw: &str) -> bool {
        let text = clean(raw, true);
        if self.text.len() + text.len() > MAX_BYTES {
            return false;
        }
        if !text.is_empty() {
            self.text.insert_str(self.cursor, &text);
            self.changed(self.cursor + text.len());
        }
        true
    }

    fn changed(&mut self, byte: usize) {
        self.revision += 1;
        self.preferred_column = None;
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
        if delete && next != self.cursor {
            let first = self.cursor.min(next);
            self.text.drain(first..self.cursor.max(next));
            self.changed(first);
        } else {
            self.cursor = next;
        }
    }

    pub fn line_edge(&mut self, end: bool) {
        self.preferred_column = None;
        self.cursor = if end {
            self.cursor
                + self.text[self.cursor..]
                    .find('\n')
                    .unwrap_or(self.text.len() - self.cursor)
        } else {
            self.text[..self.cursor].rfind('\n').map_or(0, |i| i + 1)
        };
    }

    pub fn position(&mut self, width: usize) -> (usize, usize) {
        self.rows.layout(&self.text, width);
        let row = self.rows.row_at(self.cursor);
        let column = self.text[self.rows.start(row)..self.cursor].width();
        (row, column)
    }

    pub fn vertical(&mut self, down: bool, width: usize) {
        let (row, column) = self.position(width);
        let target = if down { row + 1 } else { row.wrapping_sub(1) };
        if target >= self.rows.len() {
            return;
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
    }
}
