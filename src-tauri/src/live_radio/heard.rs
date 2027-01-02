//! Songs heard: what the stations said they played, kept from the player's
//! own events. These reach the core with the screen off too (the webview is
//! paused then, the core isn't), so nothing waits for the app to come back.

use std::collections::BTreeSet;
use std::sync::{mpsc, Mutex};

use serde::Deserialize;
use tauri::{AppHandle, Emitter, Listener, Manager, Runtime};
use tauri_plugin_vibo_player::{PlayerExt, PLAYER_EVENT};

use crate::db::live_radio::HeardSong;
use crate::db::Database;
use crate::AppState;

use super::classify::Verdict;

/// The webview's cue to read the songs heard again.
pub const HEARD_EVENT: &str = "live-radio-heard";

/// A title a station sent, as the player keeps it (`HeardTitle` in
/// `LiveStation.kt`): a `heard` event once its verdict is in, and a row of
/// `player_state`'s `heard`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct HeardTitle {
    /// When it started (unix ms). No two titles of one process share it.
    pub at: i64,
    /// The station's name and address.
    pub station: String,
    pub url: Option<String>,
    pub title: String,
    #[serde(default)]
    pub verdict: Verdict,
    /// When the station said it again after the user paused and tuned in anew.
    #[serde(default, rename = "againAt")]
    pub again_at: Option<i64>,
}

/// A title as a song to keep, or None when it names none (an ad, a jingle, a
/// show, the station's own name): what the radio service said, else what the
/// title looks like.
pub fn song_of(heard: &HeardTitle) -> Option<HeardSong> {
    let (artist, title) = match &heard.verdict {
        Verdict::Song { artist, title } => (artist.clone(), title.clone()),
        Verdict::NotSong | Verdict::Waiting => return None,
        Verdict::Local => crate::stream_titles::stream_song(&heard.title, &heard.station)?,
    };
    Some(HeardSong { at: heard.at, title, artist, station: heard.station.clone(), station_url: heard.url.clone() })
}

/// The titles already dealt with, by `at`. They come twice (an event, and the
/// player's list each time it is read) and not always in order: a title waits
/// for its verdict while the next one may not. The player's list lives as long
/// as this process, and so does this.
pub struct Dealt {
    done: BTreeSet<i64>,
    /// The newest song kept before this process, once read.
    before: Option<i64>,
    /// Added to the times not past `before`.
    shift: i64,
    /// The newest title dealt with when the user cleared the list.
    cleared: Option<i64>,
}

impl Dealt {
    const fn new() -> Dealt {
        Dealt { done: BTreeSet::new(), before: None, shift: 0, cleared: None }
    }

    /// Where a title heard `at` goes in the list. That is its own time, unless
    /// the phone's clock was set back since the last start: below the songs of
    /// that start it would look old, and be the first to go from a full list.
    fn place(&mut self, at: i64) -> i64 {
        let before = self.before.unwrap_or(0);
        if at > before {
            return at;
        }
        self.shift = self.shift.max(before + 1 - at);
        at + self.shift
    }
}

/// More than the player keeps (`LiveNow.KEEP`, 200): one forgotten here can't
/// come again.
const MAX_DEALT: usize = 1000;

static DEALT: Mutex<Dealt> = Mutex::new(Dealt::new());

/// Which songs heard the player's own list stands for, and which the kept one
/// (`earlier.rs`): the kept ones up to `before` are from before this process.
/// Titles up to `cleared` the user has cleared.
#[derive(Debug, Clone, Copy)]
pub struct Bounds {
    pub before: Option<i64>,
    pub cleared: Option<i64>,
}

pub fn bounds() -> Bounds {
    let dealt = DEALT.lock().unwrap();
    Bounds { before: dealt.before, cleared: dealt.cleared }
}

/// The user cleared the list: the titles that were on it, or passed over, are gone.
pub fn cleared() {
    let mut dealt = DEALT.lock().unwrap();
    dealt.cleared = dealt.done.last().copied();
}

