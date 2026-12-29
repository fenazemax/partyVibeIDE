mod app;
#[cfg(any(windows, test))]
mod conpty;
mod history;
mod markdown;
mod protocol;
#[cfg(test)]
mod tests;
mod text;
mod theme;
mod ui;

use std::{
    cell::RefCell,
    env,
    io::{self, Write},
    path::PathBuf,
    rc::Rc,
};

use crossterm::{
    cursor::Show,
    event::{
        DisableBracketedPaste, DisableMouseCapture, EnableBracketedPaste, EnableMouseCapture, Event,
    },
    execute, queue,
    terminal::{
        BeginSynchronizedUpdate, EndSynchronizedUpdate, EnterAlternateScreen, LeaveAlternateScreen,
        disable_raw_mode, enable_raw_mode,
    },
};
use ratatui::{Terminal, backend::CrosstermBackend};
use tokio::{
    io::{AsyncBufReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    sync::mpsc,
    time::{Duration, Instant, sleep_until},
};

use protocol::Request;

/// Buffers an entire Ratatui frame in memory so BeginSynchronizedUpdate, the
/// diff payload, and EndSynchronizedUpdate reach stdout in a single atomic write.
#[derive(Clone, Default)]
struct FrameBuffer(Rc<RefCell<Vec<u8>>>);

impl Write for FrameBuffer {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.borrow_mut().extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

struct RestoreTerminal;

impl Drop for RestoreTerminal {
    fn drop(&mut self) {
        let _ = execute!(
            io::stdout(),
            DisableMouseCapture,
            DisableBracketedPaste,
            LeaveAlternateScreen,
            Show
        );
        let _ = disable_raw_mode();
    }
}

#[cfg(unix)]
fn read_input(mut emit: impl FnMut(Event) -> bool) -> io::Result<()> {
    use crossterm::event;
    loop {
        let event = event::read()?;
        if !emit(event) {
            return Ok(());
        }
    }
}

fn input() -> mpsc::Receiver<io::Result<Event>> {
    #[cfg(windows)]
    use conpty::read_input;
    let (tx, rx) = mpsc::channel(128);
    std::thread::spawn(move || {
        if let Err(error) = read_input(|event| tx.blocking_send(Ok(event)).is_ok()) {
            let _ = tx.blocking_send(Err(error));
        }
    });
    rx
}

async fn write_requests(
    mut stream: impl AsyncWrite + Unpin,
    mut requests: mpsc::Receiver<Request>,
) -> io::Result<()> {
    while let Some(request) = requests.recv().await {
        let mut line = serde_json::to_vec(&request)?;
        line.push(b'\n');
        stream.write_all(&line).await?;
    }
    Ok(())
}

async fn run() -> io::Result<()> {
    let socket = PathBuf::from(env::var_os("PARTYVIBE_TUI_SOCKET").unwrap_or_default());
    let token = env::var("PARTYVIBE_TUI_TOKEN").unwrap_or_default();
    #[cfg(unix)]
    let local = socket.is_absolute();
    #[cfg(windows)]
    let local = socket
        .as_os_str()
        .to_string_lossy()
        .starts_with(r"\\.\pipe\");
    if !local || token.is_empty() {
        return Err(io::Error::other("Start the TUI from PartyVibe."));
    }

    #[cfg(unix)]
    let stream = tokio::net::UnixStream::connect(socket).await?;
    #[cfg(windows)]
    let stream = tokio::net::windows::named_pipe::ClientOptions::new().open(socket)?;

    let (read, write) = tokio::io::split(stream);
    let mut lines = BufReader::new(read).lines();
    let (tx, rx) = mpsc::channel(64);
    tx.send(Request::Hello { version: 1, token }).await.unwrap();
    let writer = write_requests(write, rx);
    tokio::pin!(writer);

    enable_raw_mode()?;
    let _restore = RestoreTerminal;
    execute!(io::stdout(), EnterAlternateScreen, EnableMouseCapture)?;
    #[cfg(windows)]
    conpty::enable_vt_input()?;
    // The desktop also delivers clipboard text over the private channel.
    // Older Windows consoles can reject this optional terminal mode.
    if let Err(error) = execute!(io::stdout(), EnableBracketedPaste)
        && !(cfg!(windows) && error.kind() == io::ErrorKind::Unsupported)
    {
        return Err(error);
    }
    let frame_buf = FrameBuffer::default();
    let mut terminal = Terminal::new(CrosstermBackend::new(frame_buf.clone()))?;
    let mut input = input();
    let mut app = app::App::default();
    let mut next_frame = Instant::now();
    let mut anim_next = Instant::now() + Duration::from_millis(110);
    let mut redraw = true;
    loop {
        if redraw && Instant::now() >= next_frame {
            {
                let mut bytes = frame_buf.0.borrow_mut();
                bytes.clear();
                let _ = queue!(&mut *bytes, BeginSynchronizedUpdate);
            }
            if app.take_force_clear() {
                terminal.clear()?;
            }
            terminal.draw(|frame| ui::draw(frame, &mut app))?;
            {
                let mut bytes = frame_buf.0.borrow_mut();
                let _ = queue!(&mut *bytes, EndSynchronizedUpdate);
                if !bytes.is_empty() {
                    let mut stdout = io::stdout().lock();
                    stdout.write_all(&bytes)?;
                    stdout.flush()?;
                    bytes.clear();
                }
            }
            next_frame = Instant::now() + Duration::from_millis(16);
            redraw = false;
        }
        let running = app.running();
        tokio::select! {
            result = &mut writer => return result,
            incoming = lines.next_line() => {
                let Some(line) = incoming? else { return Ok(()) };
                let response = serde_json::from_str(&line)
                    .map_err(|_| io::Error::other("Invalid PartyVibe message."))?;
                app.receive(response);
                redraw = true;
            }
            event = input.recv() => {
                let Some(event) = event else { return Ok(()) };
                if app.input(event?) {
                    redraw = true;
                }
                while let Ok(next) = input.try_recv() {
                    if app.input(next?) {
                        redraw = true;
                    }
                }
            }
            _ = sleep_until(anim_next), if running => {
                app.tick_animation();
                anim_next = Instant::now() + Duration::from_millis(110);
                redraw = true;
                continue;
            }
            _ = sleep_until(next_frame), if redraw => continue,
        }
        if app.running() && !running {
            anim_next = Instant::now() + Duration::from_millis(110);
        }
        for request in app.requests() {
            tx.try_send(request)
                .map_err(|_| io::Error::other("PartyVibe connection stalled."))?;
        }
    }
}

fn main() -> io::Result<()> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(run())
}
