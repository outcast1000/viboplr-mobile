//! Offline copies of the user's own server files (milestone 4, Downloads).
//!
//! A download is keyed by the track's server URI (`subsonic://host/id`,
//! `jellyfin://host/id`), which a re-sync keeps, never by its row id. The
//! files live in app storage, `<app data>/downloads/<collection id>/`, and
//! the index of what is there (and what waits) is `downloads/index.json`
//! beside them. Nothing is tagged or scanned: the library row stays the
//! server's, and the queue plays the local file in place of the stream
//! (`queue.rs`, `local_url`).
//!
//! One worker downloads one file at a time, in the order asked. It runs on
//! Wi-Fi only unless the user allows mobile data (Settings), and waits while
//! the phone is offline; the queue is saved, so what is left carries on at
//! the next start. A failure stays on the item with its reason until the
//! user retries. Quality is "original" (the server's file, untouched) or
//! "smaller" (the server transcodes to MP3 at 320 kbps); videos are always
//! the original.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::db::Database;
use crate::error_chain::err_chain;
use crate::models::Track;
use crate::servers::ServerClient;
use crate::AppState;

/// Emitted (no payload) when the set of downloads or their states change.
pub const CHANGED_EVENT: &str = "downloads-changed";
/// Emitted about four times a second while a file downloads.
pub const PROGRESS_EVENT: &str = "downloads-progress";

const SETTINGS_OWNER: &str = "__core__";
const SETTINGS_KEY: &str = "downloads_settings";
const INDEX_FILE: &str = "index.json";
/// How often a worker that waits for Wi-Fi or a connection looks again.
const RECHECK: Duration = Duration::from_secs(30);
/// The bitrate of a "smaller" copy, kbps.
const SMALLER_KBPS: u32 = 320;
/// Cover size fetched alongside a download, as the queue asks for it.
const COVER_PX: u32 = 512;

// ---- Settings ----------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Quality {
    /// The server's file as it is.
    #[default]
    Original,
    /// MP3 at `SMALLER_KBPS`, transcoded by the server.
    Smaller,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub quality: Quality,
    /// Download on mobile data too. Off: Wi-Fi (an unmetered network) only.
    pub mobile_data: bool,
}

impl Quality {
    /// Its name in telemetry.
    pub fn name(self) -> &'static str {
        match self {
            Quality::Original => "original",
            Quality::Smaller => "mp3_320",
        }
    }
}

impl Default for Settings {
    fn default() -> Self {
        Settings { quality: Quality::Original, mobile_data: false }
    }
}

fn read_settings(db: &Database) -> Settings {
    match db.plugin_storage_get(SETTINGS_OWNER, SETTINGS_KEY) {
        Ok(Some(raw)) => serde_json::from_str(&raw).unwrap_or_else(|e| {
            log::error!("downloads: the settings are unreadable, using the defaults: {e}");
            Settings::default()
        }),
        Ok(None) => Settings::default(),
        Err(e) => {
            log::error!("downloads: reading the settings failed, using the defaults: {e}");
            Settings::default()
        }
    }
}

// ---- The index (pure; tested) --------------------------------------------------

/// What a download is of, as the index remembers it: enough to list it with
/// no library row (a track the server dropped still shows, to be removed).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    /// The track's server URI: the key.
    pub path: String,
    pub collection_id: i64,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Done {
    #[serde(flatten)]
    pub item: Item,
    /// The file, relative to the downloads folder.
    pub file: String,
    pub bytes: u64,
    pub quality: Quality,
    /// Unix seconds.
    pub downloaded_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    #[serde(flatten)]
    pub item: Item,
    /// Why the last try failed; the worker skips it until a retry clears it.
    pub error: Option<String>,
}

/// A removed download's file kept until the player's queue no longer holds
/// it: the service has its `file://` URL, and deleting it under the player
/// would stop playback at that track.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trashed {
    pub path: String,
    pub file: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Index {
    pub done: Vec<Done>,
    pub queue: Vec<Pending>,
    #[serde(default)]
    pub trash: Vec<Trashed>,
}

impl Index {
    /// Queue `items` not already downloaded or queued. One asked again after
    /// it failed is tried again. Returns how many will be downloaded.
    pub fn enqueue(&mut self, items: Vec<Item>) -> usize {
        let done: HashSet<String> = self.done.iter().map(|d| d.item.path.clone()).collect();
        let mut added = 0;
        for item in items {
            if done.contains(&item.path) {
                continue;
            }
            if let Some(p) = self.queue.iter_mut().find(|p| p.item.path == item.path) {
                if p.error.take().is_some() {
                    added += 1;
                }
                continue;
            }
            self.queue.push(Pending { item, error: None });
            added += 1;
        }
        added
    }

    /// Drop `paths`, downloaded or waiting. Returns the files to delete now;
    /// the files of tracks in `queued` (the player's queue) go to the trash
    /// instead, deleted once the queue lets go of them (`sweep`).
    pub fn remove(&mut self, paths: &HashSet<String>, queued: &HashSet<String>) -> Vec<String> {
        self.queue.retain(|p| !paths.contains(&p.item.path));
        let mut files = Vec::new();
        let mut trash = Vec::new();
        self.done.retain(|d| {
            let gone = paths.contains(&d.item.path);
            if gone {
                if queued.contains(&d.item.path) {
                    trash.push(Trashed { path: d.item.path.clone(), file: d.file.clone() });
                } else {
                    files.push(d.file.clone());
                }
            }
            !gone
        });
        self.trash.extend(trash);
        files
    }

    /// Take the trashed files the queue (`queued`) no longer holds, to delete.
    pub fn sweep(&mut self, queued: &HashSet<String>) -> Vec<String> {
        let mut files = Vec::new();
        self.trash.retain(|t| {
            let keep = queued.contains(&t.path);
            if !keep {
                files.push(t.file.clone());
            }
            keep
        });
        files
    }

