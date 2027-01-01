// Ported from the Live Radio plugin (outcast1000/viboplr-live-radio index.js,
// `titleVerdict`), with the service's word kept by the playback service.
//! Is a stream title a song? An ad, a jingle or a show's name can look like
//! "Artist - Title", and the shape is all the app can judge by itself
//! (`stream_titles.rs`). The Viboplr Radio service knows the station's names
//! and how often a title comes back, so it is asked (`/json/classify`).
//!
//! The playback service asks for each new title, over JNI (`entry`), so it
//! works with the screen off and with no activity, and keeps the verdict
//! beside the title (`LiveNow`, `LiveStation.kt`).
//!
//! **What is sent:** the title, the station's directory id and, when one of the
//! directory's own answers is in memory (`commands::listed_name`), the name it
//! gave there. Never the name on the user's copy of the station: they may have
//! typed it, and `own_name` doesn't tell (a name they cleared stays until the
//! directory is reached, here or on another device). Nothing at all for a
//! station without a directory id: its name and address may be private.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::db::Database;

use super::on_air::Failure;
use super::{now_ms, store, trim, Station};

/// An answer is good for this long: a title the station repeats stops being
/// a song within the hour.
const ANSWER_MS: i64 = 10 * 60 * 1000;
const MAX_ANSWERS: usize = 200;
/// One station is asked about at most this often.
const GAP_MS: i64 = 15 * 1000;
/// Nothing is asked for this long after a failure or a 429: the service bans
/// an address that goes on.
const PAUSE_MS: i64 = 60 * 1000;
/// After a 404: a service that doesn't have the question yet.
const PAUSE_MISSING_MS: i64 = 30 * 60 * 1000;
/// The service reads no more of a title than this.
const TITLE_CHARS: usize = 300;
/// A station just picked plays a moment before it is among the recent ones.
const SETTLE: Duration = Duration::from_secs(1);

/// What a stream title is, as the playback service keeps it
/// (`TitleVerdict` in `LiveStation.kt`, `TitleVerdict` in `liveStream.ts`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Verdict {
    /// The service is being asked.
    Waiting,
    /// Not asked, or no answer: what the title looks like decides.
    #[default]
    Local,
    Song { artist: String, title: String },
    /// An ad, a jingle, a show's name.
    NotSong,
}

/// `/json/classify`'s answer; `Local` when it says nothing usable.
fn verdict_of(answer: &Value) -> Verdict {
    match answer["is_song"].as_bool() {
        Some(false) => Verdict::NotSong,
        Some(true) => {
            let text = |k: &str| trim(answer[k].as_str().unwrap_or(""));
            let (artist, title) = (text("artist"), text("title"));
            if artist.is_empty() || title.is_empty() {
                Verdict::Local
            } else {
                Verdict::Song { artist, title }
            }
        }
        None => Verdict::Local,
    }
}

/// The question; everything that leaves the phone is in this path. `listed`
/// is the directory's name for the station.
fn classify_path(uuid: &str, listed: Option<String>, title: &str) -> String {
    let title: String = title.chars().take(TITLE_CHARS).collect();
    let mut path = format!("/json/classify?title={}&uuid={}", urlencoding::encode(&title), urlencoding::encode(uuid));
    if let Some(name) = listed.map(|n| trim(&n)).filter(|n| !n.is_empty()) {
        path.push_str(&format!("&name={}", urlencoding::encode(&name)));
    }
    path
}

/// What was asked and answered, and when asking is allowed again.
#[derive(Default)]
struct Asked {
    /// By (directory id, title): when it was asked, and the answer.
    answers: HashMap<(String, String), (i64, Verdict)>,
    /// By directory id: when its station was last asked about.
    at: HashMap<String, i64>,
    paused_until: i64,
}

impl Asked {
    /// The answer known, or `Local` when it isn't the time to ask; None: ask
    /// now (which counts as asked).
    fn known_or_ask(&mut self, uuid: &str, title: &str, now: i64) -> Option<Verdict> {
        if let Some((at, v)) = self.answers.get(&(uuid.to_string(), title.to_string())) {
            if now - at < ANSWER_MS {
                return Some(v.clone());
            }
        }
        self.at.retain(|_, at| now - *at < GAP_MS);
        if now < self.paused_until || self.at.contains_key(uuid) {
            return Some(Verdict::Local);
        }
        self.at.insert(uuid.to_string(), now);
        None
    }

