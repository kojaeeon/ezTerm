# ezTerm main 변경 후 수동 포터블 배포

ezTerm main의 변경 작업이 완료되면 해당 커밋의 Windows x64 포터블을 빌드하고
kojaeeon/move의 portable/ezterm/에 ZIP으로 반영합니다.
빌드 성공만으로 완료라고 보고하지 않으며 move main 반영까지 확인합니다.
이 문서는 수동 작업 절차이며 자동 배포 트리거를 추가하지 않습니다.

## 배포 구성

- 소스: https://github.com/kojaeeon/ezTerm
- 빌드: .github/workflows/windows-exe.yml (Windows EXE)
- artifact: ezTerm-windows-x64-exe
- 배포: https://github.com/kojaeeon/move/tree/main/portable/ezterm
- 갱신 파일: ezTerm-portable-windows-x64.zip, SHA256SUMS, README.md
- ZIP 루트 필수 구성: ezterm.exe, helix/hx.exe, helix/runtime/
- WebView2 Runtime 필요. 이 EXE 빌드는 선택 기능인 VcXsrv를 포함하지 않습니다.

## 1. main 커밋의 Windows 빌드

GitHub CLI(gh), Git, Python이 준비되고 두 저장소에 접근 가능한 환경에서 수행합니다.
PowerShell 예시입니다.

~~~powershell
$sourceSha = gh api repos/kojaeeon/ezTerm/commits/main --jq '.sha'
if ($LASTEXITCODE -ne 0) { throw 'main 조회 실패' }
gh run list --repo kojaeeon/ezTerm --workflow windows-exe.yml --branch main --commit $sourceSha
~~~

같은 SHA의 실행이 있으면 해당 빌드를 사용합니다. 실행이 없거나 재빌드가 필요하면:

~~~powershell
gh workflow run windows-exe.yml --repo kojaeeon/ezTerm --ref main
gh run list --repo kojaeeon/ezTerm --workflow windows-exe.yml --branch main --commit $sourceSha
$runId = Read-Host '목록에서 대상 커밋의 실행 번호 입력'
gh run watch $runId --repo kojaeeon/ezTerm --exit-status
if ($LASTEXITCODE -ne 0) { throw '빌드 실패: 배포 중단' }
$run = gh api "repos/kojaeeon/ezTerm/actions/runs/$runId" | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $run.head_sha -ne $sourceSha -or $run.head_branch -ne 'main' -or $run.conclusion -ne 'success') {
    throw '성공한 main 대상 커밋의 빌드가 아님'
}
~~~

기존 Windows EXE 액션은 UI 빌드, Helix 스테이징, Rust MSVC 빌드와 포터블 묶음을 수행합니다.
일부 소스 경로의 push에서만 자동 실행되므로 모든 main 변경에 빌드가 생긴다고 가정하지 않습니다.
빌드 실패 시 기존 배포 ZIP을 유지하고 실패 원인을 보고합니다.

## 2. 원본 artifact ZIP 다운로드와 검증

~~~powershell
$work = Join-Path ([IO.Path]::GetTempPath()) ('ezterm-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $work | Out-Null
$artifacts = gh api "repos/kojaeeon/ezTerm/actions/runs/$runId/artifacts" | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'artifact 조회 실패' }
$artifact = @($artifacts.artifacts | Where-Object { $_.name -eq 'ezTerm-windows-x64-exe' -and -not $_.expired })
if ($artifact.Count -ne 1) { throw '유효한 포터블 artifact를 찾지 못함' }
$zip = Join-Path $work 'ezTerm-portable-windows-x64.zip'
$artifactUrl = "repos/kojaeeon/ezTerm/actions/artifacts/$($artifact[0].id)/zip"
python -c "import pathlib,subprocess,sys; pathlib.Path(sys.argv[2]).write_bytes(subprocess.check_output(['gh','api',sys.argv[1]]))" $artifactUrl $zip
if ($LASTEXITCODE -ne 0) { throw 'ZIP 다운로드 실패' }
$hash = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
if ($artifact[0].digest -ne "sha256:$hash") { throw 'artifact SHA-256 불일치 또는 digest 없음' }
Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $work 'check')
foreach ($relative in @('ezterm.exe', 'helix/hx.exe', 'helix/runtime')) {
    if (-not (Test-Path (Join-Path (Join-Path $work 'check') $relative))) { throw "필수 파일 누락: $relative" }
}
~~~

