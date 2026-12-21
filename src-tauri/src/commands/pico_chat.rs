use std::{path::Path, process::Stdio, time::Duration};

use russh::ChannelMsg;
use serde::Serialize;
use serde_json::{Value, json};
use tauri::State;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Mutex,
    time,
};

use crate::{
    error::{AppError, Result},
    local::registry::DiagnosticShell,
    state::AppState,
};

static LINK: Mutex<()> = Mutex::const_new(());
const MAX_OUTPUT: usize = 2 * 1024 * 1024;
const MAX_DIAGNOSTIC_OUTPUT: usize = 16 * 1024;

fn invalid(message: &str) -> AppError {
    AppError::Validation(message.into())
}

fn valid_port(port: &str) -> bool {
    port.strip_prefix("COM").is_some_and(|suffix| {
        !suffix.is_empty()
            && suffix.len() <= 4
            && !suffix.starts_with('0')
            && suffix.bytes().all(|b| b.is_ascii_digit())
    })
}

fn valid_model(model: &str) -> bool {
    model.len() <= 160
        && model.split_once('/').is_some_and(|(provider, name)| {
            !provider.is_empty()
                && !name.is_empty()
                && provider
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
                && name.bytes().all(|b| {
                    b.is_ascii_alphanumeric() || matches!(b, b':' | b'.' | b'_' | b'-' | b'+')
                })
        })
}

fn wire_payload(
    operation: &str,
    goal: Option<String>,
    model: Option<String>,
) -> Result<Option<Vec<u8>>> {
    match (operation, goal, model) {
        ("ai-check" | "ai-models", None, None) => Ok(None),
        ("ai-ask", Some(goal), Some(model))
            if !goal.trim().is_empty() && goal.chars().count() <= 20_000 && valid_model(&model) =>
        {
            let mut out = serde_json::to_vec(
                &json!({"goal": goal, "model": model, "mime": null, "size": 0}),
            )?;
            out.push(b'\n');
            if out.len() > 128_000 {
                return Err(invalid("질문과 첨부가 너무 큽니다."));
            }
            Ok(Some(out))
        }
        _ => Err(invalid("PicoLink 동작, 모델 또는 질문을 확인하세요.")),
    }
}

fn decode_response(operation: &str, output: &[u8]) -> Result<Value> {
    let expected = match operation {
        "ai-check" => "ready",
        "ai-models" => "models",
        "ai-ask" => "reply",
        _ => return Err(invalid("지원하지 않는 PicoLink 동작입니다.")),
    };
    let mut response = None;
    for line in output.split(|&b| b == b'\n').filter(|x| !x.is_empty()) {
        let event: Value = serde_json::from_slice(line)
            .map_err(|_| invalid("PicoLink 응답 형식이 올바르지 않습니다."))?;
        match event["type"].as_str() {
            Some("error" | "cancelled") => {
                return Err(invalid("PicoLink 요청이 완료되지 않았습니다."));
            }
            Some(kind) if kind == expected && response.is_none() => response = Some(event),
            Some(kind) if kind == expected => {
                return Err(invalid("PicoLink 응답이 중복되었습니다."));
            }
            Some("link" | "progress" | "waiting") => (),
            _ => return Err(invalid("PicoLink 이벤트 형식이 올바르지 않습니다.")),
        }
    }
    response.ok_or_else(|| invalid("PicoLink에서 최종 응답을 받지 못했습니다."))
}

#[tauri::command]
pub async fn pico_chat_request(
    state: State<'_, AppState>,
    executable: String,
    port: String,
    operation: String,
    goal: Option<String>,
    model: Option<String>,
) -> Result<Value> {
    super::require_unlocked(&state).await?;
    if !cfg!(windows) {
        return Err(invalid(
            "PicoLink COM 연결은 Windows에서만 사용할 수 있습니다.",
        ));
    }
    let path = Path::new(&executable);
    // Do not resolve via PATH, invoke a shell, or consume network executables.
    if !path.is_absolute()
        || !matches!(path.components().next(),
        Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_)))
        || !path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case("pico-link.exe"))
        || !valid_port(&port)
        || !path.is_file()
    {
        return Err(invalid(
            "로컬 pico-link.exe의 전체 경로와 데이터 COM 포트를 확인하세요.",
        ));
    }
    let payload = wire_payload(&operation, goal, model)?;
    let _exclusive = LINK
        .try_lock()
        .map_err(|_| invalid("다른 PicoLink 요청이 진행 중입니다."))?;
    let mut cmd = Command::new(path);
    cmd.args([operation.as_str(), "--port", port.as_str()])
        .stdin(if payload.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd
        .spawn()
        .map_err(|_| invalid("PicoLink EXE를 시작할 수 없습니다."))?;
    let mut input = child.stdin.take();
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| invalid("PicoLink 출력 연결 실패"))?;
    let duration = Duration::from_secs(if payload.is_some() { 300 } else { 30 });
    let result = time::timeout(duration, async {
        let mut output = Vec::new();
        let mut bounded = (&mut stdout).take((MAX_OUTPUT + 1) as u64);
        tokio::try_join!(
            async {
                if let (Some(pipe), Some(bytes)) = (input.as_mut(), payload.as_ref()) {
                    pipe.write_all(bytes).await?;
                    pipe.flush().await?;
                }
                Ok::<(), std::io::Error>(())
            },
            bounded.read_to_end(&mut output)
        )
        .map_err(|_| invalid("PicoLink 입출력 오류입니다."))?;
        if output.len() > MAX_OUTPUT {
            return Err(invalid("PicoLink 응답이 너무 큽니다."));
        }
        let status = child.wait().await?;
        if !status.success() {
            return Err(invalid(
                "PicoLink 실행 실패. COM 포트, Pi 설정과 버전을 확인하세요.",
            ));
        }
        decode_response(&operation, &output)
    })
    .await;
    if !matches!(&result, Ok(Ok(_))) {
        let _ = child.kill().await;
    }
    result.map_err(|_| invalid("PicoLink 응답 시간이 초과되었습니다."))?
}

