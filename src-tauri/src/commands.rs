//! Tauri commands the webview calls. Mobile's own; the bodies follow the
//! desktop's commands where one exists (named in each doc comment).

/// Runs blocking work (the server clients are blocking reqwest) off the async
/// runtime's threads.
pub(crate) async fn run_blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| {
        log::error!("a background task failed to finish: {e}");
        format!("background task failed: {e}")
    })?
}

/// What kind of server answers at `url` (Subsonic family or Jellyfin), with
/// its name and version. Asks without credentials. Desktop:
/// `commands/collections.rs::detect_media_server`.
#[tauri::command]
pub async fn detect_media_server(url: String) -> Result<crate::server_detect::DetectedServer, String> {
    run_blocking(move || {
        crate::server_detect::detect_typed(&url).map_err(|e| {
            log::error!("detect_media_server({url}) failed: {e}");
            e
        })
    })
    .await
}
