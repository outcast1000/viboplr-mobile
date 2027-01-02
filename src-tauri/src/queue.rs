//! The play queue.
//!
//! The playback service holds the **whole** queue (design doc, Playback: the
//! service is the authority for order and position, so a queue of any length
//! plays through with the screen off and the webview paused). The core keeps
//! a mirror of it: each entry's track and metadata, which the service doesn't
//! know, and the stream URLs it builds for the service (they carry the server
//! credential, so they never pass through the webview).
//!
//! Every edit is applied to the service and to the mirror together, without
//! interrupting the track that plays. Before an edit the mirror is checked
//! against the service's order, and the service wins (`reconcile`). The mirror
//! is saved to disk (`main_playlist`) on every change, and the index, mode and
//! position on every service state change, so a restart restores the queue
//! where it stopped. The webview renders the mirror (`queue_get`, the
//! `queue-changed` event) and finds the current entry by the service's
//! `mediaId`, which is the entry's key.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Listener, Manager, Runtime};
use tauri_plugin_vibo_player::{PlayReport, PlayerExt, QueueItem, PLAYER_EVENT};

use crate::models::{BundleManifest, BundleTrack, MainPlaylistState, MixtapeType, Track};
use crate::servers::ServerClient;
use crate::AppState;

/// The event the mirror is emitted as after every change to its entries or mode.
pub const QUEUE_EVENT: &str = "queue-changed";

/// Most tracks one play or insert takes. Media3 copes with more, but every
/// entry crosses the plugin bridge with its URL.
pub const QUEUE_MAX: usize = 5000;

/// Album / cover art size asked of the server for the notification.
const ARTWORK_PX: u32 = 512;
/// Streaming qualities on mobile data, kbps; 0 is the original
/// (`MobileStreams.CHOICES` in the player plugin).
pub const MOBILE_KBPS: [u32; 4] = [0, 320, 192, 128];

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Unique in the queue (a track may be queued twice); the service's media id.
    pub key: String,
    /// The library track; 0 for a station, which is in no library.
    pub track_id: i64,
    #[serde(skip)]
    pub path: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_secs: Option<f64>,
    /// An internet radio station, not a song: `path` is its stream's address
    /// and `title` its name (desktop `QueueTrack.is_live`).
    pub live: bool,
    /// A station's logo.
    pub image_url: Option<String>,
    /// A station's stream address (its `path`), so the app can tell which of
    /// the user's stations it is. Never a song's: that carries the server.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub station_url: Option<String>,
}

/// A station to play (`queue_play_stations`).
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Station {
    pub title: String,
    pub url: String,
    pub image_url: Option<String>,
}

fn is_http(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|u| matches!(u.scheme(), "http" | "https") && u.has_host())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueView {
    pub entries: Vec<Entry>,
    /// The last index the service reported, or the restored one before the
    /// service has the queue. -1 when empty.
    pub index: i32,
    /// `normal`, `repeat-all` or `repeat-one`.
    pub mode: String,
    /// Resume position of the restored entry while the service doesn't hold the queue.
    pub position_ms: u64,
    /// Whether the service holds this queue (false after a restart, until play).
    pub in_service: bool,
}

/// The mirror. Its list operations are pure, so they are tested without a device.
#[derive(Debug, Default)]
pub struct Queue {
    pub entries: Vec<Entry>,
    pub index: i32,
    pub mode: String,
    pub position_ms: u64,
    pub in_service: bool,
    next_key: u64,
}

impl Queue {
    fn new() -> Self {
        Queue { index: -1, mode: "normal".into(), ..Default::default() }
    }

    /// A key no entry has. Letters and digits only: it is also the authority
    /// of the service's `vibo-art://<key>` artwork URI.
    fn mint_key(&mut self) -> String {
        self.next_key += 1;
        format!("e{}", self.next_key)
    }

    pub fn view(&self) -> QueueView {
        QueueView {
            entries: self.entries.clone(),
            index: self.index,
            mode: self.mode.clone(),
            position_ms: self.position_ms,
            in_service: self.in_service,
        }
    }

    fn entry_of(&mut self, t: &Track) -> Entry {
        Entry {
            key: self.mint_key(),
            track_id: t.id,
            path: t.path.clone(),
            title: t.title.clone(),
            artist: t.artist_name.clone(),
            album: t.album_title.clone(),
            duration_secs: t.duration_secs,
            live: false,
            image_url: None,
            station_url: None,
        }
    }

    /// A station's entry; an address that isn't http(s) is refused.
    fn entry_of_station(&mut self, s: &Station) -> Result<Entry, String> {
        if !is_http(&s.url) {
            return Err(format!("\"{}\" has no address that can be played", s.title));
        }
        Ok(Entry {
            key: self.mint_key(),
            track_id: 0,
            path: s.url.clone(),
            title: s.title.clone(),
            artist: None,
            album: None,
            duration_secs: None,
            live: true,
            image_url: s.image_url.clone().filter(|u| is_http(u)),
            station_url: Some(s.url.clone()),
        })
    }

    /// Where `insert` puts entries for `position`: past the end appends.
    fn insert_at(&self, position: Option<usize>) -> usize {
        position.unwrap_or(self.entries.len()).min(self.entries.len())
    }

    /// The contiguous ranges `keys` cover, last first, so removing them in
    /// order leaves the earlier ranges' indices valid. Unknown keys are ignored.
    fn ranges_of(&self, keys: &[String]) -> Vec<(usize, usize)> {
        let keys: std::collections::HashSet<&String> = keys.iter().collect();
        let mut idx: Vec<usize> = self
            .entries
            .iter()
            .enumerate()
            .filter(|(_, e)| keys.contains(&e.key))
            .map(|(i, _)| i)
            .collect();
        idx.sort_unstable();
        let mut ranges: Vec<(usize, usize)> = Vec::new();
        for i in idx {
            match ranges.last_mut() {
                Some((_, to)) if *to == i => *to = i + 1,
                _ => ranges.push((i, i + 1)),
            }
        }
        ranges.reverse();
        ranges
    }

