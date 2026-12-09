//! Read-only physical filesystem + authenticated SFTP reads for file comparison.
use crate::comparison::MAX_BYTES;
use crate::error::{AppError, Result};
use russh_sftp::{client::SftpSession, protocol::FileAttributes};
use std::{
    fs::{self, Metadata, OpenOptions},
    io::Read,
    path::{Component, Path},
};
use tokio::{io::AsyncReadExt, sync::Semaphore};

static LOCAL_READS: Semaphore = Semaphore::const_new(1);

pub(crate) fn local_regular(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // FILE_ATTRIBUTE_REPARSE_POINT: reject links, junctions and other
        // redirected placeholders without opening their targets.
        if metadata.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    metadata.is_file()
}

fn validated_local_path(path: &str) -> Result<&Path> {
    let candidate = Path::new(path);
    if path.len() > 32_768
        || path.contains('\0')
        || !candidate.is_absolute()
        || candidate.components().any(|p| p == Component::ParentDir)
    {
        return Err(AppError::Validation(
            "로컬 정규 절대경로의 일반 파일을 선택하세요.".into(),
        ));
    }
    #[cfg(windows)]
    {
        use std::path::Prefix;
        // Restrict device and alternate stream namespaces not offered by the
        // file pane, including network named pipes such as \\server\pipe\.
        let valid_prefix = match candidate.components().next() {
            Some(Component::Prefix(prefix)) => match prefix.kind() {
                Prefix::Disk(_) | Prefix::VerbatimDisk(_) => true,
                Prefix::UNC(_, share) | Prefix::VerbatimUNC(_, share) => {
                    let share = share.to_string_lossy().to_ascii_lowercase();
                    !matches!(share.as_str(), "pipe" | "mailslot" | "ipc$")
                }
                _ => false,
            },
            _ => false,
        };
        if !valid_prefix
            || candidate.components().any(|part| {
                let Component::Normal(name) = part else {
                    return false;
                };
                let name = name.to_string_lossy();
                if name.contains(':') {
                    return true;
                }
                // DOS device names can also be addressed under ordinary drive
                // prefixes, with extensions (e.g. C:\dir\NUL.txt).
                let stem = name
                    .split('.')
                    .next()
                    .unwrap_or_default()
                    .trim_end()
                    .to_ascii_uppercase();
                matches!(
                    stem.as_str(),
                    "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
                ) || stem
                    .strip_prefix("COM")
                    .or_else(|| stem.strip_prefix("LPT"))
                    .is_some_and(|n| n.chars().count() == 1 && "0123456789¹²³".contains(n))
            })
        {
            return Err(AppError::Validation(
                "로컬 장치 경로나 대체 스트림은 비교할 수 없습니다.".into(),
            ));
        }
    }
    Ok(candidate)
}

fn same_file_sample(before: &Metadata, after: &Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if before.dev() != after.dev() || before.ino() != after.ino() {
            return false;
        }
    }
    local_regular(after)
        && before.len() == after.len()
        && before.modified().ok() == after.modified().ok()
}

fn local_snapshot(value: &str) -> Result<Vec<u8>> {
    let candidate = validated_local_path(value)?;
    let before = fs::symlink_metadata(candidate)?;
    if !local_regular(&before) {
        return Err(AppError::Validation(
            "로컬 파일은 심볼릭 링크가 아닌 일반 파일이어야 합니다.".into(),
        ));
    }
    if before.len() > MAX_BYTES as u64 {
        return Err(AppError::Validation(
            "로컬 파일이 2 MiB를 초과합니다.".into(),
        ));
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // O_NONBLOCK also avoids waiting on a FIFO introduced between LSTAT
        // and OPEN. The opened handle must still be a regular file.
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_OPEN_REPARSE_POINT: do not follow a reparse point if the
        // file was swapped after the initial check.
        options.custom_flags(0x00200000);
    }
    let mut file = options.open(candidate)?;
    let opened = file.metadata()?;
    let changed =
        || AppError::Validation("비교 중 로컬 파일이 변경되었습니다. 다시 시도하세요.".into());
    if !same_file_sample(&before, &opened) {
        return Err(changed());
    }
    let mut content = Vec::with_capacity(opened.len() as usize);
    (&mut file)
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut content)?;
    if content.len() > MAX_BYTES {
        return Err(AppError::Validation(
            "로컬 파일이 2 MiB를 초과합니다.".into(),
        ));
    }
    if content.len() as u64 != opened.len()
        || !same_file_sample(&opened, &file.metadata()?)
        || !same_file_sample(&opened, &fs::symlink_metadata(candidate)?)
    {
        return Err(changed());
    }
    Ok(content)
}

