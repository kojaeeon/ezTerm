# ezTerm

This Windows-focused fork adds an integrated **local file explorer** with native
Windows file icons, a configurable Home folder, a browser-style bookmarks bar,
Explorer and clipboard context-menu actions, and drag-to-copy into local
PowerShell/CMD sessions. See [the local file explorer guide](docs/local-files.md)
for usage, limitations, and validation. The upstream project is
[ZerosAndOnesLLC/ezTerm](https://github.com/ZerosAndOnesLLC/ezTerm).

Empty master passwords are supported: leave both setup fields blank and press
Enter. For existing vaults, change the password to an empty value after unlocking
with the current password. See the guide for details.

A free, open-source Windows SSH client with a MobaXterm-style session manager,
encrypted credential vault, xterm-compatible terminal, SFTP side-pane, WSL and
local-shell tabs, and X11 forwarding.

**Status:** pre-release. v0.11.0 is the first tagged build with the full SSH +
WSL + X11 feature set. Windows-first; Linux and macOS binaries are produced by
the release pipeline but only the SSH / SFTP / terminal features are meaningful
on those platforms.

**Licence:** GNU General Public License, version 3 — see [LICENSE](LICENSE).

## Compare a local file with an SFTP file

Choose **비교 기준으로 지정** on a regular local UTF-8 file, then
**기준 파일과 비교** on the target file in a connected SSH SFTP pane.
The read-only comparison opens in the work area, with line- and
word-level highlighting and navigation between changes. See the
[comparison guide](docs/local-files.md#로컬--ssh-sftp-파일-비교).

## Edit a file with Helix

In a connected SSH tab, press **Ctrl+Shift+E** or choose **ezedit…** from
the terminal's right-click menu at an idle shell prompt. ezTerm runs `pwd`
in that same SSH shell and prefills `ezedit /current/folder/`; append the
file name, or replace it with another absolute path. If the shell does not
report its folder within three seconds, enter `ezedit /absolute/path/to/file`
in the ezTerm command prompt. Paths with spaces can be entered as-is.

Helix opens in the same tab using the bundled local editor. Use
`:wq` to save and exit. ezTerm uploads changes after Helix closes. If the
remote file changed during editing or upload fails, ezTerm displays the
location of the preserved local copy.

This feature supports existing UTF-8 files up to 4 MiB on SSH servers
with the OpenSSH SFTP atomic rename extension. Keep the `helix` directory
beside the executable when using a portable build. To stage it for a local
build, run `python scripts/stage-helix.py windows-x86_64` (substitute your
platform). The server does not need Helix installed.

In a local CMD or PowerShell tab, use the same shortcut or menu and enter
`ezedit .\README.md` or `ezedit "C:\work\my project\README.md"`.
Relative paths use the current folder reported by the shell. Helix opens
the local file directly, so `:w` writes it immediately and `:wq` saves and closes.

## Features

### Connections
- **SSH** over [russh](https://crates.io/crates/russh) with password, private
  key, or SSH-agent auth. Host-key TOFU on first connect; hard-fail on mismatch.
- **WSL** tabs — `wsl.exe -d <distro> [-u <user>]` under a ConPTY. `code .`,
  `explorer.exe`, and the rest of WSL interop Just Works.
- **Local shells** — `cmd`, `powershell`, `pwsh`, or any absolute path, with an
  optional starting directory.
- **X11 forwarding** against bundled [VcXsrv](https://sourceforge.net/projects/vcxsrv/) —
  tick "Forward X11" on an SSH session and remote GUI apps (`xeyes`, `gedit`,
  JetBrains tools, …) pop as native Windows windows. The Windows release
  tarball ships VcXsrv in a `vcxsrv/` subfolder so no separate install is
  needed.
- **Persistent sessions + auto-reconnect** — pick *tmux* or *screen* under
  Session → Advanced → Persistent session and the shell runs inside a remote
  `ezterm-<install>-<session>-<tab>` session (the random per-install id keeps
  other machines / users on a shared account out of yours). Closing the tab or losing the link leaves
  it running; reconnecting reattaches right where you left off, and with
  "Reconnect automatically" on, a dropped link (keepalive timeout, Wi-Fi
  blip, laptop sleep) retries with backoff on its own. Each tab gets its own
  remote session; right-click → *End remote session* kills it. Falls back to
  a normal shell with a notice if the tool isn't installed. Tradeoffs:
  scrollback lives in tmux/screen, so xterm's scrollback and Find only see
  what's been drawn (enable `set -g mouse on` in `~/.tmux.conf` for wheel
  scrolling — ezTerm never edits remote dotfiles); closed tabs leave their
  remote session running, so sessions accumulate until you `exit` them or
  use *End remote session*.
- **Port forwarding** — Local (`-L`), Remote (`-R`), and Dynamic / SOCKS5 (`-D`)
  tunnels. Save them to a session to auto-start on connect, or add ad-hoc tunnels
  to a live tab. A side pane shows each tunnel's live state (green running / red
  stopped, amber when the port is already in use by another tab or window) with
  start / stop / edit / delete from buttons or a right-click menu.
- **MobaXterm import** — point at a `.mxtsessions` export or `MobaXterm.ini` and
  import SSH + WSL rows with their folder structure. Private-key files are read
  off disk and stored as encrypted vault credentials, auto-attached to the
  matching sessions.

### Terminal
- xterm.js with **full 16-colour + 256-colour + 24-bit truecolor** support
  (remote sees `TERM=xterm-256color`).
- Copy / Paste (`Ctrl+Shift+C` / `Ctrl+Shift+V` / `Shift+Insert`), Select All,
  Clear Scrollback, Find (`Ctrl+Shift+F`) with case-sensitive / regex toggles.
- **Ctrl + mouse wheel** zoom (8–48 pt, SSH channel resized on every step).
- **OSC 52 clipboard writes** — programs on the remote end (Claude Code,
  neovim, tmux) can copy to your local clipboard through SSH. Reads are
  refused so a remote host can never pull clipboard contents.
- Per-session font size, scrollback depth, cursor style, env vars, keepalive,
  connect timeout, initial command, compression.

### Settings

- **Settings panel** (sidebar menu or the status-bar gear). Every control
  saves on change. Terminal colour palette (ezTerm dark / light, Campbell,
  Solarized, Dracula, Gruvbox, Nord, One Dark, Monokai, Tango, and the
  GNOME / GitHub / Google light + dark pairs from Ptyxis — applied live to
  open tabs), defaults for new sessions (scrollback, font, cursor,
  keepalive, connect timeout), copy-on-select, right-click paste, a
  warning before multi-line pastes, the OSC 52 clipboard switch, bell
  behaviour, confirm-before-close / quit, auto-open the file pane, update
  channel and cadence, and an idle auto-lock timer for the vault.

### Workspace
- **Sessions sidebar** — folders + drag-and-drop (sessions into folders, folders
  into folders, drop on the tree background to root). Folder session-count
  badges, coloured icons per folder, green-glow rail for the currently connected
  row. Resizable with a grab-strip on the right edge (180 – 520 px, persisted).
- **Tab bar** with coloured status dots (pulse on connecting, green on
  connected, red on error), middle-click to close, per-tab SFTP toggle.
  Tabs auto-size down to a readable floor, then the strip scrolls (mouse
  wheel or edge chevrons) and keeps the active tab in view.
- **SFTP side-pane** docked on the active SSH or WSL tab — resizable with a
  grab-strip on its right edge (200 – 640 px, persisted), Name and Size
  columns resizable from the header (drag, double-click to reset, arrow
  keys when focused; the list scrolls sideways once the columns outgrow
  the pane) — breadcrumb navigation, right-click context menu (Download, Rename, Delete), drag-drop
  upload from Explorer with streaming 32 KiB chunks and live progress.
  Symbolic links work: links to folders open and sort like folders, links to
  files download their target, each link shows `→ target`, broken links are
  flagged, and Delete removes the link without touching its target. WSL
  tabs browse the distro's filesystem through the Plan 9 bridge
  (`\\wsl.localhost\<distro>\…`) and shell out to the distro's coreutils
  for POSIX-aware listing + `chmod` — same UX as MobaXterm's WSL pane,
  no extra packages required.
- **Inline auth-fix overlay** — when a connect fails with bad auth / missing
  credential, a dedicated overlay lets the user fix username, auth method, or
  vault credential without leaving the tab. No "close tab and start over" ritual.
- **Status bar** — active-session `user@host`, SFTP cwd, X-server pill,
  theme + lock buttons.
- **Toasts** for create / rename / delete / import events.
- Dark by default with a light theme toggle; theme persists per user.

### Security
- **Vault** — Argon2id KDF → ChaCha20-Poly1305 AEAD for every stored secret.
  Master password unlocks the app; secrets live encrypted at rest in SQLite and
  are zeroised in memory after use.
- **Credentials** — passwords, private keys, and key passphrases are three
  distinct kinds so a single stored passphrase can back multiple sessions.
- **Known hosts** — stored in SQLite, not `~/.ssh/known_hosts`. Mismatch is a
  hard fail unless the user explicitly trusts the new fingerprint.
- **Redacted logging** — host / user / fingerprint are the only identifiers
  that appear in traces; secrets never touch logs.

## Website

Project site: <https://ezterm.zerosandones.us/> — landing page, docs,
screenshots, and changelog. Source lives in [`site/`](site/).

Develop locally:

```bash
npm --prefix site install     # one-time
npm --prefix site run dev     # http://localhost:4321/
npm --prefix site run build   # → site/dist/
```

The site auto-deploys on every push to `main` that touches `site/**` or
`docs/release-notes/**`, and again after each successful release build
(see `.github/workflows/site.yml`).

## Install

Pre-built binaries live on the
[Releases](https://github.com/ZerosAndOnesLLC/ezTerm/releases) page — one
`tar.xz` per platform:

| Platform | Archive |
|---|---|
| Windows x86_64 | `ezTerm_<version>_windows-x64-portable.tar.xz` |
| Linux x86_64 | `ezTerm_<version>_linux-amd64-portable.tar.xz` |
| Linux aarch64 | `ezTerm_<version>_linux-aarch64-portable.tar.xz` |
| macOS aarch64 | `ezTerm_<version>_macos-aarch64-portable.tar.xz` |

Extract, run the `ezterm` / `ezterm.exe` binary. No install step required — the
UI is embedded in the executable.

**Runtime dependencies:**
- **Windows** — the release tarball bundles VcXsrv in a `vcxsrv/` subfolder
  next to `ezterm.exe`, so X11 forwarding works out of the box. If you'd
  rather use a system install, delete the bundled folder and install
  [VcXsrv](https://sourceforge.net/projects/vcxsrv/) at
  `%ProgramFiles%\VcXsrv\` — ezTerm falls back to that path.
- **Linux** — needs `webkit2gtk-4.1` and `libssl` (matches the build host).

## Dev quickstart

```bash
# one-time
cargo install tauri-cli --version '^2.0' --locked
cargo install sqlx-cli --no-default-features --features sqlite --locked
cp .env.example .env
npm --prefix ui install

# run (uses cargo tauri dev, which runs the Next.js dev server + Rust)
cargo tauri dev
```

Use `cargo tauri dev`, not `cargo run` — the latter fails with
`frontendDist "../ui/out" doesn't exist` because `ui/out/` is a build artifact.
If you must use `cargo run`, build the UI first:
`npm --prefix ui run build && cargo run`.

### Tests + linters

```bash
cargo test --manifest-path src-tauri/Cargo.toml
npm --prefix ui run typecheck
npm --prefix ui run lint
npm --prefix ui test
```

### Local release build

```bash
cargo tauri build        # full MSI + NSIS installers on Windows
cargo build --release    # raw self-contained binary in target/release/
```

## Architecture

```
ezTerm/
├── src-tauri/       Rust: Tauri commands, SSH/SFTP, vault, local PTY, X server mgmt
├── ui/              Next.js app (static export embedded into the Rust binary)
├── migrations/      sqlx migrations (SQLite)
└── .github/         release workflow
```

- **Command boundary** — all SSH / SFTP / vault / local-PTY / X-server ops live
  in Rust behind Tauri commands. The UI is a renderer + keyboard capture; no
  protocol logic in TypeScript.
- **Terminal data path** — shell output flows from Rust to the UI as raw
  bytes over a Tauri IPC channel the UI creates before it calls
  `ssh_connect` / `local_connect`; the UI buffers until its keystroke
  handler is wired, then arms the channel. Close and error are
  `ssh:close:<id>` / `ssh:error:<id>` events (shared by SSH and local PTY
  drivers); SSH adds `ssh:lost:<id>` when the transport drops without an
  exit status, which drives auto-reconnect. Keystrokes flow the other way through `ssh_write` /
  `local_write` commands. A watchdog fails the tab if the channel stalls.
- **Session kinds** — a single `sessions` table with a `session_kind` column
  (`ssh` / `wsl` / `local`) re-purposes `host` + `username` per kind. The
  connect flow dispatches to either the russh client (SSH) or the
  `portable-pty` backend (WSL / local).
- **Persistent sessions** — `ssh/persist.rs` probes the host on a short exec
  channel (`tmux list-sessions | grep -x` / `screen -ls`, which work on every
  version), then the PTY channel execs an attach (falling back to create if
  the session vanished) or a create instead of `request_shell`. Commands are fixed templates
  plus a name built from a validated hex install id and integers, wrapped in
  `sh -c '…'` so they parse the same under bash, zsh, fish and csh login
  shells. Auto-reconnect is a React-free state machine in
  `ui/lib/reconnect-loop.ts`.
- **X11 forwarding** — russh's `server_channel_open_x11` handler pipes each
  incoming X11 channel bidirectionally into a loopback TCP connection to
  VcXsrv. VcXsrv lifecycle is ref-counted per display.

## CI & Releases

- **Pull requests** (`ci.yml`) run checks only, on GitHub-hosted
  `ubuntu-latest` runners, and only for the parts a PR touches: Rust
  (`cargo fmt --check`, clippy (advisory), `cargo test` with warnings as
  errors, `cargo audit`), UI (`tsc --noEmit`, ESLint, vitest) and site
  (vitest). No Next.js/Astro/Tauri builds or artifacts. Merges to `main`
  don't re-run CI.
- **Releases** (`release.yml`): bump the version in `Cargo.toml`, then
  `gh release create v<version> --generate-notes`. Publishing the release
  builds the portable archives and installers on GitHub-hosted Windows,
  Linux x64, Linux arm64 and macOS runners and uploads them into that
  release. See [docs/RELEASING.md](docs/RELEASING.md).

## Licence

ezTerm is licensed under the **GNU General Public License, version 3** (GPLv3
only — not "or later"). See [LICENSE](LICENSE) for the full text.

Third-party components retain their own licences:
- `russh`, `russh-sftp` — Apache 2.0
- `sqlx`, `tokio` — MIT / Apache 2.0
- `portable-pty` — MIT
- `xterm.js` — MIT
- `lucide-react` — ISC
- VcXsrv (not bundled; user-installed) — GPL v2

## Contributing

Issues and PRs welcome at <https://github.com/ZerosAndOnesLLC/ezTerm>. Please
run `cargo test`, `npm --prefix ui run typecheck`, `npm --prefix ui run lint`, and `npm --prefix ui test`
before opening a PR.

## 패널 단축키

Settings → **키맵**에서 로컬 파일 창, AI Chat, Scripts 메뉴의 열기/닫기 키를 각각 등록할 수 있습니다.
로컬 파일 창 기본값은 Ctrl+Shift+L이며, AI Chat(Ctrl+Shift+A 추천)과 Scripts(Ctrl+Shift+S 추천)는 기존 사용자 키와의 충돌을 피하려고 미지정 상태에서 시작합니다. 추천 키 또는 직접 키를 등록한 뒤 같은 키로 열고 닫습니다. 지정한 조합은 즉시 저장됩니다.
기존 스크립트 키나 다른 패널 키와 겹치면 등록할 수 없습니다. 키맵의 Scripts 메뉴 키는 메뉴만 열고 명령은 실행하지 않습니다.

## PicoLink AI Chat (Windows)

1. 오른쪽 위 **AI Chat → 설정**에서 로컬 `pico-link.exe` 경로와 **데이터 COM**을 지정합니다. **연결 확인** 후 **모델 불러오기**를 누르세요. Pi의 PL4 AI가 활성화되어 있어야 하며, 대시보드 등이 같은 COM을 점유하면 해당 연결을 먼저 닫아야 합니다.
2. 연결된 SSH·로컬 CMD·PowerShell 탭에서 출력 일부를 드래그한 뒤 우클릭 → **AI Chat에 첨부**를 선택합니다. 우클릭 붙여넣기를 쓰는 경우 Ctrl+우클릭으로 메뉴를 엽니다. 첨부는 하나씩, 최대 12,000자이며, 미리보기에서 확인하거나 제거할 수 있습니다. 탭을 바꿔도 첨부 출처는 그대로입니다.
3. **보내기**를 눌러야 질문과 첨부가 Pi에 전달됩니다. 이전 대화, 전체 스크롤백, 키 입력, 로그인 정보는 수집하지 않습니다. 앱을 닫거나 잠그면 대화가 지워지고, 로컬에 저장되는 항목은 EXE 경로·COM·모델·패널 너비뿐입니다. Pi 설정이 OpenRouter 같은 외부 모델이면 입력도 외부로 나갑니다. 전송 전에 로그의 민감정보를 확인하세요.
4. 답변의 코드 블록은 문법 색상과 **복사**를 지원합니다. **바로 실행**은 `uptime`, `df -h`, `free -h`, `ss -ltn` 등 허용된 한 줄 조회 명령만, 대상 탭과 명령을 확인하고 **실행**을 눌렀을 때 동작합니다. 답변이 묶인 탭이 활성 상태이고 연결이 동일해야 합니다. SSH는 그 연결의 별도 명령 채널, CMD·PowerShell은 별도 로컬 프로세스를 사용합니다. CMD는 `ver`, PowerShell은 `Get-Date` 같은 조회 명령부터 지원합니다. 현재 작업 디렉터리나 터미널 입력을 건드리지 않고 결과는 채팅에 표시됩니다. 여러 줄이나 나머지 코드는 복사만 지원합니다.