    fn remove_range(&mut self, from: usize, to: usize) {
        self.entries.drain(from..to);
        let (from, to, idx) = (from as i32, to as i32, self.index);
        self.index = if idx < from {
            idx
        } else if idx >= to {
            idx - (to - from)
        } else if (from as usize) < self.entries.len() {
            // The current one went: the service moves on to the next.
            from
        } else {
            self.entries.len() as i32 - 1
        };
    }

    /// Media3 `moveMediaItem` semantics: take `from` out, put it at `to`.
    fn move_one(&mut self, from: usize, to: usize) {
        let e = self.entries.remove(from);
        self.entries.insert(to, e);
        let (from, to, idx) = (from as i32, to as i32, self.index);
        self.index = if idx == from {
            to
        } else if from < idx && to >= idx {
            idx - 1
        } else if from > idx && to <= idx {
            idx + 1
        } else {
            idx
        };
    }

    /// Make the mirror follow the service's order `ids`: entries the service no
    /// longer has go, and ones it has that the mirror lacks can't be rebuilt
    /// (no metadata) and are reported. Returns whether anything changed.
    fn reconcile(&mut self, ids: &[String], index: i32) -> Result<bool, String> {
        let same = ids.len() == self.entries.len() && ids.iter().zip(&self.entries).all(|(a, b)| *a == b.key);
        if same {
            self.index = index;
            return Ok(false);
        }
        let mut by_key: HashMap<String, Entry> = self.entries.drain(..).map(|e| (e.key.clone(), e)).collect();
        let mut missing = 0;
        for id in ids {
            match by_key.remove(id) {
                Some(e) => self.entries.push(e),
                None => missing += 1,
            }
        }
        self.index = index.min(self.entries.len() as i32 - 1);
        if missing > 0 {
            return Err(format!("the player holds {missing} entries the queue doesn't know"));
        }
        Ok(true)
    }

    fn manifest(&self) -> BundleManifest {
        BundleManifest {
            version: 1,
            title: "Queue".into(),
            mixtape_type: MixtapeType::Custom,
            metadata: Default::default(),
            created_at: chrono::Utc::now().to_rfc3339(),
            created_by: None,
            cover: None,
            tracks: self
                .entries
                .iter()
                .map(|e| BundleTrack {
                    title: e.title.clone(),
                    artist: e.artist.clone().unwrap_or_default(),
                    album_artist: None,
                    album: e.album.clone(),
                    duration_secs: e.duration_secs,
                    file: Some(e.path.clone()),
                    thumb: None,
                    format: None,
                    image_url: e.image_url.clone(),
                    media_type: None,
                    is_live: e.live.then_some(true),
                })
                .collect(),
        }
    }

    fn saved_state(&self) -> MainPlaylistState {
        MainPlaylistState { queue_index: self.index, queue_mode: self.mode.clone(), position_ms: self.position_ms }
    }
}

/// The mirror, as app state.
pub struct QueueState(pub Mutex<Queue>);

fn profile_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// The server's own id for a track: the last segment of its
/// `subsonic://host/id` or `jellyfin://host/id` path.
pub fn remote_id(track: &Track) -> Result<&str, String> {
    track
        .path
        .rsplit_once('/')
        .map(|(_, id)| id)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| format!("track {} has no server id in its path", track.id))
}

/// The request that tells the server a play counted: Subsonic's `scrobble`
/// (a 200 with `"status":"failed"` is a refusal), Jellyfin's "played" with
/// the pre-10.9 route as its fallback. The service sends it (PlayReporter).
pub fn play_report(remote_id: &str, client: &ServerClient) -> PlayReport {
    match client {
        ServerClient::Subsonic(c) => PlayReport {
            method: "GET",
            url: c.scrobble_url(remote_id),
            headers: HashMap::new(),
            fallback_url: None,
            fail_if_body_contains: Some("\"status\":\"failed\"".into()),
        },
        ServerClient::Jellyfin(c) => {
            let (url, fallback, auth) = c.played_request(remote_id);
            PlayReport {
                method: "POST",
                url,
                headers: HashMap::from([("Authorization".to_string(), auth)]),
                fallback_url: Some(fallback),
                fail_if_body_contains: None,
            }
        }
    }
}

/// `artwork`: the cover's cache file (`art::cover_path`), filled by `art::prefetch`.
/// `local`: the downloaded copy's `file://` URL (`downloads::local_url`),
/// played in place of the stream; the play is still reported to the server.
fn queue_item(key: &str, track: &Track, client: &ServerClient, artwork: Option<String>, local: Option<String>) -> Result<QueueItem, String> {
    let id = remote_id(track)?;
    // A downloaded copy costs no data; a video isn't transcoded.
    let mobile_url = (local.is_none() && track.media_type != "video").then(|| mobile_stream_url(id, client));
    let url = match (local, client) {
        (Some(file), _) => file,
        (None, ServerClient::Subsonic(c)) => c.stream_url(id),
        (None, ServerClient::Jellyfin(c)) => c.stream_url_for(id, track.media_type == "video"),
    };
    let artwork_url = artwork;
    Ok(QueueItem {
        id: key.to_string(),
        track_id: track.id,
        report: Some(play_report(id, client)),
        url,
        title: track.title.clone(),
        artist: track.artist_name.clone(),
        album: track.album_title.clone(),
        artwork_url,
        duration_ms: track.duration_secs.filter(|d| *d > 0.0).map(|d| (d * 1000.0) as u64),
        video: track.media_type == "video",
        live: false,
        mobile_url,
        source_kbps: source_kbps(track),
    })
}

