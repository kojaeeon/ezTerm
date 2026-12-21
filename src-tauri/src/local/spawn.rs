//! PTY spawn path for local shells and WSL — see the module docs in
//! `local/mod.rs` for the data-flow overview.

use std::io::{Read, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::Duration;

use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, oneshot};

use super::{Connection, LocalInput, WslMeta, registry::DiagnosticShell};
use crate::error::{AppError, Result};
use crate::state::AppState;

pub struct SpawnRequest {
    /// "wsl" or "local".
    pub kind: String,
    /// For wsl: distro name (empty = default distro). For local: shell
    /// short-name ('cmd' / 'pwsh' / 'powershell') or absolute path.
    pub program: String,
    /// For wsl: optional user (empty = distro default). For local: optional
    /// starting directory (empty = process cwd).
    pub extra: String,
    /// For wsl: optional Linux starting dir passed as `wsl.exe --cd
    /// <value>`; empty/None falls back to `~` so users land in their
    /// Linux home. Ignored for local (cmd/pwsh) rows — those continue
    /// to use `extra` as the Windows cwd.
    pub starting_dir: Option<String>,
    pub cols: u16,
    pub rows: u16,
}

type EditorExit = std::io::Result<portable_pty::ExitStatus>;

pub struct SpawnOutcome {
    pub connection_id: u64,
}

pub async fn spawn(
    state: &AppState,
    app: AppHandle,
    req: SpawnRequest,
    output: Channel<InvokeResponseBody>,
) -> Result<SpawnOutcome> {
    let cmd = build_command(
        &req.kind,
        &req.program,
        &req.extra,
        req.starting_dir.as_deref(),
    )?;
    // For WSL tabs, capture distro + user so the file browser can resolve
    // `\\wsl.localhost\<distro>\` paths and run `wsl.exe -d <distro> -u
    // <user>` for POSIX-aware ops (ls/chmod/realpath). Empty `program`
    // means "default distro" — leave the stored name empty and let
    // wslfs::open() resolve it lazily on first use.
    let wsl_meta = if req.kind == "wsl" {
        let user = req.extra.trim();
        Some(WslMeta {
            distro: req.program.trim().to_string(),
            user: if user.is_empty() {
                None
            } else {
                Some(user.to_string())
            },
        })
    } else {
        None
    };

    let shell = if cfg!(windows) && req.kind == "local" {
        let name = req
            .program
            .trim()
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        match name.as_str() {
            "" | "cmd" | "cmd.exe" => Some(DiagnosticShell::Cmd),
            "powershell" | "powershell.exe" | "pwsh" | "pwsh.exe" => {
                Some(DiagnosticShell::PowerShell)
            }
            _ => None,
        }
    } else {
        None
    };
    spawn_command(
        state,
        app,
        cmd,
        (req.cols, req.rows),
        output,
        (wsl_meta, shell),
        None,
    )
    .await
}

pub(crate) async fn spawn_editor(
    state: &AppState,
    app: AppHandle,
    cmd: CommandBuilder,
    size: (u16, u16),
    output: Channel<InvokeResponseBody>,
) -> Result<(u64, oneshot::Receiver<EditorExit>)> {
    let (done, exit) = oneshot::channel();
    let outcome = spawn_command(state, app, cmd, size, output, (None, None), Some(done)).await?;
    Ok((outcome.connection_id, exit))
}

