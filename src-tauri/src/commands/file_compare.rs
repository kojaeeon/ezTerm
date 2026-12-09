//! Read-only comparison command for the current authenticated SFTP pane.
use crate::{
    comparison::{self, Comparison},
    comparison_read,
    error::{AppError, Result},
    sftp::{FileBrowser, normalise_remote_path},
    state::AppState,
};
use std::{sync::Arc, time::Duration};
use tauri::State;
use tokio::sync::Semaphore;

static ACTIVE: Semaphore = Semaphore::const_new(1);
const READ_DEADLINE: Duration = Duration::from_secs(15);

#[tauri::command]
pub async fn file_compare(
    state: State<'_, AppState>,
    connection_id: u64,
    local_path: String,
    remote_path: String,
    ignore_line_endings: bool,
) -> Result<Comparison> {
    super::require_unlocked(&state).await?;
    if !remote_path.starts_with('/') || remote_path.len() > 16_384 {
        return Err(AppError::Validation(
            "원격 일반 파일의 절대경로가 필요합니다.".into(),
        ));
    }
    let remote_path = normalise_remote_path(&remote_path)?;
    let browser = state
        .sftp
        .get(connection_id)
        .await
        .ok_or(AppError::NotFound)?;
    let FileBrowser::Sftp(handle) = &*browser else {
        return Err(AppError::Validation(
            "활성 SSH/SFTP 연결에서만 비교할 수 있습니다.".into(),
        ));
    };
    let _permit = ACTIVE
        .try_acquire()
        .map_err(|_| AppError::Validation("다른 파일 비교가 진행 중입니다.".into()))?;

    let (local, remote) = tokio::time::timeout(READ_DEADLINE, async {
        tokio::try_join!(comparison_read::local(local_path.clone()), async {
            let session = handle.lock().await;
            comparison_read::remote(&session, &remote_path).await
        })
    })
    .await
    .map_err(|_| AppError::Validation("파일 읽기 시간이 초과되었습니다.".into()))??;

    let result = tokio::task::spawn_blocking(move || {
        comparison::compare(local_path, local, remote_path, remote, ignore_line_endings)
    })
    .await
    .map_err(|_| AppError::Validation("텍스트 비교를 완료하지 못했습니다.".into()))?
    .map_err(|message| AppError::Validation(message.into()))?;
    // Do not reveal already-read content if the owner locked the vault or the
    // pane disconnected while the comparison was in flight.
    super::require_unlocked(&state).await?;
    if !state
        .sftp
        .get(connection_id)
        .await
        .is_some_and(|active| Arc::ptr_eq(&active, &browser))
    {
        return Err(AppError::NotFound);
    }
    Ok(result)
}