// The feature is not a generic shell bridge. Only bounded, fixed diagnostics
// run, on a non-PTY channel of the explicitly reviewed SSH connection.
fn diagnostic(line: &str) -> Option<&str> {
    match line {
        "pwd" | "whoami" | "hostname" | "uptime" | "df -h" | "free -h" | "uname -a" | "ls -la"
        | "ss -ltn" | "ss -ltnp" => return Some(line),
        _ => (),
    }
    let port = line
        .strip_prefix("ss -ltnp 'sport = :")?
        .strip_suffix('\'')?;
    if !port.is_empty()
        && port.len() <= 5
        && port.bytes().all(|b| b.is_ascii_digit())
        && port.parse::<u16>().is_ok_and(|n| n != 0)
    {
        Some(line)
    } else {
        None
    }
}

#[derive(Serialize)]
pub struct DiagnosticResult {
    text: String,
    status: Option<u32>,
    truncated: bool,
}

#[tauri::command]
pub async fn pico_chat_diagnostic(
    state: State<'_, AppState>,
    connection_id: u64,
    line: String,
) -> Result<DiagnosticResult> {
    super::require_unlocked(&state).await?;
    if let Some(local) = state.local.get(connection_id).await {
        let shell = local
            .diagnostic_shell
            .ok_or_else(|| invalid("로컬 CMD/PowerShell 탭만 지원합니다."))?;
        return run_local_diagnostic(shell, &line).await;
    }
    let command = diagnostic(&line).ok_or_else(|| invalid("지원하지 않는 조회 명령입니다."))?;
    let conn = state
        .ssh
        .get(connection_id)
        .await
        .ok_or(AppError::NotFound)?;
    let deadline = time::Instant::now() + Duration::from_secs(12);
    let mut channel = time::timeout_at(deadline, conn.ssh_handle.channel_open_session())
        .await
        .map_err(|_| invalid("SSH 채널 연결 시간 초과"))?
        .map_err(|_| invalid("이 서버에서 별도 SSH 명령 채널을 열 수 없습니다."))?;
    let result = time::timeout_at(deadline, async {
        channel
            .exec(true, command)
            .await
            .map_err(|_| invalid("서버가 명령 요청을 받지 않았습니다."))?;
        channel.eof().await.map_err(|_| AppError::ChannelClosed)?;
        let mut buffer = Vec::new();
        let mut truncated = false;
        let mut status = None;
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => {
                    let count = data
                        .len()
                        .min(MAX_DIAGNOSTIC_OUTPUT.saturating_sub(buffer.len()));
                    buffer.extend_from_slice(&data[..count]);
                    truncated |= count < data.len();
                }
                ChannelMsg::ExitStatus { exit_status } => status = Some(exit_status),
                ChannelMsg::Close => break,
                _ => (),
            }
        }
        Ok::<_, AppError>(DiagnosticResult {
            text: String::from_utf8_lossy(&buffer).into_owned(),
            status,
            truncated,
        })
    })
    .await;
    let _ = time::timeout(Duration::from_secs(2), channel.close()).await;
    result.map_err(|_| invalid("SSH 조회 시간이 초과되었습니다."))?
}

// User strings never become arguments to a general-purpose command interpreter.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum LocalDiagnostic {
    Whoami,
    Hostname,
    Ipconfig,
    Version,
    Date,
    Culture,
}

fn local_diagnostic(shell: DiagnosticShell, line: &str) -> Option<LocalDiagnostic> {
    use LocalDiagnostic::*;
    match (shell, line.to_ascii_lowercase().as_str()) {
        (_, "whoami") => Some(Whoami),
        (_, "hostname") => Some(Hostname),
        (_, "ipconfig") => Some(Ipconfig),
        (DiagnosticShell::Cmd, "ver") => Some(Version),
        (DiagnosticShell::PowerShell, "get-date") => Some(Date),
        (DiagnosticShell::PowerShell, "get-culture") => Some(Culture),
        _ => None,
    }
}

