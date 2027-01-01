use crossterm::event::{Event, KeyCode, KeyEvent, KeyModifiers};
use ratatui::{Terminal, backend::TestBackend};

use super::{
    app::{App, Panel},
    protocol::{
        Account, AccountStatus, Attachment, MAX_BYTES, Message, Model, Request, Response, Role,
        Session, Status,
    },
    text::{Draft, Rows},
    theme::Theme,
    ui, write_requests,
};

fn message(id: u64, text: impl Into<String>) -> Message {
    Message {
        id,
        run: format!("run-{id}"),
        seq: 0,
        role: Role::Assistant,
        status: Status::Complete,
        model: None,
        text: text.into(),
        tools: vec![],
        attachments: vec![],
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
        theme: Default::default(),
        account: None,
        model: None,
        model_name: None,
        effort: None,
        supported_efforts: vec![],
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

fn wire(app: &mut App) -> Vec<String> {
    app.requests()
        .map(|r| String::from_utf8(serde_json::to_vec(&r).unwrap()).unwrap())
        .collect()
}

#[test]
fn ready_once_then_acknowledge_every_paste_after_dirty() {
    let mut app = App::default();
    app.receive(state("unknown", vec![]));
    assert!(app.requests().next().is_none());
    app.receive(state("a", vec![]));
    app.receive(state("a", vec![]));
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
        matches!(app.requests().next(), Some(Request::Send { session, text, .. }) if session == "b" && text == "ab\n界")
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
        attachments: vec![],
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
        [Request::Send { session, text, .. }] if session == "a" && text == "first\nline"));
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
    assert!(welcome.contains("Local demo"));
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

fn enter(app: &mut App, prompt: &str) {
    app.input(Event::Paste(prompt.into()));
    key(app, KeyCode::Enter);
}

fn bound(active: &str) -> Response {
    let mut snapshot = state(active, vec![]);
    if let Response::State {
        account,
        model,
        model_name,
        ..
    } = &mut snapshot
    {
        *account = Some("work".into());
        *model = Some("beta".into());
        *model_name = Some("Beta Reasoning".into());
    }
    snapshot
}

fn accounts() -> Response {
    serde_json::from_str(
        r#"{"type":"accounts","accounts":[
        {"id":"home","label":"Home","status":"ready"},
        {"id":"work","label":"Day job","status":"ready"},
        {"id":"inactive","label":"Archived","status":"disabled"},
        {"id":"other","label":"Other","status":"signedout"}
    ]}"#,
    )
    .unwrap()
}

fn models() -> Response {
    serde_json::from_str(
        r#"{"type":"models","account":"work","label":"Day job","models":[
        {"slug":"alpha","name":"Alpha","efforts":["low","medium","high"]},
        {"slug":"beta","name":"Beta Reasoning","efforts":["low","medium","high","xhigh"],"defaultEffort":"medium"}
    ]}"#,
    )
    .unwrap()
}