pub async fn local(value: String) -> Result<Vec<u8>> {
    let slot = LOCAL_READS
        .try_acquire()
        .map_err(|_| AppError::Validation("아직 이전 로컬 파일 읽기가 진행 중입니다.".into()))?;
    tokio::task::spawn_blocking(move || {
        // If the caller times out on a slow mounted volume, keep this slot
        // until the OS read exits, rather than starting more blocked workers.
        let _permit = slot;
        local_snapshot(&value)
    })
    .await
    .map_err(|_| AppError::Validation("로컬 파일을 읽지 못했습니다.".into()))?
}

fn remote_regular(attrs: &FileAttributes) -> Result<()> {
    if !attrs.file_type().is_file() {
        return Err(AppError::Validation(
            "원격 파일은 심볼릭 링크가 아닌 일반 파일이어야 합니다.".into(),
        ));
    }
    if attrs.size.is_some_and(|size| size > MAX_BYTES as u64) {
        return Err(AppError::Validation(
            "원격 파일이 2 MiB를 초과합니다.".into(),
        ));
    }
    Ok(())
}

fn remote_changed(before: &FileAttributes, after: &FileAttributes) -> bool {
    [
        before.size.zip(after.size).is_some_and(|(a, b)| a != b),
        before.mtime.zip(after.mtime).is_some_and(|(a, b)| a != b),
    ]
    .into_iter()
    .any(|differs| differs)
}