/// The original's average bitrate, kbps, from its size and length, when the
/// library has both.
pub fn source_kbps(track: &Track) -> Option<u32> {
    let bytes = track.file_size.filter(|b| *b > 0)? as f64;
    let secs = track.duration_secs.filter(|d| *d > 0.0)?;
    Some((bytes * 8.0 / secs / 1000.0).round() as u32)
}

/// The song as an MP3 transcoded by the server, which the playback service
/// streams on mobile data (Settings > Listening). `{kbps}` / `{bps}` stand for
/// the bitrate, filled in by the service as the song opens, so a change of
/// setting needs no new queue. The estimated length keeps a transcoded stream
/// seekable. **Carries the credential.**
pub fn mobile_stream_url(remote_id: &str, client: &ServerClient) -> String {
    match client {
        ServerClient::Subsonic(c) => {
            format!("{}&maxBitRate={{kbps}}&estimateContentLength=true", c.stream_url_with_format(remote_id, Some("mp3")))
        }
        ServerClient::Jellyfin(c) => {
            format!("{}&estimateContentLength=true", c.transcode_url_at(remote_id, "mp3", "mp3", "{bps}"))
        }
    }
}

/// A station's item: its own address, nothing to report to a server.
fn station_item(e: &Entry) -> QueueItem {
    QueueItem {
        id: e.key.clone(),
        track_id: 0,
        report: None,
        url: e.path.clone(),
        title: e.title.clone(),
        artist: None,
        album: None,
        artwork_url: e.image_url.clone(),
        duration_ms: None,
        video: false,
        live: true,
        mobile_url: None,
        source_kbps: None,
    }
}

/// The library tracks among `entries` (stations have no cover to fetch).
fn library_ids(entries: &[Entry]) -> Vec<i64> {
    entries.iter().filter(|e| !e.live).map(|e| e.track_id).collect()
}

/// The service's items for `entries`. A track gone from the library fails the
/// whole call: it can't be streamed, and leaving it out silently would put the
/// mirror and the service out of step.
fn items_for<R: Runtime>(app: &AppHandle<R>, entries: &[Entry]) -> Result<Vec<QueueItem>, String> {
    let db = app.state::<AppState>().db.clone();
    let ids = library_ids(entries);
    let by_id: HashMap<i64, Track> = db.get_tracks_by_ids(&ids).map_err(|e| e.to_string())?.into_iter().map(|t| (t.id, t)).collect();
    let mut clients: HashMap<i64, ServerClient> = HashMap::new();
    let mut items = Vec::with_capacity(entries.len());
    for e in entries {
        if e.live {
            items.push(station_item(e));
            continue;
        }
        let track = by_id
            .get(&e.track_id)
            .ok_or_else(|| format!("\"{}\" is no longer in the library. Sync the server and try again", e.title))?;
        let collection_id = track.collection_id.ok_or_else(|| format!("track {} has no server", track.id))?;
        if !clients.contains_key(&collection_id) {
            clients.insert(collection_id, crate::servers::client_for(app, &db, collection_id)?);
        }
        // The notification's cover is the app's own (placeholders refused),
        // from the cache; the server's URL would carry the credential and
        // need a lookup per Jellyfin track.
        let artwork = match crate::art::cover_path(app, track.id, ARTWORK_PX) {
            Ok(p) => Some(format!("file://{}", p.display())),
            Err(e) => {
                log::error!("no cover path for track {}: {e}", track.id);
                None
            }
        };
        let local = crate::downloads::local_url(app, &track.path);
        items.push(queue_item(&e.key, track, &clients[&collection_id], artwork, local)?);
    }
    crate::art::prefetch(app, ids, ARTWORK_PX);
    Ok(items)
}

/// Library tracks for `track_ids`, in that order; missing ones are an error.
fn tracks_for<R: Runtime>(app: &AppHandle<R>, track_ids: &[i64]) -> Result<Vec<Track>, String> {
    let db = app.state::<AppState>().db.clone();
    let by_id: HashMap<i64, Track> = db.get_tracks_by_ids(track_ids).map_err(|e| e.to_string())?.into_iter().map(|t| (t.id, t)).collect();
    track_ids
        .iter()
        .map(|id| {
            by_id
                .get(id)
                .cloned()
                .ok_or_else(|| "A track is no longer in the library. Sync the server and try again".to_string())
        })
        .collect()
}

fn save<R: Runtime>(app: &AppHandle<R>, q: &Queue, entries_changed: bool) {
    let result = profile_dir(app).and_then(|dir| {
        let manifest = entries_changed.then(|| q.manifest());
        crate::main_playlist::write(&dir, manifest.as_ref(), Some(&q.saved_state()))
    });
    if let Err(e) = result {
        log::error!("saving the queue failed: {e}");
    }
}

/// The tracks the playback service holds: their downloaded files must stay
/// until it lets go of them (`downloads::sweep`). None while it holds no queue.
pub fn held_paths(q: &Queue) -> std::collections::HashSet<String> {
    if !q.in_service {
        return Default::default();
    }
    q.entries.iter().map(|e| e.path.clone()).collect()
}

fn changed<R: Runtime>(app: &AppHandle<R>, q: &Queue) {
    save(app, q, true);
    crate::downloads::sweep(app, &held_paths(q));
    if let Err(e) = app.emit(QUEUE_EVENT, q.view()) {
        log::error!("emitting {QUEUE_EVENT} failed: {e}");
    }
}