#[test]
fn themes_preview_locally_apply_once_and_restore_current_theme_on_escape() {
    let mut app = app();
    let background = |app: &mut App| {
        let mut terminal = Terminal::new(TestBackend::new(39, 14)).unwrap();
        terminal.draw(|frame| ui::draw(frame, app)).unwrap();
        terminal.backend().buffer()[(0, 0)].bg
    };
    assert_eq!(background(&mut app), Theme::LucentOrange.palette().base);
    enter(&mut app, "/theme");
    key(&mut app, KeyCode::Down);
    assert_eq!(background(&mut app), Theme::Black.palette().base);
    app.receive(serde_json::from_str(r#"{"type":"theme","name":"white"}"#).unwrap());
    assert_eq!(background(&mut app), Theme::Black.palette().base);
    key(&mut app, KeyCode::Esc);
    assert_eq!(background(&mut app), Theme::White.palette().base);
    assert!(wire(&mut app).is_empty());
    enter(&mut app, "/themes");
    assert_eq!(app.selected, 5);
    key(&mut app, KeyCode::Home);
    key(&mut app, KeyCode::Enter);
    assert_eq!(wire(&mut app), [r#"{"type":"theme","name":"lucent-orng"}"#]);
    app.receive(serde_json::from_str(r#"{"type":"theme","name":"lucent-orng"}"#).unwrap());
    assert_eq!(app.theme, Theme::LucentOrange);
}

#[test]
fn filtered_palette_and_picker_shortcuts_preserve_the_draft() {
    let mut app = app();
    app.input(Event::Paste("private\n旅".into()));
    let _ = wire(&mut app);
    ctrl(&mut app, 'p');
    for c in "the".chars() {
        key(&mut app, KeyCode::Char(c));
    }
    let filtered = screen(&mut app, 39, 14);
    assert!(filtered.contains("/themes") && !filtered.contains("/new"));
    key(&mut app, KeyCode::Enter);
    assert!(app.panel == Some(Panel::Themes));
    key(&mut app, KeyCode::End);
    key(&mut app, KeyCode::Enter);
    assert_eq!(wire(&mut app), [r#"{"type":"theme","name":"white"}"#]);
    ctrl(&mut app, 'x');
    key(&mut app, KeyCode::Char('t'));
    assert!(app.panel == Some(Panel::Themes));
    ctrl(&mut app, 'p');
    key(&mut app, KeyCode::Char('z'));
    key(&mut app, KeyCode::Enter);
    assert!(screen(&mut app, 39, 14).contains("No matching"));
    key(&mut app, KeyCode::Esc);
    assert_eq!(app.drafts["a"].text, "private\n旅");
    assert!(wire(&mut app).is_empty());
}

#[test]
fn login_abort_retry_and_sign_out_are_explicit() {
    let mut app = app();
    app.receive(bound("a"));
    enter(&mut app, "/connect");
    assert_eq!(wire(&mut app), [r#"{"type":"accounts"}"#]);
    app.receive(accounts());
    let view = screen(&mut app, 39, 21);
    assert!(
        view.lines()
            .any(|line| line.contains("Day job") && line.contains("current"))
    );
    assert!(view.contains("Continue with ChatGPT"));
    key(&mut app, KeyCode::Char('r'));
    assert_eq!(wire(&mut app), [r#"{"type":"login","account":"work"}"#]);
    assert!(screen(&mut app, 39, 14).contains("Esc cancel"));
    key(&mut app, KeyCode::Enter);
    key(&mut app, KeyCode::Esc);
    assert_eq!(wire(&mut app), [r#"{"type":"abortlogin"}"#]);
    app.receive(models());
    assert!(app.panel.is_none());
    for (i, expected) in [
        (2, r#"{"type":"login","account":"inactive"}"#),
        (3, r#"{"type":"login","account":"other"}"#),
        (4, r#"{"type":"login"}"#),
    ] {
        enter(&mut app, "/accounts");
        assert_eq!(wire(&mut app), [r#"{"type":"accounts"}"#]);
        app.receive(accounts());
        for _ in 1..i {
            key(&mut app, KeyCode::Down);
        }
        key(&mut app, KeyCode::Enter);
        assert_eq!(wire(&mut app), [expected]);
        app.receive(Response::Error {
            message: "Sign-in cancelled".into(),
        });
        assert!(app.panel.is_none());
        assert!(screen(&mut app, 39, 14).contains("Sign-in cancelled"));
    }
    enter(&mut app, "/accounts");
    let _ = wire(&mut app);
    app.receive(accounts());
    key(&mut app, KeyCode::Char('s'));
    assert!(screen(&mut app, 39, 14).contains("Sign out of ChatGPT?"));
    key(&mut app, KeyCode::Enter);
    key(&mut app, KeyCode::Down);
    key(&mut app, KeyCode::Esc);
    assert!(app.panel == Some(Panel::Accounts));
    assert!(wire(&mut app).is_empty());
    key(&mut app, KeyCode::Char('s'));
    key(&mut app, KeyCode::Char('y'));
    assert_eq!(wire(&mut app), [r#"{"type":"logout","account":"work"}"#]);
    app.receive(accounts());
    assert!(app.panel == Some(Panel::Accounts));
}

#[test]
fn successful_browser_login_and_failed_selection_keep_the_current_draft() {
    let mut app = app();
    app.input(Event::Paste("unfinished".into()));
    let _ = wire(&mut app);
    ctrl(&mut app, 'x');
    key(&mut app, KeyCode::Char('a'));
    assert_eq!(wire(&mut app), [r#"{"type":"accounts"}"#]);
    app.receive(Response::Accounts { accounts: vec![] });
    key(&mut app, KeyCode::Enter);
    assert_eq!(wire(&mut app), [r#"{"type":"login"}"#]);
    app.receive(models());
    assert!(app.panel == Some(Panel::Models));
    assert!(screen(&mut app, 39, 16).contains("Day job"));
    key(&mut app, KeyCode::Enter);
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"select","session":"a","account":"work","model":"alpha","effort":"low","supportedEfforts":["low","medium","high"]}"#]
    );
    key(&mut app, KeyCode::Enter);
    app.receive(Response::Error {
        message: "Refresh /models".into(),
    });
    key(&mut app, KeyCode::Char('!'));
    assert!(screen(&mut app, 39, 16).contains("Refresh /models"));
    assert_eq!(app.drafts["a"].text, "unfinished!");
    assert!(wire(&mut app).is_empty());
    key(&mut app, KeyCode::Esc);
    assert!(app.notice.is_empty());
}

#[test]
fn rejected_account_switch_blocks_late_paste_and_enter_until_composer_escape() {
    let mut app = app();
    let mut home = bound("a");
    if let Response::State { account, .. } = &mut home {
        *account = Some("home".into());
    }
    app.receive(home);
    enter(&mut app, "/accounts");
    app.receive(accounts());
    key(&mut app, KeyCode::Down);
    key(&mut app, KeyCode::Enter);
    app.receive(models());
    key(&mut app, KeyCode::Enter);
    assert!(matches!(
        app.requests().last(),
        Some(Request::Select { account, .. }) if account == "work"
    ));
    app.receive(Response::Error {
        message: "Model unavailable".into(),
    });
    app.receive(Response::Paste {
        text: "/inspect work files".into(),
    });
    key(&mut app, KeyCode::Enter);
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"dirty","dirty":true}"#, r#"{"type":"pasted"}"#]
    );
    assert_eq!(app.drafts["a"].text, "/inspect work files");
    assert!(screen(&mut app, 39, 12).contains("Esc resume sending"));
    // Esc inside a picker only closes that picker.
    ctrl(&mut app, 'p');
    key(&mut app, KeyCode::Esc);
    key(&mut app, KeyCode::Enter);
    assert!(wire(&mut app).is_empty());
    key(&mut app, KeyCode::Esc);
    ctrl(&mut app, 'u');
    enter(&mut app, "home question");
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"send","session":"a","text":"home question"}"#]
    );
}

#[test]
fn only_a_requested_switch_snapshot_resumes_sending_after_rejection() {
    let mut app = app();
    enter(&mut app, "/new");
    assert_eq!(wire(&mut app), [r#"{"type":"new"}"#]);
    app.receive(Response::Error {
        message: "Could not create session".into(),
    });
    app.receive(state("a", vec![]));
    enter(&mut app, "in flight");
    assert_eq!(wire(&mut app), [r#"{"type":"dirty","dirty":true}"#]);
    ctrl(&mut app, 'x');
    key(&mut app, KeyCode::Char('l'));
    key(&mut app, KeyCode::Down);
    key(&mut app, KeyCode::Enter);
    assert_eq!(wire(&mut app), [r#"{"type":"open","session":"b"}"#]);
    enter(&mut app, "after retry");
    assert!(wire(&mut app).is_empty());
    app.receive(state("b", vec![]));
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"send","session":"b","text":"after retry"}"#]
    );
    assert_eq!(app.drafts["a"].text, "in flight");
}

#[test]
fn discovery_errors_do_not_block_the_current_session() {
    for command in ["/accounts", "/models"] {
        let mut app = app();
        app.receive(bound("a"));
        enter(&mut app, command);
        assert!(matches!(
            app.requests().next(),
            Some(Request::Accounts | Request::Models { .. })
        ));
        app.receive(Response::Error {
            message: "Discovery failed".into(),
        });
        enter(&mut app, "still here");
        assert_eq!(
            wire(&mut app),
            [
                r#"{"type":"send","session":"a","text":"still here"}"#,
                r#"{"type":"dirty","dirty":true}"#
            ]
        );
    }
}

#[test]
fn model_selection_waits_for_its_snapshot_and_preserves_each_sessions_input() {
    let mut app = app();
    app.receive(state("a", vec![message(1, "demo only")]));
    app.input(Event::Paste("demo draft".into()));
    let _ = wire(&mut app);
    ctrl(&mut app, 'x');
    key(&mut app, KeyCode::Char('m'));
    assert_eq!(wire(&mut app), [r#"{"type":"accounts"}"#]);
    app.receive(accounts());
    key(&mut app, KeyCode::Down);
    key(&mut app, KeyCode::Enter);
    assert_eq!(wire(&mut app), [r#"{"type":"models","account":"work"}"#]);
    app.receive(models());
    let view = screen(&mut app, 39, 18);
    assert!(view.contains("start new session") && view.contains("Beta Reasoning"));
    key(&mut app, KeyCode::Down);
    key(&mut app, KeyCode::Enter);
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"select","session":"a","account":"work","model":"beta","effort":"medium","supportedEfforts":["low","medium","high","xhigh"],"defaultEffort":"medium"}"#]
    );
    app.receive(Response::Paste {
        text: "new draft".into(),
    });
    assert!(wire(&mut app).is_empty());
    app.receive(bound("b"));
    assert_eq!(wire(&mut app), [r#"{"type":"pasted"}"#]);
    assert_eq!(app.drafts["a"].text, "demo draft");
    assert_eq!(app.drafts["b"].text, "new draft");
    ctrl(&mut app, 'u');
    enter(&mut app, "/models");
    assert_eq!(wire(&mut app), [r#"{"type":"models","account":"work"}"#]);
    app.receive(models());
    assert_eq!(app.selected, 1);
    key(&mut app, KeyCode::Esc);
    enter(&mut app, "/usage");
    enter(&mut app, "/new");
    app.receive(bound("a"));
    ctrl(&mut app, 'u');
    enter(&mut app, "/demo");
    assert_eq!(
        wire(&mut app),
        [
            r#"{"type":"usage"}"#,
            r#"{"type":"new"}"#,
            r#"{"type":"demo"}"#,
            r#"{"type":"dirty","dirty":false}"#
        ]
    );
}

#[test]
fn inspect_only_sends_a_question_in_a_bound_session() {
    let mut app = app();
    for unknown in [
        "/inspect hello",
        "/unknown",
        " /models x",
        "/inspect",
        "/inspect   \n",
    ] {
        enter(&mut app, unknown);
        assert!(!app.notice.is_empty());
        assert_eq!(app.drafts["a"].text, unknown);
        assert!(app.requests().all(|r| !matches!(r, Request::Send { .. })));
        ctrl(&mut app, 'u');
    }
    app.receive(bound("a"));
    for unknown in ["/inspect ", "/inspection hi", "/nonsense"] {
        enter(&mut app, unknown);
        assert!(wire(&mut app).is_empty());
        ctrl(&mut app, 'u');
    }
    enter(&mut app, "/inspect list files");
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"send","session":"a","text":"/inspect list files"}"#]
    );
}

#[test]
fn narrow_binding_and_transcript_use_display_names_and_readable_notices() {
    let mut app = app();
    app.receive(serde_json::from_str(r#"{
        "type":"state","worktree":"project · main","active":"a","theme":"black",
        "account":"work","model":"internal","modelName":"Beta Reasoning",
        "sessions":[{"id":"a","title":"First steps","busy":true}],"more":false,
        "messages":[
          {"id":1,"run":"r","seq":0,"role":"assistant","text":"First","model":null,"status":"complete"},
          {"id":2,"run":"q","seq":0,"role":"assistant","text":"Next","model":"Alpha\u001b\u202e","status":"streaming"}
        ]
    }"#).unwrap());
    assert_eq!(app.theme, Theme::Black);
    for w in [39, 42, 49, 55, 90] {
        let view = screen(&mut app, w, 20);
        for label in [
            "Beta Reasoning",
            "Using ChatGPT plan",
            "/usage",
            "Local demo",
            "Alpha  streaming",
        ] {
            assert!(view.contains(label), "{view}");
        }
        assert!(!view.contains("internal") && !view.contains(['\x1b', '\u{202e}']));
    }
    app.receive(serde_json::from_str(r#"{"type":"delta","session":"a","id":2,"run":"q","seq":1,"text":"","status":"interrupted"}"#).unwrap());
    app.receive(serde_json::from_str(r#"{"type":"notice","message":"ChatGPT usage limit. /usage to manage, then /models to resume."}"#).unwrap());
    let view = screen(&mut app, 39, 22);
    assert!(view.contains("interrupted") && view.contains("resume."));
    app.receive(Response::Notice {
        message: format!("Beginning\n{}Last line\u{1b}", "one two three ".repeat(50)),
    });
    assert!(screen(&mut app, 39, 10).contains("Beginning"));
    for _ in 0..30 {
        key(&mut app, KeyCode::PageDown);
    }
    let view = screen(&mut app, 39, 10);
    assert!(view.contains("Last line") && !view.contains('\x1b'));
    assert!(wire(&mut app).is_empty());
}

#[test]
fn narrow_welcome_and_palette_have_unbroken_accents_and_room_for_selection() {
    let mut app = app();
    app.sessions[0].title = "New session".into();
    app.worktree = "partyVibeIDE · main".into();
    for (w, h) in [(39, 17), (42, 26), (55, 32), (82, 24)] {
        let view = screen(&mut app, w, h);
        for text in [
            "New session",
            "partyVibeIDE · main",
            "/connect",
            "Simulated replies",
        ] {
            assert!(view.contains(text), "{view}");
        }
        let mut terminal = Terminal::new(TestBackend::new(w, h)).unwrap();
        terminal.draw(|frame| ui::draw(frame, &mut app)).unwrap();
        let buffer = terminal.backend().buffer();
        let top = view
            .lines()
            .position(|line| line.contains("Write a message"))
            .unwrap() as u16
            - 1;
        for y in top..top + 4 {
            assert_eq!(buffer[(1, y)].symbol(), " ");
            assert_eq!(buffer[(1, y)].bg, app.theme.palette().primary);
            assert_eq!(buffer[(2, y)].bg, app.theme.palette().raised);
        }
    }
    ctrl(&mut app, 'p');
    for (w, h) in [(39, 8), (39, 12), (39, 24), (55, 16)] {
        let view = screen(&mut app, w, h);
        assert!(
            view.contains("› /sessions") && view.contains("/stop"),
            "{view}"
        );
    }
}

#[test]
fn draft_word_navigation_selection_replace_and_copy() {
    let mut app = app();
    app.input(Event::Paste("hello world, foo_bar!".into()));
    // Ctrl+Left jumps over punctuation then word
    app.input(Event::Key(KeyEvent::new(KeyCode::Left, KeyModifiers::CONTROL)));
    app.input(Event::Key(KeyEvent::new(KeyCode::Left, KeyModifiers::CONTROL)));
    // Ctrl+Shift+Right selects "foo_bar"
    app.input(Event::Key(KeyEvent::new(
        KeyCode::Right,
        KeyModifiers::CONTROL | KeyModifiers::SHIFT,
    )));
    assert_eq!(app.drafts["a"].selected_text(), Some("foo_bar"));

    // Ctrl+Shift+C emits Request::Copy
    app.input(Event::Key(KeyEvent::new(
        KeyCode::Char('C'),
        KeyModifiers::CONTROL | KeyModifiers::SHIFT,
    )));
    let reqs = wire(&mut app);
    assert!(
        reqs.iter()
            .any(|v| v.contains(r#""type":"copy""#) && v.contains(r#""text":"foo_bar""#)),
        "{reqs:?}"
    );

    // Typing replaces the selected text
    app.input(Event::Paste("baz".into()));
    assert_eq!(app.drafts["a"].text, "hello world, baz!");
    assert_eq!(app.drafts["a"].selection(), None);

    // Shift+Left selects "!" and Backspace deletes it
    app.input(Event::Key(KeyEvent::new(KeyCode::Right, KeyModifiers::NONE)));
    app.input(Event::Key(KeyEvent::new(KeyCode::Left, KeyModifiers::SHIFT)));
    assert_eq!(app.drafts["a"].selected_text(), Some("!"));
    key(&mut app, KeyCode::Backspace);
    assert_eq!(app.drafts["a"].text, "hello world, baz");

    // Esc clears selection without sending Cancel
    app.input(Event::Key(KeyEvent::new(
        KeyCode::Left,
        KeyModifiers::CONTROL | KeyModifiers::SHIFT,
    )));
    assert_eq!(app.drafts["a"].selected_text(), Some("baz"));
    key(&mut app, KeyCode::Esc);
    assert_eq!(app.drafts["a"].selection(), None);
    assert!(wire(&mut app).is_empty());
}

#[test]
fn conpty_decodes_modified_arrow_and_copy_csi_sequences() {
    let mut dec = crate::conpty::Decoder::default();
    let feed = |dec: &mut crate::conpty::Decoder, s: &str| -> Option<Event> {
        let mut last = None;
        for u in s.encode_utf16() {
            if let Some(ev) = dec.unit(true, u) {
                last = Some(ev);
            }
        }
        last
    };
    assert_eq!(
        feed(&mut dec, "\x1b[1;5C"),
        Some(Event::Key(KeyEvent::new(KeyCode::Right, KeyModifiers::CONTROL)))
    );
    assert_eq!(
        feed(&mut dec, "\x1b[1;5D"),
        Some(Event::Key(KeyEvent::new(KeyCode::Left, KeyModifiers::CONTROL)))
    );
    assert_eq!(
        feed(&mut dec, "\x1b[1;6C"),
        Some(Event::Key(KeyEvent::new(
            KeyCode::Right,
            KeyModifiers::CONTROL | KeyModifiers::SHIFT
        )))
    );
    assert_eq!(
        feed(&mut dec, "\x1b[1;2A"),
        Some(Event::Key(KeyEvent::new(KeyCode::Up, KeyModifiers::SHIFT)))
    );
    assert_eq!(
        feed(&mut dec, "\x1b[2;5~"),
        Some(Event::Key(KeyEvent::new(KeyCode::Insert, KeyModifiers::CONTROL)))
    );
    assert_eq!(
        feed(&mut dec, "\x1b[67;6u"),
        Some(Event::Key(KeyEvent::new(
            KeyCode::Char('C'),
            KeyModifiers::CONTROL | KeyModifiers::SHIFT
        )))
    );
}

#[test]
fn structured_tool_events_and_scroll_pinning_during_streaming() {
    let mut app = app();
    app.receive(Response::State {
        worktree: "sandbox".into(),
        active: "a".into(),
        sessions: vec![Session {
            id: "a".into(),
            title: "Session a".into(),
            busy: true,
        }],
        messages: vec![
            message(1, "line 1\nline 2\nline 3\nline 4\nline 5\nline 6"),
            Message {
                id: 2,
                run: "run-2".into(),
                seq: 0,
                role: Role::Assistant,
                status: Status::Streaming,
                model: Some("Claude".into()),
                text: "Working...".into(),
                tools: vec![],
                attachments: vec![],
            },
        ],
        more: false,
        accepted: None,
        theme: Theme::LucentOrange,
        account: Some("cli:claude".into()),
        model: Some("default".into()),
        model_name: Some("Claude".into()),
        effort: None,
        supported_efforts: vec![],
    });

    app.receive(Response::Tool {
        session: "a".into(),
        id: 2,
        run: "run-2".into(),
        tool: crate::protocol::ToolCall {
            call_id: "c1".into(),
            name: "bash".into(),
            summary: "npm test".into(),
            status: crate::protocol::ToolStatus::Running,
            output: String::new(),
            truncated: false,
            duration_ms: None,
        },
    });
    let live = screen(&mut app, 70, 14);
    assert!(live.contains("bash"), "{live}");
    assert!(live.contains("npm test"), "{live}");

    // Scroll up: position stays pinned while new deltas arrive, footer shows indicator
    key(&mut app, KeyCode::PageUp);
    assert!(!app.history.following());
    let pinned_view = screen(&mut app, 70, 14);
    assert!(pinned_view.contains("↑ history"), "{pinned_view}");
    assert!(pinned_view.contains("line 1"), "{pinned_view}");

    app.receive(Response::Delta {
        session: "a".into(),
        id: 2,
        run: "run-2".into(),
        seq: 1,
        text: "\nmore streamed tokens\nmore lines".into(),
        status: Status::Streaming,
    });
    let still_pinned = screen(&mut app, 70, 14);
    assert!(still_pinned.contains("line 1"), "{still_pinned}");

    // End returns to live tail
    key(&mut app, KeyCode::End);
    assert!(app.history.following());
}

#[test]
fn tool_calls_collapse_by_default_and_toggle_with_ctrl_o() {
    let mut app = app();
    app.receive(Response::State {
        worktree: "sandbox".into(),
        active: "a".into(),
        sessions: vec![Session {
            id: "a".into(),
            title: "Session a".into(),
            busy: false,
        }],
        messages: vec![Message {
            id: 1,
            run: "run-1".into(),
            seq: 1,
            role: Role::Assistant,
            status: Status::Complete,
            model: Some("Claude".into()),
            text: "Summary answer".into(),
            attachments: vec![],
            tools: vec![
                crate::protocol::ToolCall {
                    call_id: "t1".into(),
                    name: "read_file".into(),
                    summary: "src/main.rs".into(),
                    status: crate::protocol::ToolStatus::Done,
                    output: "fn main() {}".into(),
                    truncated: false,
                    duration_ms: Some(40),
                },
                crate::protocol::ToolCall {
                    call_id: "t2".into(),
                    name: "bash".into(),
                    summary: "cargo test".into(),
                    status: crate::protocol::ToolStatus::Error,
                    output: "assertion failed\u{001b}[31m".into(),
                    truncated: false,
                    duration_ms: Some(1200),
                },
            ],
        }],
        more: false,
        accepted: None,
        theme: Theme::LucentOrange,
        account: Some("cli:claude".into()),
        model: Some("default".into()),
        model_name: Some("Claude".into()),
        effort: None,
        supported_efforts: vec![],
    });

    // Collapsed by default: compact summary with error count and exact hint
    assert!(!app.history.tools_expanded());
    let collapsed = screen(&mut app, 80, 18);
    assert!(collapsed.contains("1 done, 1 error"), "{collapsed}");
    assert!(collapsed.contains("ctrl + o to expand"), "{collapsed}");
    assert!(!collapsed.contains("fn main() {}"), "{collapsed}");
    assert!(collapsed.contains("Summary answer"), "{collapsed}");

    // Ctrl+O expands full tool log (and strips ANSI escapes)
    ctrl(&mut app, 'o');
    assert!(app.history.tools_expanded());
    let expanded = screen(&mut app, 80, 22);
    assert!(expanded.contains("read_file"), "{expanded}");
    assert!(expanded.contains("fn main() {}"), "{expanded}");
    assert!(expanded.contains("assertion failed"), "{expanded}");
    assert!(!expanded.contains('\x1b'), "{expanded}");
    assert!(expanded.contains("ctrl + o to collapse"), "{expanded}");

    // Ctrl+O again collapses back
    ctrl(&mut app, 'o');
    assert!(!app.history.tools_expanded());
}

#[test]
fn cli_provider_commands_palette_forwarding_and_binding() {
    let mut app = app();
    app.receive(Response::State {
        worktree: "sandbox".into(),
        active: "a".into(),
        sessions: vec![Session {
            id: "a".into(),
            title: "Session a".into(),
            busy: false,
        }],
        messages: vec![],
        more: false,
        accepted: None,
        theme: Theme::LucentOrange,
        account: Some("cli:agy".into()),
        model: Some("default".into()),
        model_name: Some("Antigravity".into()),
        effort: None,
        supported_efforts: vec![],
    });
    // Switching to CLI account requests provider commands
    let reqs = wire(&mut app);
    assert!(reqs.iter().any(|r| r.contains(r#""type":"commands""#)), "{reqs:?}");

    // Binding shows Antigravity CLI, never ChatGPT plan
    let view = screen(&mut app, 70, 18);
    assert!(view.contains("Antigravity CLI"), "{view}");
    assert!(!view.contains("Using ChatGPT plan"), "{view}");

    // Receiving provider commands populates palette
    app.receive(Response::Commands {
        account: "cli:agy".into(),
        commands: vec![
            crate::protocol::ProviderCommand {
                name: "/grill-me".into(),
                description: "Interactive design interview".into(),
                source: "agy".into(),
            },
            crate::protocol::ProviderCommand {
                name: "/plan".into(),
                description: "Step-by-step planning".into(),
                source: "agy".into(),
            },
        ],
    });
    ctrl(&mut app, 'p');
    app.input(Event::Key(KeyEvent::new(KeyCode::Char('g'), KeyModifiers::NONE)));
    let palette_view = screen(&mut app, 70, 18);
    assert!(palette_view.contains("/grill-me"), "{palette_view}");
    assert!(palette_view.contains("[agy]"), "{palette_view}");

    // Selecting provider command from palette sends it directly to provider
    key(&mut app, KeyCode::Enter);
    let sent = wire(&mut app);
    assert!(
        sent.iter()
            .any(|r| r.contains(r#""type":"send""#) && r.contains(r#""text":"/grill-me""#)),
        "{sent:?}"
    );

    // Clear pending and verify unknown slash command is forwarded for CLI provider
    app.receive(Response::State {
        worktree: "sandbox".into(),
        active: "a".into(),
        sessions: vec![Session {
            id: "a".into(),
            title: "Session a".into(),
            busy: false,
        }],
        messages: vec![],
        more: false,
        accepted: Some("a".into()),
        theme: Theme::LucentOrange,
        account: Some("cli:agy".into()),
        model: Some("default".into()),
        model_name: Some("Antigravity".into()),
        effort: None,
        supported_efforts: vec![],
    });
    app.input(Event::Paste("/custom-skill arg1".into()));
    key(&mut app, KeyCode::Enter);
    let forwarded = wire(&mut app);
    assert!(
        forwarded
            .iter()
            .any(|r| r.contains(r#""type":"send""#) && r.contains(r#""text":"/custom-skill arg1""#)),
        "{forwarded:?}"
    );
}

fn cli_accounts() -> Response {
    Response::Accounts {
        accounts: vec![
            Account {
                id: "cli:agy".into(),
                label: "Antigravity (agy)".into(),
                status: AccountStatus::Ready,
            },
            Account {
                id: "cli:claude".into(),
                label: "Claude Code (claude)".into(),
                status: AccountStatus::Ready,
            },
            Account {
                id: "cli:codex".into(),
                label: "Codex (codex)".into(),
                status: AccountStatus::Disabled,
            },
            Account {
                id: "work".into(),
                label: "Day job".into(),
                status: AccountStatus::Ready,
            },
        ],
    }
}

fn claude_models() -> Response {
    Response::Models {
        account: "cli:claude".into(),
        label: "Claude Code".into(),
        models: vec![
            Model {
                slug: "default".into(),
                name: "Claude Code (default)".into(),
                efforts: vec!["low".into(), "medium".into(), "high".into(), "xhigh".into()],
                default_effort: Some("medium".into()),
            },
            Model {
                slug: "claude-sonnet-4-5".into(),
                name: "Claude Sonnet 4.5".into(),
                efforts: vec!["low".into(), "medium".into(), "high".into()],
                default_effort: Some("medium".into()),
            },
            Model {
                slug: "claude-opus-4-1".into(),
                name: "Claude Opus 4.1".into(),
                efforts: vec![],
                default_effort: None,
            },
        ],
    }
}

#[test]
fn provider_command_supports_flags_shorthands_fuzzy_models_and_errors() {
    let mut app = app();

    // Full 3-arg form with -- prefixes
    enter(&mut app, "/provider --claude --sonnet --high");
    assert_eq!(wire(&mut app), [r#"{"type":"accounts"}"#]);
    app.receive(cli_accounts());
    assert_eq!(wire(&mut app), [r#"{"type":"models","account":"cli:claude"}"#]);
    app.receive(claude_models());
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"select","session":"a","account":"cli:claude","model":"claude-sonnet-4-5","effort":"high","supportedEfforts":["low","medium","high"],"defaultEffort":"medium"}"#]
    );
    app.receive(state("a", vec![]));

    // 1-arg form defaults model to default and uses its defaultEffort (medium)
    enter(&mut app, "/provider --claude");
    assert_eq!(wire(&mut app), [r#"{"type":"accounts"}"#]);
    app.receive(cli_accounts());
    assert_eq!(wire(&mut app), [r#"{"type":"models","account":"cli:claude"}"#]);
    app.receive(claude_models());
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"select","session":"a","account":"cli:claude","model":"default","effort":"medium","supportedEfforts":["low","medium","high","xhigh"],"defaultEffort":"medium"}"#]
    );
    app.receive(state("a", vec![]));

    // 2-arg shorthand: /provider --claude --xhigh resolves default model + xhigh effort
    enter(&mut app, "/provider --claude --xhigh");
    assert_eq!(wire(&mut app), [r#"{"type":"accounts"}"#]);
    app.receive(cli_accounts());
    assert_eq!(wire(&mut app), [r#"{"type":"models","account":"cli:claude"}"#]);
    app.receive(claude_models());
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"select","session":"a","account":"cli:claude","model":"default","effort":"xhigh","supportedEfforts":["low","medium","high","xhigh"],"defaultEffort":"medium"}"#]
    );
    app.receive(state("a", vec![]));

    // Plain positional args without -- and chatgpt alias
    enter(&mut app, "/provider chatgpt beta low");
    assert_eq!(wire(&mut app), [r#"{"type":"accounts"}"#]);
    app.receive(cli_accounts());
    assert_eq!(wire(&mut app), [r#"{"type":"models","account":"work"}"#]);
    app.receive(models());
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"select","session":"a","account":"work","model":"beta","effort":"low","supportedEfforts":["low","medium","high","xhigh"],"defaultEffort":"medium"}"#]
    );
    app.receive(state("a", vec![]));

    // Disabled CLI provider produces clear notice
    enter(&mut app, "/provider --codex");
    let _ = wire(&mut app);
    app.receive(cli_accounts());
    assert!(app.notice.contains("not installed"), "{}", app.notice);
    assert!(wire(&mut app).is_empty());

    // Unsupported effort for the chosen model is rejected after model catalog arrives
    enter(&mut app, "/provider --claude --sonnet --turbo");
    let _ = wire(&mut app);
    app.receive(cli_accounts());
    let _ = wire(&mut app);
    app.receive(claude_models());
    assert!(app.notice.contains("Invalid effort"), "{}", app.notice);
    assert!(wire(&mut app).is_empty());

    // Model without efforts rejects explicit effort
    enter(&mut app, "/provider --claude --opus --high");
    let _ = wire(&mut app);
    app.receive(cli_accounts());
    let _ = wire(&mut app);
    app.receive(claude_models());
    assert!(app.notice.contains("does not support reasoning effort"), "{}", app.notice);
    assert!(wire(&mut app).is_empty());

    // Unknown model produces clear notice
    enter(&mut app, "/provider --claude --nonexistent");
    let _ = wire(&mut app);
    app.receive(cli_accounts());
    let _ = wire(&mut app);
    app.receive(claude_models());
    assert!(app.notice.contains("Unknown model"), "{}", app.notice);
    assert!(wire(&mut app).is_empty());
}

#[test]
fn provider_without_args_opens_interactive_flow_and_resets_effort_to_medium() {
    let mut app = app();
    app.receive(bound("a"));

    enter(&mut app, "/provider");
    assert_eq!(wire(&mut app), [r#"{"type":"accounts"}"#]);
    app.receive(cli_accounts());
    assert!(app.panel == Some(Panel::Accounts));
    key(&mut app, KeyCode::Home); // cli:agy (index 0)
    key(&mut app, KeyCode::Down); // cli:claude (index 1)
    key(&mut app, KeyCode::Enter);
    assert_eq!(wire(&mut app), [r#"{"type":"models","account":"cli:claude"}"#]);
    app.receive(claude_models());
    assert!(app.panel == Some(Panel::Models));
    key(&mut app, KeyCode::Down); // claude-sonnet-4-5
    key(&mut app, KeyCode::Enter);
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"select","session":"a","account":"cli:claude","model":"claude-sonnet-4-5","effort":"medium","supportedEfforts":["low","medium","high"],"defaultEffort":"medium"}"#]
    );
}

#[test]
fn effort_command_picker_shortcut_and_status_line() {
    let mut app = app();

    // Local demo rejects /effort with notice
    enter(&mut app, "/effort high");
    assert!(app.notice.contains("/provider"), "{}", app.notice);
    assert!(wire(&mut app).is_empty());

    // Bind to a provider with dynamic per-model supported_efforts (e.g. only high and max)
    app.receive(Response::State {
        worktree: "sandbox".into(),
        active: "a".into(),
        sessions: vec![Session {
            id: "a".into(),
            title: "Session a".into(),
            busy: false,
        }],
        messages: vec![],
        more: false,
        accepted: None,
        theme: Theme::LucentOrange,
        account: Some("cli:opencode".into()),
        model: Some("opencode-go/deepseek-flash".into()),
        model_name: Some("DeepSeek Flash".into()),
        effort: Some("high".into()),
        supported_efforts: vec!["high".into(), "max".into()],
    });
    let _ = wire(&mut app);
    let view = screen(&mut app, 70, 18);
    assert!(view.contains("DeepSeek Flash · high"), "{view}");

    // Unsupported effort (medium) is rejected when not in supported_efforts
    enter(&mut app, "/effort medium");
    assert!(app.notice.contains("Invalid effort"), "{}", app.notice);
    assert!(wire(&mut app).is_empty());

    // Direct /effort with -- prefix for a supported effort
    enter(&mut app, "/effort --max");
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"effort","session":"a","effort":"max"}"#]
    );
    app.receive(Response::State {
        worktree: "sandbox".into(),
        active: "a".into(),
        sessions: vec![Session {
            id: "a".into(),
            title: "Session a".into(),
            busy: false,
        }],
        messages: vec![],
        more: false,
        accepted: None,
        theme: Theme::LucentOrange,
        account: Some("cli:opencode".into()),
        model: Some("opencode-go/deepseek-flash".into()),
        model_name: Some("DeepSeek Flash".into()),
        effort: Some("max".into()),
        supported_efforts: vec!["high".into(), "max".into()],
    });

    // Ctrl+X E opens effort picker showing ONLY supported_efforts (high, max) focused on max (index 1)
    ctrl(&mut app, 'x');
    key(&mut app, KeyCode::Char('e'));
    assert!(app.panel == Some(Panel::Effort));
    assert_eq!(app.selected, 1);
    let picker_view = screen(&mut app, 70, 18);
    assert!(picker_view.contains("Reasoning effort"), "{picker_view}");
    assert!(picker_view.contains("max"), "{picker_view}");
    assert!(!picker_view.contains("medium"), "{picker_view}");
    key(&mut app, KeyCode::Home); // high = index 0
    key(&mut app, KeyCode::Enter);
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"effort","session":"a","effort":"high"}"#]
    );

    // Model with no supported_efforts hides effort from status line and blocks /effort picker
    app.receive(Response::State {
        worktree: "sandbox".into(),
        active: "a".into(),
        sessions: vec![Session {
            id: "a".into(),
            title: "Session a".into(),
            busy: false,
        }],
        messages: vec![],
        more: false,
        accepted: None,
        theme: Theme::LucentOrange,
        account: Some("cli:grok".into()),
        model: Some("grok-4.7".into()),
        model_name: Some("Grok 4.7".into()),
        effort: None,
        supported_efforts: vec![],
    });
    let no_effort_view = screen(&mut app, 70, 18);
    assert!(no_effort_view.contains("Grok 4.7"), "{no_effort_view}");
    assert!(!no_effort_view.contains("Grok 4.7 ·"), "{no_effort_view}");
    enter(&mut app, "/effort");
    assert!(app.panel.is_none());
    assert!(app.notice.contains("does not support reasoning effort"), "{}", app.notice);
}

#[test]
fn attach_detach_chips_send_and_history_rendering() {
    let mut app = app();

    // /attach with path sends Request::Attach { path: Some(...) }
    enter(&mut app, "/attach src/main.rs");
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"attach","path":"src/main.rs"}"#]
    );

    // /attach without path opens file picker (path omitted)
    enter(&mut app, "/attach");
    assert_eq!(wire(&mut app), [r#"{"type":"attach"}"#]);

    // Receive attached files from desktop
    let att1 = Attachment {
        id: "att-1".into(),
        name: "spec.pdf".into(),
        size: 2048,
        mime: "application/pdf".into(),
    };
    let att2 = Attachment {
        id: "att-2".into(),
        name: "app.ts".into(),
        size: 512,
        mime: "text/typescript".into(),
    };
    app.receive(Response::Attached {
        attachments: vec![att1.clone(), att2.clone()],
    });
    assert_eq!(app.active_attachments().len(), 2);
    // Attachments mark session dirty
    assert_eq!(wire(&mut app), [r#"{"type":"dirty","dirty":true}"#]);

    // Composer renders chips
    let view = screen(&mut app, 76, 18);
    assert!(view.contains("spec.pdf"), "{view}");
    assert!(view.contains("app.ts"), "{view}");

    // /detach 1 removes first attachment
    enter(&mut app, "/detach 1");
    assert_eq!(app.active_attachments().len(), 1);
    assert_eq!(app.active_attachments()[0].id, "att-2");

    // Sending with empty text and an attachment succeeds
    key(&mut app, KeyCode::Enter);
    let sent = wire(&mut app);
    assert_eq!(sent.len(), 1);
    assert!(sent[0].contains(r#""type":"send""#), "{}", sent[0]);
    assert!(sent[0].contains(r#""id":"att-2""#), "{}", sent[0]);

    // Accepted state clears draft attachments and renders attachment in history
    let mut user_msg = message(1, "");
    user_msg.role = Role::User;
    user_msg.attachments = vec![att2.clone()];
    app.receive(Response::State {
        worktree: "sandbox".into(),
        active: "a".into(),
        sessions: vec![Session {
            id: "a".into(),
            title: "app.ts".into(),
            busy: false,
        }],
        messages: vec![user_msg],
        more: false,
        accepted: Some("a".into()),
        theme: Theme::LucentOrange,
        account: None,
        model: None,
        model_name: None,
        effort: None,
        supported_efforts: vec![],
    });
    assert!(app.active_attachments().is_empty());
    let history_view = screen(&mut app, 76, 18);
    assert!(history_view.contains("app.ts"), "{history_view}");
}

#[test]
fn markdown_rendering_strips_raw_syntax_and_sanitizes_control_chars() {
    let md = "\
# Heading One\n\
\n\
Paragraph with **bold**, *italic*, ~~strike~~, `inline_code`, and [Docs](https://example.com/docs).\n\
\n\
- [x] Done task\n\
- [ ] Pending task\n\
\n\
> Quoted text\x1b[31m safe\n\
\n\
```rust\n\
fn main() { println!(\"hello\"); }\n\
```\n\
\n\
| Key | Val |\n\
| --- | --- |\n\
| foo | bar |\n\
";
    let mut app = app();
    let mut msg = message(1, md);
    msg.role = Role::Assistant;
    app.receive(Response::State {
        worktree: "sandbox".into(),
        active: "a".into(),
        sessions: vec![Session {
            id: "a".into(),
            title: "Session a".into(),
            busy: false,
        }],
        messages: vec![msg],
        more: false,
        accepted: None,
        theme: Theme::LucentOrange,
        account: None,
        model: Some("gpt-5".into()),
        model_name: Some("GPT-5".into()),
        effort: None,
        supported_efforts: vec![],
    });

    let view = screen(&mut app, 80, 34);
    assert!(view.contains("Heading One"), "{view}");
    assert!(!view.contains("# Heading"), "{view}");
    assert!(view.contains("bold"), "{view}");
    assert!(!view.contains("**bold**"), "{view}");
    assert!(view.contains("inline_code"), "{view}");
    assert!(!view.contains("`inline_code`"), "{view}");
    assert!(view.contains("Docs"), "{view}");
    assert!(!view.contains("[Docs]("), "{view}");
    assert!(view.contains("☑ Done task"), "{view}");
    assert!(view.contains("☐ Pending task"), "{view}");
    assert!(view.contains("│ Quoted text"), "{view}");
    assert!(!view.contains('\x1b'), "{view}");
    assert!(view.contains("rust"), "{view}");
    assert!(view.contains("fn main()"), "{view}");
    assert!(view.contains("foo"), "{view}");
    assert!(view.contains("bar"), "{view}");
}

#[test]
fn markdown_links_support_hover_click_and_reject_unsafe_schemes() {
    let mut app = app();
    let mut msg = message(
        1,
        "Visit [PartyVibe](https://example.com/pv) or [bad](javascript:alert(1)).",
    );
    msg.role = Role::Assistant;
    app.receive(Response::State {
        worktree: "sandbox".into(),
        active: "a".into(),
        sessions: vec![Session {
            id: "a".into(),
            title: "Session a".into(),
            busy: false,
        }],
        messages: vec![msg],
        more: false,
        accepted: None,
        theme: Theme::LucentOrange,
        account: None,
        model: None,
        model_name: None,
        effort: None,
        supported_efforts: vec![],
    });

    let _ = screen(&mut app, 80, 18);
    assert_eq!(app.link_hits.len(), 1, "{:?}", app.link_hits);
    let hit = app.link_hits[0].clone();
    assert_eq!(hit.url, "https://example.com/pv");

    // Hovering over the link displays URL in footer
    app.input(Event::Mouse(crossterm::event::MouseEvent {
        kind: crossterm::event::MouseEventKind::Moved,
        column: hit.start_col,
        row: hit.row,
        modifiers: KeyModifiers::NONE,
    }));
    assert_eq!(app.hovered_link.as_deref(), Some("https://example.com/pv"));
    let hovered_view = screen(&mut app, 80, 18);
    assert!(hovered_view.contains("https://example.com/pv"), "{hovered_view}");

    // Clicking the link emits Request::OpenLink
    app.input(Event::Mouse(crossterm::event::MouseEvent {
        kind: crossterm::event::MouseEventKind::Down(crossterm::event::MouseButton::Left),
        column: hit.start_col,
        row: hit.row,
        modifiers: KeyModifiers::NONE,
    }));
    let reqs = wire(&mut app);
    assert!(
        reqs.iter()
            .any(|r| r == r#"{"type":"openlink","url":"https://example.com/pv"}"#),
        "{reqs:?}"
    );
}

#[test]
fn conpty_decodes_sgr_mouse_click_move_and_wheel() {
    let mut dec = crate::conpty::Decoder::default();
    let feed = |dec: &mut crate::conpty::Decoder, s: &str| -> Option<Event> {
        let mut last = None;
        for u in s.encode_utf16() {
            if let Some(ev) = dec.unit(true, u) {
                last = Some(ev);
            }
        }
        last
    };
    assert_eq!(
        feed(&mut dec, "\x1b[<0;12;5M"),
        Some(Event::Mouse(crossterm::event::MouseEvent {
            kind: crossterm::event::MouseEventKind::Down(crossterm::event::MouseButton::Left),
            column: 11,
            row: 4,
            modifiers: KeyModifiers::NONE,
        }))
    );
    assert_eq!(
        feed(&mut dec, "\x1b[<35;15;6M"),
        Some(Event::Mouse(crossterm::event::MouseEvent {
            kind: crossterm::event::MouseEventKind::Moved,
            column: 14,
            row: 5,
            modifiers: KeyModifiers::NONE,
        }))
    );
    assert_eq!(
        feed(&mut dec, "\x1b[<64;10;10M"),
        Some(Event::Mouse(crossterm::event::MouseEvent {
            kind: crossterm::event::MouseEventKind::ScrollUp,
            column: 9,
            row: 9,
            modifiers: KeyModifiers::NONE,
        }))
    );
}

#[test]
fn animated_working_indicator_appears_immediately_on_submit_and_cancels_on_esc() {
    let mut app = app();
    enter(&mut app, "hello world");
    let sent = wire(&mut app);
    assert!(sent.iter().any(|r| r.contains(r#""type":"send""#)), "{sent:?}");
    assert!(app.running());

    let frame0 = screen(&mut app, 76, 16);
    assert!(frame0.contains("Thinking…"), "{frame0}");
    assert!(frame0.contains("Esc to interrupt"), "{frame0}");

    app.tick_animation();
    let frame1 = screen(&mut app, 76, 16);
    assert!(frame1.contains("Thinking…"), "{frame1}");
    assert_ne!(frame0, frame1);

    // Pressing Esc cancels and stops the indicator immediately
    key(&mut app, KeyCode::Esc);
    let cancel_reqs = wire(&mut app);
    assert!(
        cancel_reqs
            .iter()
            .any(|r| r == r#"{"type":"cancel","session":"a"}"#),
        "{cancel_reqs:?}"
    );
    assert!(!app.running());
    let after = screen(&mut app, 76, 16);
    assert!(!after.contains("Esc to interrupt"), "{after}");
}

#[test]
fn scroll_avoids_full_clear_and_skips_redraw_when_noop() {
    let scroll_up = Event::Mouse(crossterm::event::MouseEvent {
        kind: crossterm::event::MouseEventKind::ScrollUp,
        column: 5,
        row: 5,
        modifiers: KeyModifiers::NONE,
    });
    let scroll_down = Event::Mouse(crossterm::event::MouseEvent {
        kind: crossterm::event::MouseEventKind::ScrollDown,
        column: 5,
        row: 5,
        modifiers: KeyModifiers::NONE,
    });

    // 1. Empty history: neither ScrollUp nor ScrollDown triggers redraw or clear.
    let mut app = app();
    let _ = app.take_force_clear();
    let _ = screen(&mut app, 60, 12);
    assert!(!app.input(scroll_up.clone()));
    assert!(!app.input(scroll_down.clone()));
    assert!(!app.take_force_clear());

    // 2. Short history that fits in viewport: scroll is a no-op.
    app.receive(Response::State {
        worktree: "sandbox".into(),
        active: "a".into(),
        sessions: vec![Session {
            id: "a".into(),
            title: "Session a".into(),
            busy: false,
        }],
        messages: vec![message(1, "short")],
        more: false,
        accepted: None,
        theme: Theme::LucentOrange,
        account: None,
        model: None,
        model_name: None,
        effort: None,
        supported_efforts: vec![],
    });
    let _ = screen(&mut app, 60, 16);
    assert!(!app.input(scroll_up.clone()));
    assert!(!app.input(scroll_down.clone()));
    assert!(!app.take_force_clear());

    // 3. Long history: active scroll redraws WITHOUT force_clear, and clamps at edges.
    app.receive(Response::State {
        worktree: "sandbox".into(),
        active: "a".into(),
        sessions: vec![Session {
            id: "a".into(),
            title: "Session a".into(),
            busy: false,
        }],
        messages: vec![message(
            1,
            "line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\nline9\nline10\nline11\nline12",
        )],
        more: false,
        accepted: None,
        theme: Theme::LucentOrange,
        account: None,
        model: None,
        model_name: None,
        effort: None,
        supported_efforts: vec![],
    });
    let _ = screen(&mut app, 60, 12);
    assert!(!app.take_force_clear());

    // Already at bottom -> ScrollDown is a no-op.
    assert!(!app.input(scroll_down.clone()));
    // ScrollUp moves -> redraws, but NEVER triggers full terminal clear (ESC[2J).
    assert!(app.input(scroll_up.clone()));
    assert!(!app.take_force_clear());
    // Scroll all the way to the top, then verify extra ScrollUp is a no-op.
    for _ in 0..20 {
        let _ = app.input(scroll_up.clone());
    }
    assert!(!app.input(scroll_up.clone()));
    assert!(!app.take_force_clear());
    // Scroll all the way back down, then verify extra ScrollDown is a no-op.
    for _ in 0..20 {
        let _ = app.input(scroll_down.clone());
    }
    assert!(!app.input(scroll_down.clone()));
    assert!(!app.take_force_clear());

    // 4. Resize still requests a full clear and redraw.
    assert!(app.input(Event::Resize(90, 24)));
    assert!(app.take_force_clear());
}

#[test]
fn mouse_move_only_redraws_when_hovered_link_changes() {
    let mut app = app();
    let mut msg = message(1, "See [Docs](https://example.com/docs)");
    msg.role = Role::Assistant;
    app.receive(Response::State {
        worktree: "sandbox".into(),
        active: "a".into(),
        sessions: vec![Session {
            id: "a".into(),
            title: "Session a".into(),
            busy: false,
        }],
        messages: vec![msg],
        more: false,
        accepted: None,
        theme: Theme::LucentOrange,
        account: None,
        model: None,
        model_name: None,
        effort: None,
        supported_efforts: vec![],
    });
    let _ = screen(&mut app, 80, 18);
    let hit = app.link_hits[0].clone();

    let move_to = |col, row| {
        Event::Mouse(crossterm::event::MouseEvent {
            kind: crossterm::event::MouseEventKind::Moved,
            column: col,
            row,
            modifiers: KeyModifiers::NONE,
        })
    };

    // Moving outside any link does not trigger redraw.
    assert!(!app.input(move_to(0, 0)));
    // Hovering onto the link triggers redraw.
    assert!(app.input(move_to(hit.start_col, hit.row)));
    // Moving within the same link does not trigger redraw.
    assert!(!app.input(move_to(hit.start_col, hit.row)));
    // Moving off the link triggers redraw once, then stays quiet.
    assert!(app.input(move_to(0, 0)));
    assert!(!app.input(move_to(1, 0)));
}

#[test]
fn handoff_slash_commands_emit_handoff_requests() {
    let mut app = app();
    app.input(Event::Paste("/handoff chat".into()));
    key(&mut app, KeyCode::Enter);
    let reqs = wire(&mut app);
    assert!(
        reqs.iter()
            .any(|v| v.contains(r#""type":"handoff""#) && v.contains(r#""target":"chat""#)),
        "{reqs:?}"
    );

    app.input(Event::Paste("/handoff pty".into()));
    key(&mut app, KeyCode::Enter);
    let reqs = wire(&mut app);
    assert!(
        reqs.iter()
            .any(|v| v.contains(r#""type":"handoff""#) && v.contains(r#""target":"pty""#)),
        "{reqs:?}"
    );

    app.input(Event::Paste("/handoff invalid".into()));
    key(&mut app, KeyCode::Enter);
    assert!(wire(&mut app).is_empty());
}

#[test]
fn prompt_history_navigation_with_ctrl_and_alt_arrows_preserves_draft_and_deduplicates() {
    let mut app = app();
    let user_msg = |id: u64, text: &str| Message {
        role: Role::User,
        ..message(id, text)
    };
    app.receive(state(
        "a",
        vec![
            user_msg(1, "first prompt"),
            message(2, "reply 1"),
            user_msg(3, "second prompt"),
            user_msg(4, "second prompt"), // consecutive duplicate should be collapsed
            Message {
                id: 5,
                run: "r2".into(),
                seq: 0,
                role: Role::User,
                status: Status::Complete,
                model: None,
                text: "with file".into(),
                tools: vec![],
                attachments: vec![crate::protocol::Attachment {
                    id: "att-1".into(),
                    name: "shot.png".into(),
                    mime: "image/png".into(),
                    size: 1024,
                }],
            },
        ],
    ));

    // Type an unfinished draft
    app.input(Event::Paste("my unfinished".into()));
    assert_eq!(app.drafts["a"].text, "my unfinished");

    // Ctrl+Up cycles backward and strips attachment display prefix
    app.input(Event::Key(KeyEvent::new(KeyCode::Up, KeyModifiers::CONTROL)));
    assert_eq!(app.drafts["a"].text, "with file");

    // Alt+Up works as macOS-friendly alias
    app.input(Event::Key(KeyEvent::new(KeyCode::Up, KeyModifiers::ALT)));
    assert_eq!(app.drafts["a"].text, "second prompt");

    // Next Ctrl+Up skips consecutive duplicate and reaches "first prompt"
    app.input(Event::Key(KeyEvent::new(KeyCode::Up, KeyModifiers::CONTROL)));
    assert_eq!(app.drafts["a"].text, "first prompt");

    // At oldest entry, extra Ctrl+Up is a no-op
    assert!(!app.input(Event::Key(KeyEvent::new(KeyCode::Up, KeyModifiers::CONTROL))));
    assert_eq!(app.drafts["a"].text, "first prompt");

    // Ctrl+Down steps forward and restores saved draft past newest
    app.input(Event::Key(KeyEvent::new(KeyCode::Down, KeyModifiers::CONTROL)));
    assert_eq!(app.drafts["a"].text, "second prompt");
    app.input(Event::Key(KeyEvent::new(KeyCode::Down, KeyModifiers::ALT)));
    assert_eq!(app.drafts["a"].text, "with file");
    app.input(Event::Key(KeyEvent::new(KeyCode::Down, KeyModifiers::CONTROL)));
    assert_eq!(app.drafts["a"].text, "my unfinished");

    // Editing a recalled prompt exits history mode so Ctrl+Down does not overwrite edits
    app.input(Event::Key(KeyEvent::new(KeyCode::Up, KeyModifiers::CONTROL)));
    assert_eq!(app.drafts["a"].text, "with file");
    key(&mut app, KeyCode::Char('!'));
    assert_eq!(app.drafts["a"].text, "with file!");
    assert!(!app.input(Event::Key(KeyEvent::new(
        KeyCode::Down,
        KeyModifiers::CONTROL
    ))));
    assert_eq!(app.drafts["a"].text, "with file!");

    // Plain Up/Down still moves within multiline text without touching prompt history
    ctrl(&mut app, 'u');
    app.input(Event::Paste("line1\nline2".into()));
    key(&mut app, KeyCode::Up);
    assert_eq!(app.drafts["a"].text, "line1\nline2");
}

#[test]
fn conpty_decodes_ctrl_and_alt_up_down_csi_sequences() {
    let mut dec = crate::conpty::Decoder::default();
    let feed = |dec: &mut crate::conpty::Decoder, s: &str| -> Option<Event> {
        let mut last = None;
        for u in s.encode_utf16() {
            if let Some(ev) = dec.unit(true, u) {
                last = Some(ev);
            }
        }
        last
    };
    assert_eq!(
        feed(&mut dec, "\x1b[1;5A"),
        Some(Event::Key(KeyEvent::new(KeyCode::Up, KeyModifiers::CONTROL)))
    );
    assert_eq!(
        feed(&mut dec, "\x1b[1;5B"),
        Some(Event::Key(KeyEvent::new(KeyCode::Down, KeyModifiers::CONTROL)))
    );
    assert_eq!(
        feed(&mut dec, "\x1b[1;3A"),
        Some(Event::Key(KeyEvent::new(KeyCode::Up, KeyModifiers::ALT)))
    );
    assert_eq!(
        feed(&mut dec, "\x1b[1;3B"),
        Some(Event::Key(KeyEvent::new(KeyCode::Down, KeyModifiers::ALT)))
    );
}

#[test]
fn singular_builtin_slash_aliases_work_for_cli_accounts() {
    let mut app = app();
    let mut s = bound("a");
    if let Response::State { ref mut account, .. } = s {
        *account = Some("cli:opencode".into());
    }
    app.receive(s);
    let _ = wire(&mut app);

    enter(&mut app, "/model");
    assert_eq!(
        wire(&mut app),
        [r#"{"type":"models","account":"cli:opencode"}"#]
    );
    key(&mut app, KeyCode::Esc);

    enter(&mut app, "/agent");
    assert_eq!(wire(&mut app), [r#"{"type":"accounts"}"#]);
    key(&mut app, KeyCode::Esc);

    enter(&mut app, "/session");
    assert!(app.panel == Some(Panel::Sessions));
    assert!(wire(&mut app).is_empty());
}