    /// A server's address changed: its tracks' URIs start with the new
    /// prefix now (`db::PATH_EXPR`). Returns whether anything changed.
    pub fn rehost(&mut self, collection_id: i64, old_prefix: &str, new_prefix: &str) -> bool {
        if old_prefix == new_prefix {
            return false;
        }
        let mut changed = false;
        let mut fix = |item_collection: i64, path: &mut String| {
            if item_collection == collection_id {
                if let Some(rest) = path.strip_prefix(old_prefix) {
                    *path = format!("{new_prefix}{rest}");
                    changed = true;
                }
            }
        };
        for d in &mut self.done {
            fix(d.item.collection_id, &mut d.item.path);
        }
        for p in &mut self.queue {
            fix(p.item.collection_id, &mut p.item.path);
        }
        changed
    }

    /// Drop everything of one server. Returns the files to delete (all of
    /// them: the folder goes too).
    pub fn remove_collection(&mut self, collection_id: i64) -> Vec<String> {
        let paths: HashSet<String> = self
            .done
            .iter()
            .map(|d| &d.item)
            .chain(self.queue.iter().map(|p| &p.item))
            .filter(|i| i.collection_id == collection_id)
            .map(|i| i.path.clone())
            .collect();
        self.trash.retain(|t| !t.file.starts_with(&format!("{collection_id}/")));
        self.remove(&paths, &HashSet::new())
    }

    /// The next one to download: the first in the queue that hasn't failed.
    pub fn next(&self) -> Option<&Pending> {
        self.queue.iter().find(|p| p.error.is_none())
    }

    /// `path` downloaded: out of the queue, into the done list. Ignored when
    /// it left the queue meanwhile (removed while it downloaded).
    pub fn finish(&mut self, done: Done) -> bool {
        let Some(i) = self.queue.iter().position(|p| p.item.path == done.item.path) else {
            return false;
        };
        self.queue.remove(i);
        self.done.retain(|d| d.item.path != done.item.path);
        // The same file downloaded again: no longer to be deleted.
        self.trash.retain(|t| t.file != done.file);
        self.done.push(done);
        true
    }

    pub fn fail(&mut self, path: &str, error: String) {
        if let Some(p) = self.queue.iter_mut().find(|p| p.item.path == path) {
            p.error = Some(error);
        }
    }

    /// Clear every failure, so the worker tries them again. Returns how many.
    pub fn retry_all(&mut self) -> usize {
        self.queue.iter_mut().filter_map(|p| p.error.take()).count()
    }

    pub fn file_of(&self, path: &str) -> Option<&str> {
        self.done.iter().find(|d| d.item.path == path).map(|d| d.file.as_str())
    }
}

// ---- What to fetch (pure; tested) ----------------------------------------------

/// How a track is fetched for a quality: videos are always the original.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fetch {
    Original,
    Mp3,
}

pub fn fetch_for(quality: Quality, video: bool) -> Fetch {
    match (quality, video) {
        (Quality::Smaller, false) => Fetch::Mp3,
        _ => Fetch::Original,
    }
}

/// The URL that fetches `remote_id`. **Carries the credential**: never log it.
/// Subsonic's original is `stream.view` with `format=raw` (no transcode, and
/// no download permission needed, unlike `download.view`); Jellyfin's is the
/// static stream, as playback uses.
pub fn fetch_url(client: &ServerClient, remote_id: &str, fetch: Fetch, video: bool) -> String {
    match (client, fetch) {
        (ServerClient::Subsonic(c), Fetch::Original) => c.stream_url_with_format(remote_id, Some("raw")),
        (ServerClient::Subsonic(c), Fetch::Mp3) => {
            format!("{}&maxBitRate={SMALLER_KBPS}", c.stream_url_with_format(remote_id, Some("mp3")))
        }
        (ServerClient::Jellyfin(c), Fetch::Original) => c.stream_url_for(remote_id, video),
        (ServerClient::Jellyfin(c), Fetch::Mp3) => c.transcode_url(remote_id, "mp3", "mp3", SMALLER_KBPS * 1000),
    }
}

/// The file's extension: the bytes decide, then the transcode's container,
/// then the library's format when it is a plain suffix, then `bin` (the
/// player sniffs the content anyway).
pub fn extension_for(head: &[u8], video: bool, fetch: Fetch, format: Option<&str>) -> String {
    if let Some(ext) = crate::downloader::sniff_media_ext(head, video) {
        return ext.to_string();
    }
    if fetch == Fetch::Mp3 {
        return "mp3".into();
    }
    format
        .map(|f| f.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|f| !f.is_empty() && f.len() <= 5 && f.chars().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or_else(|| "bin".into())
}

/// The file's name inside the downloads folder (`<collection>/<name>.<ext>`).
/// A plain id (letters, digits, `-`, `_`) names the file itself; any other
/// is hashed, so two ids never share a file and the name needs no escaping
/// in the player's `file://` URL.
pub fn relative_file(collection_id: i64, remote_id: &str, ext: &str) -> String {
    format!("{collection_id}/{}.{ext}", file_stem(remote_id))
}

fn file_stem(remote_id: &str) -> String {
    let plain = !remote_id.is_empty()
        && remote_id.len() <= 64
        && remote_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if plain {
        return remote_id.to_string();
    }
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(remote_id.as_bytes());
    format!("h{}", digest[..16].iter().map(|b| format!("{b:02x}")).collect::<String>())
}

/// A path as a `file://` URL, every byte outside the unreserved set and `/`
/// percent-encoded (Media3 parses it with `Uri.parse`).
pub fn file_url(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let mut out = String::from("file://");
    for b in raw.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => out.push(*b as char),
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

// ---- State ------------------------------------------------------------------------

/// Why the worker isn't downloading although there is something to download.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Waiting {
    Wifi,
    Offline,
}

struct Active {
    path: String,
    cancel: Arc<AtomicBool>,
}

struct Inner {
    /// `None` until the folder is known (setup) — no download before that.
    dir: Option<PathBuf>,
    index: Index,
    active: Option<Active>,
    waiting: Option<Waiting>,
}

/// The managed downloads state: the index in memory, and the worker's wake-up.
pub struct Downloads {
    inner: Mutex<Inner>,
    wake: Condvar,
}

impl Default for Downloads {
    fn default() -> Self {
        Downloads {
            inner: Mutex::new(Inner { dir: None, index: Index::default(), active: None, waiting: None }),
            wake: Condvar::new(),
        }
    }
}

fn lock(d: &Downloads) -> Result<MutexGuard<'_, Inner>, String> {
    d.inner.lock().map_err(|_| "downloads are unavailable after an earlier failure".to_string())
}

fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn read_index(dir: &Path) -> Index {
    let path = dir.join(INDEX_FILE);
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_else(|e| {
            log::error!("downloads: {} is unreadable; starting an empty index: {e}", path.display());
            Index::default()
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Index::default(),
        Err(e) => {
            log::error!("downloads: reading {} failed: {e}", path.display());
            Index::default()
        }
    }
}

fn write_index(dir: &Path, index: &Index) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("creating {} failed: {e}", dir.display()))?;
    let raw = serde_json::to_vec(index).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("{INDEX_FILE}.tmp"));
    fs::write(&tmp, raw)
        .and_then(|_| fs::rename(&tmp, dir.join(INDEX_FILE)))
        .map_err(|e| format!("saving the downloads index failed: {e}"))
}

/// The index after loading: downloads whose file went missing are dropped
/// (and logged), so the queue never points the player at a missing file.
fn checked(dir: &Path, mut index: Index) -> Index {
    index.done.retain(|d| {
        let there = dir.join(&d.file).is_file();
        if !there {
            log::warn!("downloads: the file of \"{}\" is gone; it is no longer downloaded", d.item.title);
        }
        there
    });
    index
}

fn save_and_tell<R: Runtime>(app: &AppHandle<R>, inner: &Inner) {
    if let Some(dir) = &inner.dir {
        if let Err(e) = write_index(dir, &inner.index) {
            log::error!("downloads: {e}");
        }
    }
    if let Err(e) = app.emit(CHANGED_EVENT, ()) {
        log::error!("emitting {CHANGED_EVENT} failed: {e}");
    }
}

fn delete_files(dir: &Path, files: &[String]) {
    for f in files {
        let path = dir.join(f);
        if let Err(e) = fs::remove_file(&path) {
            if e.kind() != std::io::ErrorKind::NotFound {
                log::error!("downloads: deleting {} failed: {e}", path.display());
            }
        }
    }
}

/// Load the index and start the worker (app setup).
pub fn start<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("downloads");
    let mut index = checked(&dir, read_index(&dir));
    // The service starts with no queue: nothing holds a trashed file.
    let trashed = index.sweep(&HashSet::new());
    delete_files(&dir, &trashed);
    if !trashed.is_empty() {
        if let Err(e) = write_index(&dir, &index) {
            log::error!("downloads: {e}");
        }
    }
    // Left-over partial files of a download the app was closed in.
    clear_partials(&dir);
    let state = app.state::<Downloads>();
    {
        let mut inner = lock(&state)?;
        log::info!("downloads: {} downloaded, {} waiting", index.done.len(), index.queue.len());
        inner.index = index;
        inner.dir = Some(dir);
    }
    let app = app.clone();
    std::thread::Builder::new()
        .name("downloads".into())
        .spawn(move || worker(app))
        .map_err(|e| format!("starting the download worker failed: {e}"))?;
    Ok(())
}

fn clear_partials(dir: &Path) {
    let Ok(servers) = fs::read_dir(dir) else { return };
    for server in servers.flatten() {
        let Ok(files) = fs::read_dir(server.path()) else { continue };
        for f in files.flatten() {
            if f.path().extension().is_some_and(|e| e == "part") {
                if let Err(e) = fs::remove_file(f.path()) {
                    log::error!("downloads: removing the partial {} failed: {e}", f.path().display());
                }
            }
        }
    }
}

/// How many tracks are downloaded (for telemetry's `app_started`).
pub fn downloaded_count<R: Runtime>(app: &AppHandle<R>) -> usize {
    let Some(state) = app.try_state::<Downloads>() else { return 0 };
    let Ok(inner) = state.inner.lock() else {
        log::error!("downloads: the index is unavailable; counting none");
        return 0;
    };
    inner.index.done.len()
}

/// The local file of a downloaded track, as a `file://` URL for the player.
pub fn local_url<R: Runtime>(app: &AppHandle<R>, track_path: &str) -> Option<String> {
    let state = app.try_state::<Downloads>()?;
    let inner = state.inner.lock().ok()?;
    let file = inner.index.file_of(track_path)?;
    let path = inner.dir.as_ref()?.join(file);
    // A file deleted behind the app's back streams instead.
    path.is_file().then(|| file_url(&path))
}

/// The tracks the playback service holds (the core's mirror of its queue);
/// `None` when the queue can't be read.
fn queued_paths<R: Runtime>(app: &AppHandle<R>) -> Option<HashSet<String>> {
    let Some(q) = app.try_state::<crate::queue::QueueState>() else { return Some(HashSet::new()) };
    let q = q.0.lock().map_err(|_| log::error!("downloads: the queue is unavailable; keeping removed files for now")).ok()?;
    Some(crate::queue::held_paths(&q))
}

/// Delete the removed downloads' files the queue no longer holds. Called by
/// the queue after it changes, with its tracks.
pub fn sweep<R: Runtime>(app: &AppHandle<R>, queued: &HashSet<String>) {
    let Some(state) = app.try_state::<Downloads>() else { return };
    let Ok(mut inner) = state.inner.lock() else { return };
    if inner.index.trash.is_empty() {
        return;
    }
    let files = inner.index.sweep(queued);
    if files.is_empty() {
        return;
    }
    if let Some(dir) = inner.dir.clone() {
        delete_files(&dir, &files);
        if let Err(e) = write_index(&dir, &inner.index) {
            log::error!("downloads: {e}");
        }
    }
}

/// A server's address changed (`update_server_connection`): its downloads
/// follow its tracks' URIs from `old_prefix` to `new_prefix`.
pub fn rehost<R: Runtime>(app: &AppHandle<R>, collection_id: i64, old_prefix: &str, new_prefix: &str) {
    let state = app.state::<Downloads>();
    let Ok(mut inner) = lock(&state) else { return };
    if inner.index.rehost(collection_id, old_prefix, new_prefix) {
        log::info!("downloads: server {collection_id} moved; its downloads follow it");
        save_and_tell(app, &inner);
    }
}

