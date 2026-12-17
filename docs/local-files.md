# Local file explorer (custom build)

Use the **Local files** button above the terminal tabs to open the local file
browser. It is available without an active terminal session and can remain
beside the SSH/SFTP view.

- Click a drive, use Home, or enter an absolute folder/UNC path and press Enter.
- Double-click a folder, or focus its row and press Enter, to enter it.
- Back, Forward, Up, Refresh, and the folder picker provide navigation.
- Filter matches names in the current folder. Hidden includes Windows hidden
  attributes and dotfiles.
- Click a file to see its size and modification time. Copy path copies the
  selected item's path, or the current folder when nothing is selected.
- Drag the right edge to resize. The last visited directory is remembered.
- Use the arrow next to Home to choose a home folder, use the current folder,
  or restore the default user home. Right-clicking Home opens the same menu.
- The address bar's star adds or removes the current folder from the bookmarks
  bar. Click a bookmark to navigate; right-click to rename, reorder, remove,
  open in Windows Explorer, or make it Home. Preferences persist locally.
- Right-click a file, folder, or the empty list background for Windows Explorer.
  Files open their containing folder; folder entries open that folder directly.
- File and folder icons come from the Windows shell, including associated apps
  and executables' own icons. Visible rows load first in small batches; results
  are cached. A generic icon remains if the shell cannot provide one.

Right-click a row for **파일 경로 복사**, **파일 복사**, and **열기 / 실행**.
File copy puts the file on the Windows clipboard for Ctrl+V in Explorer;
Open uses the registered Windows application, including normal execution for
executables. Double-clicking a file also opens it.

Drag an individual file from this panel onto a connected local PowerShell or
CMD terminal to copy it into that shell's current folder. A drop highlight shows
the destination. Existing files are never overwritten. Folder drags and external
Explorer-to-terminal drags are not included in this custom interaction.

Reconnect local tabs after upgrading so their prompts report the current folder.
The app installs a per-session prompt wrapper; no profile files are edited.
Unsupported shells, non-filesystem PowerShell locations, and unavailable current
folders cause an error rather than guessing a destination. A copy uses the most
recent prompt's folder, captured at the instant of the drop.

Existing SFTP upload/download actions remain in the SFTP pane.

## SFTP folder favorites

The SFTP pane has a favorites bar below its path toolbar. After connecting,
click the star to save or remove the current remote folder. Click a bookmark
to navigate; right-click it to rename or delete it. Up to 100 folders can be
saved per server, port, and username. Tabs for the same endpoint share changes
immediately, and bookmarks persist locally across app restarts. WSL favorites
are stored separately by distribution and user. Remote paths remain
case-sensitive. These bookmarks are local UI preferences, not vault-synced data.

Backend directory enumeration runs on a blocking worker, and the IPC commands
require the vault to be unlocked. Navigation discards stale responses so a slow
folder request cannot replace a newer one.

This is a local modification of upstream 1.15.0. Installing an upstream update
may replace the custom executable and remove this panel.

## Optional empty master password

This fork allows an empty master password. On first launch, leave both password
fields empty and press Enter. Subsequent launches still show the unlock screen;
press Enter to submit the empty password.

For an existing password-protected vault, unlock with its current password first,
then use Change master password: enter the current password and leave both new
password fields empty. The credentials are re-encrypted with the chosen password;
existing nonempty-password vaults cannot be unlocked by submitting an empty one.
An empty password can also be changed back to a nonempty password later.

## Validation

The bookmark parser tests cover persisted home, renamed favorites, malformed
storage, and case-insensitive Windows path deduplication. Native tests obtain
and decode transparent PNGs for a folder, a Unicode-named text file, and an EXE.
A browser fixture with a mocked filesystem verifies bookmarking, renaming,
home navigation, persisted state after reload, and context-menu layout.
The fixture is removed before release builds and is not part of the application.

## 파일 복제와 로컬 ezedit

- **로컬 파일 / SSH SFTP:** 일반 파일을 우클릭해 **파일 복제…**를 선택합니다.
  같은 폴더에서 기본 이름(예: query - 복사본.sql)을 바꿀 수 있습니다.
  원본이나 같은 이름의 파일은 덮어쓰지 않습니다. SSH에서는 파일 내용만 복제하며
  소유권·권한은 복제하지 않습니다. 폴더, 심볼릭 링크, WSL 파일 창은 제외됩니다.
- **로컬 파일:** **ezedit로 열기**를 선택하면 오른쪽 작업 영역에 Helix가 열립니다.
  쉘을 먼저 열 필요가 없습니다. 기존 터미널 연결은 유지됩니다.
  목록과 편집기 사이 경계선을 끌어 넓이를 변경할 수 있습니다.
  **:wq**로 저장 후 터미널로 돌아갑니다. **:q**는 미저장 변경이 있으면 종료하지 않으며,
  변경을 버리려면 **:q!**를 사용합니다.