async fn run_local_diagnostic(shell: DiagnosticShell, line: &str) -> Result<DiagnosticResult> {
    use LocalDiagnostic::*;
    let kind = local_diagnostic(shell, line)
        .ok_or_else(|| invalid("지원하지 않는 로컬 조회 명령입니다."))?;
    // Store only fixed command strings; no interpolation of the model's text.
    let (file, args, utf16): (&str, &[&str], bool) = match kind {
        Whoami => ("whoami.exe", &[], false),
        Hostname => ("hostname.exe", &[], false),
        Ipconfig => (
            "cmd.exe",
            &["/d", "/c", "chcp 65001>nul & ipconfig.exe"],
            false,
        ),
        Version => ("cmd.exe", &["/d", "/u", "/c", "ver"], true),
        Date => (
            "WindowsPowerShell/v1.0/powershell.exe",
            &[
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Date",
            ],
            false,
        ),
        Culture => (
            "WindowsPowerShell/v1.0/powershell.exe",
            &[
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Culture",
            ],
            false,
        ),
    };
    if !cfg!(windows) {
        return Err(invalid(
            "로컬 CMD/PowerShell 조회는 Windows에서만 지원합니다.",
        ));
    }
    let root = std::env::var_os("SystemRoot")
        .ok_or_else(|| invalid("Windows 시스템 경로를 찾지 못했습니다."))?;
    let directory = Path::new(&root).join("System32");
    let mut cmd = Command::new(directory.join(file));
    cmd.args(args)
        .current_dir(&directory)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    // Resolve the native ipconfig utility only within the Windows system folder.
    cmd.env("PATH", &directory);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd
        .spawn()
        .map_err(|_| invalid("Windows 조회 명령을 실행할 수 없습니다."))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| invalid("Windows 출력 연결 실패"))?;
    let run = time::timeout(Duration::from_secs(12), async {
        let mut bytes = Vec::new();
        (&mut stdout)
            .take((MAX_DIAGNOSTIC_OUTPUT + 1) as u64)
            .read_to_end(&mut bytes)
            .await?;
        let truncated = bytes.len() > MAX_DIAGNOSTIC_OUTPUT;
        bytes.truncate(MAX_DIAGNOSTIC_OUTPUT);
        let status = if truncated {
            let _ = child.kill().await;
            None
        } else {
            child
                .wait()
                .await?
                .code()
                .and_then(|n| u32::try_from(n).ok())
        };
        let text = if utf16 {
            let code_units: Vec<u16> = bytes
                .chunks_exact(2)
                .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                .collect();
            String::from_utf16_lossy(&code_units)
        } else {
            String::from_utf8_lossy(&bytes).into_owned()
        };
        Ok::<_, AppError>(DiagnosticResult {
            text,
            status,
            truncated,
        })
    })
    .await;
    run.map_err(|_| invalid("로컬 조회 시간이 초과되었습니다."))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn receives_real_pl4_shapes() {
        let payload = wire_payload(
            "ai-ask",
            Some("한글 질문".into()),
            Some("vendor/model:free".into()),
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&payload).unwrap(),
            json!({"goal":"한글 질문","model":"vendor/model:free","mime":null,"size":0})
        );
        assert_eq!(
            decode_response(
                "ai-check",
                b"{\"type\":\"link\"}\r\n{\"type\":\"ready\"}\r\n"
            )
            .unwrap()["type"],
            "ready"
        );
        assert!(decode_response("ai-ask", b"{\"type\":\"waiting\"}\n").is_err());
        assert!(wire_payload("telegram-send", None, None).is_err());
        assert!(!valid_port("COM0"));
        assert!(valid_port("COM42"));
    }

    #[test]
    fn local_commands_require_matching_shell() {
        assert_eq!(
            local_diagnostic(DiagnosticShell::Cmd, "ver"),
            Some(LocalDiagnostic::Version)
        );
        assert_eq!(
            local_diagnostic(DiagnosticShell::PowerShell, "Get-Date"),
            Some(LocalDiagnostic::Date)
        );
        assert!(local_diagnostic(DiagnosticShell::PowerShell, "ver").is_none());
        assert!(local_diagnostic(DiagnosticShell::Cmd, "Get-Date").is_none());
        assert!(local_diagnostic(DiagnosticShell::Cmd, "hostname & whoami").is_none());
    }

    #[test]
    fn never_interprets_a_shell_expression() {
        assert!(diagnostic("ss -ltnp 'sport = :8080'").is_some());
        for bad in [
            "pwd; id",
            "pwd\n",
            "ls -la /",
            "echo $(id)",
            "sudo ss -ltnp",
            "ss -ltnp 'sport = :0'",
            "ss -ltnp 'sport = :65536'",
            "ss -ltnp 'sport = :8'; id",
        ] {
            assert!(diagnostic(bad).is_none(), "{bad}");
        }
    }
}