    fn answered(&mut self, uuid: &str, title: &str, verdict: &Verdict, now: i64) {
        if *verdict == Verdict::Local {
            return;
        }
        self.answers.insert((uuid.to_string(), title.to_string()), (now, verdict.clone()));
        while self.answers.len() > MAX_ANSWERS {
            let Some(oldest) = self.answers.iter().min_by_key(|(_, (at, _))| *at).map(|(k, _)| k.clone()) else { break };
            self.answers.remove(&oldest);
        }
    }

    fn failed(&mut self, missing: bool, now: i64) {
        self.paused_until = now + if missing { PAUSE_MISSING_MS } else { PAUSE_MS };
    }
}

/// What `title`, heard on the station at `url`, is. Never fails: without an
/// answer the title's looks decide, and why is logged. May take as long as
/// the radio service does.
fn classify_with(
    db: &Database,
    title: &str,
    url: &str,
    asked: &Mutex<Asked>,
    clock: &dyn Fn() -> i64,
    settle: &dyn Fn(),
    listed: &dyn Fn(&str) -> Option<String>,
    get: &dyn Fn(&str) -> Result<Value, Failure>,
) -> Verdict {
    let title = trim(title);
    let at = Station::at(url, None, None);
    let find = || {
        store::mine_at(db, &at).unwrap_or_else(|e| {
            log::error!("live radio: finding the station a title came from failed: {e}");
            None
        })
    };
    let station = find().or_else(|| {
        settle();
        find()
    });
    let Some(uuid) = station.and_then(|s| s.uuid).filter(|u| !u.trim().is_empty()) else { return Verdict::Local };
    if let Some(v) = asked.lock().unwrap().known_or_ask(&uuid, &title, clock()) {
        return v;
    }
    let answer = get(&classify_path(&uuid, listed(&uuid), &title));
    let mut asked = asked.lock().unwrap();
    match answer {
        Ok(a) => {
            let v = verdict_of(&a);
            asked.answered(&uuid, &title, &v, clock());
            v
        }
        Err(e) => {
            log::error!("live radio: couldn't ask whether a stream title is a song (asking again in a while): {}", e.message);
            asked.failed(e.missing, clock());
            Verdict::Local
        }
    }
}

fn classify(db: &Database, title: &str, url: &str) -> Verdict {
    static ASKED: LazyLock<Mutex<Asked>> = LazyLock::new(Mutex::default);
    classify_with(db, title, url, &ASKED, &now_ms, &|| std::thread::sleep(SETTLE), &super::commands::listed_name, &super::on_air::get)
}

/// `TitleVerdictCore.classify` (the player plugin): the verdict as JSON. Also
/// when the app's core isn't running.
#[cfg(target_os = "android")]
mod entry {
    use jni::objects::{JClass, JObject, JString};
    use jni::EnvUnowned;