/// Forget and delete a removed server's downloads (`remove_server`).
pub fn forget_collection<R: Runtime>(app: &AppHandle<R>, collection_id: i64) {
    let state = app.state::<Downloads>();
    let Ok(mut inner) = lock(&state) else { return };
    if let Some(a) = &inner.active {
        if inner.index.queue.iter().any(|p| p.item.path == a.path && p.item.collection_id == collection_id) {
            a.cancel.store(true, Ordering::SeqCst);
        }
    }
    let files = inner.index.remove_collection(collection_id);
    if let Some(dir) = inner.dir.clone() {
        delete_files(&dir, &files);
        let folder = dir.join(collection_id.to_string());
        if folder.is_dir() {
            if let Err(e) = fs::remove_dir_all(&folder) {
                log::error!("downloads: removing {} failed: {e}", folder.display());
            }
        }
    }
    save_and_tell(app, &inner);
}

// ---- The worker -------------------------------------------------------------------

/// Whether the phone is online and on an unmetered network (Wi-Fi). On
/// Android an unreadable state counts as metered (it may be mobile data, so
/// it waits unless mobile data is allowed); off Android (tests, desktop
/// builds) it counts as Wi-Fi.
fn network<R: Runtime>(app: &AppHandle<R>) -> (bool, bool) {
    use tauri_plugin_vibo_player::PlayerExt;
    match app.player().network() {
        Ok(n) => (n.connected, n.metered),
        Err(e) => {
            #[cfg(target_os = "android")]
            {
                log::error!("downloads: reading the network state failed; treating it as mobile data: {e}");
                (true, true)
            }
            #[cfg(not(target_os = "android"))]
            {
                let _ = e;
                (true, false)
            }
        }
    }
}

/// May downloads run on this network with these settings?
fn waiting_for(connected: bool, metered: bool, settings: &Settings) -> Option<Waiting> {
    if !connected {
        Some(Waiting::Offline)
    } else if metered && !settings.mobile_data {
        Some(Waiting::Wifi)
    } else {
        None
    }
}

/// Why a download stopped without failing: the network or the user's settings
/// no longer allow it. It stays in the queue, without an error.
const PAUSED: &str = "paused: the network no longer allows downloads";
/// How often a running download checks it may go on.
const NETWORK_RECHECK: Duration = Duration::from_secs(5);

fn worker<R: Runtime>(app: AppHandle<R>) {
    let state = app.state::<Downloads>();
    let db = app.state::<AppState>().db.clone();
    loop {
        // Wait for something to download.
        let job = {
            let Ok(mut inner) = lock(&state) else { return };
            loop {
                if let Some(p) = inner.index.next() {
                    break p.clone();
                }
                if inner.waiting.take().is_some() {
                    save_and_tell(&app, &inner);
                }
                inner = match state.wake.wait(inner) {
                    Ok(g) => g,
                    Err(_) => return,
                };
            }
        };
        // May it download now?
        let settings = read_settings(&db);
        let (connected, metered) = network(&app);
        let waiting = waiting_for(connected, metered, &settings);
        {
            let Ok(mut inner) = lock(&state) else { return };
            if inner.waiting != waiting {
                inner.waiting = waiting;
                save_and_tell(&app, &inner);
            }
            if waiting.is_some() {
                // Woken early by a settings change or a new request.
                if state.wake.wait_timeout(inner, RECHECK).is_err() {
                    return;
                }
                continue;
            }
        }
        let cancel = Arc::new(AtomicBool::new(false));
        let dir = {
            let Ok(mut inner) = lock(&state) else { return };
            inner.active = Some(Active { path: job.item.path.clone(), cancel: cancel.clone() });
            inner.dir.clone()
        };
        let Some(dir) = dir else { return };
        let result = download(&app, &db, &dir, &job.item, settings.quality, &cancel);
        let Ok(mut inner) = lock(&state) else { return };
        inner.active = None;
        match result {
            Ok(done) => {
                let file = done.file.clone();
                if !inner.index.finish(done) {
                    // Removed while it downloaded.
                    delete_files(&dir, &[file]);
                }
            }
            Err(_) if cancel.load(Ordering::SeqCst) => {}
            Err(e) if e == PAUSED => log::info!("downloads: \"{}\" paused; the network changed", job.item.title),
            Err(e) => {
                let (still_connected, _) = network(&app);
                if still_connected {
                    log::error!("downloads: \"{}\" failed: {e}", job.item.title);
                    crate::telemetry::track_capped(
                        &db,
                        "download_failed",
                        crate::telemetry::props(&[("quality", settings.quality.name()), ("error_kind", crate::error_kind::classify(&e))]),
                    );
                    inner.index.fail(&job.item.path, e);
                } else {
                    // The connection went: it is tried again once back.
                    log::warn!("downloads: \"{}\" stopped, the phone went offline: {e}", job.item.title);
                }
            }
        }
        save_and_tell(&app, &inner);
    }
}

fn http() -> Result<&'static reqwest::blocking::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::blocking::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(15))
                // Per wait (each read of the body), not the whole file: a
                // stall fails, a long FLAC album doesn't.
                .timeout(Duration::from_secs(60))
                .user_agent("vibo-mobile")
                .build()
                .map_err(|e| err_chain(&e))
        })
        .as_ref()
        .map_err(|e| format!("HTTP client error: {e}"))
}

fn library_track(db: &Database, path: &str) -> Result<Track, String> {
    let gone = || "This track is no longer on the server. Sync it, or remove the download".to_string();
    let id = db
        .find_track_ids_by_paths(&[path.to_string()])
        .map_err(|e| e.to_string())?
        .into_iter()
        .next()
        .map(|(_, id)| id)
        .ok_or_else(gone)?;
    db.get_tracks_by_ids(&[id]).map_err(|e| e.to_string())?.into_iter().next().ok_or_else(gone)
}

