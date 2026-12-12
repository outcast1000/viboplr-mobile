//! Browsing the synced library: the local copy of every server, so lists are
//! instant and work offline. Thin wrappers over the copied desktop queries.

use tauri::State;

use crate::db::AlbumFilter;
use crate::models::{Album, Artist, Track, TrackQuery};
use crate::AppState;

const PAGE_MAX: i64 = 500;

fn clamp(limit: Option<i64>) -> i64 {
    limit.unwrap_or(PAGE_MAX).clamp(1, PAGE_MAX)
}

/// Artists A–Z, a page at a time.
#[tauri::command]
pub async fn browse_artists(state: State<'_, AppState>, offset: Option<i64>, limit: Option<i64>) -> Result<Vec<Artist>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.get_artists_filtered(false, None, Some(clamp(limit)), offset).map_err(|e| {
            log::error!("browse_artists failed: {e}");
            e.to_string()
        })
    })
    .await
}

/// Albums A–Z, or an artist's albums (owned or appearing on).
#[tauri::command]
pub async fn browse_albums(
    state: State<'_, AppState>,
    artist_id: Option<i64>,
    offset: Option<i64>,
    limit: Option<i64>,
) -> Result<Vec<Album>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        let filter = AlbumFilter { artist_id, ..Default::default() };
        db.get_albums(filter, None, Some(clamp(limit)), offset).map_err(|e| {
            log::error!("browse_albums(artist {artist_id:?}) failed: {e}");
            e.to_string()
        })
    })
    .await
}

/// An album's tracks by track number, then title. The library stores no disc
/// number (nor does the desktop's), so a multi-disc album interleaves its discs;
/// see UPSTREAM.md, Back to desktop.
#[tauri::command]
pub async fn album_tracks(state: State<'_, AppState>, album_id: i64) -> Result<Vec<Track>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.get_tracks(&TrackQuery { album_id: Some(album_id), ..Default::default() }).map_err(|e| {
            log::error!("album_tracks({album_id}) failed: {e}");
            e.to_string()
        })
    })
    .await
}