    #[unsafe(no_mangle)]
    pub extern "system" fn Java_com_alex_viboplr_player_TitleVerdictCore_classify<'caller>(
        mut unowned_env: EnvUnowned<'caller>,
        _class: JClass<'caller>,
        context: JObject<'caller>,
        data_dir: JString<'caller>,
        title: JString<'caller>,
        station_url: JString<'caller>,
    ) -> JString<'caller> {
        unowned_env
            .with_env(|env| -> Result<_, jni::errors::Error> {
                // As in background.rs. Without it the question fails, and is logged.
                if let Err(e) = rustls_platform_verifier::android::init_with_env(env, context) {
                    log::error!("live radio: certificate checks are unavailable: {e}");
                }
                let dir = data_dir.try_to_string(env)?;
                let title = title.try_to_string(env)?;
                let url = station_url.try_to_string(env)?;
                let verdict = match crate::background::db(&dir) {
                    Ok(db) => super::classify(&db, &title, &url),
                    Err(e) => {
                        log::error!("live radio: a stream title goes by its looks: {e}");
                        super::Verdict::Local
                    }
                };
                JString::from_str(env, serde_json::json!(verdict).to_string())
            })
            .resolve::<jni::errors::ThrowRuntimeExAndDefault>()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::{Cell, RefCell};

    const UUID: &str = "960e57c5-0601-11e8-ae97-52543be04c81";

    fn listed() -> Station {
        Station { id: UUID.into(), uuid: Some(UUID.into()), name: "Jazz & Blues".into(), url: "https://s.example/1".into(), ..Station::default() }
    }

    /// The radio service and the phone's clock, as a test sets them.
    struct Rig {
        db: Database,
        asked: Mutex<Asked>,
        now: Cell<i64>,
        /// The directory's name for the station, when it is in memory.
        listed: Option<&'static str>,
        sent: RefCell<Vec<String>>,
    }

    impl Rig {
        fn new(stations: &[Station]) -> Rig {
            let db = Database::new_in_memory().unwrap();
            for s in stations {
                store::set_favorite(&db, s, true).unwrap();
            }
            Rig { db, asked: Mutex::default(), now: Cell::new(1_000_000_000), listed: None, sent: RefCell::default() }
        }

        fn say(&self, title: &str, url: &str, answer: Result<Value, Failure>) -> Verdict {
            let answer = RefCell::new(Some(answer));
            classify_with(&self.db, title, url, &self.asked, &|| self.now.get(), &|| {}, &|_| self.listed.map(String::from), &|path| {
                self.sent.borrow_mut().push(path.to_string());
                answer.borrow_mut().take().expect("asked twice")
            })
        }

        fn tick(&self, ms: i64) {
            self.now.set(self.now.get() + ms);
        }

        fn asks(&self) -> usize {
            self.sent.borrow().len()
        }
    }

    fn song(artist: &str, title: &str) -> Verdict {
        Verdict::Song { artist: artist.into(), title: title.into() }
    }

    fn is_song(artist: &str, title: &str) -> Result<Value, Failure> {
        Ok(json!({ "is_song": true, "artist": artist, "title": title, "reason": "song" }))
    }

    fn refused(missing: bool) -> Result<Value, Failure> {
        Err(Failure { busy: !missing, missing, message: "no".into() })
    }

    #[test]
    fn only_the_title_the_directory_id_and_its_name_are_sent() {
        let r = Rig { listed: Some("Jazz & Blues"), ..Rig::new(&[listed()]) };
        assert_eq!(r.say(" Air  -  Run ", "https://s.example/1", is_song("Air", "Run")), song("Air", "Run"));
        assert_eq!(*r.sent.borrow(), [format!("/json/classify?title=Air%20-%20Run&uuid={UUID}&name=Jazz%20%26%20Blues")]);
    }

    #[test]
    fn a_name_the_user_typed_is_never_sent() {
        let typed = Station { name: "My secret jazz".into(), own_name: true, ..listed() };
        let r = Rig::new(std::slice::from_ref(&typed));
        r.say("Air - Run", "https://s.example/1", is_song("Air", "Run"));
        assert_eq!(*r.sent.borrow(), [format!("/json/classify?title=Air%20-%20Run&uuid={UUID}")]);
        // The directory's own name is sent all the same.
        let r = Rig { listed: Some("Jazz & Blues"), ..Rig::new(&[typed]) };
        r.say("Air - Run", "https://s.example/1", is_song("Air", "Run"));
        assert_eq!(*r.sent.borrow(), [format!("/json/classify?title=Air%20-%20Run&uuid={UUID}&name=Jazz%20%26%20Blues")]);
    }

    #[test]
    fn a_typed_name_that_was_cleared_is_not_sent_before_a_refresh_replaces_it() {
        let r = Rig::new(&[Station { name: "My secret jazz".into(), own_name: true, ..listed() }]);
        super::super::favorites::edit(&r.db, UUID, Some(""), None).unwrap();
        let left = &store::favorites(&r.db).unwrap()[0];
        assert_eq!((left.name.as_str(), left.own_name), ("My secret jazz", false));
        r.say("Air - Run", "https://s.example/1", is_song("Air", "Run"));
        assert_eq!(*r.sent.borrow(), [format!("/json/classify?title=Air%20-%20Run&uuid={UUID}")]);
    }

    #[test]
    fn with_no_directory_answer_in_memory_only_the_title_and_the_id_are_sent() {
        let r = Rig::new(&[listed()]);
        r.say("Air - Run", "https://s.example/1", is_song("Air", "Run"));
        assert_eq!(*r.sent.borrow(), [format!("/json/classify?title=Air%20-%20Run&uuid={UUID}")]);
    }

    #[test]
    fn nothing_is_sent_for_a_station_that_isnt_in_the_directory() {
        let own = Station::at("https://home.example:8000/live", Some("Home"), None);
        let blank = Station { uuid: Some(" ".into()), ..Station::at("https://blank.example", Some("Blank"), None) };
        let r = Rig::new(&[listed(), own, blank]);
        for url in ["https://home.example:8000/live", "https://blank.example", "https://unknown.example"] {
            assert_eq!(r.say("Air - Run", url, is_song("Air", "Run")), Verdict::Local);
        }
        assert_eq!(r.asks(), 0);
    }

    #[test]
    fn a_station_is_known_at_an_address_it_moved_from_and_a_moment_after_it_starts() {
        let r = Rig::new(&[Station { former_urls: vec!["https://old.example".into()], ..listed() }]);
        assert_eq!(r.say("Air - Run", "https://old.example", is_song("Air", "Run")), song("Air", "Run"));
        // Among the recent ones only once the wait is over.
        let r = Rig::new(&[]);
        let got = classify_with(&r.db, "A - B", "https://s.example/1", &r.asked, &|| 0, &|| store::played(&r.db, &listed()).unwrap(), &|_| None, &|_| is_song("A", "B"));
        assert_eq!(got, song("A", "B"));
    }

    #[test]
    fn an_answer_is_a_song_no_song_or_nothing_usable() {
        assert_eq!(verdict_of(&json!({ "is_song": true, "artist": " Air ", "title": "Run" })), song("Air", "Run"));
        assert_eq!(verdict_of(&json!({ "is_song": false, "artist": null, "title": "Best - Hits" })), Verdict::NotSong);
        for odd in [json!({ "is_song": true, "artist": null, "title": "Run" }), json!({ "is_song": "yes" }), json!([]), json!(null)] {
            assert_eq!(verdict_of(&odd), Verdict::Local);
        }
    }

    #[test]
    fn a_station_is_asked_about_every_15_seconds_at_most() {
        let r = Rig::new(&[listed(), Station { id: "u2".into(), uuid: Some("u2".into()), url: "https://s.example/2".into(), ..listed() }]);
        r.say("One", "https://s.example/1", is_song("A", "One"));
        r.tick(GAP_MS - 1);
        assert_eq!(r.say("Two", "https://s.example/1", is_song("A", "Two")), Verdict::Local);
        // Another station has a gap of its own.
        assert_eq!(r.say("Two", "https://s.example/2", is_song("A", "Two")), song("A", "Two"));
        assert_eq!(r.asks(), 2);
        r.tick(1);
        assert_eq!(r.say("Two", "https://s.example/1", is_song("A", "Two")), song("A", "Two"));
    }

    #[test]
    fn an_answer_is_kept_for_10_minutes() {
        let r = Rig::new(&[listed()]);
        let ad = || Ok(json!({ "is_song": false }));
        assert_eq!(r.say("Best - Hits", "https://s.example/1", ad()), Verdict::NotSong);
        r.tick(1);
        assert_eq!(r.say("Best - Hits", "https://s.example/1", ad()), Verdict::NotSong);
        r.tick(ANSWER_MS - 2);
        r.say("Best - Hits", "https://s.example/1", ad());
        assert_eq!(r.asks(), 1);
        r.tick(1);
        r.say("Best - Hits", "https://s.example/1", ad());
        assert_eq!(r.asks(), 2);
    }

    #[test]
    fn at_most_200_answers_are_kept_the_newest() {
        let mut a = Asked::default();
        for i in 0..MAX_ANSWERS as i64 + 5 {
            a.answered("u", &i.to_string(), &Verdict::NotSong, i);
        }
        assert_eq!(a.answers.len(), MAX_ANSWERS);
        assert!(!a.answers.contains_key(&("u".to_string(), "4".to_string())));
        assert!(a.answers.contains_key(&("u".to_string(), "5".to_string())));
    }

    #[test]
    fn a_refusal_or_an_outage_pauses_the_questions_a_missing_one_for_longer() {
        for (missing, pause) in [(false, PAUSE_MS), (true, PAUSE_MISSING_MS)] {
            let r = Rig::new(&[listed()]);
            assert_eq!(r.say("One", "https://s.example/1", refused(missing)), Verdict::Local);
            r.tick(pause - 1);
            assert_eq!(r.say("Two", "https://s.example/1", is_song("A", "Two")), Verdict::Local);
            assert_eq!(r.asks(), 1);
            r.tick(1);
            assert_eq!(r.say("Two", "https://s.example/1", is_song("A", "Two")), song("A", "Two"));
        }
    }

    #[test]
    fn the_verdict_travels_as_the_playback_service_reads_it() {
        for (v, text) in [
            (Verdict::Waiting, r#"{"kind":"waiting"}"#),
            (Verdict::Local, r#"{"kind":"local"}"#),
            (Verdict::NotSong, r#"{"kind":"not-song"}"#),
            (song("Air", "Run"), r#"{"kind":"song","artist":"Air","title":"Run"}"#),
        ] {
            assert_eq!(serde_json::to_string(&v).unwrap(), text);
            assert_eq!(serde_json::from_str::<Verdict>(text).unwrap(), v);
        }
    }
}