/// Keep the songs among `titles` that weren't dealt with yet. A title still
/// waiting for its verdict is left for when it has one, and one that couldn't
/// be written for the next time. Returns whether the list changed.
pub fn keep(db: &Database, dealt: &Mutex<Dealt>, titles: &[HeardTitle]) -> bool {
    // Held throughout: an event and a catch-up may bring the same title at once.
    let mut dealt = dealt.lock().unwrap();
    if dealt.before.is_none() {
        match db.live_radio_heard_newest() {
            Ok(at) => dealt.before = Some(at),
            Err(e) => {
                log::error!("live radio: reading the newest song heard failed: {e}");
                return false;
            }
        }
    }
    let mut kept = false;
    for t in titles {
        if t.verdict == Verdict::Waiting || dealt.done.contains(&t.at) {
            continue;
        }
        if let Some(mut song) = song_of(t) {
            song.at = dealt.place(t.at);
            match db.live_radio_heard_add(&song) {
                Ok(added) => kept |= added.is_some(),
                Err(e) => {
                    log::error!("live radio: keeping the song heard \"{}\" failed: {e}", t.title);
                    continue;
                }
            }
        }
        dealt.done.insert(t.at);
        while dealt.done.len() > MAX_DEALT {
            dealt.done.pop_first();
        }
    }
    kept
}

fn keep_and_tell<R: Runtime>(app: &AppHandle<R>, titles: &[HeardTitle]) {
    let db = app.state::<AppState>().db.clone();
    if keep(&db, &DEALT, titles) {
        if let Err(e) = app.emit(HEARD_EVENT, ()) {
            log::error!("live radio: telling the webview of a song heard failed: {e}");
        }
    }
}

/// Keep each title the playing station announces, once it is known whether it
/// is a song.
pub fn follow<R: Runtime>(app: &AppHandle<R>) {
    let (tx, rx) = mpsc::channel::<HeardTitle>();
    app.listen(PLAYER_EVENT, move |event| {
        // Cheap check first: most events aren't this.
        if !event.payload().contains("\"heard\"") {
            return;
        }
        match serde_json::from_str::<serde_json::Value>(event.payload()) {
            Ok(v) if v["type"] == "heard" => match serde_json::from_value(v) {
                Ok(t) => {
                    let _ = tx.send(t);
                }
                Err(e) => log::error!("live radio: unreadable title from the player: {e}"),
            },
            Ok(_) => {}
            Err(e) => log::error!("live radio: unreadable player event: {e}"),
        }
    });
    // What the player heard before this start.
    let at_start = app.clone();
    std::thread::spawn(move || match at_start.player().state() {
        Ok(state) => catch_up(&at_start, &state),
        Err(e) => log::error!("live radio: reading the songs the player heard failed: {e}"),
    });
    let app = app.clone();
    std::thread::spawn(move || {
        for title in rx {
            keep_and_tell(&app, &[title]);
        }
    });
}

/// The titles the player kept (`player_state`'s `heard`, oldest first). The
/// player keeps them while the station plays, whether or not an activity is
/// there to pass its events on.
pub fn backlog(state: &serde_json::Value) -> Vec<HeardTitle> {
    let titles = state["heard"].as_array().into_iter().flatten();
    titles
        .filter_map(|h| {
            HeardTitle::deserialize(h).inspect_err(|e| log::error!("live radio: unreadable title among those the player kept: {e}")).ok()
        })
        .collect()
}

