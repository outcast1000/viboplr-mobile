//! Adding, syncing and removing servers. Follows the desktop's
//! `commands/collections.rs::add_collection` (subsonic and jellyfin arms),
//! `resync_collection`, and `commands/mod.rs::{subsonic,jellyfin}_client_for`
//! and `run_jellyfin_sync`, with one difference: the credential column
//! (`password_token`) only ever holds ciphertext from Android Keystore
//! (`tauri-plugin-vibo-secrets`). It is encrypted before the row is written and
//! decrypted only to build a client, so the database never holds a usable
//! token or password.

use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tauri_plugin_vibo_secrets::SecretsExt;

use crate::db::Database;
use crate::jellyfin::JellyfinClient;
use crate::models::{Collection, SyncProgress};
use crate::subsonic::SubsonicClient;
use crate::user_url::ServerApi;
use crate::AppState;

/// A server is synced again on launch once its last sync is older than this
/// (design doc: "Runs on launch when the last sync is older than 6 hours").
const STALE_AFTER: Duration = Duration::from_secs(6 * 60 * 60);

/// What the Servers list shows for one server.
#[derive(Serialize)]
pub struct ServerSummary {
    #[serde(flatten)]
    pub collection: Collection,
    pub track_count: i64,
    pub video_count: i64,
    /// A sync is running for it right now.
    pub syncing: bool,
}

fn log_err(context: &str) -> impl Fn(String) -> String + '_ {
    move |e| {
        log::error!("{context}: {e}");
        e
    }
}

/// The stored Subsonic client for a server (no network).
fn subsonic_client_for<R: Runtime>(app: &AppHandle<R>, db: &Database, id: i64) -> Result<SubsonicClient, String> {
    let creds = db.get_collection_credentials(id).map_err(|e| e.to_string())?;
    let secret = app.secrets().decrypt(&creds.password_token)?;
    Ok(SubsonicClient::from_stored(&creds.url, &creds.username, &secret, creds.salt.as_deref(), &creds.auth_method))
}

/// The stored Jellyfin client for a server (no network unless its type was
/// never learnt, as on the desktop).
fn jellyfin_client_for<R: Runtime>(app: &AppHandle<R>, db: &Database, id: i64) -> Result<JellyfinClient, String> {
    let creds = db.get_collection_credentials(id).map_err(|e| e.to_string())?;
    let user_id = creds
        .salt
        .as_deref()
        .ok_or("This Jellyfin server has no signed-in user. Remove it and sign in again")?;
    let token = app.secrets().decrypt(&creds.password_token)?;
    let client = JellyfinClient::from_stored(&creds.url, &token, user_id).with_saved_flavor(creds.server_flavor.as_deref());
    if creds.server_flavor.is_none() {
        crate::jellyfin::remember_server_flavor(db, id, &client);
    }
    Ok(client)
}

/// A signed-in client for either kind of server.
pub enum ServerClient {
    Subsonic(SubsonicClient),
    Jellyfin(JellyfinClient),
}

/// The stored client for a server, whichever kind it is.
pub fn client_for<R: Runtime>(app: &AppHandle<R>, db: &Database, id: i64) -> Result<ServerClient, String> {
    let kind = db.get_collection_by_id(id).map_err(|e| e.to_string())?.kind;
    match kind.as_str() {
        "subsonic" => subsonic_client_for(app, db, id).map(ServerClient::Subsonic),
        "jellyfin" => jellyfin_client_for(app, db, id).map(ServerClient::Jellyfin),
        other => Err(format!("{other} collections are not servers")),
    }
}

/// Sign in to a server, save it (credential encrypted), and start its first
/// sync in the background. Fails, saving nothing, when the server can't be
/// reached or the sign-in is refused.
#[tauri::command]
pub async fn add_server<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    kind: String,
    name: String,
    url: String,
    username: String,
    password: String,
) -> Result<Collection, String> {
    let db = state.db.clone();
    let collection = crate::commands::run_blocking(move || {
        let name = name.trim().to_string();
        let username = username.trim().to_string();
        if username.is_empty() {
            return Err("Enter your user name".to_string());
        }
        let api = match kind.as_str() {
            "subsonic" => ServerApi::Subsonic,
            "jellyfin" => ServerApi::Jellyfin,
            other => return Err(format!("Unknown server type: {other}")),
        };
        let server_url = crate::user_url::resolve_server_url(&url, api, |tried| log::info!("add_server: trying {tried}"));
        let display_name = if name.is_empty() { server_url.clone() } else { name };

        let collection = match api {
            ServerApi::Subsonic => {
                let client = SubsonicClient::new(&server_url, &username, &password)
                    .map_err(|e| format!("Couldn't sign in: {e}"))?;
                let secret = app.secrets().encrypt(&client.password_token)?;
                db.add_collection(
                    "subsonic",
                    &display_name,
                    None,
                    Some(&server_url),
                    Some(&username),
                    Some(&secret),
                    client.salt.as_deref(),
                    Some(&client.auth_method),
                )
                .map_err(|e| e.to_string())?
            }
            ServerApi::Jellyfin => {
                // Jellyfin allows an empty password; only the access token is kept.
                let client = JellyfinClient::authenticate(&server_url, &username, &password)
                    .map_err(|e| format!("Couldn't sign in: {e}"))?;
                let secret = app.secrets().encrypt(client.token())?;
                db.add_collection(
                    "jellyfin",
                    &display_name,
                    None,
                    Some(&server_url),
                    Some(&username),
                    Some(&secret),
                    Some(client.user_id()),
                    Some(crate::jellyfin::AUTH_METHOD),
                )
                .map_err(|e| e.to_string())?
            }
        };
        spawn_sync(app, db, collection.id);
        Ok(collection)
    })
    .await
    .map_err(log_err("add_server failed"))?;
    Ok(collection)
}

