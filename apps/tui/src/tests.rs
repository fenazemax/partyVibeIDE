use crossterm::event::{Event, KeyCode, KeyEvent, KeyModifiers};
use ratatui::{Terminal, backend::TestBackend};

use super::{
    app::{App, Panel},
    protocol::{MAX_BYTES, Message, Request, Response, Role, Session, Status},
    text::{Draft, Rows},
    ui, write_requests,
};

fn message(id: u64, text: impl Into<String>) -> Message {
    Message {
        id,
        run: format!("run-{id}"),
        seq: 0,
        role: Role::Assistant,
        status: Status::Complete,
        text: text.into(),
    }
}

fn state(active: &str, messages: Vec<Message>) -> Response {
    Response::State {
        worktree: "sandbox".into(),
        active: active.into(),
        sessions: ["a", "b"]
            .map(|id| Session {
                id: id.into(),
                title: format!("Session {id}"),
                busy: false,
            })
            .into(),
        messages,
        more: false,
        accepted: None,
    }
}

fn app() -> App {
    let mut app = App::default();
    app.receive(state("a", vec![]));
    assert!(matches!(
        app.requests().collect::<Vec<_>>().as_slice(),
        [Request::Ready]
    ));
    app
}

#[test]
fn ready_once_then_acknowledge_every_paste_after_dirty() {
    let mut app = App::default();
    app.receive(state("unknown", vec![]));
    assert!(app.requests().next().is_none());
    app.receive(state("a", vec![]));
    app.receive(state("a", vec![]));
    let wire = |app: &mut App| {
        app.requests()
            .map(|r| String::from_utf8(serde_json::to_vec(&r).unwrap()).unwrap())
            .collect::<Vec<_>>()
    };
    assert_eq!(wire(&mut app), [r#"{"type":"ready"}"#]);
    app.receive(serde_json::from_str(r#"{"type":"paste","text":"界\r\n/new\r/stop"}"#).unwrap());
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"dirty","dirty":true}"#, r#"{"type":"pasted"}"#]
    );
    app.receive(Response::Paste { text: "\n".into() });
    assert_eq!(wire(&mut app), [r#"{"type":"pasted"}"#]);
    assert_eq!(app.drafts["a"].text, "界\n/new\n/stop\n");
    app.receive(Response::Paste {
        text: "x".repeat(MAX_BYTES),
    });
    assert_eq!(wire(&mut app), [r#"{"type":"pasted"}"#]);
    assert!(app.notice.contains("limit"));
    ctrl(&mut app, 'p');
    app.receive(Response::Paste {
        text: "/new\n".into(),
    });
    assert_eq!(wire(&mut app), [r#"{"type":"pasted"}"#]);
    assert!(app.panel == Some(Panel::Commands));
    assert_eq!(app.drafts["a"].text, "界\n/new\n/stop\n");
}

#[test]
fn input_waits_for_switch_snapshot_not_prior_send_acceptance() {
    let mut app = app();
    app.input(Event::Paste("/new".into()));
    key(&mut app, KeyCode::Enter);
    assert!(matches!(app.requests().next(), Some(Request::New)));
    key(&mut app, KeyCode::Char('a'));
    ctrl(&mut app, 'y');
    assert!(matches!(
        app.requests().collect::<Vec<_>>().as_slice(),
        [Request::Pull, Request::Dirty { dirty: true }]
    ));
    app.receive(Response::Paste {
        text: "b\n界".into(),
    });
    assert!(app.requests().next().is_none());
    let mut previous = state("a", vec![]);
    if let Response::State { accepted, .. } = &mut previous {
        *accepted = Some("a".into());
    }
    app.receive(previous);
    assert!(app.requests().next().is_none());
    assert!(app.drafts["a"].text.is_empty());
    app.receive(state("b", vec![]));
    assert_eq!(app.drafts["b"].text, "ab\n界");
    assert!(matches!(
        app.requests().collect::<Vec<_>>().as_slice(),
        [Request::Pasted]
    ));
    key(&mut app, KeyCode::Enter);
    assert!(
        matches!(app.requests().next(), Some(Request::Send { session, text }) if session == "b" && text == "ab\n界")
    );
}

#[test]
fn switch_failure_and_queue_overflow_never_submit_partial_or_misdirected_input() {
    let mut app = app();
    app.input(Event::Paste("old draft".into()));
    assert!(matches!(
        app.requests().next(),
        Some(Request::Dirty { dirty: true })
    ));
    ctrl(&mut app, 'x');
    key(&mut app, KeyCode::Char('l'));
    key(&mut app, KeyCode::Down);
    key(&mut app, KeyCode::Enter);
    assert!(matches!(app.requests().next(), Some(Request::Open { session }) if session == "b"));
    app.receive(Response::Paste { text: "new".into() });
    key(&mut app, KeyCode::Enter);
    app.receive(Response::Error {
        message: "failed".into(),
    });
    assert_eq!(app.drafts["a"].text, "old draft");
    assert!(matches!(
        app.requests().collect::<Vec<_>>().as_slice(),
        [Request::Pasted]
    ));
    ctrl(&mut app, 'x');
    key(&mut app, KeyCode::Char('n'));
    assert!(matches!(app.requests().next(), Some(Request::New)));
    for _ in 0..600 {
        key(&mut app, KeyCode::Char('z'));
    }
    key(&mut app, KeyCode::Enter);
    app.receive(state("b", vec![]));
    assert!(app.drafts["b"].text.is_empty());
    assert!(app.requests().next().is_none());
    assert!(app.notice.contains("buffer full"));
}

#[test]
fn palette_paging_and_resizes_do_not_move_the_live_history_anchor() {
    let mut app = app();
    let text: String = (0..500).map(|i| format!("{i:04}")).collect();
    let mut live = message(7, text);
    live.status = Status::Streaming;
    app.receive(state("a", vec![live]));
    screen(&mut app, 42, 16);
    key(&mut app, KeyCode::PageUp);
    let pinned = screen(&mut app, 42, 16);
    assert!(!app.history.following());
    assert!(!pinned.lines().nth(2).unwrap().trim().is_empty());
    ctrl(&mut app, 'p');
    for (w, h) in [(33, 11), (50, 18), (9, 4), (39, 8)] {
        screen(&mut app, w, h);
        key(&mut app, KeyCode::PageDown);
        key(&mut app, KeyCode::PageUp);
        assert!(app.panel == Some(Panel::Commands));
    }
    app.receive(Response::Delta {
        session: "a".into(),
        id: 7,
        run: "run-7".into(),
        seq: 1,
        text: "update".repeat(50),
        status: Status::Streaming,
    });
    ctrl(&mut app, 'p');
    assert!(app.panel.is_none());
    let restored = screen(&mut app, 42, 16);
    assert_eq!(restored.lines().nth(2), pinned.lines().nth(2));
    assert!(app.requests().next().is_none());
}

#[test]
fn active_deltas_require_the_right_execution_and_a_newer_sequence() {
    let mut app = app();
    app.receive(
        serde_json::from_str(
            r#"{
        "type":"state","worktree":"sandbox","active":"a","more":false,
        "sessions":[{"id":"a","title":"Session","busy":true}],
        "messages":[
          {"id":1,"run":"r","seq":0,"role":"user","text":"Hello","status":"complete"},
          {"id":2,"run":"r","seq":3,"role":"assistant","text":"Ready","status":"streaming"}
        ]
    }"#,
        )
        .unwrap(),
    );
    let delta = |id, run: &str, seq, status| Response::Delta {
        session: "a".into(),
        id,
        run: run.into(),
        seq,
        text: "BAD".into(),
        status,
    };
    for ignored in [
        delta(1, "r", 4, Status::Complete),
        delta(2, "wrong", 5, Status::Cancelled),
        delta(2, "r", 3, Status::Interrupted),
        delta(2, "r", 1, Status::Complete),
        delta(3, "r", 7, Status::Complete),
    ] {
        app.receive(ignored);
        assert!(app.running());
    }
    let final_delta = || {
        serde_json::from_str(r#"{"type":"delta","session":"a","id":2,"run":"r","seq":4,"text":"!","status":"complete"}"#).unwrap()
    };
    app.receive(final_delta());
    app.receive(final_delta());
    app.receive(delta(2, "r", 3, Status::Streaming));
    app.receive(delta(2, "r", 5, Status::Streaming));
    assert!(!app.running());
    let output = screen(&mut app, 60, 20);
    assert!(output.contains("Ready!"));
    assert!(!output.contains("BAD") && !output.contains("!!"));
    assert!(serde_json::from_str::<Response>(r#"{"type":"older","session":"a","messages":[{"id":1,"role":"user","text":"x","status":"complete"}],"more":false}"#).is_err());
}

#[test]
fn windows_vt_paste_is_one_edit_not_hundreds_of_returns() {
    let mut app = app();
    let mut decoder = crate::conpty::Decoder::default();
    let text = "👩‍💻漢e\u{301}\r\n/new\r/stop\n".repeat(400);
    let mut feed = |s: &str| {
        for unit in s.encode_utf16() {
            if let Some(event) = decoder.unit(true, unit) {
                app.input(event);
            }
            assert!(decoder.unit(false, unit).is_none());
        }
    };
    feed("\x1b[20");
    feed("0~");
    feed(&text);
    feed("\x1b[201");
    feed("~");
    assert_eq!(
        app.drafts["a"].text,
        "👩‍💻漢e\u{301}\n/new\n/stop\n".repeat(400)
    );
    assert_eq!(app.drafts["a"].revision, 1);
    assert!(matches!(
        app.requests().collect::<Vec<_>>().as_slice(),
        [Request::Dirty { dirty: true }]
    ));
    let before = app.drafts["a"].text.clone();
    for unit in format!("\x1b[200~{}\x1b[201~", "X\r".repeat(MAX_BYTES)).encode_utf16() {
        if let Some(event) = decoder.unit(true, unit) {
            app.input(event);
        }
    }
    assert_eq!(app.drafts["a"].text, before);
    assert!(app.notice.contains("limit"));
    assert!(app.requests().next().is_none());
}

#[test]
fn windows_vt_newline_unicode_and_shortcuts_are_distinct_from_submit() {
    let mut app = app();
    let mut decoder = crate::conpty::Decoder::default();
    let mut send = |app: &mut App, text: &str| {
        for unit in text.encode_utf16() {
            if let Some(event) = decoder.unit(true, unit) {
                app.input(event);
            }
            assert!(decoder.unit(false, unit).is_none());
        }
        if let Some(event) = decoder.finish_escape() {
            app.input(event);
        }
    };
    send(&mut app, "界\n🦀");
    assert_eq!(app.drafts["a"].text, "界\n🦀");
    assert!(matches!(
        app.requests().collect::<Vec<_>>().as_slice(),
        [Request::Dirty { dirty: true }]
    ));
    send(&mut app, "\x10\x1b[6~");
    assert!(app.panel == Some(Panel::Commands));
    assert!(app.selected > 0);
    send(&mut app, "\x1b[5~");
    assert_eq!(app.selected, 0);
    send(&mut app, "\x1b");
    assert!(app.panel.is_none());
    send(&mut app, "\x1b\x19");
    assert!(matches!(app.requests().next(), Some(Request::Pull)));
    send(&mut app, "\r");
    assert!(matches!(app.requests().next(), Some(Request::Send { text, .. }) if text == "界\n🦀"));
    send(&mut app, "\x1b");
    assert!(matches!(
        app.requests().next(),
        Some(Request::Cancel { .. })
    ));
}

fn key(app: &mut App, key: KeyCode) {
    app.input(Event::Key(KeyEvent::new(key, KeyModifiers::NONE)));
}

fn ctrl(app: &mut App, c: char) {
    app.input(Event::Key(KeyEvent::new(
        KeyCode::Char(c),
        KeyModifiers::CONTROL,
    )));
}

fn screen(app: &mut App, width: u16, height: u16) -> String {
    let mut terminal = Terminal::new(TestBackend::new(width, height)).unwrap();
    terminal.draw(|frame| ui::draw(frame, app)).unwrap();
    let buffer = terminal.backend().buffer();
    let mut text = String::new();
    for y in 0..height {
        for x in 0..width {
            text.push_str(buffer[(x, y)].symbol());
        }
        text.push('\n');
    }
    text
}

#[tokio::test]
async fn wire_is_one_utf8_json_record_per_line() {
    let (tx, rx) = tokio::sync::mpsc::channel(2);
    tx.send(Request::Hello {
        version: 1,
        token: "secret".into(),
    })
    .await
    .unwrap();
    tx.send(Request::Send {
        session: "a".into(),
        text: "hi\n会".into(),
    })
    .await
    .unwrap();
    drop(tx);
    let mut bytes = vec![];
    write_requests(&mut bytes, rx).await.unwrap();
    assert_eq!(
        String::from_utf8(bytes).unwrap(),
        "{\"type\":\"hello\",\"version\":1,\"token\":\"secret\"}\n{\"type\":\"send\",\"session\":\"a\",\"text\":\"hi\\n会\"}\n"
    );
}

#[test]
fn submission_waits_for_matching_acceptance_and_preserves_newer_edits() {
    let mut app = app();
    app.input(Event::Paste("first\r\nline".into()));
    assert!(matches!(
        app.requests().next(),
        Some(Request::Dirty { dirty: true })
    ));
    key(&mut app, KeyCode::Enter);
    key(&mut app, KeyCode::Enter);
    assert!(matches!(app.requests().collect::<Vec<_>>().as_slice(),
        [Request::Send { session, text }] if session == "a" && text == "first\nline"));
    app.receive(state("a", vec![]));
    key(&mut app, KeyCode::Enter);
    assert!(app.requests().next().is_none());
    key(&mut app, KeyCode::Char('!'));
    let accepted = || {
        serde_json::from_str(r#"{"type":"state","worktree":"sandbox","active":"a","sessions":[{"id":"a","title":"First","busy":false}],"messages":[],"more":false,"accepted":"a"}"#).unwrap()
    };
    app.receive(accepted());
    assert_eq!(app.drafts["a"].text, "first\nline!");
    assert!(app.requests().next().is_none());
    key(&mut app, KeyCode::Enter);
    assert!(matches!(app.requests().next(), Some(Request::Send { .. })));
    app.receive(Response::Error {
        message: "Try again".into(),
    });
    assert_eq!(app.drafts["a"].text, "first\nline!");
    key(&mut app, KeyCode::Enter);
    assert!(matches!(app.requests().next(), Some(Request::Send { .. })));
    app.receive(accepted());
    assert!(app.drafts["a"].text.is_empty());
    assert!(matches!(
        app.requests().next(),
        Some(Request::Dirty { dirty: false })
    ));
}

#[test]
fn session_switches_and_background_deltas_do_not_lose_drafts() {
    let mut app = app();
    app.input(Event::Paste("draft A".into()));
    assert!(matches!(
        app.requests().next(),
        Some(Request::Dirty { dirty: true })
    ));
    ctrl(&mut app, 'x');
    key(&mut app, KeyCode::Char('n'));
    assert!(matches!(app.requests().next(), Some(Request::New)));
    app.receive(state("b", vec![message(9, "visible")]));
    app.receive(Response::Delta {
        session: "a".into(),
        id: 9,
        run: "background".into(),
        seq: 1,
        text: "hidden".into(),
        status: Status::Streaming,
    });
    assert!(!app.running());
    assert!(!screen(&mut app, 50, 14).contains("hidden"));
    ctrl(&mut app, 'x');
    key(&mut app, KeyCode::Char('l'));
    let picker = screen(&mut app, 60, 16);
    assert!(picker.contains("busy  draft  Session a"));
    key(&mut app, KeyCode::Up);
    key(&mut app, KeyCode::Enter);
    assert!(matches!(app.requests().next(), Some(Request::Open { session }) if session == "a"));
    app.receive(state("a", vec![]));
    assert_eq!(app.drafts["a"].text, "draft A");
    assert!(app.requests().next().is_none());
    ctrl(&mut app, 'u');
    assert!(matches!(
        app.requests().next(),
        Some(Request::Dirty { dirty: false })
    ));
}

#[test]
fn editor_uses_graphemes_cell_widths_and_a_byte_limit() {
    let mut draft = Draft::default();
    assert!(draft.insert("e\u{301}中👩‍💻"));
    assert_eq!(draft.position(4), (1, 2));
    draft.horizontal(false, true);
    assert_eq!(draft.text, "e\u{301}中");
    draft.horizontal(false, false);
    draft.horizontal(false, true);
    assert_eq!(draft.text, "中");
    draft.line_edge(true);
    assert!(draft.insert("\r\nab"));
    draft.vertical(false, 5);
    assert_eq!(draft.position(5), (0, 2));
    draft.clear();
    assert!(draft.insert(&"🦀".repeat(MAX_BYTES / 4)));
    assert!(!draft.insert("x"));
    assert_eq!(draft.text.len(), MAX_BYTES);
}

#[test]
fn streaming_word_wrap_matches_full_layout_and_keeps_graphemes_intact() {
    let mut text = String::new();
    let mut rows = Rows::default();
    rows.layout(&text, 9);
    for part in [
        "hello ",
        "wor",
        "ld ",
        "e",
        "\u{301}\n",
        "界界👩",
        "‍💻!",
        "\n",
    ] {
        text.push_str(part);
        rows.appended(&text);
        let mut whole = Rows::default();
        whole.layout(&text, 9);
        assert_eq!(rows.len(), whole.len());
        for i in 0..rows.len() {
            assert_eq!(rows.line(&text, i), whole.line(&text, i));
        }
    }
    assert_eq!(rows.line(&text, 0), "hello ");
    assert_eq!(rows.line(&text, 1), "world e\u{301}");
    assert_eq!(rows.line(&text, 2), "界界👩‍💻!");
    assert_eq!(rows.line(&text, 3), "");
}

#[test]
fn commands_stop_and_untrusted_text_cannot_write_terminal_controls() {
    let mut app = app();
    let hostile = "\x1b]0;test\x07\u{9b}2J\r\n\u{202e}safe";
    let mut snapshot = state("a", vec![message(1, hostile)]);
    if let Response::State {
        worktree, sessions, ..
    } = &mut snapshot
    {
        *worktree = hostile.into();
        sessions[0].title = hostile.into();
        sessions[0].busy = true;
    }
    app.receive(snapshot);
    app.input(Event::Paste(hostile.into()));
    assert!(!app.worktree.contains('\n'));
    assert!(!app.sessions[0].title.contains('\n'));
    assert_eq!(app.drafts["a"].text, "]0;test2J\nsafe");
    let output = screen(&mut app, 80, 18);
    assert!(output.contains("safe"));
    assert!(!output.contains(['\x1b', '\x07', '\u{9b}', '\u{202e}']));
    ctrl(&mut app, 'p');
    assert!(screen(&mut app, 80, 18).contains("/stop"));
    key(&mut app, KeyCode::Esc);
    assert!(app.panel.is_none());
    assert!(app.requests().all(|r| !matches!(r, Request::Cancel { .. })));
    key(&mut app, KeyCode::Esc);
    assert!(matches!(app.requests().next(), Some(Request::Cancel { session }) if session == "a"));
    for (name, panel) in [("/help", Panel::Help), ("/sessions", Panel::Sessions)] {
        ctrl(&mut app, 'u');
        app.input(Event::Paste(name.into()));
        key(&mut app, KeyCode::Enter);
        assert!(app.panel == Some(panel));
        key(&mut app, KeyCode::Esc);
    }
}

#[test]
fn stable_anchor_during_pagination_and_streaming_then_follow_tail() {
    let mut app = app();
    let page = |range: std::ops::RangeInclusive<u64>| {
        range.map(|i| message(i, format!("message {i}"))).collect()
    };
    let mut messages: Vec<_> = page(51..=100);
    messages.last_mut().unwrap().status = Status::Streaming;
    app.receive(state("a", messages));
    app.history.more = true;
    screen(&mut app, 45, 16);
    for _ in 0..30 {
        key(&mut app, KeyCode::PageUp);
    }
    let before = screen(&mut app, 45, 16);
    assert!(before.contains("message 51"));
    assert!(matches!(app.requests().collect::<Vec<_>>().as_slice(),
        [Request::Older { session, before: 51 }] if session == "a"));
    app.receive(Response::Older {
        session: "a".into(),
        messages: page(1..=50),
        more: false,
    });
    app.receive(Response::Delta {
        session: "a".into(),
        id: 100,
        run: "run-100".into(),
        seq: 1,
        text: " last".into(),
        status: Status::Streaming,
    });
    let after = screen(&mut app, 45, 16);
    assert_eq!(before.lines().nth(3), after.lines().nth(3));
    key(&mut app, KeyCode::PageUp);
    assert!(screen(&mut app, 45, 16).contains("message 50"));
    key(&mut app, KeyCode::End);
    assert!(screen(&mut app, 45, 16).contains("message 100 last"));
    assert!(app.running());
    app.receive(Response::Delta {
        session: "a".into(),
        id: 100,
        run: "run-100".into(),
        seq: 2,
        text: "".into(),
        status: Status::Cancelled,
    });
    assert!(!app.running());
    assert!(screen(&mut app, 45, 16).contains("cancelled"));
}

#[test]
fn tiny_and_normal_views_handle_long_history_and_unicode() {
    let mut app = app();
    let welcome = screen(&mut app, 80, 24);
    assert!(welcome.contains("PartyVibe"));
    assert!(welcome.contains("LOCAL DEMO"));
    assert!(welcome.contains("Simulated replies"));
    app.receive(state(
        "a",
        (1..=10_000)
            .map(|id| message(id, format!("row {id}")))
            .collect(),
    ));
    app.input(Event::Paste("👩‍💻界\n".repeat(800)));
    for &(width, height) in &[(1, 1), (8, 3), (13, 5), (22, 12), (38, 10), (80, 24)] {
        app.panel = Some(Panel::Sessions);
        screen(&mut app, width, height);
        app.panel = None;
        let text = screen(&mut app, width, height);
        if width >= 22 {
            assert!(text.contains("row 10000"));
        }
    }
}
