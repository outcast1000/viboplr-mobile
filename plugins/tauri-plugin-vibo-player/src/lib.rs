//! The Rust core's handle on the Android playback service (`PlaybackService`,
//! Media3). Playback lives in the service, not the webview, because Android
//! pauses a backgrounded webview's JavaScript.
//!
//! The core builds the queue (stream URLs carry server credentials, so they
//! never pass through the webview) and sends it here. The service's state
//! comes back over a channel and is re-emitted to the webview as the
//! `player-event` app event. [`PLAYER_EVENT`] has the payload shapes.

use serde::Serialize;
use tauri::{plugin::TauriPlugin, Manager, Runtime};

/// The app event every player state change and error is emitted as.
/// `{"type":"state", status, playing, playWhenReady, index, count, mediaId,
/// title, artist, album, positionMs, durationMs, repeatMode, counted, video, at}`
/// (`counted`: the item playing now has counted as a play; `video`: it is a
/// video, shown full screen by the service's `VideoActivity`; `narration`: "Tell
/// me about this song" is `off`, `looking-up` or `speaking`; `radioHost`: it
/// does so by itself for each song; a station adds
/// `live: true`, `streamTitle` and `streamVerdict`, what that title is:
/// `{kind: "waiting" | "local" | "song" | "not-song", artist, title}`, the last
/// two for a song; and [`Player::state`] adds `heard`, the latest stream titles
/// as `{at, station, url, title, verdict}`),
/// `{"type":"heard", at, station, url, title, verdict}` once a stream title's
/// verdict is in (never `waiting`; it may be off the air by then),
/// `{"type":"error", code, message, index, mediaId}`,
/// `{"type":"error", live: true, code, message, mediaId}` when a station was
/// given up on (`message` is its name),
/// `{"type":"warning", message, mediaId}` when an item plays on but not
/// whole (a video whose sound this phone can't decode), or `{"type":"played"}`
/// when a play counted and went into the journal ([`Player::read_journal`]).
pub const PLAYER_EVENT: &str = "player-event";

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "com.alex.viboplr.player";

/// The request that marks a play on the server, sent by the service when the
/// play counts. `{startedAtMs}` / `{startedAtIso}` in the URLs become the
/// play's start. **Carries the credential**: never log it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlayReport {
    /// `GET` or `POST` (a POST goes with an empty body).
    pub method: &'static str,
    pub url: String,
    pub headers: std::collections::HashMap<String, String>,
    /// Tried when `url` answers 404 (an older server's route).
    pub fallback_url: Option<String>,
    /// A 2xx whose body contains this is a refusal.
    pub fail_if_body_contains: Option<String>,
}

/// One counted play from the service's journal.
#[derive(Debug, Clone, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JournalPlay {
    pub id: String,
    pub track_id: Option<i64>,
    #[serde(default)]
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    #[serde(default)]
    pub duration_ms: u64,
    #[serde(default)]
    pub listened_ms: u64,
    /// Wall-clock ms when the play started.
    pub started_at: i64,
    /// Wall-clock ms when it counted.
    pub counted_at: i64,
}

/// Time a station sounded in one month, as the service counted it.
#[derive(Debug, Clone, serde::Deserialize, PartialEq)]
pub struct ListeningPiece {
    /// Each piece is to be recorded once; it never changes after it was read.
    pub id: String,
    /// The station's address and name, as the queue had them.
    pub url: String,
    #[serde(default)]
    pub station: String,
    /// "2027-01", by the phone's time zone.
    pub month: String,
    pub ms: i64,
    /// Listens that came to count as one in this time.
    #[serde(default)]
    pub listens: i64,
}

/// One entry handed to the service.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueItem {
    /// The queue entry's key (Media3's media id).
    pub id: String,
    /// The library track it plays.
    pub track_id: i64,
    /// How the service tells the server the play counted; `None` sends nothing.
    pub report: Option<PlayReport>,
    /// The stream URL. **Carries the credential**: never log it.
    pub url: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    /// Cover art for the notification and lock screen. **May carry the credential.**
    pub artwork_url: Option<String>,
    pub duration_ms: Option<u64>,
    /// A video: the service shows it full screen while the app is in front.
    pub video: bool,
    /// An internet radio station: never counted, seeked or skipped; the
    /// service reconnects it after a drop.
    pub live: bool,
    /// The server's MP3 transcode, `{kbps}` / `{bps}` standing for the
    /// bitrate: what the service streams on mobile data at the quality set
    /// with [`Player::set_mobile_kbps`], chosen as the song opens. `None`
    /// (downloads, videos, stations) always plays `url`. **Carries the credential.**
    pub mobile_url: Option<String>,
    /// The original's bitrate, kbps, when the library knows it: the service
    /// plays the original when that's no more than the chosen quality, since
    /// the MP3 would not save data.
    pub source_kbps: Option<u32>,
}

