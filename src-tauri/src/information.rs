//! The information store's commands (detail-page tabs, lyrics, the plugins'
//! `informationTypes`), as on the desktop: `commands/plugins.rs` (the `info_*`
//! commands, same names and tuples, so the copied `infoFetchChain.ts` calls
//! them unchanged) and `commands/servers.rs::get_server_lyrics` (the built-in
//! "Your server" lyrics provider, `core:server-lyrics`).

use std::time::Duration;

use tauri::{AppHandle, Runtime, State};

use crate::commands::run_blocking;
use crate::db::Database;
use crate::media_server::ServerLyrics;
use crate::servers::{client_for, ServerClient};
use crate::AppState;

/// One server's answer may take this long before the chain moves on.
const SERVER_LYRICS_TIMEOUT: Duration = Duration::from_secs(8);
/// Copies of a song asked at most: the same song on two servers.
const SERVER_LYRICS_CANDIDATES: usize = 2;

/// Built-in providers seeded by the shared schema that can't answer on a
/// phone: no local files, no Jellyfin video pages yet.
pub const RETIRED_CORE_PROVIDERS: &[&str] = &["core:local-lyrics", "core:jellyfin"];

type TypeRow = (String, String, String, i64, i64, Vec<(String, i64)>, String);
type ValueRow = (i64, String, String, String, i64);
type SyncRow = (String, String, String, String, String, i64, i64, i64, String);

async fn with_db<T: Send + 'static>(
    state: &State<'_, AppState>,
    what: &'static str,
    f: impl FnOnce(&Database) -> rusqlite::Result<T> + Send + 'static,
) -> Result<T, String> {
    let db = state.db.clone();
    run_blocking(move || {
        f(&db).map_err(|e| {
            log::error!("{what} failed: {e}");
            format!("{what} failed: {e}")
        })
    })
    .await
}

/// The plugins' information types, from their manifests (desktop
/// `usePlugins.ts` builds the rows): every row not named goes inactive.
#[tauri::command]
pub async fn info_sync_types(state: State<'_, AppState>, types: Vec<SyncRow>) -> Result<(), String> {
    with_db(&state, "info_sync_types", move |db| db.info_sync_types(&types)).await
}

#[tauri::command]
pub async fn info_get_types_for_entity(state: State<'_, AppState>, entity: String) -> Result<Vec<TypeRow>, String> {
    with_db(&state, "info_get_types_for_entity", move |db| db.info_get_types_for_entity(&entity)).await
}

#[tauri::command]
pub async fn info_get_values_for_entity(state: State<'_, AppState>, entity_key: String) -> Result<Vec<ValueRow>, String> {
    with_db(&state, "info_get_values_for_entity", move |db| db.info_get_values_for_entity(&entity_key)).await
}

#[tauri::command]
pub async fn info_upsert_value(
    state: State<'_, AppState>,
    information_type_id: i64,
    entity_key: String,
    value: String,
    status: String,
) -> Result<(), String> {
    with_db(&state, "info_upsert_value", move |db| {
        db.info_upsert_value(information_type_id, &entity_key, &value, &status)
    })
    .await
}

#[tauri::command]
pub async fn info_delete_value(state: State<'_, AppState>, information_type_id: i64, entity_key: String) -> Result<(), String> {
    with_db(&state, "info_delete_value", move |db| db.info_delete_value(information_type_id, &entity_key)).await
}

#[tauri::command]
pub async fn info_delete_type_values(state: State<'_, AppState>, type_id: String, entity_key: String) -> Result<usize, String> {
    with_db(&state, "info_delete_type_values", move |db| db.info_delete_type_values(&type_id, &entity_key)).await
}

/// The lyrics the server holding a song keeps (OpenSubsonic
/// `getLyricsBySongId`, Jellyfin `/Audio/{id}/Lyrics`): the playing copy
/// first when `path` names it, then the library's other copies of the song.
/// `None` when no server has any. One server failing (offline, a server
/// without the lyrics extension) is a miss, not an error, as on the desktop.
#[tauri::command]
pub async fn get_server_lyrics<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    title: String,
    artist_name: Option<String>,
    path: Option<String>,
) -> Result<Option<ServerLyrics>, String> {
    let db = state.db.clone();
    run_blocking(move || {
        let tracks = db.find_tracks_by_metadata(&title, artist_name.as_deref(), None).map_err(|e| {
            log::error!("get_server_lyrics: finding \"{title}\" failed: {e}");
            e.to_string()
        })?;
        let mut candidates: Vec<_> = tracks.into_iter().filter(|t| t.media_type != "video").collect();
        // The playing copy first, when the caller named it.
        if let Some(p) = path.as_deref() {
            candidates.sort_by_key(|t| t.path != p);
        }
        for track in candidates.into_iter().take(SERVER_LYRICS_CANDIDATES) {
            let Some(collection_id) = track.collection_id else { continue };
            let found = crate::queue::remote_id(&track).and_then(|remote| {
                match client_for(&app, &db, collection_id)? {
                    ServerClient::Subsonic(c) => c.lyrics(remote, SERVER_LYRICS_TIMEOUT).map_err(|e| e.to_string()),
                    ServerClient::Jellyfin(c) => c.lyrics(remote, SERVER_LYRICS_TIMEOUT).map_err(|e| e.to_string()),
                }
            });
            match found {
                Ok(Some(lyrics)) => return Ok(Some(lyrics)),
                Ok(None) => {}
                Err(e) => log::info!("get_server_lyrics: server {collection_id} couldn't answer for \"{title}\": {e}"),
            }
        }
        Ok(None)
    })
    .await
}
