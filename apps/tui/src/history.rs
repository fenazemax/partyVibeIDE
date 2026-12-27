use std::collections::VecDeque;

use crate::{
    protocol::{Message, Role, Status},
    text::{Rows, clean},
};

struct Entry {
    message: Message,
    rows: Rows,
}

impl Entry {
    fn new(mut message: Message) -> Self {
        message.text = clean(&message.text, true);
        message.model = message.model.map(|name| clean(&name, false));
        Self {
            message,
            rows: Rows::default(),
        }
    }

    fn height(&mut self, width: usize) -> usize {
        self.rows.layout(&self.message.text, width);
        self.rows.len() + 2 // speaker, body, spacer
    }
}

pub enum Line<'a> {
    Speaker(Role, Status, Option<&'a str>),
    Text(&'a str),
}

#[derive(Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
struct Anchor {
    index: usize,
    line: usize,
}

#[derive(Clone, Copy)]
enum Position {
    Speaker,
    Text(usize),
    Spacer,
}

#[derive(Clone, Copy)]
struct Pin {
    index: usize,
    position: Position,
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
        if !text.is_empty() {
            message.text.push_str(&clean(text, true));
            entry.rows.appended(&message.text);
        }
        true
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn following(&self) -> bool {
        self.top.is_none()
    }

    pub fn follow(&mut self) {
        self.top = None;
    }

    // Resolve the original pinned byte at each width. Re-pinning the start
    // of each rewrapped row would drift toward the beginning on every resize.
    fn anchor(&mut self) -> Anchor {
        let Some(Pin { index, position }) = self.top else {
            return self.tail();
        };
        let entry = &mut self.entries[index];
        let height = entry.height(self.width);
        let line = match position {
            Position::Speaker => 0,
            Position::Text(byte) => 1 + entry.rows.row_at(byte),
            Position::Spacer => height - 1,
        };
        Anchor { index, line }
    }

    // Only lay out the visible entries, even after a resize or a long scrollback.
    fn tail(&mut self) -> Anchor {
        // On tiny panes spend the final spacer row on actual content.
        let mut remaining = self.height + usize::from(self.height < 4);
        for (index, entry) in self.entries.iter_mut().enumerate().rev() {
            let height = entry.height(self.width);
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

    /// Returns the exclusive message cursor when another page is needed.
    pub fn scroll(&mut self, down: bool, count: usize) -> Option<u64> {
        if self.is_empty() || (down && self.following()) {
            return None;
        }
        let mut top = self.anchor();
        for _ in 0..count {
            if down {
                top.line += 1;
                if top.line >= self.entries[top.index].height(self.width) {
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
                top.line = self.entries[top.index].height(self.width) - 1;
            } else {
                break;
            }
        }
        self.top = (top < self.tail()).then(|| {
            let entry = &mut self.entries[top.index];
            let height = entry.height(self.width);
            let position = if top.line == 0 {
                Position::Speaker
            } else if top.line == height - 1 {
                Position::Spacer
            } else {
                Position::Text(entry.rows.start(top.line - 1))
            };
            Pin {
                index: top.index,
                position,
            }
        });
        if !down && top.index <= 1 && self.more && !self.loading {
            self.loading = true;
            return Some(self.entries[0].message.id);
        }
        None
    }

    pub fn visible(&mut self, width: usize, height: usize) -> Vec<Line<'_>> {
        self.height = height;
        self.width = width;
        let top = self.anchor();
        let mut lines = Vec::with_capacity(height);
        for (index, entry) in self.entries.range_mut(top.index..).enumerate() {
            let first = if index == 0 { top.line } else { 0 };
            let end = entry.height(width).min(first + height - lines.len());
            for line in first..end {
                lines.push(if line == 0 {
                    Line::Speaker(
                        entry.message.role,
                        entry.message.status,
                        entry.message.model.as_deref(),
                    )
                } else if line > entry.rows.len() {
                    Line::Text("")
                } else {
                    Line::Text(entry.rows.line(&entry.message.text, line - 1))
                });
            }
            if lines.len() >= height {
                break;
            }
        }
        lines
    }
}