async fn spawn_command(
    state: &AppState,
    app: AppHandle,
    cmd: CommandBuilder,
    (cols, rows): (u16, u16),
    output: Channel<InvokeResponseBody>,
    (wsl_meta, diagnostic_shell): (Option<WslMeta>, Option<DiagnosticShell>),
    done: Option<oneshot::Sender<EditorExit>>,
) -> Result<SpawnOutcome> {
    let id = state.local.alloc_id();
    let pair = native_pty_system()
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| AppError::Ssh(format!("pty open: {e}")))?;

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| AppError::Ssh(format!("reader: {e}")))?;
    let mut writer = pair
        .master
        .take_writer()
        .map_err(|e| AppError::Ssh(format!("writer: {e}")))?;
    let mut child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| AppError::Ssh(format!("spawn: {e}")))?;
    drop(pair.slave);
    let cancel_editor = done.map(|done| {
        let (cancel, cancelled) = std::sync::mpsc::channel();
        thread::spawn(move || {
            // Own the process handle in one thread so cancellation never
            // signals an already-reaped process.
            let exit = loop {
                match child.try_wait() {
                    Ok(None) => {}
                    Ok(Some(status)) => break Ok(status),
                    Err(error) => break Err(error),
                }
                if !matches!(
                    cancelled.recv_timeout(Duration::from_millis(50)),
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout)
                ) {
                    let _ = child.kill();
                    break child.wait();
                }
            };
            let _ = done.send(exit);
        });
        cancel
    });
    let master = pair.master;

    // Reader: bytes → the frontend's IPC `output` channel (raw bytes, no
    // JSON); EOF → "ssh:close:<id>" event.
    let output_sent = Arc::new(AtomicU64::new(0));
    let reader_sent = output_sent.clone();
    let reader_app = app.clone();
    let reader_id = id;
    thread::spawn(move || {
        let mut buf = vec![0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if output
                        .send(InvokeResponseBody::Raw(buf[..n].to_vec()))
                        .is_ok()
                    {
                        reader_sent.fetch_add(1, Ordering::Relaxed);
                    }
                }
                Err(_) => break,
            }
        }
        let _ = reader_app.emit::<Option<i32>>(&format!("ssh:close:{reader_id}"), None);
    });

    // Writer / resize: blocking_recv on tokio mpsc from a std thread.
    let (tx, mut rx) = mpsc::unbounded_channel::<LocalInput>();
    thread::spawn(move || {
        let master = master;
        while let Some(input) = rx.blocking_recv() {
            match input {
                LocalInput::Bytes(bytes) => {
                    if writer.write_all(&bytes).is_err() {
                        break;
                    }
                    let _ = writer.flush();
                }
                LocalInput::Resize { cols, rows } => {
                    let _ = master.resize(PtySize {
                        rows,
                        cols,
                        pixel_width: 0,
                        pixel_height: 0,
                    });
                }
                LocalInput::Close => break,
            }
        }
        if let Some(cancel) = cancel_editor {
            let _ = cancel.send(());
        }
        // Drop order: writer → master → ConPTY handles → child terminates.
        drop(writer);
        drop(master);
    });

    state
        .local
        .insert(Connection {
            id,
            stdin: tx,
            output_sent,
            wsl_meta,
            diagnostic_shell,
        })
        .await;
    Ok(SpawnOutcome { connection_id: id })
}

fn build_command(
    kind: &str,
    program: &str,
    extra: &str,
    starting_dir: Option<&str>,
) -> Result<CommandBuilder> {
    match kind {
        "wsl" => {
            let mut c = CommandBuilder::new("wsl.exe");
            if !program.trim().is_empty() {
                c.arg("-d");
                c.arg(program.trim());
            }
            if !extra.trim().is_empty() {
                c.arg("-u");
                c.arg(extra.trim());
            }
            // Start in the user's configured Linux directory, or `~` if
            // unset. Without `--cd`, WSL inherits the Windows cwd and
            // translates it to `/mnt/c/...`, which is almost never what
            // the user wants. `~` is recognised by `wsl.exe --cd` and
            // expanded inside the distro.
            let cd = starting_dir
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("~");
            c.arg("--cd");
            c.arg(cd);
            Ok(c)
        }
        "local" => build_local_command(program, extra),
        _ => Err(AppError::Validation(format!(
            "invalid session kind: {kind}"
        ))),
    }
}

#[cfg(windows)]
fn build_local_command(program: &str, extra: &str) -> Result<CommandBuilder> {
    let exe = match program.trim() {
        "" | "cmd" => "cmd.exe",
        "pwsh" => "pwsh.exe",
        "powershell" => "powershell.exe",
        other => other,
    };
    let mut c = CommandBuilder::new(exe);
    let shell_name = std::path::Path::new(exe)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if shell_name == "pwsh.exe" || shell_name == "powershell.exe" {
        c.arg("-NoLogo");
        c.arg("-NoExit");
        c.arg("-Command");
        c.arg(concat!(
            "$global:__eztermOriginalPrompt = $function:prompt; ",
            "function global:prompt { ",
            "$location = Get-Location; $path = ''; ",
            "if ($location.Provider.Name -eq 'FileSystem') { $path = $location.ProviderPath }; ",
            "[Console]::Write(([char]27) + ']777;ezterm-cwd;' + $path + ([char]27) + '\\'); ",
            "if ($global:__eztermOriginalPrompt) { & $global:__eztermOriginalPrompt } else { 'PS> ' } }"
        ));
    } else if shell_name == "cmd.exe" {
        // $P expands on every prompt, including after a cd /d.
        c.env("PROMPT", "$E]777;ezterm-cwd;$P$E\\$P$G");
    }
    let cwd = extra.trim();
    if !cwd.is_empty() {
        c.cwd(cwd);
    }
    Ok(c)
}

