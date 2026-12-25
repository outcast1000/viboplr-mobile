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
use tauri::{AppHandle, Emitter, Runtime, State};
use tauri_plugin_vibo_secrets::SecretsExt;

use crate::db::Database;
use crate::jellyfin::JellyfinClient;
use crate::models::{Collection, SyncProgress};
use crate::subsonic::SubsonicClient;
use crate::user_url::ServerApi;
use crate::AppState;

/// A new server syncs itself this often until the user changes it (design
/// doc: "when the last sync is older than 6 hours").
const DEFAULT_AUTO_UPDATE_MINS: i64 = 6 * 60;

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

/// Servers syncing right now, in this process: shared by the app's syncs and
/// the background job (`background.rs`), so one server never syncs twice at once.
static SYNCING: std::sync::LazyLock<std::sync::Mutex<std::collections::HashSet<i64>>> =
    std::sync::LazyLock::new(Default::default);

/// Claim a server for a sync; false when one is already running.
pub fn begin_sync(collection_id: i64) -> bool {
    SYNCING.lock().unwrap().insert(collection_id)
}

pub fn end_sync(collection_id: i64) {
    SYNCING.lock().unwrap().remove(&collection_id);
}

pub fn is_syncing(collection_id: i64) -> bool {
    SYNCING.lock().unwrap().contains(&collection_id)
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
    Ok(subsonic_client_with(&creds, &secret))
}

fn subsonic_client_with(creds: &crate::models::CollectionCredentials, secret: &str) -> SubsonicClient {
    SubsonicClient::from_stored(&creds.url, &creds.username, secret, creds.salt.as_deref(), &creds.auth_method)
}

/// The stored Jellyfin client for a server (no network unless its type was
/// never learnt, as on the desktop).
fn jellyfin_client_for<R: Runtime>(app: &AppHandle<R>, db: &Database, id: i64) -> Result<JellyfinClient, String> {
    let creds = db.get_collection_credentials(id).map_err(|e| e.to_string())?;
    let token = app.secrets().decrypt(&creds.password_token)?;
    jellyfin_client_with(db, id, &creds, &token)
}

fn jellyfin_client_with(
    db: &Database,
    id: i64,
    creds: &crate::models::CollectionCredentials,
    token: &str,
) -> Result<JellyfinClient, String> {
    let user_id = creds
        .salt
        .as_deref()
        .ok_or("This Jellyfin server has no signed-in user. Remove it and sign in again")?;
    let client = JellyfinClient::from_stored(&creds.url, token, user_id).with_saved_flavor(creds.server_flavor.as_deref());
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

/// A server's client from its credentials and the decrypted secret (the
/// background job decrypts in Kotlin, with no app running).
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn client_with_secret(db: &Database, id: i64, secret: &str) -> Result<ServerClient, String> {
    let kind = db.get_collection_by_id(id).map_err(|e| e.to_string())?.kind;
    let creds = db.get_collection_credentials(id).map_err(|e| e.to_string())?;
    match kind.as_str() {
        "subsonic" => Ok(ServerClient::Subsonic(subsonic_client_with(&creds, secret))),
        "jellyfin" => jellyfin_client_with(db, id, &creds, secret).map(ServerClient::Jellyfin),
        other => Err(format!("{other} collections are not servers")),
    }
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
    let telemetry_db = db.clone();
    let server_kind = if kind == "subsonic" || kind == "jellyfin" { kind.clone() } else { "other".to_string() };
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
        // The desktop adds collections with auto-update off; on the phone a
        // server keeps itself fresh unless the user turns it off.
        db.update_collection(collection.id, &collection.name, true, DEFAULT_AUTO_UPDATE_MINS, true)
            .map_err(|e| e.to_string())?;
        let collection = db.get_collection_by_id(collection.id).map_err(|e| e.to_string())?;
        spawn_sync(app, db, collection.id);
        Ok(collection)
    })
    .await;
    let outcome = match &collection {
        Ok(_) => crate::telemetry::props(&[("server_kind", &server_kind), ("outcome", "added")]),
        Err(e) => crate::telemetry::props(&[("server_kind", &server_kind), ("outcome", "failed"), ("error_kind", crate::error_kind::classify(e))]),
    };
    crate::telemetry::track(&telemetry_db, "server_added", outcome);
    collection.map_err(log_err("add_server failed"))
}