/// Bring the mirror in line with the service before an edit. When the service
/// doesn't hold the queue (after a restart) it is handed over first, paused,
/// at the saved position.
fn sync_with_service<R: Runtime>(app: &AppHandle<R>, q: &mut Queue) -> Result<(), String> {
    if !q.in_service {
        if q.entries.is_empty() {
            return Ok(());
        }
        let items = items_for(app, &q.entries)?;
        let index = q.index.clamp(0, items.len() as i32 - 1) as usize;
        // The current cover first, ahead of the queue-wide prefetch.
        crate::art::prefetch(app, library_ids(&q.entries[index..=index]), ARTWORK_PX);
        app.player().set_queue(&items, index, q.position_ms, false)?;
        app.player().set_repeat_mode(&q.mode)?;
        q.index = index as i32;
        q.in_service = true;
        // The webview follows the service only while the view says it holds
        // the queue (`inService`); without this it kept the saved position and
        // a paused state after a cold start's first play.
        changed(app, q);
        return Ok(());
    }
    let state = app.player().queue()?;
    let ids: Vec<String> = state["ids"]
        .as_array()
        .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
        .unwrap_or_default();
    let index = state["index"].as_i64().unwrap_or(-1) as i32;
    if q.reconcile(&ids, index)? {
        log::warn!("the queue had drifted from the player; it now follows the player");
        changed(app, q);
    }
    Ok(())
}

fn with_queue<R: Runtime, T>(app: &AppHandle<R>, f: impl FnOnce(&mut Queue) -> Result<T, String>) -> Result<T, String> {
    let state = app.state::<QueueState>();
    let mut q = state.0.lock().map_err(|_| "the queue is unavailable after an earlier failure".to_string())?;
    f(&mut q)
}

fn logged<T>(what: &str, r: Result<T, String>) -> Result<T, String> {
    r.map_err(|e| {
        log::error!("{what} failed: {e}");
        e
    })
}

/// Load the saved queue at startup. The service starts empty; the queue goes
/// to it on the first play or edit (`sync_with_service`).
pub fn restore<R: Runtime>(app: &AppHandle<R>) -> Queue {
    let mut q = Queue::new();
    let Ok(dir) = profile_dir(app) else { return q };
    let (manifest, state) = crate::main_playlist::read(&dir);
    let Some(manifest) = manifest else { return q };
    let is_live = |t: &BundleTrack| t.is_live == Some(true);
    let paths: Vec<String> = manifest.tracks.iter().filter(|t| !is_live(t)).filter_map(|t| t.file.clone()).collect();
    let db = app.state::<AppState>().db.clone();
    let ids: HashMap<String, i64> = match db.find_track_ids_by_paths(&paths) {
        Ok(pairs) => pairs.into_iter().collect(),
        Err(e) => {
            log::error!("restoring the queue: looking up its tracks failed: {e}");
            return q;
        }
    };
    let saved_index = state.as_ref().map(|s| s.queue_index).unwrap_or(-1);
    let mut index = -1;
    for (i, t) in manifest.tracks.iter().enumerate() {
        if is_live(t) {
            let station = Station { title: t.title.clone(), url: t.file.clone().unwrap_or_default(), image_url: t.image_url.clone() };
            match q.entry_of_station(&station) {
                Ok(e) => {
                    if i as i32 == saved_index {
                        index = q.entries.len() as i32;
                    }
                    q.entries.push(e);
                }
                Err(e) => log::error!("restoring the queue: a station was left out: {e}"),
            }
            continue;
        }
        let Some(id) = t.file.as_ref().and_then(|p| ids.get(p)) else {
            log::warn!("restoring the queue: \"{}\" is no longer in the library; left out", t.title);
            continue;
        };
        if i as i32 == saved_index {
            index = q.entries.len() as i32;
        }
        let key = q.mint_key();
        q.entries.push(Entry {
            key,
            track_id: *id,
            path: t.file.clone().unwrap_or_default(),
            title: t.title.clone(),
            artist: Some(t.artist.clone()).filter(|a| !a.is_empty()),
            album: t.album.clone(),
            duration_secs: t.duration_secs,
            live: false,
            image_url: None,
            station_url: None,
        });
    }
    if let Some(s) = state {
        q.mode = s.queue_mode;
        // The saved track went from the library: start the restored queue from the top.
        q.position_ms = if index >= 0 { s.position_ms } else { 0 };
    }
    q.index = if index >= 0 { index } else if q.entries.is_empty() { -1 } else { 0 };
    log::info!("restored a queue of {} entries at {}", q.entries.len(), q.index);
    q
}

/// Follow the service's state: the current index, position and mode, saved so
/// a restart resumes there. Player events arrive on the main thread, which the
/// commands above wait on while they hold the queue; so they are handed to a
/// worker thread here and never lock the queue on the main thread.
pub fn follow_player<R: Runtime>(app: &AppHandle<R>) {
    let (tx, rx) = mpsc::channel::<serde_json::Value>();
    app.listen(PLAYER_EVENT, move |event| match serde_json::from_str::<serde_json::Value>(event.payload()) {
        Ok(v) if v["type"] == "state" => {
            let _ = tx.send(v);
        }
        Ok(_) => {}
        Err(e) => log::error!("queue: unreadable player event: {e}"),
    });
    let app = app.clone();
    std::thread::spawn(move || {
        for ev in rx {
            let result = with_queue(&app, |q| {
                if !q.in_service {
                    return Ok(());
                }
                if ev["count"].as_u64() == Some(0) && !q.entries.is_empty() {
                    // The service lost its queue (stopped and cleared from the
                    // notification): it gets it back on the next play.
                    q.in_service = false;
                    changed(&app, q);
                    return Ok(());
                }
                if let Some(id) = ev["mediaId"].as_str() {
                    if let Some(i) = q.entries.iter().position(|e| e.key == id) {
                        q.index = i as i32;
                    }
                }
                // A station has no place to resume at: it is joined live.
                let live = ev["live"].as_bool() == Some(true);
                q.position_ms = if live { 0 } else { ev["positionMs"].as_u64().unwrap_or(0) };
                if let Some(mode) = ev["repeatMode"].as_str() {
                    q.mode = mode.to_string();
                }
                save(&app, q, false);
                Ok(())
            });
            if let Err(e) = result {
                log::error!("queue: following the player failed: {e}");
            }
        }
    });
}

