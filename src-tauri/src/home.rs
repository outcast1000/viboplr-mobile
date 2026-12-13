//! Home's shelves, assembled in the core from the copied desktop queries so
//! the webview gets playable tracks in one call each:
//!
//! - the auto mixes (`db/auto_playlists.rs`): "Made for you" and "Discover by
//!   decade", regenerated when stale, as the desktop's Playlists view does;
//! - "Forgotten favorites" (`db/mixes.rs`);
//! - "Your lists": latest additions, most played, liked, never played — the
//!   desktop builds these in its `useHome.ts`; the same queries here.

use std::collections::HashMap;

use serde::Serialize;
use tauri::State;

use crate::models::{SortKey, Track, TrackMix, TrackQuery};
use crate::AppState;

/// An auto mix with its tracks, in the mix's order. `kind` is the desktop's
/// `system_kind` (`auto:decade:1990s`, `auto:daily:…`).
#[derive(Debug, Serialize)]
pub struct HomeMix {
    pub id: i64,
    pub name: String,
    pub kind: String,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Serialize)]
pub struct YourLists {
    pub latest_additions: Vec<Track>,
    pub most_played: Vec<Track>,
    pub liked: Vec<Track>,
    pub never_played: Vec<Track>,
}

/// "Latest additions" holds only tracks added in this window (the desktop's
/// `LATEST_ADDITIONS_WINDOW_SECS`): a library that hasn't grown in months has
/// no latest additions, just old ones.
const LATEST_ADDITIONS_WINDOW_SECS: i64 = 30 * 24 * 3600;
/// "Most played" counts the last 30 days, and a track needs two plays.
const MOST_PLAYED_WINDOW_SECS: i64 = 30 * 24 * 3600;

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn err(what: &str, e: impl std::fmt::Display) -> String {
    log::error!("{what} failed: {e}");
    e.to_string()
}

/// `ids` as library tracks, in that order; ids no longer in the library drop out.
fn tracks_in_order(db: &crate::db::Database, ids: &[i64]) -> rusqlite::Result<Vec<Track>> {
    let mut by_id: HashMap<i64, Track> = db.get_tracks_by_ids(ids)?.into_iter().map(|t| (t.id, t)).collect();
    Ok(ids.iter().filter_map(|id| by_id.remove(id)).collect())
}

/// The tracks among `tracks` added since `since`, in the order given.
pub fn recent_additions(tracks: Vec<Track>, since: i64) -> Vec<Track> {
    tracks.into_iter().filter(|t| t.added_at.is_some_and(|a| a >= since)).collect()
}

/// The auto mixes, regenerated first when stale (cheap when fresh).
#[tauri::command]
pub async fn home_mixes(state: State<'_, AppState>) -> Result<Vec<HomeMix>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.ensure_auto_playlists(false).map_err(|e| err("ensure_auto_playlists", e))?;
        let mut out = Vec::new();
        for p in db.get_playlists().map_err(|e| err("get_playlists", e))? {
            let Some(kind) = p.system_kind.filter(|k| k.starts_with("auto:")) else { continue };
            let rows = db.get_playlist_tracks(p.id).map_err(|e| err("get_playlist_tracks", e))?;
            let sources: Vec<String> = rows.iter().filter_map(|r| r.source.clone()).collect();
            let mut by_path: HashMap<String, Track> =
                db.get_tracks_by_paths(&sources).map_err(|e| err("get_tracks_by_paths", e))?.into_iter().map(|t| (t.path.clone(), t)).collect();
            let tracks: Vec<Track> = sources.iter().filter_map(|s| by_path.remove(s)).collect();
            if !tracks.is_empty() {
                out.push(HomeMix { id: p.id, name: p.name, kind, tracks });
            }
        }
        Ok(out)
    })
    .await
}

/// Old favorites not played in a while, grouped by genre.
#[tauri::command]
pub async fn pick_forgotten_mixes(state: State<'_, AppState>, max_mixes: usize, mix_size: usize) -> Result<Vec<TrackMix>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || db.pick_forgotten_mixes(max_mixes, mix_size).map_err(|e| err("pick_forgotten_mixes", e))).await
}

/// The four "Your lists", each up to `size` tracks.
#[tauri::command]
pub async fn your_lists(state: State<'_, AppState>, size: u32) -> Result<YourLists, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        let now = now_secs();
        let newest = db
            .search_entity(
                "",
                "tracks",
                &TrackQuery {
                    sort_chain: Some(vec![SortKey { field: "added".into(), dir: "desc".into() }]),
                    limit: Some(size as i64),
                    ..Default::default()
                },
            )
            .map_err(|e| err("latest additions", e))?
            .tracks
            .unwrap_or_default();
        let most: Vec<i64> = db
            .get_history_most_played_since(now - MOST_PLAYED_WINDOW_SECS, size as i64, 2)
            .map_err(|e| err("most played", e))?
            .into_iter()
            .filter_map(|r| r.display_track_id)
            .collect();
        let liked: Vec<i64> = db
            .pick_liked_entities("track", "recent", size)
            .map_err(|e| err("liked", e))?
            .into_iter()
            .filter_map(|r| r.track_id)
            .collect();
        Ok(YourLists {
            latest_additions: recent_additions(newest, now - LATEST_ADDITIONS_WINDOW_SECS),
            most_played: tracks_in_order(&db, &most).map_err(|e| err("most played tracks", e))?,
            liked: tracks_in_order(&db, &liked).map_err(|e| err("liked tracks", e))?,
            never_played: db.pick_never_played_tracks(size).map_err(|e| err("never played", e))?,
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn latest_additions_keep_only_the_window() {
        let t = |id: i64, added: Option<i64>| {
            let mut t: Track = serde_json::from_value(serde_json::json!({
                "id": id, "path": format!("subsonic://h/{id}"), "title": "t", "artist_id": null, "artist_name": null,
                "album_id": null, "album_title": null, "year": null, "track_number": null, "duration_secs": null,
                "format": null, "file_size": null, "collection_id": null, "collection_name": null, "liked": 0,
                "media_type": "audio", "added_at": null
            }))
            .unwrap();
            t.added_at = added;
            t
        };
        let kept = recent_additions(vec![t(1, Some(100)), t(2, Some(50)), t(3, None), t(4, Some(99))], 99);
        assert_eq!(kept.iter().map(|t| t.id).collect::<Vec<_>>(), vec![1, 4]);
    }
}