/// Every server, with its track counts and whether it is syncing.
#[tauri::command]
pub async fn list_servers(state: State<'_, AppState>) -> Result<Vec<ServerSummary>, String> {
    let db = state.db.clone();
    let syncing = SYNCING.lock().unwrap().clone();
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
pub async fn remove_server<R: Runtime>(app: AppHandle<R>, state: State<'_, AppState>, collection_id: i64) -> Result<(), String> {
    if is_syncing(collection_id) {
        return Err("This server is syncing. Try again when the sync finishes".into());
    }
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.remove_collection(collection_id).map_err(|e| e.to_string())?;
        // Its offline copies go with it.
        crate::downloads::forget_collection(&app, collection_id);
        db.rebuild_fts().map_err(|e| e.to_string())?;
        db.recompute_counts().map_err(|e| e.to_string())
    })
    .await
    .map_err(log_err("remove_server failed"))
}

/// Whether a server is due for its automatic sync: it is enabled, has
/// auto-update on, and its interval has passed since the last sync (or it
/// never synced). A failed sync stamps `last_synced_at` too, so a failing
/// server is retried once per interval, not in a loop. Desktop:
/// `commands/mod.rs::is_collection_due_for_auto_update`, limited to servers.
pub fn is_due_for_auto_update(c: &Collection, now_secs: i64) -> bool {
    if !c.enabled || !c.auto_update || (c.kind != "subsonic" && c.kind != "jellyfin") {
        return false;
    }
    c.last_synced_at.is_none_or(|last| now_secs - last >= c.auto_update_interval_mins * 60)
}

/// How often the core looks for a server whose auto-update is due.
const AUTO_UPDATE_CHECK: Duration = Duration::from_secs(60);

fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Sync every server whose auto-update is due.
fn sync_due_servers<R: Runtime>(app: &AppHandle<R>, db: &Arc<Database>) {
    let collections = match db.get_collections() {
        Ok(c) => c,
        Err(e) => {
            log::error!("auto-update: reading servers failed: {e}");
            return;
        }
    };
    let now = now_secs();
    for c in collections.iter().filter(|c| is_due_for_auto_update(c, now)) {
        log::info!("auto-update: syncing {} ({})", c.name, c.id);
        spawn_sync(app.clone(), db.clone(), c.id);
    }
}

/// From launch on, and every minute while the process lives (the playback
/// service keeps it alive in the background), sync the servers whose
/// auto-update is due, as the desktop's auto-update timer does.
pub fn start_auto_update<R: Runtime>(app: &AppHandle<R>, db: &Arc<Database>) {
    let (app, db) = (app.clone(), db.clone());
    std::thread::spawn(move || loop {
        sync_due_servers(&app, &db);
        std::thread::sleep(AUTO_UPDATE_CHECK);
    });
}

/// Save a server's properties (Edit server). Desktop:
/// `commands/collections.rs::update_collection`.
#[tauri::command]
pub async fn update_server(
    state: State<'_, AppState>,
    collection_id: i64,
    name: String,
    auto_update: bool,
    auto_update_interval_mins: i64,
    enabled: bool,
) -> Result<(), String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("Enter a name".into());
    }
    if auto_update_interval_mins < 1 {
        return Err("The update interval must be at least a minute".into());
    }
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.update_collection(collection_id, &name, auto_update, auto_update_interval_mins, enabled)
            .map_err(|e| e.to_string())?;
        db.rebuild_fts().map_err(|e| e.to_string())?;
        db.recompute_counts().map_err(|e| e.to_string())
    })
    .await
    .map_err(log_err("update_server failed"))
}

/// A server connection that answered: the client to store (or drop).
enum VerifiedConnection {
    Subsonic(SubsonicClient),
    /// `signed_in_again`: the client holds a fresh token from a new sign-in
    /// (not the stored one), whose session the caller must store or end.
    Jellyfin { client: JellyfinClient, signed_in_again: bool },
}

