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

// --- Search ---------------------------------------------------------------

use serde::Serialize;

use crate::db::strip_diacritics;
use crate::models::{SearchAllResults, SearchEntityResult, SortKey};

/// What leads the results: one entity, shown large with its own play button.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum TopResult {
    Artist { id: i64 },
    Album { id: i64 },
    Track { id: i64 },
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchResults {
    #[serde(flatten)]
    pub all: SearchAllResults,
    pub top: Option<TopResult>,
}

/// Case- and accent-insensitive, as the FTS search itself is.
fn fold(s: &str) -> String {
    strip_diacritics(s).trim().to_lowercase()
}

/// The entity the query most likely names: an exact artist, then an exact
/// album, then an exact track title; then an artist whose name starts with
/// the query; else the best track. Search already ranks within each kind.
pub fn pick_top(query: &str, r: &SearchAllResults) -> Option<TopResult> {
    let q = fold(query);
    if q.is_empty() {
        return None;
    }
    if let Some(a) = r.artists.iter().find(|a| fold(&a.name) == q) {
        return Some(TopResult::Artist { id: a.id });
    }
    if let Some(a) = r.albums.iter().find(|a| fold(&a.title) == q) {
        return Some(TopResult::Album { id: a.id });
    }
    if let Some(t) = r.tracks.iter().find(|t| fold(&t.title) == q) {
        return Some(TopResult::Track { id: t.id });
    }
    if let Some(a) = r.artists.iter().find(|a| fold(&a.name).starts_with(&q)) {
        return Some(TopResult::Artist { id: a.id });
    }
    if let Some(t) = r.tracks.first() {
        return Some(TopResult::Track { id: t.id });
    }
    if let Some(a) = r.albums.first() {
        return Some(TopResult::Album { id: a.id });
    }
    r.artists.first().map(|a| TopResult::Artist { id: a.id })
}

/// Everything matching the query, grouped by kind, with the top result.
#[tauri::command]
pub async fn search_library(state: State<'_, AppState>, query: String) -> Result<SearchResults, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        let all = db.search_all(&query, 8, 12, 20).map_err(|e| {
            log::error!("search_library failed: {e}");
            e.to_string()
        })?;
        let top = pick_top(&query, &all);
        Ok(SearchResults { all, top })
    })
    .await
}

/// One kind, a page at a time: a search's "See all", or (empty query) a
/// browse list. `entity` is tracks, albums, artists or tags; `media_type`
/// narrows tracks to audio or video; `sort` is a desktop sort field such as
/// `added`, `name` or `random`.
#[tauri::command]
pub async fn search_kind(
    state: State<'_, AppState>,
    query: String,
    entity: String,
    media_type: Option<String>,
    sort: Option<String>,
    sort_dir: Option<String>,
    offset: Option<i64>,
    limit: Option<i64>,
) -> Result<SearchEntityResult, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        let opts = TrackQuery {
            media_type,
            sort_chain: sort.map(|field| vec![SortKey { field, dir: sort_dir.unwrap_or_else(|| "asc".into()) }]),
            limit: Some(clamp(limit)),
            offset,
            ..Default::default()
        };
        db.search_entity(&query, &entity, &opts).map_err(|e| {
            log::error!("search_kind({entity}) failed: {e}");
            e.to_string()
        })
    })
    .await
}

/// A genre's tracks, by artist, album and track number.
#[tauri::command]
pub async fn tag_tracks(state: State<'_, AppState>, tag_id: i64) -> Result<Vec<Track>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.get_tracks(&TrackQuery { tag_id: Some(tag_id), ..Default::default() }).map_err(|e| {
            log::error!("tag_tracks({tag_id}) failed: {e}");
            e.to_string()
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{Album, Artist};

    fn artist(id: i64, name: &str) -> Artist {
        Artist { id, name: name.into(), track_count: 1, liked: 0, album_count: 0 }
    }
    fn album(id: i64, title: &str) -> Album {
        Album { id, title: title.into(), artist_id: None, artist_name: None, year: None, track_count: 1, liked: 0 }
    }
    fn results(artists: Vec<Artist>, albums: Vec<Album>) -> SearchAllResults {
        SearchAllResults { artists, albums, tracks: vec![] }
    }

    #[test]
    fn an_exact_artist_leads_whatever_the_case_and_accents() {
        let r = results(vec![artist(1, "Björk Tribute"), artist(2, "Björk")], vec![album(9, "Bjork")]);
        assert_eq!(pick_top(" bjork ", &r), Some(TopResult::Artist { id: 2 }));
    }

    #[test]
    fn an_exact_album_beats_an_artist_prefix() {
        let r = results(vec![artist(1, "Blue Lines Band")], vec![album(7, "Blue Lines")]);
        assert_eq!(pick_top("blue lines", &r), Some(TopResult::Album { id: 7 }));
    }

    #[test]
    fn an_artist_prefix_leads_a_partial_query() {
        let r = results(vec![artist(3, "Radiohead")], vec![album(4, "OK Computer")]);
        assert_eq!(pick_top("radioh", &r), Some(TopResult::Artist { id: 3 }));
    }

    #[test]
    fn nothing_leads_an_empty_query_or_empty_results() {
        assert_eq!(pick_top("  ", &results(vec![artist(1, "A")], vec![])), None);
        assert_eq!(pick_top("x", &results(vec![], vec![])), None);
    }
}

/// One album by id (a track's "Go to album").
#[tauri::command]
pub async fn album_by_id(state: State<'_, AppState>, album_id: i64) -> Result<Option<Album>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.get_album_by_id(album_id).map_err(|e| {
            log::error!("album_by_id({album_id}) failed: {e}");
            e.to_string()
        })
    })
    .await
}

/// One artist by id (a track's "Go to artist").
#[tauri::command]
pub async fn artist_by_id(state: State<'_, AppState>, artist_id: i64) -> Result<Option<Artist>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.get_artist_by_id(artist_id).map_err(|e| {
            log::error!("artist_by_id({artist_id}) failed: {e}");
            e.to_string()
        })
    })
    .await
}

/// An artist by name, through the core's folded match (a plugin's
/// `ui.navigateToEntity`). Desktop: `commands/library.rs::find_artist_by_name`.
#[tauri::command]
pub async fn find_artist_by_name(state: State<'_, AppState>, name: String) -> Result<Option<Artist>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.find_artist_by_name(&name).map_err(|e| {
            log::error!("find_artist_by_name({name}) failed: {e}");
            e.to_string()
        })
    })
    .await
}

/// An album by title (and its artist when known), through the core's folded
/// match. Desktop: `commands/library.rs::find_album_by_name`.
#[tauri::command]
pub async fn find_album_by_name(
    state: State<'_, AppState>,
    title: String,
    artist_name: Option<String>,
) -> Result<Option<Album>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.find_album_by_name(&title, artist_name.as_deref()).map_err(|e| {
            log::error!("find_album_by_name({title}) failed: {e}");
            e.to_string()
        })
    })
    .await
}

/// Library tracks matching a song by metadata, through the backend's folded
/// match (title + artist + album, then title + artist). Plugins' `findTrack`
/// and anything else matching by name go through here, never a JS string
/// comparison. Desktop: `commands/library.rs::find_tracks_by_metadata`.
#[tauri::command]
pub async fn find_tracks_by_metadata(
    state: State<'_, AppState>,
    title: String,
    artist_name: Option<String>,
    album_name: Option<String>,
) -> Result<Vec<Track>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.find_tracks_by_metadata(&title, artist_name.as_deref(), album_name.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| {
        log::error!("find_tracks_by_metadata failed: {e}");
        e
    })
}