/// The phone's network, as downloads need it (`Player::network`).
#[derive(Debug, Clone, Copy, serde::Deserialize, PartialEq, Eq)]
pub struct Network {
    pub connected: bool,
    /// Mobile data (or another network that charges by use), not Wi-Fi.
    pub metered: bool,
}

pub struct Player<R: Runtime> {
    #[cfg(target_os = "android")]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(target_os = "android")]
    events: tauri::ipc::Channel<serde_json::Value>,
    #[cfg(not(target_os = "android"))]
    _marker: std::marker::PhantomData<fn() -> R>,
}

#[cfg(target_os = "android")]
impl<R: Runtime> Player<R> {
    fn call(&self, command: &str, payload: serde_json::Value) -> Result<serde_json::Value, String> {
        // The plugin is re-created with the activity while the service keeps
        // playing; hand it the event channel again before every command.
        self.handle
            .run_mobile_plugin::<serde_json::Value>("setEventChannel", serde_json::json!({ "channel": &self.events }))
            .map_err(|e| format!("player: connecting events failed: {e}"))?;
        self.handle
            .run_mobile_plugin::<serde_json::Value>(command, payload)
            .map_err(|e| format!("player: {command} failed: {e}"))
    }
}

#[cfg(not(target_os = "android"))]
impl<R: Runtime> Player<R> {
    fn call(&self, command: &str, _payload: serde_json::Value) -> Result<serde_json::Value, String> {
        Err(format!("player: {command} needs the Android playback service"))
    }
}

impl<R: Runtime> Player<R> {
    /// Replace the queue and start at `index`, `position_ms` in.
    pub fn set_queue(&self, items: &[QueueItem], index: usize, position_ms: u64, play: bool) -> Result<(), String> {
        self.call(
            "setQueue",
            serde_json::json!({ "items": items, "index": index, "positionMs": position_ms, "play": play }),
        )
        .map(|_| ())
    }

    /// Insert `items` before `index` (past the end appends). Playback goes on.
    pub fn add_items(&self, index: usize, items: &[QueueItem]) -> Result<(), String> {
        self.call("addItems", serde_json::json!({ "index": index, "items": items })).map(|_| ())
    }

    /// Remove items `from..to`. Removing the playing one moves on to the next.
    pub fn remove_items(&self, from: usize, to: usize) -> Result<(), String> {
        self.call("removeItems", serde_json::json!({ "from": from, "to": to })).map(|_| ())
    }

    /// Move items `from..to` so the first lands at `new_index` (counted after
    /// they are taken out, as Media3's `moveMediaItems`).
    pub fn move_items(&self, from: usize, to: usize, new_index: usize) -> Result<(), String> {
        self.call("moveItems", serde_json::json!({ "from": from, "to": to, "newIndex": new_index })).map(|_| ())
    }

    /// Start the item at `index` from its beginning.
    pub fn play_at(&self, index: usize) -> Result<(), String> {
        self.call("playAt", serde_json::json!({ "index": index })).map(|_| ())
    }

    /// `normal`, `repeat-all` or `repeat-one`.
    pub fn set_repeat_mode(&self, mode: &str) -> Result<(), String> {
        self.call("setRepeatMode", serde_json::json!({ "mode": mode })).map(|_| ())
    }

    /// The service's state plus `ids`: its queue order, as media ids.
    pub fn queue(&self) -> Result<serde_json::Value, String> {
        self.call("getQueue", serde_json::json!({}))
    }

    /// `play`, `pause`, `toggle`, `next`, `previous`, `stop`, `seek` (with
    /// `position_ms`), or `tell` (say something about the song; again stops it).
    pub fn control(&self, action: &str, position_ms: Option<u64>) -> Result<(), String> {
        self.call("control", serde_json::json!({ "action": action, "positionMs": position_ms })).map(|_| ())
    }

    /// Whether the service reports counted plays to the server (off by default).
    pub fn report_plays(&self) -> Result<bool, String> {
        let v = self.call("getReportPlays", serde_json::json!({}))?;
        v["enabled"].as_bool().ok_or_else(|| "player: getReportPlays answered without `enabled`".to_string())
    }

    /// Turn reporting on or off; off also drops the reports still waiting.
    pub fn set_report_plays(&self, enabled: bool) -> Result<(), String> {
        self.call("setReportPlays", serde_json::json!({ "enabled": enabled })).map(|_| ())
    }

    /// Tell about each song by itself, or not (off by default; `radioHost` in the state).
    pub fn set_radio_host(&self, enabled: bool) -> Result<(), String> {
        self.call("setRadioHost", serde_json::json!({ "enabled": enabled })).map(|_| ())
    }