- **설정 → 키맵:** 기본 **Ctrl+Shift+L**로 로컬 파일 목록만 열거나 닫습니다.
  목록을 숨겨도 편집기는 계속 열려 있습니다. 스크립트에 같은 키가 이미 지정돼 있다면
  기존 스크립트 키를 보존하고, 키맵에서 다른 조합을 선택할 수 있습니다.

## 로컬 ↔ SSH SFTP 파일 비교

1. 로컬 파일 목록에서 비교할 일반 파일을 우클릭하고 **비교 기준으로 지정**을
   누릅니다.
2. 연결된 SSH 탭의 SFTP 목록에서 상대 파일을 우클릭하고 **기준 파일과 비교**를
   누릅니다. 파일명이 같아도 자동으로 선택하지 않습니다.
3. 오른쪽 작업 영역에 파일 경로와 줄 번호가 나란히 표시됩니다.
   **이전 / 다음**으로 변경 위치를 이동할 수 있습니다. 빨간 줄은 로컬 쪽,
   초록 줄은 SFTP 쪽이며, 진한 강조는 해당 줄 안에서 실제로 달라진 부분입니다.
4. 기본으로 CRLF/LF 줄바꿈 종류만 무시합니다. 들여쓰기, 공백, 코드의 실제 내용은
   비교합니다. 옵션을 끄면 줄바꿈 종류 차이도 확인할 수 있습니다.
5. 비교창에서는 어느 파일에도 쓰지 않습니다. 변경이 필요할 때는
   **로컬 ezedit / 원격 ezedit**로 이동하고 기존 Helix 저장 절차를 사용합니다.
   비교창을 닫으면 원래 작업 화면으로 돌아갑니다.

비교 엔진은 Rust `similar`를 사용하며 별도의 편집기나 인터넷 연결이 필요 없습니다.
SFTP 파일을 읽을 때는 기존 SSH 연결과 호스트 키 검증을 그대로 사용합니다.
UTF-8 텍스트(UTF-8 BOM 포함)만 지원하며, 바이너리·폴더·심볼릭 링크·WSL 파일은
비교하지 않습니다. 비교를 위해 내려받은 내용은 디스크에 저장하지 않습니다.

- 비교 상한은 파일당 **2 MiB / 12,000줄**, 한 줄당 **32 KiB**입니다.
  큰 파일에서는 읽기 전용 줄 비교를 유지하면서 글자 단위 강조를 생략할 수 있습니다.
- 비교 동작은 기본 탭 화면에서 제공되며 터미널 출력은 그대로 보존합니다.

## SSH SFTP 파일 복사·붙여넣기

- SSH SFTP 파일 목록에서 일반 파일을 하나 이상 선택하고 **Ctrl+C** (또는 우클릭 → **파일 복사**).
- 같은 연결에서 대상 폴더로 이동한 뒤 **Ctrl+V** (또는 목록 우클릭 → **여기에 붙여넣기**). 대상 폴더 행 우클릭으로도 바로 붙여넣을 수 있습니다.
- 대상에 같은 이름이 있으면 새 이름을 입력하거나 해당 파일만 건너뜁니다. 덮어쓰지 않습니다.
- 목록의 복사 정보는 eZTerm 안에서만 유지되며 SSH 연결이 바뀌면 사용할 수 없습니다. 폴더와 심볼릭 링크는 복사 대상에서 제외됩니다. **Ctrl+Shift+C**는 클립보드에 경로 텍스트만 복사합니다.


## 로컬 파일 복사·붙여넣기

- **Local files**에서 일반 파일을 선택한 뒤 **Ctrl+C**, 대상 폴더로 이동해 목록에 포커스를 두고 **Ctrl+V**를 누릅니다. Ctrl/Shift 클릭으로 여러 파일을 선택할 수 있습니다.
- 우클릭 **파일 복사 / 여기에 붙여넣기**도 지원하며, 대상 폴더 행을 우클릭해서 바로 붙여넣을 수 있습니다.
- 이름이 겹치면 새 이름으로 복사하거나 해당 파일만 건너뜁니다. 기존 파일은 덮어쓰지 않습니다. 폴더와 심볼릭 링크는 복사 대상에서 제외됩니다.
- 내부 복사 목록은 Windows 탐색기 클립보드와 별개입니다. 기존 OS 연동은 **Windows 탐색기용 파일 복사**, 경로 복사는 **파일 경로 복사** 또는 목록의 **Ctrl+Shift+C**를 사용합니다.


## 로컬 ↔ SSH SFTP 창 사이 드래그

- **Local files → SSH SFTP**: 일반 파일을 놓으면 업로드합니다. **SSH SFTP → Local files**는 다운로드입니다.
- 목록에 놓으면 현재 폴더, 폴더 행에 놓으면 그 폴더에 저장됩니다. 여러 일반 파일을 선택한 채 드래그할 수 있습니다.
- 원본은 그대로 두고 같은 이름은 건너뜁니다. 폴더 자체와 심볼릭 링크는 복사하지 않습니다. 이 기능은 앱 안의 두 창 사이에서만 동작합니다.