/// Check new connection settings for a server without saving them: the URL
/// resolved, the username required, then a sign-in with the typed password,
/// or the stored credential when none was typed. Desktop:
/// `commands/collections.rs::verify_server_connection`.
fn verify_server_connection<R: Runtime>(
    app: &AppHandle<R>,
    db: &Database,
    collection: &Collection,
    url: &str,
    username: &str,
    password: Option<&str>,
) -> Result<(String, String, VerifiedConnection), String> {
    let api = match collection.kind.as_str() {
        "subsonic" => ServerApi::Subsonic,
        "jellyfin" => ServerApi::Jellyfin,
        other => return Err(format!("{other} collections are not servers")),
    };
    let username = username.trim().to_string();
    if url.trim().is_empty() {
        return Err("Enter the server address".into());
    }
    if username.is_empty() {
        return Err("Enter your user name".into());
    }
    let url = crate::user_url::resolve_server_url(url, api, |tried| log::info!("verify_server_connection: trying {tried}"));
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("The server address must start with http:// or https://".into());
    }
    let new_password = password.filter(|p| !p.is_empty());
    let verified = match api {
        ServerApi::Subsonic => match new_password {
            Some(pass) => VerifiedConnection::Subsonic(
                SubsonicClient::new(&url, &username, pass).map_err(|e| format!("Couldn't sign in: {e}"))?,
            ),
            None => {
                let creds = db.get_collection_credentials(collection.id).map_err(|e| e.to_string())?;
                let secret = app.secrets().decrypt(&creds.password_token)?;
                let client =
                    SubsonicClient::from_stored(&url, &username, &secret, creds.salt.as_deref(), &creds.auth_method);
                client.ping().map_err(|e| {
                    format!("Couldn't connect with the saved password: {e}. Enter the password to sign in again")
                })?;
                VerifiedConnection::Subsonic(client)
            }
        },
        ServerApi::Jellyfin => {
            let same_user = collection.username.as_deref() == Some(username.as_str());
            let (client, signed_in_again) = match new_password {
                Some(pass) => (
                    JellyfinClient::authenticate(&url, &username, pass).map_err(|e| format!("Couldn't sign in: {e}"))?,
                    true,
                ),
                // Another user with no password typed: a Jellyfin account may
                // have none, so try the empty one before asking for it.
                None if !same_user => (
                    JellyfinClient::authenticate(&url, &username, "")
                        .map_err(|e| format!("Enter the password to sign in as a different user ({e})"))?,
                    true,
                ),
                None => {
                    let creds = db.get_collection_credentials(collection.id).map_err(|e| e.to_string())?;
                    let user_id = creds.salt.as_deref().ok_or("Enter the password to sign in again")?;
                    let token = app.secrets().decrypt(&creds.password_token)?;
                    let client = JellyfinClient::from_stored(&url, &token, user_id);
                    client.refresh_flavor();
                    client.ping().map_err(|e| {
                        if collection.url.as_deref() != Some(url.as_str()) {
                            format!("The saved sign-in doesn't work at the new address ({e}). Enter the password to sign in there")
                        } else {
                            format!("Couldn't connect with the saved sign-in: {e}. Enter the password to sign in again")
                        }
                    })?;
                    (client, false)
                }
            };
            VerifiedConnection::Jellyfin { client, signed_in_again }
        }
    };
    Ok((url, username, verified))
}

/// Test a server's connection. With `url` (and `username`, `password`) it
/// tests those unsaved settings the way Save would and saves nothing; without,
/// the saved ones. Desktop: `commands/collections.rs::test_collection_connection`.
#[tauri::command]
pub async fn test_server_connection<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    collection_id: i64,
    url: Option<String>,
    username: Option<String>,
    password: Option<String>,
) -> Result<String, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        let collection = db.get_collection_by_id(collection_id).map_err(|e| e.to_string())?;
        if let Some(url) = url {
            let (url, _, verified) = verify_server_connection(
                &app,
                &db,
                &collection,
                &url,
                username.as_deref().unwrap_or_default(),
                password.as_deref(),
            )?;
            // A test sign-in's token is never stored: end its session at once.
            if let VerifiedConnection::Jellyfin { client, signed_in_again: true } = verified {
                client.logout();
            }
            return Ok(format!("Connected to {url}"));
        }
        match client_for(&app, &db, collection_id)? {
            ServerClient::Subsonic(c) => c.ping().map_err(|e| e.to_string())?,
            ServerClient::Jellyfin(c) => c.ping().map_err(|e| e.to_string())?,
        }
        Ok("Connected".to_string())
    })
    .await
    .map_err(log_err("test_server_connection failed"))
}

