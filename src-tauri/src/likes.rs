// Copied from ViboPLR src-tauri/src/commands/library.rs (set_entity_like_state,
// get_track_like_states) and commands/mod.rs (the payload types) @ d0c97b9e;
// trimmed for mobile.
//! Likes belong to the song (folded title + artist), kept in the durable
//! `entity_likes` store as on the desktop and mirrored onto the library row.
//! Also the native menu (`menu_show`), which the like is mostly reached from.

use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tauri_plugin_vibo_menu::{MenuExt, MenuSpec};

use crate::models::{LikedEntityInfo, SyncedLike};
use crate::AppState;

/// The app event a like change goes out as: `{ kind, key, liked }`.
pub const LIKES_EVENT: &str = "entity-likes-changed";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackLikeQuery {
    pub title: String,
    pub artist_name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityLikePayload {
    /// For a track its title; for an artist, album or tag its name.
    pub title: String,
    pub artist_name: Option<String>,
    pub album_title: Option<String>,
    pub duration_secs: Option<f64>,
    /// The track's scheme-prefixed path.
    pub source: Option<String>,
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Write a like (1), dislike (-1) or neither (0) to the durable store and
/// mirror it onto the library row. Returns the state it replaced.
#[tauri::command]
pub async fn set_entity_like_state<R: Runtime>(
    app: AppHandle<R>,
    kind: String,
    entity: EntityLikePayload,
    like_state: i32,
) -> Result<i32, String> {
    if !matches!(kind.as_str(), "track" | "artist" | "album" | "tag") {
        return Err(format!("Unknown kind: {kind}"));
    }
    if !(-1..=1).contains(&like_state) {
        return Err(format!("Unknown like state: {like_state}"));
    }
    crate::commands::run_blocking(move || {
        let db = app.state::<AppState>().db.clone();
        let entity_key = crate::db::likes::build_entity_key(&kind, &entity.title, entity.artist_name.as_deref());
        let metadata = serde_json::json!({
            "title": entity.title,
            "name": entity.title,
            "artist_name": entity.artist_name,
            "album_title": entity.album_title,
            "duration_secs": entity.duration_secs,
            "source": entity.source,
            "image_url": serde_json::Value::Null,
        })
        .to_string();
        let previous = db.get_entity_like_state(&kind, &entity_key).map_err(|e| {
            log::error!("reading the like of {kind} \"{}\" failed: {e}", entity.title);
            e.to_string()
        })?;
        db.set_entity_like(&kind, &entity_key, like_state, Some(&metadata), now_secs()).map_err(|e| {
            log::error!("saving the like of {kind} \"{}\" failed: {e}", entity.title);
            e.to_string()
        })?;
        // The durable row is the source of truth and is saved; the library
        // mirror is best-effort, so its failure is logged, not returned.
        if let Err(e) = db.mirror_entity_like_to_library(&kind, &entity.title, entity.artist_name.as_deref(), entity.album_title.as_deref(), like_state) {
            log::warn!("mirroring a like into the library failed (the like is saved): {e}");
        }
        // The names ride along for the plugins' `library.onLikeChanged`
        // (desktop `LikeChange`).
        let payload = serde_json::json!({
            "kind": kind,
            "key": entity_key,
            "liked": like_state,
            "previous": previous,
            "name": entity.title,
            "artistName": entity.artist_name,
            "albumTitle": entity.album_title,
        });
        if let Err(e) = app.emit(LIKES_EVENT, payload) {
            log::error!("emitting {LIKES_EVENT} failed: {e}");
        }
        Ok(previous)
    })
    .await
}

/// The like state (1 liked, -1 disliked, 0 neither) of an artist, album or
/// tag by name, from the durable store: the library row's mirror may be
/// older than a like synced from another device.
#[tauri::command]
pub async fn get_entity_like_state(state: State<'_, AppState>, kind: String, title: String, artist_name: Option<String>) -> Result<i32, String> {
    if !matches!(kind.as_str(), "artist" | "album" | "tag") {
        return Err(format!("Unknown kind: {kind}"));
    }
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        let key = crate::db::likes::build_entity_key(&kind, &title, artist_name.as_deref());
        db.get_entity_like_state(&kind, &key).map_err(|e| {
            log::error!("reading the like of {kind} \"{title}\" failed: {e}");
            e.to_string()
        })
    })
    .await
}

/// Like states for tracks by metadata (0 = none), parallel to `tracks`.
#[tauri::command]
pub async fn get_track_like_states(state: State<'_, AppState>, tracks: Vec<TrackLikeQuery>) -> Result<Vec<i32>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        let pairs: Vec<(String, Option<String>)> = tracks.into_iter().map(|t| (t.title, t.artist_name)).collect();
        db.get_track_like_states(&pairs).map_err(|e| {
            log::error!("get_track_like_states failed: {e}");
            e.to_string()
        })
    })
    .await
}

/// Liked songs, newest like first, each matched to its library copy when the
/// library has it (`track_id`).
#[tauri::command]
pub async fn liked_tracks(state: State<'_, AppState>, limit: Option<u32>) -> Result<Vec<LikedEntityInfo>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.pick_liked_entities("track", "recent", limit.unwrap_or(10_000)).map_err(|e| {
            log::error!("liked_tracks failed: {e}");
            e.to_string()
        })
    })
    .await
}

/// Show a native bottom sheet and wait for the choice: the picked item's id,
/// or `None` when it was dismissed.
#[tauri::command]
pub async fn menu_show<R: Runtime>(app: AppHandle<R>, spec: MenuSpec) -> Result<Option<String>, String> {
    crate::commands::run_blocking(move || {
        app.menu_sheet().show(&spec).map_err(|e| {
            log::error!("menu_show failed: {e}");
            e
        })
    })
    .await
}

/// Plugins' `library.listLikes` (desktop `commands/plugins.rs`): every like and
/// dislike, any kind, by name with when it was set — the Community plugin
/// keeping the user's likes the same on their devices.
#[tauri::command]
pub async fn plugin_list_likes(state: State<'_, AppState>) -> Result<Vec<SyncedLike>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.list_likes_for_sync().map_err(|e| {
            log::error!("plugin_list_likes failed: {e}");
            e.to_string()
        })
    })
    .await
}

/// Plugins' `library.applyLikes` (desktop `commands/plugins.rs`): likes the
/// user made on another device, each applied only when newer than this one's.
/// One `{ kind: "bulk" }` event when anything changed — never a like change
/// of its own, so plugins aren't told about it again.
#[tauri::command]
pub async fn plugin_apply_likes<R: Runtime>(app: AppHandle<R>, state: State<'_, AppState>, likes: Vec<SyncedLike>) -> Result<usize, String> {
    let db = state.db.clone();
    let applied = crate::commands::run_blocking(move || {
        db.apply_synced_likes(&likes).map_err(|e| {
            log::error!("plugin_apply_likes failed: {e}");
            e.to_string()
        })
    })
    .await?;
    if applied > 0 {
        if let Err(e) = app.emit(LIKES_EVENT, serde_json::json!({ "kind": "bulk" })) {
            log::error!("emitting {LIKES_EVENT} failed: {e}");
        }
    }
    Ok(applied)
}
