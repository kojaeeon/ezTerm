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