/// The `{scheme}://{host}/` every track location of a server shares (desktop
/// `ServerKind::location_prefix`); `PATH_EXPR` builds track paths from the
/// collection's URL, so only stored playlist entries need moving.
fn location_prefix(kind: &str, url: &str) -> String {
    let host = url.trim_start_matches("https://").trim_start_matches("http://").trim_end_matches('/');
    format!("{kind}://{host}/")
}

/// Change a server's address, user name or password. The new settings are
/// verified before anything is saved, so a typo can't leave the server
/// pointing nowhere; an empty password keeps the stored credential. Desktop:
/// `commands/collections.rs::update_server_connection`.
#[tauri::command]
pub async fn update_server_connection<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    collection_id: i64,
    url: String,
    username: String,
    password: Option<String>,
) -> Result<Collection, String> {
    if is_syncing(collection_id) {
        return Err("This server is syncing. Try again when the sync finishes".into());
    }
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        let collection = db.get_collection_by_id(collection_id).map_err(|e| e.to_string())?;
        let (url, username, verified) =
            verify_server_connection(&app, &db, &collection, &url, &username, password.as_deref())?;
        let old_creds = db.get_collection_credentials(collection_id).map_err(|e| e.to_string())?;
        match verified {
            VerifiedConnection::Subsonic(client) => {
                let secret = app.secrets().encrypt(&client.password_token)?;
                db.update_collection_connection(
                    collection_id,
                    &url,
                    &username,
                    &secret,
                    client.salt.as_deref(),
                    &client.auth_method,
                )
                .map_err(|e| e.to_string())?;
            }
            VerifiedConnection::Jellyfin { client, signed_in_again } => {
                let secret = app.secrets().encrypt(client.token())?;
                db.update_collection_connection(
                    collection_id,
                    &url,
                    &username,
                    &secret,
                    Some(client.user_id()),
                    crate::jellyfin::AUTH_METHOD,
                )
                .map_err(|e| e.to_string())?;
                crate::jellyfin::remember_server_flavor(&db, collection_id, &client);
                // The new token is stored: end the old session so it doesn't
                // stay valid in the user's device list.
                if signed_in_again {
                    if let (Some(old_user), Ok(old_token)) =
                        (old_creds.salt.as_deref(), app.secrets().decrypt(&old_creds.password_token))
                    {
                        let old = JellyfinClient::from_stored(&old_creds.url, &old_token, old_user);
                        std::thread::spawn(move || old.logout());
                    }
                }
            }
        }
        let (old_prefix, new_prefix) = (
            location_prefix(&collection.kind, collection.url.as_deref().unwrap_or_default()),
            location_prefix(&collection.kind, &url),
        );
        if old_prefix != new_prefix {
            let moved = db.rewrite_playlist_source_prefix(&old_prefix, &new_prefix).map_err(|e| e.to_string())?;
            log::info!("server {collection_id} moved {old_prefix} -> {new_prefix} ({moved} playlist entries)");
            // Its tracks' URIs carry the address: the downloads follow them.
            crate::downloads::rehost(&app, collection_id, &old_prefix, &new_prefix);
        }
        db.get_collection_by_id(collection_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(log_err("update_server_connection failed"))
}

/// Telemetry's `sync_failed`: the server's kind and the error's kind only.
pub fn track_sync_failed(db: &Database, collection_id: i64, error: &str, when: &str) {
    let kind = db.get_collection_by_id(collection_id).map(|c| c.kind).unwrap_or_else(|e| {
        log::error!("telemetry: reading server {collection_id} for its sync error failed: {e}");
        "unknown".into()
    });
    crate::telemetry::track_capped(
        db,
        "sync_failed",
        crate::telemetry::props(&[("server_kind", &kind), ("error_kind", crate::error_kind::classify(error)), ("when", when)]),
    );
}

/// Run a server's sync on its own thread, reporting through the desktop's
/// `sync-progress` / `sync-complete` / `sync-error` events. A second request
/// while one is running is ignored (logged), not queued.
fn spawn_sync<R: Runtime>(app: AppHandle<R>, db: Arc<Database>, collection_id: i64) {
    if !begin_sync(collection_id) {
        log::info!("sync for server {collection_id} is already running");
        return;
    }
    std::thread::spawn(move || {
        let result = run_sync(&app, &db, collection_id);
        end_sync(collection_id);
        match result {
            Ok((new_tracks, removed_tracks)) => {
                let _ = app.emit(
                    "sync-complete",
                    serde_json::json!({ "collectionId": collection_id, "newTracks": new_tracks, "removedTracks": removed_tracks }),
                );
            }
            Err(e) => {
                log::error!("sync failed for server {collection_id}: {e}");
                track_sync_failed(&db, collection_id, &e, "foreground");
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
    let client = client_for(app, db, collection_id)?;
    let removed = sync_with(db, &client, collection_id, progress)?;
    let after = db.get_track_count_for_collection(collection_id).unwrap_or(0);
    Ok(((after - before).max(0), removed))
}

/// Sync one server with a client already built; the number of tracks removed.
pub fn sync_with(
    db: &Arc<Database>,
    client: &ServerClient,
    collection_id: i64,
    progress: impl Fn(u64, u64) + Send,
) -> Result<u64, String> {
    match client {
        ServerClient::Subsonic(c) => crate::sync::sync_collection(db, c, collection_id, progress),
        ServerClient::Jellyfin(c) => crate::jellyfin::sync_collection(db, c, collection_id, progress),
    }
}

#[cfg(test)]
mod tests {
    // Copied from ViboPLR src-tauri/src/commands/mod.rs (auto-update tests) @ d0c97b9e.
    use super::*;

    fn make_collection(auto_update: bool, interval_mins: i64, last_synced_at: Option<i64>, last_sync_error: Option<String>) -> Collection {
        Collection {
            id: 1,
            kind: "subsonic".to_string(),
            name: "Test".to_string(),
            path: None,
            url: Some("http://h".to_string()),
            username: Some("u".to_string()),
            last_synced_at,
            auto_update,
            auto_update_interval_mins: interval_mins,
            enabled: true,
            last_sync_duration_secs: None,
            last_sync_error,
            server_flavor: None,
        }
    }

    #[test]
    fn due_when_never_synced() {
        assert!(is_due_for_auto_update(&make_collection(true, 60, None, None), 1000));
    }

    #[test]
    fn due_once_the_interval_has_passed() {
        assert!(is_due_for_auto_update(&make_collection(true, 60, Some(1000), None), 1000 + 3600));
    }

    #[test]
    fn not_due_inside_the_interval() {
        assert!(!is_due_for_auto_update(&make_collection(true, 60, Some(1000), None), 1000 + 1800));
    }

    #[test]
    fn not_due_with_auto_update_off() {
        assert!(!is_due_for_auto_update(&make_collection(false, 60, Some(0), None), 99999));
    }

    #[test]
    fn not_due_when_disabled() {
        let mut c = make_collection(true, 60, Some(0), None);
        c.enabled = false;
        assert!(!is_due_for_auto_update(&c, 99999));
    }

    #[test]
    fn only_servers_are_synced() {
        let mut c = make_collection(true, 60, Some(0), None);
        c.kind = "local".to_string();
        assert!(!is_due_for_auto_update(&c, 99999));
        c.kind = "jellyfin".to_string();
        assert!(is_due_for_auto_update(&c, 99999));
    }

    #[test]
    fn a_failed_sync_waits_a_whole_interval() {
        let c = make_collection(true, 60, Some(1000), Some("connection refused".to_string()));
        assert!(!is_due_for_auto_update(&c, 2800));
        assert!(is_due_for_auto_update(&c, 4600));
    }

    #[test]
    fn location_prefix_drops_scheme_and_trailing_slash() {
        assert_eq!(location_prefix("jellyfin", "https://nas:8096/"), "jellyfin://nas:8096/");
    }
}