pub async fn remote(session: &SftpSession, path: &str) -> Result<Vec<u8>> {
    let before = session.symlink_metadata(path).await?;
    remote_regular(&before)?;
    // Existing active SFTP channel; SftpSession::open uses SSH_FXF_READ only.
    let mut file = session.open(path).await?;
    let contents = async {
        let opened = file.metadata().await?;
        remote_regular(&opened)?;
        let changed =
            || AppError::Validation("비교 중 원격 파일이 변경되었습니다. 다시 시도하세요.".into());
        if remote_changed(&before, &opened) {
            return Err(changed());
        }
        let mut data = Vec::with_capacity(opened.size.or(before.size).unwrap_or_default() as usize);
        (&mut file)
            .take(MAX_BYTES as u64 + 1)
            .read_to_end(&mut data)
            .await?;
        if data.len() > MAX_BYTES {
            return Err(AppError::Validation(
                "원격 파일이 2 MiB를 초과합니다.".into(),
            ));
        }
        let handle_after = file.metadata().await?;
        let path_after = session.symlink_metadata(path).await?;
        remote_regular(&handle_after)?;
        remote_regular(&path_after)?;
        if remote_changed(&before, &path_after)
            || remote_changed(&opened, &handle_after)
            || remote_changed(&before, &handle_after)
            || remote_changed(&opened, &path_after)
            || [before.size, opened.size, handle_after.size, path_after.size]
                .into_iter()
                .flatten()
                .any(|size| size != data.len() as u64)
        {
            return Err(changed());
        }
        Ok(data)
    }
    .await;
    // File::Drop also sends a non-blocking CLOSE if the outer deadline cancels
    // the future while a stalled server has the handle open.
    let closed = file.close().await;
    let data = contents?;
    closed?;
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn local_reads_bounded_file_without_modifying_it() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("한글 파일.md");
        let bytes = b"no local changes\n";
        fs::write(&path, bytes).unwrap();
        assert_eq!(
            local(path.to_string_lossy().into_owned()).await.unwrap(),
            bytes
        );
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 1);
        assert!(local_snapshot(temp.path().to_str().unwrap()).is_err());
        let large = temp.path().join("large.txt");
        fs::File::create(&large)
            .unwrap()
            .set_len(MAX_BYTES as u64 + 1)
            .unwrap();
        assert!(
            local_snapshot(large.to_str().unwrap())
                .unwrap_err()
                .to_string()
                .contains("2 MiB")
        );
        #[cfg(unix)]
        {
            let link = temp.path().join("alias.md");
            std::os::unix::fs::symlink(path, &link).unwrap();
            assert!(local_snapshot(link.to_str().unwrap()).is_err());
        }
    }

    #[tokio::test]
    async fn remote_read_uses_only_read_open_and_close_and_rejects_link_and_growing_size() {
        use russh_sftp::{
            protocol::{Attrs, Data, Handle, OpenFlags, Status, StatusCode},
            server::Handler,
        };
        #[derive(Clone)]
        struct Stub {
            events: std::sync::Arc<std::sync::Mutex<Vec<&'static str>>>,
            reported: u64,
            mode: u32,
        }
        impl Stub {
            fn attrs(&self, id: u32) -> Attrs {
                let mut attrs = FileAttributes::empty();
                attrs.size = Some(self.reported);
                attrs.mtime = Some(7);
                attrs.permissions = Some(self.mode);
                Attrs { id, attrs }
            }
        }
        impl Handler for Stub {
            type Error = StatusCode;
            fn unimplemented(&self) -> Self::Error {
                self.events.lock().unwrap().push("unexpected");
                StatusCode::OpUnsupported
            }
            async fn lstat(
                &mut self,
                id: u32,
                _: String,
            ) -> std::result::Result<Attrs, Self::Error> {
                self.events.lock().unwrap().push("lstat");
                Ok(self.attrs(id))
            }
            async fn fstat(
                &mut self,
                id: u32,
                _: String,
            ) -> std::result::Result<Attrs, Self::Error> {
                self.events.lock().unwrap().push("fstat");
                Ok(self.attrs(id))
            }
            async fn open(
                &mut self,
                id: u32,
                _: String,
                flags: OpenFlags,
                _: FileAttributes,
            ) -> std::result::Result<Handle, Self::Error> {
                assert_eq!(flags.bits(), OpenFlags::READ.bits());
                self.events.lock().unwrap().push("open-read");
                Ok(Handle {
                    id,
                    handle: "fixture".into(),
                })
            }
            async fn read(
                &mut self,
                id: u32,
                _: String,
                offset: u64,
                _: u32,
            ) -> std::result::Result<Data, Self::Error> {
                self.events.lock().unwrap().push("read");
                if offset == 0 {
                    Ok(Data {
                        id,
                        data: b"abc".to_vec(),
                    })
                } else {
                    Err(StatusCode::Eof)
                }
            }
            async fn close(
                &mut self,
                id: u32,
                _: String,
            ) -> std::result::Result<Status, Self::Error> {
                self.events.lock().unwrap().push("close");
                Ok(Status {
                    id,
                    status_code: StatusCode::Ok,
                    error_message: String::new(),
                    language_tag: String::new(),
                })
            }
        }
        for (mode, size, expect_ok, expected_open) in [
            (0o100644, 3, true, true),
            (0o120777, 3, false, false),
            (0o100644, 2, false, true),
            (0o100644, MAX_BYTES as u64 + 1, false, false),
        ] {
            let (client, server) = tokio::io::duplex(64 * 1024);
            let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
            let fixture = Stub {
                events: events.clone(),
                reported: size,
                mode,
            };
            russh_sftp::server::run(server, fixture).await;
            let session = SftpSession::new(client).await.unwrap();
            let result =
                tokio::time::timeout(Duration::from_secs(2), remote(&session, "/test.txt"))
                    .await
                    .unwrap();
            assert_eq!(result.is_ok(), expect_ok);
            if expect_ok {
                assert_eq!(result.unwrap(), b"abc");
            }
            let events = events.lock().unwrap();
            assert!(!events.contains(&"unexpected"));
            assert_eq!(events.contains(&"open-read"), expected_open);
            assert_eq!(events.contains(&"close"), expected_open);
        }
    }
}