/// Download one track into the folder; the finished file is in place when
/// this returns `Ok`.
fn download<R: Runtime>(
    app: &AppHandle<R>,
    db: &Database,
    dir: &Path,
    item: &Item,
    quality: Quality,
    cancel: &AtomicBool,
) -> Result<Done, String> {
    let track = library_track(db, &item.path)?;
    let remote_id = crate::queue::remote_id(&track)?.to_string();
    let collection_id = track.collection_id.ok_or_else(|| format!("track {} has no server", track.id))?;
    let client = crate::servers::client_for(app, db, collection_id)?;
    let video = track.media_type == "video";
    let fetch = fetch_for(quality, video);
    let url = fetch_url(&client, &remote_id, fetch, video);
    let folder = dir.join(collection_id.to_string());
    fs::create_dir_all(&folder).map_err(|e| format!("creating {} failed: {e}", folder.display()))?;
    let part = folder.join(format!("{}.part", file_stem(&remote_id)));

    let result = (|| {
        let mut resp = http()?
            .get(&url)
            .send()
            .map_err(|e| format!("the server didn't answer: {}", err_chain(&e)))?;
        let status = resp.status();
        if !status.is_success() {
            return Err(match status.as_u16() {
                401 | 403 => format!("the server refused the download (HTTP {status}). Check the account's permissions"),
                404 => "the server no longer has this file (HTTP 404)".to_string(),
                _ => format!("the server answered HTTP {status}"),
            });
        }
        // A Subsonic error comes back as a 200 with an XML or JSON body.
        let is_error_body = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|t| t.contains("xml") || t.contains("json") || t.starts_with("text/"));
        if is_error_body {
            let body = resp.text().unwrap_or_default();
            log::error!("downloads: the server sent text, not a file: {}", body.chars().take(300).collect::<String>());
            return Err("the server sent an error instead of the file. Its transcoding may not be set up".to_string());
        }
        let total = resp.content_length();
        let mut out = fs::File::create(&part).map_err(|e| format!("creating {} failed: {e}", part.display()))?;
        let mut buf = vec![0u8; 1 << 16];
        let mut head: Vec<u8> = Vec::with_capacity(16);
        let mut downloaded: u64 = 0;
        let mut last = Instant::now();
        let mut last_network = Instant::now();
        loop {
            if cancel.load(Ordering::SeqCst) {
                return Err("cancelled".to_string());
            }
            // Wi-Fi gone (mobile data not allowed) or offline: stop, to go on later.
            if last_network.elapsed() >= NETWORK_RECHECK {
                last_network = Instant::now();
                let (connected, metered) = network(app);
                if waiting_for(connected, metered, &read_settings(db)).is_some() {
                    return Err(PAUSED.to_string());
                }
            }
            let n = resp.read(&mut buf).map_err(|e| format!("the download was cut off: {e}"))?;
            if n == 0 {
                break;
            }
            if head.len() < 16 {
                let take = (16 - head.len()).min(n);
                head.extend_from_slice(&buf[..take]);
            }
            out.write_all(&buf[..n])
                .map_err(|e| format!("saving the file failed (is the phone out of space?): {e}"))?;
            downloaded += n as u64;
            if last.elapsed() >= Duration::from_millis(250) {
                last = Instant::now();
                let payload = serde_json::json!({ "path": item.path, "trackId": track.id, "downloaded": downloaded, "total": total });
                if let Err(e) = app.emit(PROGRESS_EVENT, payload) {
                    log::error!("emitting {PROGRESS_EVENT} failed: {e}");
                }
            }
        }
        if total.is_some_and(|t| t != downloaded) {
            return Err(format!("the download stopped short ({downloaded} of {} bytes)", total.unwrap_or(0)));
        }
        if downloaded == 0 {
            return Err("the server sent an empty file".to_string());
        }
        out.sync_all().map_err(|e| format!("saving the file failed: {e}"))?;
        drop(out);
        let ext = extension_for(&head, video, fetch, track.format.as_deref());
        let file = relative_file(collection_id, &remote_id, &ext);
        fs::rename(&part, dir.join(&file)).map_err(|e| format!("moving the file into place failed: {e}"))?;
        Ok(Done {
            item: item.clone(),
            file,
            bytes: downloaded,
            quality: if fetch == Fetch::Mp3 { Quality::Smaller } else { Quality::Original },
            downloaded_at: now_secs(),
        })
    })();
    if result.is_err() && part.exists() {
        if let Err(e) = fs::remove_file(&part) {
            log::error!("downloads: removing {} failed: {e}", part.display());
        }
    }
    if result.is_ok() {
        // The cover, for the lists and the notification (the cache may be
        // cleared by Android; the queue fetches it again when online).
        crate::art::prefetch(app, vec![track.id], COVER_PX);
    }
    result
}

// ---- Commands ---------------------------------------------------------------------

/// A track's download state, for its row and menu.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "lowercase", tag = "state")]
pub enum TrackState {
    Done,
    Downloading,
    Queued,
    Failed { error: String },
}

fn state_of(inner: &Inner, path: &str) -> Option<TrackState> {
    if inner.index.file_of(path).is_some() {
        return Some(TrackState::Done);
    }
    let p = inner.index.queue.iter().find(|p| p.item.path == path)?;
    Some(match (&p.error, &inner.active) {
        (Some(e), _) => TrackState::Failed { error: e.clone() },
        (None, Some(a)) if a.path == path => TrackState::Downloading,
        _ => TrackState::Queued,
    })
}

fn tracks_by_id(db: &Database, ids: &[i64]) -> Result<Vec<Track>, String> {
    db.get_tracks_by_ids(ids).map_err(|e| e.to_string())
}

fn item_of(t: &Track) -> Option<Item> {
    Some(Item {
        path: t.path.clone(),
        collection_id: t.collection_id?,
        title: t.title.clone(),
        artist: t.artist_name.clone(),
        album: t.album_title.clone(),
    })
}

/// Download `track_ids` (in that order, after what already waits). Returns
/// how many were added; downloaded or waiting ones are skipped.
#[tauri::command]
pub async fn downloads_add<R: Runtime>(app: AppHandle<R>, track_ids: Vec<i64>) -> Result<usize, String> {
    crate::commands::run_blocking(move || {
        let db = app.state::<AppState>().db.clone();
        let by_id: HashMap<i64, Track> = tracks_by_id(&db, &track_ids)?.into_iter().map(|t| (t.id, t)).collect();
        let items: Vec<Item> = track_ids.iter().filter_map(|id| by_id.get(id)).filter_map(item_of).collect();
        let state = app.state::<Downloads>();
        let mut inner = lock(&state)?;
        if inner.dir.is_none() {
            return Err("downloads aren't ready yet; try again in a moment".into());
        }
        let added = inner.index.enqueue(items);
        save_and_tell(&app, &inner);
        state.wake.notify_all();
        drop(inner);
        if added > 0 {
            let mut p = crate::telemetry::props(&[("quality", read_settings(&db).quality.name())]);
            p.insert("count".into(), serde_json::Value::from(crate::telemetry::bucket(added as i64)));
            crate::telemetry::track(&db, "download_started", p);
        }
        Ok(added)
    })
    .await
    .inspect_err(|e| log::error!("downloads_add failed: {e}"))
}

