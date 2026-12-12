//! Starting and controlling playback. The core turns library tracks into
//! stream URLs (they carry the server credential, so they are built here and
//! never handed to the webview) and gives the queue to the playback service.

use std::collections::HashMap;

use tauri::{AppHandle, Runtime, State};
use tauri_plugin_vibo_player::{PlayerExt, QueueItem};

use crate::models::Track;
use crate::servers::ServerClient;
use crate::AppState;

/// Most tracks handed to the service at once. The design doc's rolling
/// upcoming window (current + next 20, refilled from the queue) comes with
/// the queue in milestone 2; until then a play hands over this many.
const QUEUE_MAX: usize = 500;

/// Album / cover art size asked of the server for the notification.
const ARTWORK_PX: u32 = 512;

/// The server's own id for a track: the last segment of its
/// `subsonic://host/id` or `jellyfin://host/id` path.
fn remote_id(track: &Track) -> Result<&str, String> {
    track
        .path
        .rsplit_once('/')
        .map(|(_, id)| id)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| format!("track {} has no server id in its path", track.id))
}

fn queue_item(track: &Track, client: &ServerClient) -> Result<QueueItem, String> {
    let id = remote_id(track)?;
    let (url, artwork_url) = match client {
        ServerClient::Subsonic(c) => (c.stream_url(id), Some(c.cover_art_url(id, ARTWORK_PX))),
        // Jellyfin's cover needs a lookup per track (`cover_url_for_item`);
        // the notification goes without it until the queue resolves art lazily.
        ServerClient::Jellyfin(c) => (c.stream_url_for(id, track.media_type == "video"), None),
    };
    Ok(QueueItem {
        id: track.id.to_string(),
        url,
        title: track.title.clone(),
        artist: track.artist_name.clone(),
        album: track.album_title.clone(),
        artwork_url,
        duration_ms: track.duration_secs.filter(|d| *d > 0.0).map(|d| (d * 1000.0) as u64),
    })
}

/// Play `track_ids` in that order, starting at `start_index`.
#[tauri::command]
pub async fn play_tracks<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    track_ids: Vec<i64>,
    start_index: usize,
) -> Result<(), String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        if track_ids.is_empty() {
            return Err("nothing to play".into());
        }
        // Keep the window around the start, so a long list still starts where asked.
        let start = start_index.min(track_ids.len() - 1);
        let from = start.saturating_sub(QUEUE_MAX / 2).min(track_ids.len().saturating_sub(QUEUE_MAX));
        let ids = &track_ids[from..(from + QUEUE_MAX).min(track_ids.len())];
        let by_id: HashMap<i64, Track> = db
            .get_tracks_by_ids(ids)
            .map_err(|e| e.to_string())?
            .into_iter()
            .map(|t| (t.id, t))
            .collect();

        let mut clients: HashMap<i64, ServerClient> = HashMap::new();
        let mut items = Vec::with_capacity(ids.len());
        let mut index = None;
        for (i, id) in ids.iter().enumerate() {
            let Some(track) = by_id.get(id) else {
                // The tapped track itself must be there: starting another one
                // without a word would play what the user didn't pick.
                if from + i == start {
                    return Err("That track is no longer in the library. Sync the server and try again".into());
                }
                log::error!("play_tracks: track {id} is not in the library; left out");
                continue;
            };
            let collection_id = track.collection_id.ok_or_else(|| format!("track {id} has no server"))?;
            if !clients.contains_key(&collection_id) {
                clients.insert(collection_id, crate::servers::client_for(&app, &db, collection_id)?);
            }
            if from + i == start {
                index = Some(items.len());
            }
            items.push(queue_item(track, &clients[&collection_id])?);
        }
        let index = index.ok_or("the track to start from was not found")?;
        app.player().set_queue(&items, index, 0, true)
    })
    .await
    .map_err(|e| {
        log::error!("play_tracks failed: {e}");
        e
    })
}

/// `play`, `pause`, `toggle`, `next`, `previous`, `stop`, or `seek` with `position_ms`.
#[tauri::command]
pub async fn player_control<R: Runtime>(app: AppHandle<R>, action: String, position_ms: Option<u64>) -> Result<(), String> {
    crate::commands::run_blocking(move || app.player().control(&action, position_ms))
        .await
        .map_err(|e| {
            log::error!("player_control failed: {e}");
            e
        })
}

/// The service's current state, for the webview to catch up from when it
/// starts or comes back to the foreground.
#[tauri::command]
pub async fn player_state<R: Runtime>(app: AppHandle<R>) -> Result<serde_json::Value, String> {
    crate::commands::run_blocking(move || app.player().state()).await.map_err(|e| {
        log::error!("player_state failed: {e}");
        e
    })
}
