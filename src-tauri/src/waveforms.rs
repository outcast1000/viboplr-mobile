// Copied from ViboPLR src-tauri/src/commands/waveforms.rs (get_cached_waveform,
// cache_waveform) @ b0749ef0; trimmed for mobile.
//! Waveforms for the seek bar. The phone computes none: a waveform comes from
//! a plugin that has one someone else shared (Community's `waveforms.onLookup`),
//! and is kept here, one JSON file per song under `<app data>/waveforms/`, so
//! the next play asks nobody. Also the audio facts such a lookup matches on.

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use crate::commands::run_blocking;
use crate::AppState;

fn cache_path<R: Runtime>(app: &AppHandle<R>, key: &str) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| {
        log::error!("the app data folder can't be found: {e}");
        e.to_string()
    })?;
    Ok(dir.join("waveforms").join(format!("{:x}.json", md5::compute(key))))
}

/// The cached waveform for a key (`waveformKey` in the webview), or null.
#[tauri::command]
pub async fn get_cached_waveform<R: Runtime>(app: AppHandle<R>, key: String) -> Result<Option<serde_json::Value>, String> {
    let path = cache_path(&app, &key)?;
    run_blocking(move || {
        let data = match std::fs::read_to_string(&path) {
            Ok(d) => d,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => {
                log::error!("reading the cached waveform {} failed: {e}", path.display());
                return Ok(None);
            }
        };
        match serde_json::from_str(&data) {
            Ok(v) => Ok(Some(v)),
            Err(e) => {
                log::error!("the cached waveform {} doesn't parse: {e}", path.display());
                Ok(None)
            }
        }
    })
    .await
}

#[tauri::command]
pub async fn cache_waveform<R: Runtime>(app: AppHandle<R>, key: String, waveform: serde_json::Value) -> Result<(), String> {
    let path = cache_path(&app, &key)?;
    run_blocking(move || {
        let write = || -> Result<(), String> {
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            }
            let json = serde_json::to_string(&waveform).map_err(|e| e.to_string())?;
            std::fs::write(&path, json).map_err(|e| e.to_string())
        };
        write().inspect_err(|e| log::error!("caching the waveform {} failed: {e}", path.display()))
    })
    .await
}

/// What the library knows of a track's copy beyond the queue entry, for a
/// waveform lookup's facts (desktop `buildTrackAudioFacts`: the codec is the
/// track's format).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackAudioExtras {
    pub album_artist_name: Option<String>,
    pub codec: Option<String>,
}

#[tauri::command]
pub async fn track_audio_extras<R: Runtime>(app: AppHandle<R>, track_id: i64) -> Result<TrackAudioExtras, String> {
    let db = app.state::<AppState>().db.clone();
    run_blocking(move || {
        let t = db.get_track_by_id(track_id).map_err(|e| {
            log::error!("reading track {track_id} for its audio facts failed: {e}");
            e.to_string()
        })?;
        Ok(TrackAudioExtras {
            album_artist_name: t.album_artist_name,
            codec: t.format.map(|f| f.to_lowercase()).filter(|f| !f.is_empty()),
        })
    })
    .await
}
