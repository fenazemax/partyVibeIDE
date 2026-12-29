//! Crossterm 0.29's Windows reader translates console records to individual
//! keys. It never emits Paste and can pair a surrogate with its own key-up.
//! Keep xterm's VT framing in ConPTY and translate just the keys this pane uses.

use crossterm::event::{
    Event, KeyCode, KeyEvent, KeyModifiers, MouseButton, MouseEvent, MouseEventKind,
};

#[cfg(windows)]
pub fn enable_vt_input() -> std::io::Result<()> {
    use crossterm_winapi::{ConsoleMode, Handle};
    const ENABLE_VIRTUAL_TERMINAL_INPUT: u32 = 0x0200;
    // EnableMouseCapture replaces the mode, so this must follow it.
    // DisableMouseCapture restores the recorded mode on exit.
    let mode = ConsoleMode::from(Handle::current_in_handle()?);
    mode.set_mode(mode.mode()? | ENABLE_VIRTUAL_TERMINAL_INPUT)
}

#[cfg(windows)]
pub fn read_input(mut emit: impl FnMut(Event) -> bool) -> std::io::Result<()> {
    use crossterm_winapi::{Console, EventFlags, Handle, InputRecord};
    let console = Console::from(Handle::current_in_handle()?);
    let mut decoder = Decoder::default();
    loop {
        let first = console.read_single_input_event()?;
        for record in std::iter::once(first).chain(console.read_console_input()?) {
            match record {
                InputRecord::KeyEvent(key) => {
                    for _ in 0..key.repeat_count.max(1) {
                        if let Some(event) = decoder.unit(key.key_down, key.u_char)
                            && !emit(event)
                        {
                            return Ok(());
                        }
                    }
                }
                InputRecord::WindowBufferSizeEvent(_) => {
                    let (w, h) = crossterm::terminal::size()?;
                    if !emit(Event::Resize(w, h)) {
                        return Ok(());
                    }
                }
                InputRecord::MouseEvent(m) => {
                    let event = if m.event_flags == EventFlags::MouseWheeled {
                        Some(wheel(m.button_state.scroll_down()))
                    } else if m.event_flags == EventFlags::MouseMoved {
                        Some(Event::Mouse(MouseEvent {
                            kind: MouseEventKind::Moved,
                            column: m.mouse_position.x.max(0) as u16,
                            row: m.mouse_position.y.max(0) as u16,
                            modifiers: KeyModifiers::NONE,
                        }))
                    } else if m.event_flags == EventFlags::PressOrRelease
                        && m.button_state.left_button()
                    {
                        Some(Event::Mouse(MouseEvent {
                            kind: MouseEventKind::Down(MouseButton::Left),
                            column: m.mouse_position.x.max(0) as u16,
                            row: m.mouse_position.y.max(0) as u16,
                            modifiers: KeyModifiers::NONE,
                        }))
                    } else {
                        None
                    };
                    if let Some(ev) = event
                        && !emit(ev)
                    {
                        return Ok(());
                    }
                }
                _ => {}
            }
        }
        // Allow a fragmented escape sequence to continue. Never time out
        // *inside* a paste, even if the terminal pauses for a long time.
        if decoder.escape == "\x1b" {
            std::thread::sleep(std::time::Duration::from_millis(25));
            if console.number_of_console_input_events()? == 0
                && let Some(event) = decoder.finish_escape()
                && !emit(event)
            {
                return Ok(());
            }
        }
    }
}

fn key(code: KeyCode) -> Event {
    Event::Key(KeyEvent::new(code, KeyModifiers::NONE))
}

fn wheel(down: bool) -> Event {
    Event::Mouse(MouseEvent {
        kind: if down {
            MouseEventKind::ScrollDown
        } else {
            MouseEventKind::ScrollUp
        },
        column: 0,
        row: 0,
        modifiers: KeyModifiers::NONE,
    })
}

#[derive(Default)]
pub(super) struct Decoder {
    high: Option<u16>,
    escape: String,
    paste: Option<String>,
}

impl Decoder {
    pub(super) fn unit(&mut self, down: bool, unit: u16) -> Option<Event> {
        if !down || unit == 0 {
            return None;
        }
        let high = self.high.take();
        let ch = match unit {
            0xd800..=0xdbff => {
                self.high = Some(unit);
                return None;
            }
            0xdc00..=0xdfff => char::decode_utf16([high?, unit]).next()?.ok()?,
            _ => char::from_u32(unit.into())?,
        };
        if let Some(text) = &mut self.paste {
            const END: &str = "\x1b[201~";
            text.push(ch);
            if text.ends_with(END) {
                text.truncate(text.len() - END.len());
                return self.paste.take().map(Event::Paste);
            }
            return None;
        }
        // A paste immediately after Escape must still reach the desktop queue.
        if ch == '\x19' {
            self.escape.clear();
        } else if !self.escape.is_empty() {
            return self.sequence(ch);
        }
        use KeyCode::*;
        Some(match ch {
            '\x1b' => {
                self.escape.push(ch);
                return None;
            }
            '\r' => key(Enter),
            '\x08' | '\x7f' => key(Backspace),
            '\t' => key(Tab),
            // LF is Ctrl+J; a plain Enter sends CR.
            '\x01'..='\x1a' => Event::Key(KeyEvent::new(
                Char((ch as u8 + b'a' - 1) as char),
                KeyModifiers::CONTROL,
            )),
            _ => key(Char(ch)),
        })
    }