    /// Streaming quality on mobile data, kbps; 0 is the original file.
    pub fn mobile_kbps(&self) -> Result<u32, String> {
        let v = self.call("getMobileKbps", serde_json::json!({}))?;
        v["kbps"]
            .as_u64()
            .map(|k| k as u32)
            .ok_or_else(|| "player: getMobileKbps answered without `kbps`".to_string())
    }

    /// Set it: 0 (the original), 320, 192 or 128. Applies from the next song.
    pub fn set_mobile_kbps(&self, kbps: u32) -> Result<(), String> {
        self.call("setMobileKbps", serde_json::json!({ "kbps": kbps })).map(|_| ())
    }

    /// How many play reports wait to be sent (0 while reporting is off).
    pub fn pending_reports(&self) -> Result<u64, String> {
        let v = self.call("getPendingReports", serde_json::json!({}))?;
        v["count"].as_u64().ok_or_else(|| "player: getPendingReports answered without `count`".to_string())
    }

    /// Try the waiting play reports again now.
    pub fn flush_reports(&self) -> Result<(), String> {
        self.call("flushReports", serde_json::json!({})).map(|_| ())
    }

    /// Counted plays the core hasn't recorded yet, oldest first.
    pub fn read_journal(&self) -> Result<Vec<JournalPlay>, String> {
        let v = self.call("readJournal", serde_json::json!({}))?;
        serde_json::from_value(v["plays"].clone()).map_err(|e| format!("player: unreadable journal: {e}"))
    }

    /// Drop recorded plays from the journal.
    pub fn remove_journal(&self, ids: &[String]) -> Result<(), String> {
        self.call("removeJournal", serde_json::json!({ "ids": ids })).map(|_| ())
    }

    /// How long stations sounded, until now: what wasn't removed yet.
    pub fn read_listening(&self) -> Result<Vec<ListeningPiece>, String> {
        let v = self.call("readListening", serde_json::json!({}))?;
        serde_json::from_value(v["pieces"].clone()).map_err(|e| format!("player: unreadable listening time: {e}"))
    }

    /// Drop recorded listening time.
    pub fn remove_listening(&self, ids: &[String]) -> Result<(), String> {
        self.call("removeListening", serde_json::json!({ "ids": ids })).map(|_| ())
    }

    /// Forget all listening time the service holds, also what it is counting
    /// now. What sounds on is counted from here.
    pub fn clear_listening(&self) -> Result<(), String> {
        self.call("clearListening", serde_json::json!({})).map(|_| ())
    }

    /// The service's current state (the `state` event's payload).
    /// Show the video's picture over `rect` (left, top, width, height in the
    /// webview's CSS pixels), or hide it with `None`.
    pub fn set_inline_video(&self, rect: Option<(f64, f64, f64, f64)>) -> Result<(), String> {
        let payload = match rect {
            Some((left, top, width, height)) => serde_json::json!({ "left": left, "top": top, "width": width, "height": height }),
            None => serde_json::json!({}),
        };
        self.call("setInlineVideo", payload).map(|_| ())
    }

    /// Open the full-screen picture of the video playing now.
    pub fn show_video(&self) -> Result<(), String> {
        self.call("showVideo", serde_json::json!({})).map(|_| ())
    }

    /// Whether the phone is online, and on mobile data or Wi-Fi.
    pub fn network(&self) -> Result<Network, String> {
        let v = self.call("getNetwork", serde_json::json!({}))?;
        serde_json::from_value(v).map_err(|e| format!("player: unreadable network state: {e}"))
    }

    pub fn state(&self) -> Result<serde_json::Value, String> {
        self.call("getState", serde_json::json!({}))
    }
}

/// `app.player()` from anywhere that holds the app handle.
pub trait PlayerExt<R: Runtime> {
    fn player(&self) -> &Player<R>;
}

impl<R: Runtime, T: Manager<R>> PlayerExt<R> for T {
    fn player(&self) -> &Player<R> {
        self.state::<Player<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("vibo-player")
        .setup(|app, _api| {
            #[cfg(target_os = "android")]
            let player = {
                use tauri::Emitter;
                let handle = _api.register_android_plugin(PLUGIN_IDENTIFIER, "PlayerPlugin")?;
                let app = app.clone();
                let events = tauri::ipc::Channel::new(move |body| {
                    if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                        match serde_json::from_str::<serde_json::Value>(&json) {
                            Ok(ev) => {
                                if let Err(e) = app.emit(PLAYER_EVENT, ev) {
                                    log::error!("player: emitting an event failed: {e}");
                                }
                            }
                            Err(e) => log::error!("player: unreadable event from the service: {e}"),
                        }
                    }
                    Ok(())
                });
                Player { handle, events }
            };
            #[cfg(not(target_os = "android"))]
            let player = Player::<R> { _marker: std::marker::PhantomData };
            app.manage(player);
            Ok(())
        })
        .build()
}