// ---- Commands --------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayResult {
    pub view: QueueView,
    /// Tracks left out because the list was longer than `QUEUE_MAX`.
    pub left_out: usize,
}

#[tauri::command]
pub fn queue_get<R: Runtime>(app: AppHandle<R>) -> Result<QueueView, String> {
    with_queue(&app, |q| Ok(q.view()))
}

/// Replace the queue with `track_ids` and play from `start_index`, from
/// `start_ms` into it when given (continuing where another device paused).
/// A list longer than `QUEUE_MAX` keeps the stretch around the start;
/// `left_out` says how many went, for the UI to say so.
#[tauri::command]
pub async fn queue_play<R: Runtime>(app: AppHandle<R>, track_ids: Vec<i64>, start_index: usize, start_ms: Option<u64>) -> Result<PlayResult, String> {
    crate::commands::run_blocking(move || {
        logged("queue_play", (|| {
            if track_ids.is_empty() {
                return Err("nothing to play".to_string());
            }
            let start = start_index.min(track_ids.len() - 1);
            let from = start.saturating_sub(QUEUE_MAX / 2).min(track_ids.len().saturating_sub(QUEUE_MAX));
            let ids = &track_ids[from..(from + QUEUE_MAX).min(track_ids.len())];
            let left_out = track_ids.len() - ids.len();
            let tracks = tracks_for(&app, ids)?;
            with_queue(&app, |q| {
                let entries: Vec<Entry> = tracks.iter().map(|t| q.entry_of(t)).collect();
                let items = items_for(&app, &entries)?;
                let index = start - from;
                crate::art::prefetch(&app, vec![entries[index].track_id], ARTWORK_PX);
                let start_ms = start_ms.unwrap_or(0);
                app.player().set_queue(&items, index, start_ms, true)?;
                app.player().set_repeat_mode(&q.mode)?;
                q.entries = entries;
                q.index = index as i32;
                q.position_ms = start_ms;
                q.in_service = true;
                changed(&app, q);
                Ok(PlayResult { view: q.view(), left_out })
            })
        })())
    })
    .await
}

/// Replace the queue with live stations and play the one at `start_index`
/// (live radio's screens, Home shelf and Search: `src/liveRadio/`).
#[tauri::command]
pub async fn queue_play_stations<R: Runtime>(app: AppHandle<R>, stations: Vec<Station>, start_index: usize) -> Result<QueueView, String> {
    crate::commands::run_blocking(move || {
        logged("queue_play_stations", with_queue(&app, |q| {
            if stations.is_empty() || stations.len() > QUEUE_MAX {
                return Err(format!("between 1 and {QUEUE_MAX} stations can be played at once"));
            }
            let entries = stations.iter().map(|s| q.entry_of_station(s)).collect::<Result<Vec<_>, _>>()?;
            let items: Vec<QueueItem> = entries.iter().map(station_item).collect();
            let index = start_index.min(entries.len() - 1);
            app.player().set_queue(&items, index, 0, true)?;
            app.player().set_repeat_mode(&q.mode)?;
            q.entries = entries;
            q.index = index as i32;
            q.position_ms = 0;
            q.in_service = true;
            changed(&app, q);
            Ok(q.view())
        }))
    })
    .await
}

/// Add `track_ids` at `position` (absent: at the end) without interrupting playback.
#[tauri::command]
pub async fn queue_insert<R: Runtime>(app: AppHandle<R>, track_ids: Vec<i64>, position: Option<usize>) -> Result<QueueView, String> {
    crate::commands::run_blocking(move || {
        logged("queue_insert", (|| {
            if track_ids.len() > QUEUE_MAX {
                return Err(format!("At most {QUEUE_MAX} tracks can be added at once"));
            }
            let tracks = tracks_for(&app, &track_ids)?;
            with_queue(&app, |q| {
                let fresh = q.entries.is_empty();
                sync_with_service(&app, q)?;
                let entries: Vec<Entry> = tracks.iter().map(|t| q.entry_of(t)).collect();
                let items = items_for(&app, &entries)?;
                let at = q.insert_at(position);
                if fresh {
                    // An empty queue starts playing what was added, as the desktop does.
                    app.player().set_queue(&items, 0, 0, true)?;
                    q.index = 0;
                    q.position_ms = 0;
                    q.in_service = true;
                } else {
                    app.player().add_items(at, &items)?;
                    if q.index >= at as i32 {
                        q.index += entries.len() as i32;
                    }
                }
                q.entries.splice(at..at, entries);
                changed(&app, q);
                Ok(q.view())
            })
        })())
    })
    .await
}

/// Remove the entries with `keys`. Removing the playing one moves on to the next.
#[tauri::command]
pub async fn queue_remove<R: Runtime>(app: AppHandle<R>, keys: Vec<String>) -> Result<QueueView, String> {
    crate::commands::run_blocking(move || {
        logged("queue_remove", with_queue(&app, |q| {
            sync_with_service(&app, q)?;
            for (from, to) in q.ranges_of(&keys) {
                app.player().remove_items(from, to)?;
                q.remove_range(from, to);
            }
            if q.entries.is_empty() {
                app.player().set_queue(&[], 0, 0, false)?;
                q.index = -1;
                q.position_ms = 0;
            }
            changed(&app, q);
            Ok(q.view())
        }))
    })
    .await
}