/// Keep the songs the player heard that no event brought here (Android
/// recreated the activity, or there was none while the service played on).
/// Called with each `player_state` read: at the start, and whenever the
/// webview catches up.
pub fn catch_up<R: Runtime>(app: &AppHandle<R>, state: &serde_json::Value) {
    keep_and_tell(app, &backlog(state));
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn heard(at: i64, title: &str, verdict: Verdict) -> HeardTitle {
        HeardTitle { at, station: "FIP".into(), url: Some("https://fip".into()), title: title.into(), verdict, again_at: None }
    }

    fn song(artist: &str, title: &str) -> Verdict {
        Verdict::Song { artist: artist.into(), title: title.into() }
    }

    /// (at, title), newest first.
    fn kept(db: &Database) -> Vec<(i64, String)> {
        db.live_radio_heard(50, None, None).unwrap().into_iter().map(|s| (s.at, s.title)).collect()
    }

    #[test]
    fn the_players_backlog_is_read_with_its_verdicts() {
        let state = json!({ "heard": [
            { "at": 10, "station": "FIP", "url": "https://fip", "title": "Air - Run", "verdict": { "kind": "waiting" } },
            { "at": 20, "station": "FIP", "url": null, "title": "x", "verdict": { "kind": "song", "artist": "A", "title": "T" } },
            { "at": "odd" }
        ]});
        let got = backlog(&state);
        assert_eq!(got.len(), 2);
        assert_eq!(got[0], heard(10, "Air - Run", Verdict::Waiting));
        assert_eq!((got[1].url.as_deref(), &got[1].verdict), (None, &song("A", "T")));
        assert!(backlog(&json!({})).is_empty());
    }

    #[test]
    fn the_radio_services_word_goes_before_the_titles_looks() {
        let by_looks = song_of(&heard(5, "Daft Punk - One More Time", Verdict::Local)).unwrap();
        assert_eq!((by_looks.artist.as_str(), by_looks.title.as_str(), by_looks.at), ("Daft Punk", "One More Time", 5));
        assert_eq!((by_looks.station.as_str(), by_looks.station_url.as_deref()), ("FIP", Some("https://fip")));
        assert!(song_of(&heard(5, "FIP", Verdict::Local)).is_none());
        assert!(song_of(&heard(5, "Advertisement - FIP", Verdict::Local)).is_none());
        // A slogan that looks like a song, and a song that doesn't.
        assert!(song_of(&heard(5, "Best Hits - All Day", Verdict::NotSong)).is_none());
        let told = song_of(&heard(5, "Daft Punk ~ One More Time", song("Daft Punk", "One More Time"))).unwrap();
        assert_eq!((told.artist.as_str(), told.title.as_str()), ("Daft Punk", "One More Time"));
    }

    #[test]
    fn a_title_waits_for_its_verdict_then_enters_once_with_the_time_it_started() {
        let db = Database::new_in_memory().unwrap();
        let dealt = Mutex::new(Dealt::new());
        // The first still waits; the one after it wasn't asked about.
        let second = heard(20, "B - Two", Verdict::Local);
        assert!(keep(&db, &dealt, &[heard(10, "A - One", Verdict::Waiting), second.clone()]));
        assert_eq!(kept(&db), [(20, "Two".to_string())]);
        // Its answer comes late: neither lost nor out of its place.
        let first = heard(10, "A - One", song("A", "One"));
        assert!(keep(&db, &dealt, std::slice::from_ref(&first)));
        let both = [(20, "Two".to_string()), (10, "One".to_string())];
        assert_eq!(kept(&db), both);
        // The player's list brings both again.
        assert!(!keep(&db, &dealt, &[first, second]));
        assert_eq!(kept(&db), both);
    }

    #[test]
    fn after_the_clock_was_set_back_new_songs_still_go_first() {
        let db = Database::new_in_memory().unwrap();
        keep(&db, &Mutex::new(Dealt::new()), &[heard(5000, "A - Ahead", Verdict::Local)]);
        // The app starts again, with the clock right.
        let dealt = Mutex::new(Dealt::new());
        keep(&db, &dealt, &[heard(100, "B - One", Verdict::Local), heard(130, "B - Two", Verdict::Local)]);
        assert_eq!(kept(&db), [(5031, "Two".to_string()), (5001, "One".to_string()), (5000, "Ahead".to_string())]);
        // Past it, a song has its own time again.
        keep(&db, &dealt, &[heard(9000, "B - Three", Verdict::Local)]);
        assert_eq!(kept(&db)[0], (9000, "Three".to_string()));
    }

    #[test]
    fn the_backlog_doesnt_bring_back_what_isnt_a_song_or_was_cleared() {
        let db = Database::new_in_memory().unwrap();
        let dealt = Mutex::new(Dealt::new());
        let titles = [heard(10, "Best Hits - All Day", Verdict::NotSong), heard(20, "A - One", Verdict::Local)];
        assert!(keep(&db, &dealt, &titles));
        db.live_radio_heard_clear().unwrap();
        assert!(!keep(&db, &dealt, &titles));
        assert!(kept(&db).is_empty());
    }
}