바이너리 다운로드는 Python으로 처리하여 Windows PowerShell의 출력 변환을 피합니다.
ZIP에 별도 상위 폴더를 씌워 재압축하지 않습니다.
artifact 만료 시 해당 소스의 빌드를 다시 준비합니다.
가능한 Windows 환경에서 압축 해제 후 앱 시작과 변경 기능을 확인합니다.
실제 SSH 연결을 검증하지 못했다면 완료 보고에 그 제한을 명시합니다.

## 3. move main에 ZIP·체크섬·이력 반영

로컬 move 체크아웃에서 실행합니다. 미커밋 변경이 있으면 작업을 분리합니다.

~~~powershell
if (git status --porcelain) { throw 'move 작업 폴더에 미커밋 변경이 있음' }
git switch main
if ($LASTEXITCODE -ne 0) { throw 'main 전환 실패' }
git pull --ff-only origin main
if ($LASTEXITCODE -ne 0) { throw 'move 최신 조회 실패' }
Copy-Item -LiteralPath $zip -Destination portable/ezterm/ezTerm-portable-windows-x64.zip
"$hash  portable/ezterm/ezTerm-portable-windows-x64.zip" | Set-Content -Encoding ascii portable/ezterm/SHA256SUMS
~~~

portable/ezterm/README.md의 사용법을 보존하고 다음을 실제 값으로 갱신합니다.

- Source commit: 위에서 확인한 $sourceSha의 실제 SHA
- Build: https://github.com/kojaeeon/ezTerm/actions/runs/ 뒤에 $runId의 실제 실행 번호를 붙인 주소
- 새 기능과 실행 조건이 달라졌다면 사용법도 반영

~~~powershell
git diff -- portable/ezterm/README.md portable/ezterm/SHA256SUMS
git add -- portable/ezterm/ezTerm-portable-windows-x64.zip portable/ezterm/SHA256SUMS portable/ezterm/README.md
git commit -m "Update ezTerm portable from $sourceSha"
if ($LASTEXITCODE -ne 0) { throw 'move 커밋 실패' }
git push origin main
if ($LASTEXITCODE -ne 0) { throw 'move 푸시 실패' }
~~~

소스 main이 빌드 도중 이동했다면 최신 변경을 포함하도록 다시 빌드하거나 이번 ZIP의 SHA를 명확히 보고합니다.
force push를 사용하지 않으며 portable/ezterm 이외의 포터블·play 파일은 수정하거나 삭제하지 않습니다.
원격 move main에서 ZIP·SHA256SUMS·README와 배포 커밋 반영을 확인합니다.

## 기존 가져오기 액션 주의

move의 .github/workflows/import-ezterm.yml은 이 문서 작성 시점에 RUN_ID와 기대 SOURCE_SHA가
과거의 특정 빌드로 고정되어 있습니다. 그대로 실행하면 최신 main을 가져오지 않습니다.
이 수동 절차에서는 해당 액션을 사용하지 않고 검증한 artifact를 직접 반영합니다.
워크플로 수정은 별도 작업으로 처리합니다.

## 완료 보고

소스 SHA, 빌드 링크, move 커밋 링크, ZIP 다운로드 링크, SHA-256, 실제 테스트 범위를 기록합니다.
문서만 변경한 작업과 실행 파일 변경을 포함한 작업을 구분해 기록합니다.
