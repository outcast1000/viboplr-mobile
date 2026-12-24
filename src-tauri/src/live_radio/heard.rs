//! Songs heard: what the stations said they played, kept from the player's
//! own events. These reach the core with the screen off too (the webview is
//! paused then, the core isn't), so nothing waits for the app to come back.

use std::sync::mpsc;

use tauri::{AppHandle, Emitter, Listener, Manager, Runtime};
use tauri_plugin_vibo_player::PLAYER_EVENT;

use crate::db::live_radio::HeardSong;
use crate::AppState;

/// The webview's cue to read the songs heard again.
pub const HEARD_EVENT: &str = "live-radio-heard";

/// A station's stream title as a song to keep, or None when it names none
/// (a jingle, a show, the station's own name).
pub fn song_of(stream_title: &str, station: &str, station_url: Option<&str>, at: i64) -> Option<HeardSong> {
    let (artist, title) = crate::stream_titles::stream_song(stream_title, station)?;
    Some(HeardSong { at, title, artist, station: station.to_string(), station_url: station_url.map(String::from) })
}

/// Keep each new title the playing station announces.
pub fn follow<R: Runtime>(app: &AppHandle<R>) {
    let (tx, rx) = mpsc::channel::<serde_json::Value>();
    app.listen(PLAYER_EVENT, move |event| {
        // Cheap check first: most events aren't a station's.
        if !event.payload().contains("\"streamTitle\"") {
            return;
        }
        match serde_json::from_str::<serde_json::Value>(event.payload()) {
            Ok(v) if v["type"] == "state" && v["live"] == true && v["streamTitle"].is_string() => {
                let _ = tx.send(v);
            }
            Ok(_) => {}
            Err(e) => log::error!("live radio: unreadable player event: {e}"),
        }
    });
    let app = app.clone();
    std::thread::spawn(move || {
        let mut last: Option<(String, String)> = None;
        for ev in rx {
            let media_id = ev["mediaId"].as_str().unwrap_or("").to_string();
            let title = ev["streamTitle"].as_str().unwrap_or("").to_string();
            let seen = (media_id.clone(), title.clone());
            if last.as_ref() == Some(&seen) {
                continue;
            }
            last = Some(seen);
            // The queue's entry names the station: the player's `title` is
            // the song it announced by now.
            let Some((station, url)) = station_of(&app, &media_id) else {
                log::error!("live radio: a station's title came for {media_id}, which isn't a station in the queue");
                continue;
            };
            let at = ev["at"].as_i64().unwrap_or_else(super::now_ms);
            let Some(song) = song_of(&title, &station, Some(&url), at) else { continue };
            let db = app.state::<AppState>().db.clone();
            match db.live_radio_heard_add(&song) {
                Ok(Some(_)) => {
                    if let Err(e) = app.emit(HEARD_EVENT, ()) {
                        log::error!("live radio: telling the webview of a song heard failed: {e}");
                    }
                }
                Ok(None) => {}
                Err(e) => log::error!("live radio: keeping the song heard \"{title}\" failed: {e}"),
            }
        }
    });
}

/// The name and address of the station the queue plays as `media_id`.
fn station_of<R: Runtime>(app: &AppHandle<R>, media_id: &str) -> Option<(String, String)> {
    let state = app.try_state::<crate::queue::QueueState>()?;
    let q = state.0.lock().ok()?;
    q.entries.iter().find(|e| e.key == media_id && e.live).map(|e| (e.title.clone(), e.path.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_naming_a_song_is_kept_and_others_are_not() {
        let s = song_of("Daft Punk - One More Time", "FIP", Some("https://fip"), 5).unwrap();
        assert_eq!((s.artist.as_str(), s.title.as_str(), s.station.as_str(), s.at), ("Daft Punk", "One More Time", "FIP", 5));
        assert!(song_of("FIP", "FIP", None, 5).is_none());
        assert!(song_of("Advertisement - FIP", "FIP", None, 5).is_none());
    }
}