/// Unix `local` shell launcher. `program` is an absolute shell binary
/// path (e.g. `/bin/bash`); blank falls back to `$SHELL` then `/bin/sh`.
/// `extra` is an optional cwd, mirroring Windows local semantics.
///
/// Invoked as an interactive shell (`-i`), matching gnome-terminal /
/// Konsole / iTerm defaults: `~/.bashrc` (and `~/.zshrc` etc.) load
/// reliably, so users' PATH and exports from the rc file are picked up.
/// A bare `-l` login shell only reads `~/.profile` / `~/.bash_profile`
/// and skips the rc file unless the user wired it up themselves, which
/// surprised users with "env vars don't load" reports (#104).
#[cfg(unix)]
fn build_local_command(program: &str, extra: &str) -> Result<CommandBuilder> {
    let shell = match program.trim() {
        "" => std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into()),
        other => other.to_string(),
    };
    let mut c = CommandBuilder::new(&shell);
    c.arg("-i");
    let cwd = extra.trim();
    if !cwd.is_empty() {
        c.cwd(cwd);
    }
    Ok(c)
}

#[cfg(not(any(unix, windows)))]
fn build_local_command(_program: &str, _extra: &str) -> Result<CommandBuilder> {
    Err(AppError::Validation(
        "local shells are not supported on this platform".into(),
    ))
}

/// Convenience for the Tauri command layer. Takes a `i64` session id and
/// resolves the DB row to assemble a `SpawnRequest`.
pub async fn spawn_from_session(
    state: &AppState,
    app: AppHandle,
    session_id: i64,
    cols: u16,
    rows: u16,
    output: Channel<InvokeResponseBody>,
) -> Result<SpawnOutcome> {
    let session = crate::db::sessions::get(&state.db, session_id).await?;
    spawn(
        state,
        app,
        SpawnRequest {
            kind: session.session_kind.clone(),
            program: session.host.clone(),
            extra: session.username.clone(),
            starting_dir: session.starting_dir.clone(),
            cols,
            rows,
        },
        output,
    )
    .await
}

#[cfg(all(test, windows))]
mod copy_prompt_tests {
    use super::*;

    #[test]
    fn cmd_and_powershell_report_changed_directory_through_conpty() {
        for shell in ["cmd", "powershell"] {
            let temp = tempfile::tempdir().unwrap();
            let next = temp.path().join("한글 folder");
            std::fs::create_dir(&next).unwrap();
            let command = build_local_command(shell, temp.path().to_str().unwrap()).unwrap();
            let pair = native_pty_system()
                .openpty(PtySize {
                    rows: 30,
                    cols: 200,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .unwrap();
            let mut child = pair.slave.spawn_command(command).unwrap();
            drop(pair.slave);
            let mut reader = pair.master.try_clone_reader().unwrap();
            let writer = std::sync::Mutex::new(pair.master.take_writer().unwrap());
            let (tx, rx) = std::sync::mpsc::channel();
            let reader_thread = thread::spawn(move || {
                let mut buffer = [0u8; 8192];
                while let Ok(n) = reader.read(&mut buffer) {
                    if n == 0 || tx.send(buffer[..n].to_vec()).is_err() {
                        break;
                    }
                }
            });
            let mut bytes = Vec::new();
            let mut wait_for = |expected: &str| {
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
                while std::time::Instant::now() < deadline {
                    if let Ok(chunk) = rx.recv_timeout(std::time::Duration::from_millis(100)) {
                        if chunk.windows(4).any(|value| value == b"\x1b[6n") {
                            // ConPTY waits for the terminal's initial cursor report.
                            let mut input = writer.lock().unwrap();
                            input.write_all(b"\x1b[1;1R").unwrap();
                            input.flush().unwrap();
                        }
                        bytes.extend(chunk);
                        if String::from_utf8_lossy(&bytes).contains(expected) {
                            return true;
                        }
                    }
                }
                false
            };
            let initial = wait_for(&format!("\x1b]777;ezterm-cwd;{}", temp.path().display()));
            let command = if shell == "cmd" {
                format!("cd /d \"{}\"\r", next.display())
            } else {
                format!(
                    "Set-Location -LiteralPath '{}'\r",
                    next.display().to_string().replace('\'', "''")
                )
            };
            {
                let mut input = writer.lock().unwrap();
                input.write_all(command.as_bytes()).unwrap();
                input.flush().unwrap();
            }
            let changed = wait_for(&format!("\x1b]777;ezterm-cwd;{}", next.display()));
            let _ = child.kill();
            drop(writer);
            drop(pair.master);
            drop(rx);
            let _ = reader_thread.join();
            assert!(
                initial && changed,
                "{shell} failed to report current folder through ConPTY: {}",
                String::from_utf8_lossy(&bytes)
            );
        }
    }
}
