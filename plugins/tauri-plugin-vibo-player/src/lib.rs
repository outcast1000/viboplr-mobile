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
/// title, artist, album, positionMs, durationMs, repeatMode, at}` or
/// `{"type":"error", code, message, index, mediaId}`.
pub const PLAYER_EVENT: &str = "player-event";

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "com.alex.viboplr.player";

/// One entry handed to the service.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueItem {
    /// Our track id, as a string (Media3's media id).
    pub id: String,
    /// The stream URL. **Carries the credential**: never log it.
    pub url: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    /// Cover art for the notification and lock screen. **May carry the credential.**
    pub artwork_url: Option<String>,
    pub duration_ms: Option<u64>,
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

    /// `play`, `pause`, `toggle`, `next`, `previous`, `stop`, or `seek` (with `position_ms`).
    pub fn control(&self, action: &str, position_ms: Option<u64>) -> Result<(), String> {
        self.call("control", serde_json::json!({ "action": action, "positionMs": position_ms })).map(|_| ())
    }

    /// The service's current state (the `state` event's payload).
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