/// Move the entry at `from` to `to` (its index once moved).
#[tauri::command]
pub async fn queue_move<R: Runtime>(app: AppHandle<R>, from: usize, to: usize) -> Result<QueueView, String> {
    crate::commands::run_blocking(move || {
        logged("queue_move", with_queue(&app, |q| {
            sync_with_service(&app, q)?;
            let n = q.entries.len();
            if from >= n || to >= n {
                return Err(format!("move {from} -> {to} is outside the queue ({n})"));
            }
            if from != to {
                app.player().move_items(from, from + 1, to)?;
                q.move_one(from, to);
                changed(&app, q);
            }
            Ok(q.view())
        }))
    })
    .await
}

/// Play the entry with `key` from its start.
#[tauri::command]
pub async fn queue_play_at<R: Runtime>(app: AppHandle<R>, key: String) -> Result<(), String> {
    crate::commands::run_blocking(move || {
        logged("queue_play_at", with_queue(&app, |q| {
            sync_with_service(&app, q)?;
            let i = q.entries.iter().position(|e| e.key == key).ok_or("That entry is no longer in the queue")?;
            app.player().play_at(i)?;
            q.index = i as i32;
            Ok(())
        }))
    })
    .await
}

/// `normal` → `repeat-all` → `repeat-one`, as the desktop's queue mode.
#[tauri::command]
pub async fn queue_set_mode<R: Runtime>(app: AppHandle<R>, mode: String) -> Result<QueueView, String> {
    crate::commands::run_blocking(move || {
        logged("queue_set_mode", with_queue(&app, |q| {
            if !matches!(mode.as_str(), "normal" | "repeat-all" | "repeat-one") {
                return Err(format!("unknown queue mode: {mode}"));
            }
            if q.in_service {
                app.player().set_repeat_mode(&mode)?;
            }
            q.mode = mode;
            changed(&app, q);
            Ok(q.view())
        }))
    })
    .await
}

/// Shuffle the queue once, the playing entry first (desktop `randomizeQueue`).
/// The track that plays carries on.
#[tauri::command]
pub async fn queue_randomize<R: Runtime>(app: AppHandle<R>, order: Vec<usize>) -> Result<QueueView, String> {
    crate::commands::run_blocking(move || {
        logged("queue_randomize", with_queue(&app, |q| {
            sync_with_service(&app, q)?;
            let n = q.entries.len();
            let mut seen = vec![false; n];
            if order.len() != n || order.iter().any(|&i| i >= n || std::mem::replace(&mut seen[i], true)) {
                return Err("the new order doesn't match the queue".to_string());
            }
            if n < 2 {
                return Ok(q.view());
            }
            let cur = q.index.max(0) as usize;
            if order[0] != cur {
                return Err("the new order must start with the playing entry".to_string());
            }
            let reordered: Vec<Entry> = order.iter().map(|&i| q.entries[i].clone()).collect();
            // Keep the playing item; replace what is around it.
            if cur + 1 < n {
                app.player().remove_items(cur + 1, n)?;
            }
            if cur > 0 {
                app.player().remove_items(0, cur)?;
            }
            app.player().add_items(1, &items_for(&app, &reordered[1..])?)?;
            q.entries = reordered;
            q.index = 0;
            changed(&app, q);
            Ok(q.view())
        }))
    })
    .await
}

/// `play`, `pause`, `toggle`, `next`, `previous`, `stop`, `tell` ("Tell me
/// about this song"; again stops it), or `seek` with `position_ms`. After a restart the saved queue goes to the service first.
#[tauri::command]
pub async fn player_control<R: Runtime>(app: AppHandle<R>, action: String, position_ms: Option<u64>) -> Result<(), String> {
    crate::commands::run_blocking(move || {
        logged("player_control", with_queue(&app, |q| {
            if !q.in_service && !q.entries.is_empty() && action != "pause" && action != "stop" {
                sync_with_service(&app, q)?;
            }
            app.player().control(&action, position_ms)
        }))
    })
    .await
}

/// The radio host: tell about each song by itself, a few seconds in.
#[tauri::command]
pub async fn player_set_radio_host<R: Runtime>(app: AppHandle<R>, enabled: bool) -> Result<(), String> {
    crate::commands::run_blocking(move || logged("player_set_radio_host", app.player().set_radio_host(enabled))).await
}

/// Open the full-screen picture of the video playing now (Now Playing's
/// Watch button; a video that starts while the app is in front opens it itself).
#[tauri::command]
pub async fn player_show_video<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    crate::commands::run_blocking(move || logged("player_show_video", app.player().show_video())).await
}