/// Every server, with its track counts and whether it is syncing.
#[tauri::command]
pub async fn list_servers(state: State<'_, AppState>) -> Result<Vec<ServerSummary>, String> {
    let db = state.db.clone();
    let syncing = state.syncing.lock().unwrap().clone();
    crate::commands::run_blocking(move || {
        let collections = db.get_collections().map_err(|e| e.to_string())?;
        let stats = db.get_collection_stats().map_err(|e| e.to_string())?;
        Ok(collections
            .into_iter()
            .filter(|c| c.kind == "subsonic" || c.kind == "jellyfin")
            .map(|c| {
                let s = stats.iter().find(|s| s.collection_id == c.id);
                ServerSummary {
                    track_count: s.map_or(0, |s| s.track_count),
                    video_count: s.map_or(0, |s| s.video_count),
                    syncing: syncing.contains(&c.id),
                    collection: c,
                }
            })
            .collect())
    })
    .await
    .map_err(log_err("list_servers failed"))
}

/// Sync one server again now (pull-to-refresh, or after a failed sync).
#[tauri::command]
pub fn resync_server<R: Runtime>(app: AppHandle<R>, state: State<'_, AppState>, collection_id: i64) -> Result<(), String> {
    state.db.get_collection_by_id(collection_id).map_err(|e| {
        log::error!("resync_server({collection_id}): no such server: {e}");
        format!("No such server: {e}")
    })?;
    spawn_sync(app, state.db.clone(), collection_id);
    Ok(())
}

/// Remove a server and everything synced from it.
#[tauri::command]
pub async fn remove_server(state: State<'_, AppState>, collection_id: i64) -> Result<(), String> {
    if state.syncing.lock().unwrap().contains(&collection_id) {
        return Err("This server is syncing. Try again when the sync finishes".into());
    }
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.remove_collection(collection_id).map_err(|e| e.to_string())?;
        db.rebuild_fts().map_err(|e| e.to_string())?;
        db.recompute_counts().map_err(|e| e.to_string())
    })
    .await
    .map_err(log_err("remove_server failed"))
}

/// On launch: sync every enabled server whose last sync is older than
/// [`STALE_AFTER`], or that never finished one.
pub fn sync_stale_servers<R: Runtime>(app: &AppHandle<R>, db: &Arc<Database>) {
    let collections = match db.get_collections() {
        Ok(c) => c,
        Err(e) => {
            log::error!("sync_stale_servers: reading servers failed: {e}");
            return;
        }
    };
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    for c in collections {
        if !c.enabled || (c.kind != "subsonic" && c.kind != "jellyfin") {
            continue;
        }
        let stale = c.last_synced_at.is_none_or(|t| now - t > STALE_AFTER.as_secs() as i64);
        if stale {
            log::info!("sync_stale_servers: syncing {} ({})", c.name, c.id);
            spawn_sync(app.clone(), db.clone(), c.id);
        }
    }
}

/// Run a server's sync on its own thread, reporting through the desktop's
/// `sync-progress` / `sync-complete` / `sync-error` events. A second request
/// while one is running is ignored (logged), not queued.
fn spawn_sync<R: Runtime>(app: AppHandle<R>, db: Arc<Database>, collection_id: i64) {
    let state = app.state::<AppState>();
    if !state.syncing.lock().unwrap().insert(collection_id) {
        log::info!("sync for server {collection_id} is already running");
        return;
    }
    std::thread::spawn(move || {
        let result = run_sync(&app, &db, collection_id);
        app.state::<AppState>().syncing.lock().unwrap().remove(&collection_id);
        match result {
            Ok((new_tracks, removed_tracks)) => {
                let _ = app.emit(
                    "sync-complete",
                    serde_json::json!({ "collectionId": collection_id, "newTracks": new_tracks, "removedTracks": removed_tracks }),
                );
            }
            Err(e) => {
                log::error!("sync failed for server {collection_id}: {e}");
                if let Err(db_err) = db.update_collection_sync_error(collection_id, &e) {
                    log::error!("recording the sync error for server {collection_id} failed: {db_err}");
                }
                let _ = app.emit("sync-error", serde_json::json!({ "collectionId": collection_id, "error": e }));
            }
        }
    });
}

/// (new tracks, removed tracks).
fn run_sync<R: Runtime>(app: &AppHandle<R>, db: &Arc<Database>, collection_id: i64) -> Result<(i64, u64), String> {
    let collection = db.get_collection_by_id(collection_id).map_err(|e| e.to_string())?;
    let before = db.get_track_count_for_collection(collection_id).unwrap_or(0);
    let name = collection.name.clone();
    let progress = |synced: u64, total: u64| {
        let _ = app.emit("sync-progress", SyncProgress { collection: name.clone(), synced, total, collection_id });
    };
    progress(0, 0);
    let removed = match client_for(app, db, collection_id)? {
        ServerClient::Subsonic(c) => crate::sync::sync_collection(db, &c, collection_id, progress)?,
        ServerClient::Jellyfin(c) => crate::jellyfin::sync_collection(db, &c, collection_id, progress)?,
    };
    let after = db.get_track_count_for_collection(collection_id).unwrap_or(0);
    Ok(((after - before).max(0), removed))
}