/// Remove downloads (deleting their files) or cancel waiting ones, by track
/// id and/or by server URI (a download whose track left the library).
#[tauri::command]
pub async fn downloads_remove<R: Runtime>(app: AppHandle<R>, track_ids: Option<Vec<i64>>, paths: Option<Vec<String>>) -> Result<usize, String> {
    crate::commands::run_blocking(move || {
        let db = app.state::<AppState>().db.clone();
        let mut set: HashSet<String> = paths.unwrap_or_default().into_iter().collect();
        if let Some(ids) = track_ids.filter(|i| !i.is_empty()) {
            set.extend(tracks_by_id(&db, &ids)?.into_iter().map(|t| t.path));
        }
        // Before the downloads lock: the queue locks downloads after itself (`sweep`).
        // Unreadable queue: keep every file until a later sweep.
        let queued = queued_paths(&app).unwrap_or_else(|| set.clone());
        let state = app.state::<Downloads>();
        let mut inner = lock(&state)?;
        if let Some(a) = &inner.active {
            if set.contains(&a.path) {
                a.cancel.store(true, Ordering::SeqCst);
            }
        }
        let before = inner.index.done.len() + inner.index.queue.len();
        let files = inner.index.remove(&set, &queued);
        if let Some(dir) = &inner.dir {
            delete_files(dir, &files);
        }
        let removed = before - inner.index.done.len() - inner.index.queue.len();
        save_and_tell(&app, &inner);
        Ok(removed)
    })
    .await
    .inspect_err(|e| log::error!("downloads_remove failed: {e}"))
}

/// Remove every download and empty the queue.
#[tauri::command]
pub async fn downloads_clear<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    crate::commands::run_blocking(move || {
        let queued = queued_paths(&app);
        let state = app.state::<Downloads>();
        let mut inner = lock(&state)?;
        if let Some(a) = &inner.active {
            a.cancel.store(true, Ordering::SeqCst);
        }
        let all: HashSet<String> = inner
            .index
            .done
            .iter()
            .map(|d| d.item.path.clone())
            .chain(inner.index.queue.iter().map(|p| p.item.path.clone()))
            .collect();
        let queued = queued.unwrap_or_else(|| all.clone());
        let files = inner.index.remove(&all, &queued);
        if let Some(dir) = &inner.dir {
            delete_files(dir, &files);
        }
        save_and_tell(&app, &inner);
        Ok(())
    })
    .await
    .inspect_err(|e| log::error!("downloads_clear failed: {e}"))
}

/// Try every failed download again.
#[tauri::command]
pub fn downloads_retry<R: Runtime>(app: AppHandle<R>) -> Result<usize, String> {
    let state = app.state::<Downloads>();
    let mut inner = lock(&state)?;
    let n = inner.index.retry_all();
    save_and_tell(&app, &inner);
    state.wake.notify_all();
    Ok(n)
}