/// Where Now Playing keeps room for the video's picture (CSS pixels of the
/// webview), or `None` to hide it.
#[derive(Debug, Clone, Copy, serde::Deserialize)]
pub struct VideoRect {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

/// Lay the service's video picture over `rect` on Now Playing, or hide it.
#[tauri::command]
pub async fn player_inline_video<R: Runtime>(app: AppHandle<R>, rect: Option<VideoRect>) -> Result<(), String> {
    crate::commands::run_blocking(move || {
        logged(
            "player_inline_video",
            app.player().set_inline_video(rect.map(|r| (r.left, r.top, r.width, r.height))),
        )
    })
    .await
}

/// The service's current state, for the webview to catch up from when it
/// starts or comes back to the foreground.
#[tauri::command]
pub async fn player_state<R: Runtime>(app: AppHandle<R>) -> Result<serde_json::Value, String> {
    crate::commands::run_blocking(move || {
        let state = logged("player_state", app.player().state())?;
        // The songs the player heard while nothing passed its events on.
        crate::live_radio::heard::catch_up(&app, &state);
        // And how long its stations sounded. On its own: the state must not
        // arrive later than the events that came after it.
        let listened = app.clone();
        std::thread::spawn(move || crate::live_radio::listening::catch_up(&listened, &listened.state::<AppState>().db));
        Ok(state)
    })
    .await
}

/// Settings > Listening: the streaming quality on mobile data, kbps (0: the
/// original). The playback service keeps it and reads it as each song opens.
#[tauri::command]
pub async fn stream_quality_get<R: Runtime>(app: AppHandle<R>) -> Result<u32, String> {
    crate::commands::run_blocking(move || app.player().mobile_kbps())
        .await
        .inspect_err(|e| log::error!("stream_quality_get failed: {e}"))
}

/// Applies from the next song: the one playing keeps its stream.
#[tauri::command]
pub async fn stream_quality_set<R: Runtime>(app: AppHandle<R>, kbps: u32) -> Result<(), String> {
    if !MOBILE_KBPS.contains(&kbps) {
        return Err(format!("no streaming quality of {kbps} kbps; choose one of {MOBILE_KBPS:?}"));
    }
    crate::commands::run_blocking(move || app.player().set_mobile_kbps(kbps))
        .await
        .inspect_err(|e| log::error!("stream_quality_set({kbps}) failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(keys: &[&str], index: i32) -> Queue {
        let mut q = Queue::new();
        for (i, k) in keys.iter().enumerate() {
            q.entries.push(Entry {
                key: k.to_string(),
                track_id: i as i64,
                path: format!("subsonic://h/{k}"),
                title: k.to_string(),
                artist: None,
                album: None,
                duration_secs: None,
                live: false,
                image_url: None,
                station_url: None,
            });
        }
        q.index = index;
        q
    }

    fn keys(q: &Queue) -> Vec<&str> {
        q.entries.iter().map(|e| e.key.as_str()).collect()
    }

    #[test]
    fn ranges_are_contiguous_and_last_first() {
        let q = q(&["a", "b", "c", "d", "e"], 0);
        let ks: Vec<String> = ["b", "c", "e", "zz"].iter().map(|s| s.to_string()).collect();
        assert_eq!(q.ranges_of(&ks), vec![(4, 5), (1, 3)]);
    }

    #[test]
    fn removing_before_the_current_shifts_it() {
        let mut q = q(&["a", "b", "c", "d"], 2);
        q.remove_range(0, 2);
        assert_eq!((keys(&q), q.index), (vec!["c", "d"], 0));
    }

    #[test]
    fn removing_the_current_moves_on_to_the_next() {
        let mut q = q(&["a", "b", "c"], 1);
        q.remove_range(1, 2);
        assert_eq!((keys(&q), q.index), (vec!["a", "c"], 1));
    }

    #[test]
    fn removing_the_last_current_falls_back_to_the_new_last() {
        let mut q = q(&["a", "b", "c"], 2);
        q.remove_range(1, 3);
        assert_eq!((keys(&q), q.index), (vec!["a"], 0));
    }

    #[test]
    fn moving_follows_media3() {
        // The current entry itself.
        let mut m = q(&["a", "b", "c", "d"], 1);
        m.move_one(1, 3);
        assert_eq!((keys(&m), m.index), (vec!["a", "c", "d", "b"], 3));
        // From before it to after it.
        let mut m = q(&["a", "b", "c", "d"], 2);
        m.move_one(0, 3);
        assert_eq!((keys(&m), m.index), (vec!["b", "c", "d", "a"], 1));
        // From after it to before it.
        let mut m = q(&["a", "b", "c", "d"], 1);
        m.move_one(3, 0);
        assert_eq!((keys(&m), m.index), (vec!["d", "a", "b", "c"], 2));
        // Elsewhere.
        let mut m = q(&["a", "b", "c", "d"], 0);
        m.move_one(2, 3);
        assert_eq!((keys(&m), m.index), (vec!["a", "b", "d", "c"], 0));
    }

    #[test]
    fn reconcile_follows_the_service() {
        let mut m = q(&["a", "b", "c"], 0);
        let ids: Vec<String> = ["c", "a"].iter().map(|s| s.to_string()).collect();
        assert_eq!(m.reconcile(&ids, 1), Ok(true));
        assert_eq!((keys(&m), m.index), (vec!["c", "a"], 1));
        assert_eq!(m.reconcile(&ids, 0), Ok(false));
        assert_eq!(m.index, 0);
    }

    #[test]
    fn reconcile_reports_entries_it_cannot_rebuild() {
        let mut m = q(&["a", "b"], 0);
        let ids: Vec<String> = ["a", "x"].iter().map(|s| s.to_string()).collect();
        assert!(m.reconcile(&ids, 0).is_err());
        assert_eq!(keys(&m), vec!["a"]);
    }

    #[test]
    fn a_station_is_played_from_its_own_address_and_saved_as_live() {
        let mut m = Queue::new();
        let s = |url: &str, logo: &str| Station { title: "FM".into(), url: url.into(), image_url: Some(logo.into()) };
        let e = m.entry_of_station(&s("http://radio.example:8000/live", "https://radio.example/logo.png")).unwrap();
        let item = station_item(&e);
        assert_eq!((item.url.as_str(), item.live, item.report.is_none()), ("http://radio.example:8000/live", true, true));
        m.entries.push(e);
        assert!(library_ids(&m.entries).is_empty());
        let saved = &m.manifest().tracks[0];
        assert_eq!((saved.is_live, saved.file.as_deref()), (Some(true), Some("http://radio.example:8000/live")));
        assert_eq!(saved.image_url.as_deref(), Some("https://radio.example/logo.png"));
        // No file, no app data: web addresses only.
        for bad in ["", "file:///data/x", "content://x", "javascript:1"] {
            assert!(m.entry_of_station(&s(bad, "")).is_err(), "{bad}");
        }
        assert_eq!(m.entry_of_station(&s("https://a.example/", "file:///x")).unwrap().image_url, None);
    }

    #[test]
    fn insert_position_is_clamped_to_the_end() {
        let m = q(&["a", "b"], 0);
        assert_eq!(m.insert_at(None), 2);
        assert_eq!(m.insert_at(Some(1)), 1);
        assert_eq!(m.insert_at(Some(9)), 2);
    }

    #[test]
    fn minted_keys_are_unique_and_plain() {
        let mut m = Queue::new();
        let a = m.mint_key();
        let b = m.mint_key();
        assert_ne!(a, b);
        assert!(a.chars().all(|c| c.is_ascii_alphanumeric()));
    }

    #[test]
    fn subsonic_reports_a_counted_play_with_its_start_time() {
        let c = crate::subsonic::SubsonicClient::from_stored("https://music.example/", "ann", "tok", Some("salt"), "token");
        let r = play_report("so ng", &ServerClient::Subsonic(c));
        assert_eq!(r.method, "GET");
        assert!(r.url.starts_with("https://music.example/rest/scrobble.view?u=ann&t=tok&s=salt&"), "{}", r.url);
        assert!(r.url.ends_with("&id=so%20ng&submission=true&time={startedAtMs}"), "{}", r.url);
        assert_eq!(r.fail_if_body_contains.as_deref(), Some("\"status\":\"failed\""));
        assert_eq!(r.fallback_url, None);
    }

    #[test]
    fn jellyfin_marks_the_item_played_with_the_older_route_as_fallback() {
        let c = crate::jellyfin::JellyfinClient::from_stored("https://jf.example", "secret", "u1");
        let r = play_report("item1", &ServerClient::Jellyfin(c));
        assert_eq!(r.method, "POST");
        assert_eq!(r.url, "https://jf.example/UserPlayedItems/item1?userId=u1&datePlayed={startedAtIso}");
        assert_eq!(r.fallback_url.as_deref(), Some("https://jf.example/Users/u1/PlayedItems/item1?datePlayed={startedAtIso}"));
        assert!(r.headers["Authorization"].contains("Token=\"secret\""));
    }

    fn song(media_type: &str) -> Track {
        Track {
            id: 7,
            path: "subsonic://1/so1".into(),
            title: "Song".into(),
            artist_id: None,
            artist_name: None,
            album_id: None,
            album_title: None,
            year: None,
            track_number: None,
            duration_secs: Some(200.0),
            format: None,
            file_size: None,
            collection_id: Some(1),
            collection_name: None,
            liked: 0,
            added_at: None,
            modified_at: None,
            album_artist_name: None,
            media_type: media_type.into(),
        }
    }

    fn subsonic() -> ServerClient {
        ServerClient::Subsonic(crate::subsonic::SubsonicClient::from_stored("https://music.example/", "ann", "tok", Some("salt"), "token"))
    }

    #[test]
    fn subsonic_streams_an_mp3_at_the_services_bitrate_on_mobile_data() {
        let item = queue_item("k", &song("audio"), &subsonic(), None, None).unwrap();
        assert!(item.url.starts_with("https://music.example/rest/stream.view?id=so1&"), "{}", item.url);
        assert!(!item.url.contains("format="), "Wi-Fi plays the original: {}", item.url);
        let mobile = item.mobile_url.expect("a song from the server has a mobile stream");
        assert!(mobile.starts_with("https://music.example/rest/stream.view?id=so1&u=ann&t=tok&s=salt&"), "{mobile}");
        assert!(mobile.ends_with("&format=mp3&maxBitRate={kbps}&estimateContentLength=true"), "{mobile}");
    }

    #[test]
    fn jellyfin_streams_an_mp3_at_the_services_bitrate_on_mobile_data() {
        let c = ServerClient::Jellyfin(crate::jellyfin::JellyfinClient::from_stored("https://jf.example", "secret", "u1"));
        let item = queue_item("k", &song("audio"), &c, None, None).unwrap();
        assert!(item.url.contains("/Audio/so1/stream?static=true"), "{}", item.url);
        let mobile = item.mobile_url.expect("a song from the server has a mobile stream");
        assert!(mobile.starts_with("https://jf.example/Audio/so1/stream.mp3?audioCodec=mp3&audioBitRate={bps}&"), "{mobile}");
        assert!(mobile.ends_with("&estimateContentLength=true"), "{mobile}");
    }

    #[test]
    fn the_originals_bitrate_comes_from_its_size_and_length() {
        let mut t = song("audio");
        t.file_size = Some(3_200_000);
        t.duration_secs = Some(200.0);
        assert_eq!(source_kbps(&t), Some(128));
        assert_eq!(queue_item("k", &t, &subsonic(), None, None).unwrap().source_kbps, Some(128));
        t.file_size = None;
        assert_eq!(source_kbps(&t), None);
        t.file_size = Some(3_200_000);
        t.duration_secs = Some(0.0);
        assert_eq!(source_kbps(&t), None);
    }

    #[test]
    fn a_downloaded_song_or_a_video_never_streams_a_transcode() {
        let local = Some("file:///data/downloads/1/song.flac".to_string());
        let item = queue_item("k", &song("audio"), &subsonic(), None, local.clone()).unwrap();
        assert_eq!((item.url.as_str(), item.mobile_url), (local.as_deref().unwrap(), None));
        let video = queue_item("k", &song("video"), &subsonic(), None, None).unwrap();
        assert_eq!(video.mobile_url, None);
    }
}