    pub(super) fn finish_escape(&mut self) -> Option<Event> {
        if self.escape != "\x1b" {
            return None;
        }
        self.escape.clear();
        Some(key(KeyCode::Esc))
    }

fn decode_modifiers(param: u8) -> KeyModifiers {
    let bits = param.saturating_sub(1);
    let mut mods = KeyModifiers::NONE;
    if bits & 1 != 0 {
        mods |= KeyModifiers::SHIFT;
    }
    if bits & 2 != 0 {
        mods |= KeyModifiers::ALT;
    }
    if bits & 4 != 0 {
        mods |= KeyModifiers::CONTROL;
    }
    mods
}

fn decode_csi_modified(body: &str) -> Option<Event> {
    use KeyCode::*;
    let rest = body.strip_prefix('[')?;
    if rest.len() < 2 {
        return None;
    }
    let final_ch = rest.as_bytes()[rest.len() - 1] as char;
    let params = &rest[..rest.len() - 1];
    let mut parts = params.split(';');
    let first = parts.next()?.parse::<u16>().ok()?;
    let second = parts.next()?.parse::<u8>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    let mods = Self::decode_modifiers(second);
    let code = match final_ch {
        'A' => Up,
        'B' => Down,
        'C' => Right,
        'D' => Left,
        'H' => Home,
        'F' => End,
        '~' => match first {
            1 | 7 => Home,
            2 => Insert,
            3 => Delete,
            4 | 8 => End,
            5 => PageUp,
            6 => PageDown,
            _ => return None,
        },
        'u' => {
            let ch = char::from_u32(u32::from(first))?;
            Char(ch)
        }
        _ => return None,
    };
    Some(Event::Key(KeyEvent::new(code, mods)))
}

    fn decode_sgr_mouse(body: &str) -> Option<Event> {
        let rest = body.strip_prefix("[<")?;
        let final_ch = rest.chars().last()?;
        if final_ch != 'M' && final_ch != 'm' {
            return None;
        }
        let params = &rest[..rest.len() - 1];
        let mut parts = params.split(';');
        let btn = parts.next()?.parse::<u16>().ok()?;
        let col = parts.next()?.parse::<u16>().ok()?.saturating_sub(1);
        let row = parts.next()?.parse::<u16>().ok()?.saturating_sub(1);
        if parts.next().is_some() {
            return None;
        }
        let kind = if btn == 64 {
            MouseEventKind::ScrollUp
        } else if btn == 65 {
            MouseEventKind::ScrollDown
        } else if btn & 32 != 0 {
            MouseEventKind::Moved
        } else if (btn & 3) == 0 {
            if final_ch == 'M' {
                MouseEventKind::Down(MouseButton::Left)
            } else {
                MouseEventKind::Up(MouseButton::Left)
            }
        } else {
            return None;
        };
        Some(Event::Mouse(MouseEvent {
            kind,
            column: col,
            row,
            modifiers: KeyModifiers::NONE,
        }))
    }

    fn sequence(&mut self, ch: char) -> Option<Event> {
        use KeyCode::*;
        self.escape.push(ch);
        if self.escape == "\x1b["
            || self.escape == "\x1bO"
            || (self.escape.len() < 48 && (' '..='?').contains(&ch))
        {
            return None;
        }
        let sequence = std::mem::take(&mut self.escape);
        let body = &sequence[1..];
        if body.starts_with("[<") {
            return Self::decode_sgr_mouse(body);
        }
        let code = match body {
            "[200~" => {
                self.paste = Some(String::new());
                return None;
            }
            "[A" | "OA" => Up,
            "[B" | "OB" => Down,
            "[C" | "OC" => Right,
            "[D" | "OD" => Left,
            "[H" | "OH" | "[1~" | "[7~" => Home,
            "[F" | "OF" | "[4~" | "[8~" => End,
            "[2~" => Insert,
            "[3~" => Delete,
            "[5~" => PageUp,
            "[6~" => PageDown,
            "\r" => return Some(Event::Key(KeyEvent::new(Enter, KeyModifiers::ALT))),
            "\x1b" => Esc,
            _ => return Self::decode_csi_modified(body),
        };
        Some(key(code))
    }
}
