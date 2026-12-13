// Copied from ViboPLR src-tauri/src/commands/history.rs @ d0c97b9e; trimmed for mobile.
//! The History screen's reads: its three tabs (Plays, Tracks, Artists) one
//! page at a time, each with its total, and the total play count. They run on
//! the read-only connection, so a sync's writes never hold them up.

use tauri::State;

use crate::models::{HistoryArtistStats, HistoryEntry, HistoryMostPlayed, HistoryPage, HistoryPageQuery, SortKey};
use crate::AppState;

fn logged<T>(what: &str, r: rusqlite::Result<T>) -> Result<T, String> {
    r.map_err(|e| {
        log::error!("{what} failed: {e}");
        e.to_string()
    })
}

// `sinceTs` limits the window and `asOf` ignores plays after the first page
// was read (see `models::HistoryPageQuery`); `sortChain` uses the tab's own
// field names — anything else is ignored. `limit: 0` answers only the total.

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn history_recent_page(
    state: State<'_, AppState>,
    query: Option<String>,
    since_ts: Option<i64>,
    as_of: Option<i64>,
    sort_chain: Option<Vec<SortKey>>,
    offset: i64,
    limit: i64,
) -> Result<HistoryPage<HistoryEntry>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        let sort = sort_chain.unwrap_or_default();
        logged(
            "history_recent_page",
            db.history_recent_page(&HistoryPageQuery { query: query.as_deref(), since_ts, as_of, sort: &sort, offset, limit }),
        )
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn history_tracks_page(
    state: State<'_, AppState>,
    query: Option<String>,
    since_ts: Option<i64>,
    as_of: Option<i64>,
    sort_chain: Option<Vec<SortKey>>,
    offset: i64,
    limit: i64,
) -> Result<HistoryPage<HistoryMostPlayed>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        let sort = sort_chain.unwrap_or_default();
        logged(
            "history_tracks_page",
            db.history_tracks_page(&HistoryPageQuery { query: query.as_deref(), since_ts, as_of, sort: &sort, offset, limit }),
        )
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn history_artists_page(
    state: State<'_, AppState>,
    query: Option<String>,
    since_ts: Option<i64>,
    as_of: Option<i64>,
    sort_chain: Option<Vec<SortKey>>,
    offset: i64,
    limit: i64,
) -> Result<HistoryPage<HistoryArtistStats>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        let sort = sort_chain.unwrap_or_default();
        logged(
            "history_artists_page",
            db.history_artists_page(&HistoryPageQuery { query: query.as_deref(), since_ts, as_of, sort: &sort, offset, limit }),
        )
    })
    .await
}

#[tauri::command]
pub async fn get_history_play_count(state: State<'_, AppState>) -> Result<i64, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || logged("get_history_play_count", db.get_history_play_count())).await
}