/// The download state of each of `track_ids` that has one.
#[tauri::command]
pub async fn downloads_states<R: Runtime>(app: AppHandle<R>, track_ids: Vec<i64>) -> Result<HashMap<i64, TrackState>, String> {
    crate::commands::run_blocking(move || {
        let db = app.state::<AppState>().db.clone();
        let tracks = tracks_by_id(&db, &track_ids)?;
        let state = app.state::<Downloads>();
        let inner = lock(&state)?;
        Ok(tracks.iter().filter_map(|t| state_of(&inner, &t.path).map(|s| (t.id, s))).collect())
    })
    .await
    .inspect_err(|e| log::error!("downloads_states failed: {e}"))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewItem {
    pub path: String,
    /// `None`: the track is no longer in the library (or its server is off).
    pub track_id: Option<i64>,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    #[serde(flatten)]
    pub state: TrackState,
    pub bytes: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    /// Waiting first (the one downloading at the top), then the downloaded,
    /// newest first.
    pub items: Vec<OverviewItem>,
    pub downloaded: usize,
    pub waiting_count: usize,
    pub failed: usize,
    pub total_bytes: u64,
    pub waiting: Option<Waiting>,
    pub settings: Settings,
}

/// Everything about downloads, for the Downloads page and Settings.
#[tauri::command]
pub async fn downloads_overview<R: Runtime>(app: AppHandle<R>) -> Result<Overview, String> {
    crate::commands::run_blocking(move || {
        let db = app.state::<AppState>().db.clone();
        let settings = read_settings(&db);
        let state = app.state::<Downloads>();
        // Copy what's needed and let go of the lock before the library lookup.
        let (queue, mut done, active, waiting) = {
            let inner = lock(&state)?;
            (
                inner.index.queue.clone(),
                inner.index.done.clone(),
                inner.active.as_ref().map(|a| a.path.clone()),
                inner.waiting,
            )
        };
        let paths: Vec<String> = queue.iter().map(|p| p.item.path.clone()).chain(done.iter().map(|d| d.item.path.clone())).collect();
        let ids: HashMap<String, i64> = db.find_track_ids_by_paths(&paths).map_err(|e| e.to_string())?.into_iter().collect();
        let mut items = Vec::with_capacity(paths.len());
        let mut queued: Vec<&Pending> = queue.iter().collect();
        // The one downloading first.
        queued.sort_by_key(|p| Some(&p.item.path) != active.as_ref());
        let failed = queue.iter().filter(|p| p.error.is_some()).count();
        for p in queued {
            let state = match (&p.error, &active) {
                (Some(e), _) => TrackState::Failed { error: e.clone() },
                (None, Some(a)) if *a == p.item.path => TrackState::Downloading,
                _ => TrackState::Queued,
            };
            items.push(OverviewItem {
                path: p.item.path.clone(),
                track_id: ids.get(&p.item.path).copied(),
                title: p.item.title.clone(),
                artist: p.item.artist.clone(),
                album: p.item.album.clone(),
                state,
                bytes: None,
            });
        }
        let total_bytes = done.iter().map(|d| d.bytes).sum();
        let downloaded = done.len();
        done.sort_by_key(|d| std::cmp::Reverse(d.downloaded_at));
        for d in done {
            items.push(OverviewItem {
                track_id: ids.get(&d.item.path).copied(),
                path: d.item.path,
                title: d.item.title,
                artist: d.item.artist,
                album: d.item.album,
                state: TrackState::Done,
                bytes: Some(d.bytes),
            });
        }
        Ok(Overview { items, downloaded, waiting_count: queue.len(), failed, total_bytes, waiting, settings })
    })
    .await
    .inspect_err(|e| log::error!("downloads_overview failed: {e}"))
}

/// Change the quality of new downloads and whether they may use mobile data.
#[tauri::command]
pub async fn downloads_set_settings<R: Runtime>(app: AppHandle<R>, settings: Settings) -> Result<(), String> {
    crate::commands::run_blocking(move || {
        let db = app.state::<AppState>().db.clone();
        let raw = serde_json::to_string(&settings).map_err(|e| e.to_string())?;
        db.plugin_storage_set(SETTINGS_OWNER, SETTINGS_KEY, &raw)?;
        let state = app.state::<Downloads>();
        state.wake.notify_all();
        if let Err(e) = app.emit(CHANGED_EVENT, ()) {
            log::error!("emitting {CHANGED_EVENT} failed: {e}");
        }
        Ok(())
    })
    .await
    .inspect_err(|e| log::error!("downloads_set_settings failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(path: &str, collection_id: i64) -> Item {
        Item { path: path.into(), collection_id, title: path.into(), artist: None, album: None }
    }

    fn done(path: &str, collection_id: i64, file: &str, bytes: u64) -> Done {
        Done { item: item(path, collection_id), file: file.into(), bytes, quality: Quality::Original, downloaded_at: 1 }
    }

    fn paths(index: &Index) -> (Vec<&str>, Vec<&str>) {
        (
            index.done.iter().map(|d| d.item.path.as_str()).collect(),
            index.queue.iter().map(|p| p.item.path.as_str()).collect(),
        )
    }

    #[test]
    fn enqueue_skips_what_is_downloaded_or_waiting_and_retries_a_failure() {
        let mut ix = Index { done: vec![done("a", 1, "1/a.flac", 10)], ..Default::default() };
        assert_eq!(ix.enqueue(vec![item("a", 1), item("b", 1), item("c", 1), item("b", 1)]), 2);
        assert_eq!(paths(&ix), (vec!["a"], vec!["b", "c"]));
        ix.fail("c", "HTTP 500".into());
        assert_eq!(ix.next().unwrap().item.path, "b");
        ix.queue.remove(0);
        assert!(ix.next().is_none(), "a failed item waits for a retry");
        assert_eq!(ix.enqueue(vec![item("c", 1)]), 1, "asking again retries it");
        assert_eq!(ix.next().unwrap().item.path, "c");
    }

    #[test]
    fn finish_moves_a_download_from_the_queue_unless_it_was_removed() {
        let mut ix = Index::default();
        ix.enqueue(vec![item("a", 1), item("b", 1)]);
        assert!(ix.finish(done("a", 1, "1/a.mp3", 5)));
        assert_eq!(paths(&ix), (vec!["a"], vec!["b"]));
        assert_eq!(ix.file_of("a"), Some("1/a.mp3"));
        ix.remove(&HashSet::from(["b".to_string()]), &HashSet::new());
        assert!(!ix.finish(done("b", 1, "1/b.mp3", 5)), "removed while downloading");
        assert_eq!(ix.file_of("b"), None);
    }

    #[test]
    fn remove_returns_the_files_to_delete() {
        let mut ix = Index { done: vec![done("a", 1, "1/a.flac", 10), done("b", 2, "2/b.mp3", 20)], ..Default::default() };
        ix.enqueue(vec![item("c", 1)]);
        let files = ix.remove(&HashSet::from(["a".to_string(), "c".to_string()]), &HashSet::new());
        assert_eq!(files, vec!["1/a.flac"]);
        assert_eq!(paths(&ix), (vec!["b"], vec![]));
    }

    #[test]
    fn remove_collection_takes_only_that_servers_downloads() {
        let mut ix = Index { done: vec![done("a", 1, "1/a.flac", 10), done("b", 2, "2/b.mp3", 20)], ..Default::default() };
        ix.enqueue(vec![item("c", 1), item("d", 2)]);
        assert_eq!(ix.remove_collection(1), vec!["1/a.flac"]);
        assert_eq!(paths(&ix), (vec!["b"], vec!["d"]));
    }

    #[test]
    fn retry_all_clears_every_failure() {
        let mut ix = Index::default();
        ix.enqueue(vec![item("a", 1), item("b", 1)]);
        ix.fail("a", "x".into());
        ix.fail("b", "y".into());
        assert!(ix.next().is_none());
        assert_eq!(ix.retry_all(), 2);
        assert_eq!(ix.next().unwrap().item.path, "a");
    }

    #[test]
    fn videos_are_always_the_original() {
        assert_eq!(fetch_for(Quality::Original, false), Fetch::Original);
        assert_eq!(fetch_for(Quality::Smaller, false), Fetch::Mp3);
        assert_eq!(fetch_for(Quality::Smaller, true), Fetch::Original);
    }

    #[test]
    fn fetch_urls_ask_each_server_for_the_original_or_an_mp3() {
        let s = ServerClient::Subsonic(crate::subsonic::SubsonicClient::from_stored(
            "https://music.example/",
            "ann",
            "tok",
            Some("salt"),
            "token",
        ));
        let orig = fetch_url(&s, "so1", Fetch::Original, false);
        assert!(orig.starts_with("https://music.example/rest/stream.view?id=so1&"), "{orig}");
        assert!(orig.ends_with("&format=raw"), "{orig}");
        let mp3 = fetch_url(&s, "so1", Fetch::Mp3, false);
        assert!(mp3.ends_with("&format=mp3&maxBitRate=320"), "{mp3}");

        let j = ServerClient::Jellyfin(crate::jellyfin::JellyfinClient::from_stored("http://jf:8096", "tok", "u1").with_saved_flavor(Some("jellyfin")));
        assert_eq!(fetch_url(&j, "i1", Fetch::Original, false), "http://jf:8096/Audio/i1/stream?static=true&ApiKey=tok");
        assert_eq!(fetch_url(&j, "v1", Fetch::Original, true), "http://jf:8096/Videos/v1/stream?static=true&ApiKey=tok");
        assert_eq!(
            fetch_url(&j, "i1", Fetch::Mp3, false),
            "http://jf:8096/Audio/i1/stream.mp3?audioCodec=mp3&audioBitRate=320000&ApiKey=tok"
        );
    }

    #[test]
    fn the_extension_comes_from_the_bytes_then_the_transcode_then_the_format() {
        let mut flac = b"fLaC".to_vec();
        flac.resize(16, 0);
        assert_eq!(extension_for(&flac, false, Fetch::Original, Some("mp3")), "flac");
        assert_eq!(extension_for(b"??", false, Fetch::Mp3, Some("flac")), "mp3");
        assert_eq!(extension_for(b"??", false, Fetch::Original, Some(".OPUS")), "opus");
        assert_eq!(extension_for(b"??", false, Fetch::Original, Some("mov,mp4,m4a")), "bin");
        assert_eq!(extension_for(b"??", false, Fetch::Original, None), "bin");
    }

    #[test]
    fn files_are_named_by_server_and_id_and_odd_ids_are_hashed() {
        assert_eq!(relative_file(3, "so-ng_1", "flac"), "3/so-ng_1.flac");
        let a = relative_file(3, "a/b", "flac");
        let b = relative_file(3, "a_b", "flac");
        assert_ne!(a, b, "ids that sanitize alike must not share a file");
        assert!(a.starts_with("3/h") && a.ends_with(".flac") && !a.contains('#'), "{a}");
        assert_eq!(relative_file(3, "a/b", "flac"), a, "stable");
        assert!(relative_file(3, "01 #1 Hit", "mp3").chars().all(|c| c.is_ascii_alphanumeric() || "/._".contains(c)));
    }

    #[test]
    fn file_urls_are_escaped() {
        assert_eq!(file_url(Path::new("/data/x/1/ab.flac")), "file:///data/x/1/ab.flac");
        assert_eq!(file_url(Path::new("/d/a #1%.mp3")), "file:///d/a%20%231%25.mp3");
    }

    #[test]
    fn a_removed_file_the_queue_still_holds_waits_in_the_trash() {
        let mut ix = Index { done: vec![done("a", 1, "1/a.flac", 1), done("b", 1, "1/b.flac", 1)], ..Default::default() };
        let queued = HashSet::from(["a".to_string()]);
        let now = ix.remove(&HashSet::from(["a".to_string(), "b".to_string()]), &queued);
        assert_eq!(now, vec!["1/b.flac"], "only the file the queue doesn't hold goes now");
        assert!(ix.sweep(&queued).is_empty(), "still queued");
        assert_eq!(ix.sweep(&HashSet::new()), vec!["1/a.flac"]);
        assert!(ix.trash.is_empty());
    }

    #[test]
    fn downloading_a_trashed_file_again_keeps_it() {
        let mut ix = Index { done: vec![done("a", 1, "1/a.flac", 1)], ..Default::default() };
        let queued = HashSet::from(["a".to_string()]);
        ix.remove(&HashSet::from(["a".to_string()]), &queued);
        ix.enqueue(vec![item("a", 1)]);
        assert!(ix.finish(done("a", 1, "1/a.flac", 1)));
        assert!(ix.sweep(&HashSet::new()).is_empty(), "the new download must not be deleted");
    }

    #[test]
    fn downloads_follow_a_server_to_its_new_address() {
        let (old, new) = ("subsonic://192.168.1.5:4533/", "subsonic://music.example.com/");
        let mut ix = Index {
            done: vec![done("subsonic://192.168.1.5:4533/a", 1, "1/a.flac", 1), done("subsonic://192.168.1.5:4533/b", 2, "2/b.flac", 1)],
            ..Default::default()
        };
        ix.enqueue(vec![item("subsonic://192.168.1.5:4533/c", 1)]);
        assert!(ix.rehost(1, old, new));
        assert_eq!(ix.done[0].item.path, "subsonic://music.example.com/a");
        assert_eq!(ix.done[1].item.path, "subsonic://192.168.1.5:4533/b", "another server's download stays");
        assert_eq!(ix.queue[0].item.path, "subsonic://music.example.com/c");
        assert!(!ix.rehost(1, new, new));
    }

    #[test]
    fn downloads_wait_for_wifi_unless_mobile_data_is_allowed() {
        let wifi_only = Settings::default();
        let any = Settings { mobile_data: true, ..Settings::default() };
        assert_eq!(waiting_for(false, false, &any), Some(Waiting::Offline));
        assert_eq!(waiting_for(true, true, &wifi_only), Some(Waiting::Wifi));
        assert_eq!(waiting_for(true, true, &any), None);
        assert_eq!(waiting_for(true, false, &wifi_only), None);
    }

    #[test]
    fn the_index_round_trips_and_drops_missing_files() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("1")).unwrap();
        fs::write(dir.path().join("1/a.flac"), b"x").unwrap();
        let mut ix = Index { done: vec![done("a", 1, "1/a.flac", 1), done("b", 1, "1/b.flac", 1)], ..Default::default() };
        ix.enqueue(vec![item("c", 1)]);
        write_index(dir.path(), &ix).unwrap();
        let back = checked(dir.path(), read_index(dir.path()));
        assert_eq!(paths(&back), (vec!["a"], vec!["c"]));
    }

    #[test]
    fn settings_default_to_original_on_wifi_only() {
        assert_eq!(Settings::default(), Settings { quality: Quality::Original, mobile_data: false });
        let s: Settings = serde_json::from_str(r#"{"quality":"smaller","mobileData":true}"#).unwrap();
        assert_eq!(s, Settings { quality: Quality::Smaller, mobile_data: true });
    }
}
