// Copied from ViboPLR src-tauri/src/commands/library.rs (cue_sheet_get,
// cue_sheet_list, cue_sheet_set, cue_sheet_delete) @ b0749ef0; trimmed for mobile.
//! Cue sheets: the commands over the store (`cue_sheets.rs`). The sheets live
//! in `<app data>/cue-sheets/`, one file per song. On the phone the only
//! writers are plugins (`api.cues.set`, e.g. Community importing a shared
//! sheet); there is no assistant and no editor.

use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::commands::run_blocking;
use crate::cue_sheets::{self, CueSheetRow};

/// The app event a save or delete goes out as: `{ title, artistName }`.
pub const CUES_EVENT: &str = "cue-sheet-changed";

fn app_dir<R: Runtime>(app: &AppHandle<R>) -> Result<std::path::PathBuf, String> {
    app.path().app_data_dir().map_err(|e| {
        log::error!("the app data folder can't be found: {e}");
        e.to_string()
    })
}

/// The cue sheet for a song, or null.
#[tauri::command]
pub async fn cue_sheet_get<R: Runtime>(
    app: AppHandle<R>,
    title: String,
    artist_name: Option<String>,
) -> Result<Option<CueSheetRow>, String> {
    let dir = app_dir(&app)?;
    run_blocking(move || {
        cue_sheets::get_cue_sheet(&dir, &title, artist_name.as_deref()).inspect_err(|e| {
            log::error!("reading the cue sheet of {} — {title} failed: {e}", artist_name.as_deref().unwrap_or("?"));
        })
    })
    .await
}

/// Every stored cue sheet, newest first.
#[tauri::command]
pub async fn cue_sheet_list<R: Runtime>(app: AppHandle<R>) -> Result<Vec<CueSheetRow>, String> {
    let dir = app_dir(&app)?;
    run_blocking(move || {
        cue_sheets::list_cue_sheets(&dir).inspect_err(|e| log::error!("listing the cue sheets failed: {e}"))
    })
    .await
}

/// Validate, normalize and store a cue sheet; returns the stored row (the
/// normalizer drops and sorts). Emits `cue-sheet-changed`, so an open Now
/// Playing screen picks it up mid-song.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn cue_sheet_set<R: Runtime>(
    app: AppHandle<R>,
    title: String,
    artist_name: Option<String>,
    sheet: serde_json::Value,
    author: Option<String>,
    album_name: Option<String>,
    duration_secs: Option<f64>,
) -> Result<CueSheetRow, String> {
    use crate::cue_sheets::{
        ignored_fields, normalize_album, normalize_author, normalize_cue_sheet, normalize_duration, set_cue_sheet,
        CueSheetMeta,
    };
    let dir = app_dir(&app)?;
    let title = title.trim().to_string();
    if title.is_empty() {
        return Err("title is required".into());
    }
    let artist_name = artist_name.map(|a| a.trim().to_string()).filter(|a| !a.is_empty());
    let (row, event_title, event_artist) = run_blocking(move || {
        let author = normalize_author(author.as_deref());
        let album_name = normalize_album(album_name.as_deref());
        let warnings = ignored_fields(&sheet);
        let sheet = normalize_cue_sheet(&sheet).inspect_err(|e| {
            log::warn!(
                "Cue sheet rejected: {} — {} (author {}): {e}",
                artist_name.as_deref().unwrap_or("?"),
                title,
                author.as_deref().unwrap_or("unknown"),
            );
        })?;
        let now_ts: i64 = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let meta = CueSheetMeta {
            album_name: album_name.as_deref(),
            duration_secs: normalize_duration(duration_secs),
            author: author.as_deref(),
        };
        let mut row = set_cue_sheet(&dir, &title, artist_name.as_deref(), &sheet, &meta, now_ts)
            .inspect_err(|e| log::error!("saving the cue sheet of {title} failed: {e}"))?;
        log::info!(
            "Cue sheet saved: {} — {} ({}, {} cues, v{}, author {})",
            artist_name.as_deref().unwrap_or("?"),
            title,
            sheet["mode"].as_str().unwrap_or("cards"),
            sheet["cues"].as_array().map_or(0, |c| c.len()),
            row.version,
            author.as_deref().unwrap_or("unknown"),
        );
        row.warnings = warnings;
        Ok((row, title, artist_name))
    })
    .await?;
    if let Err(e) = app.emit(CUES_EVENT, serde_json::json!({ "title": event_title, "artistName": event_artist })) {
        log::error!("announcing the saved cue sheet failed: {e}");
    }
    Ok(row)
}

/// Returns whether a sheet existed.
#[tauri::command]
pub async fn cue_sheet_delete<R: Runtime>(
    app: AppHandle<R>,
    title: String,
    artist_name: Option<String>,
) -> Result<bool, String> {
    let dir = app_dir(&app)?;
    let (t, a) = (title.clone(), artist_name.clone());
    let existed = run_blocking(move || {
        cue_sheets::delete_cue_sheet(&dir, &t, a.as_deref())
            .inspect_err(|e| log::error!("deleting the cue sheet of {t} failed: {e}"))
    })
    .await?;
    if existed {
        log::info!("Cue sheet deleted: {} — {}", artist_name.as_deref().unwrap_or("?"), title);
        if let Err(e) = app.emit(CUES_EVENT, serde_json::json!({ "title": title, "artistName": artist_name })) {
            log::error!("announcing the deleted cue sheet failed: {e}");
        }
    }
    Ok(existed)
}
