//! "Earlier on this station" on Now Playing (#31): the last songs before the
//! one on the air, put together from the titles the player heard since this
//! process started, the songs heard kept from before, and what the radio
//! service says the station played, asked once each time the user tunes in.
//! Songs from the service are only shown, never kept among the songs heard.

use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::db::{loose_title_key, Database};

use super::heard::{song_of, Bounds, HeardTitle};
use super::on_air::{self, Failure, OnAirSong};
use super::{now_ms, Station};

/// Songs listed.
pub const SHOWN: usize = 5;
/// Songs asked of the service: some fall to the ones heard here.
const ASKED: u32 = 20;
/// Songs heard read: some are another copy of one listed.
const KEPT_READ: i64 = 50;
/// The same song within this is the same play. The service checks a station
/// every 3 to 10 minutes, so it notes a song that much later than the stream
/// says it; and a song joined midway was noted before it was heard here.
const SAME_PLAY_MS: i64 = 15 * 60 * 1000;
/// The same song twice in a row is one play, however long (a mix joined
/// midway), unless they are this far apart.
const ONE_LONG_PLAY_MS: i64 = 3 * 60 * 60 * 1000;

/// A song and when it was on (unix ms).
#[derive(Debug, Clone, PartialEq)]
struct Play {
    artist: String,
    title: String,
    at: i64,
    /// From the radio service, not heard here.
    service: bool,
}

impl Play {
    /// Case, accents, punctuation and edition tags aside: the service spells a song its own way.
    fn is(&self, other: &Play) -> bool {
        let same = |a: &str, b: &str| {
            let (x, y) = (loose_title_key(a), loose_title_key(b));
            if x.is_empty() || y.is_empty() { a.trim() == b.trim() } else { x == y }
        };
        same(&self.title, &other.title) && same(&self.artist, &other.artist)
    }

    fn apart(&self, other: &Play) -> i64 {
        (self.at - other.at).abs()
    }
}

/// What is on the air, as far as it is known.
#[derive(Debug, PartialEq)]
enum Air {
    Song(Play),
    /// The one from before a pause: the station hasn't said whether it is still on.
    Before(Play),
    /// An ad, a show: the last song is over.
    NotSong,
    /// The station hasn't said (yet).
    Unknown,
}

fn play_of(t: &HeardTitle) -> Option<Play> {
    song_of(t).map(|s| Play { artist: s.artist, title: s.title, at: t.again_at.unwrap_or(t.at), service: false })
}

/// The title on the air: until its verdict is in, what it looks like.
fn air_of(now: Option<&HeardTitle>, tuned_in: Option<i64>) -> Air {
    use super::classify::Verdict;
    let Some(t) = now else { return Air::Unknown };
    let waiting = t.verdict == Verdict::Waiting;
    let known = if waiting { HeardTitle { verdict: Verdict::Local, ..t.clone() } } else { t.clone() };
    match play_of(&known) {
        Some(p) if tuned_in.is_some_and(|t| p.at < t) => Air::Before(p),
        Some(p) => Air::Song(p),
        None if waiting || tuned_in.is_some_and(|at| t.at < at && t.again_at.is_none_or(|a| a < at)) => Air::Unknown,
        None => Air::NotSong,
    }
}

/// The last songs before the one on the air, newest first. `heard` are this
/// process's, `kept` the ones from before it.
fn merge(heard: Vec<Play>, kept: Vec<Play>, mut service: Vec<Play>, air: &Air, tuned_in: Option<i64>, now: i64) -> Vec<Play> {
    if let Air::Song(on) = air {
        // The service may be ahead of the stream: what it noted after the
        // song on the air isn't earlier.
        if let Some(noted) = service.iter().filter(|p| p.is(on) && p.apart(on) <= SAME_PLAY_MS).map(|p| p.at).max() {
            service.retain(|p| p.at < noted);
        }
    }
    if let Air::Before(on) = air {
        service.retain(|p| !p.is(on) || p.apart(on) > SAME_PLAY_MS);
    }
    let mut all: Vec<Play> = heard.into_iter().chain(kept).collect();
    service.retain(|p| !all.iter().any(|h| h.is(p) && h.apart(p) <= SAME_PLAY_MS));
    all.extend(service);
    all.sort_by_key(|p| std::cmp::Reverse(p.at));
    // Until the station says what it plays, the service's latest may be it.
    if matches!(air, Air::Unknown | Air::Before(_)) && all.first().is_some_and(|p| p.service && now - p.at <= SAME_PLAY_MS) {
        all.remove(0);
    }
    let mut above = match air {
        Air::Song(on) | Air::Before(on) => Some(on.clone()),
        _ => None,
    };
    let mut out: Vec<Play> = Vec::new();
    for p in all {
        if above.as_ref().is_some_and(|a| a.is(&p) && a.apart(&p) <= ONE_LONG_PLAY_MS) {
            // A station's slogan between: the song began at the earlier one,
            // on this side of tuning in.
            if let Some(last) = out.last_mut().filter(|l| l.service == p.service) {
                if tuned_in.is_none_or(|t| (last.at >= t) == (p.at >= t)) {
                    last.at = p.at;
                }
            }
            continue;
        }
        above = Some(p.clone());
        out.push(p);
        if out.len() == SHOWN {
            break;
        }
    }
    out
}

/// What the radio service has to say about the station.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Service {
    Followed,
    NotFollowed,
    /// The station has no directory id: there is nothing to ask by.
    NotListed,
    /// Not tuned in yet.
    NotAsked,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EarlierSong {
    pub artist: String,
    pub title: String,
    pub at: i64,
    /// From since the user tuned in.
    pub since: bool,
    /// 1 liked, -1 disliked, 0 neither.
    pub like: i32,
    pub in_library: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Earlier {
    pub songs: Vec<EarlierSong>,
    /// When the user last started the station (unix ms).
    pub tuned_in: Option<i64>,
    pub service: Service,
    /// Why the service gave nothing, in words.
    pub error: Option<String>,
}

/// What the player says about the station playing (`player_state`).
pub struct Player {
    pub tuned_in: Option<i64>,
    /// Every title heard in this process, oldest first.
    pub titles: Vec<HeardTitle>,
    /// The one on the air, by its time.
    pub on_air: Option<i64>,
}

impl Player {
    /// `key` is the queue entry asked about: the player may be past it.
    pub fn read(state: &serde_json::Value, key: &str) -> Player {
        let titles = super::heard::backlog(state);
        if state["mediaId"].as_str() != Some(key) {
            return Player { tuned_in: None, titles, on_air: None };
        }
        // The one on the air is always the last that came.
        let on_air = state["streamTitle"].as_str().and_then(|now| titles.last().filter(|t| t.title == now)).map(|t| t.at);
        Player { tuned_in: state["tunedInAt"].as_i64(), titles, on_air }
    }
}

type Answer = Result<on_air::History, String>;

/// One tune-in's answer, and a lock held while asking for it.
#[derive(Default)]
struct Asking {
    answer: Mutex<Option<Answer>>,
    busy: Mutex<()>,
}

impl Asking {
    /// The answer, unless there is none yet or it failed and is asked for again.
    fn kept(&self, retry: bool) -> Option<Answer> {
        self.answer.lock().unwrap().clone().filter(|a| a.is_ok() || !retry)
    }
}

type Slot = Arc<Asking>;

/// The service's answer for one tune-in: (directory id, when tuned in). Only
/// the latest is kept.
pub struct Asked(Mutex<Option<((String, i64), Slot)>>);

static ASKED_FOR: Asked = Asked::new();

impl Asked {
    const fn new() -> Asked {
        Asked(Mutex::new(None))
    }

    /// The answer for this tune-in, asked for when there is none yet, or when
    /// it failed and the user tries again.
    fn get(&self, uuid: &str, tuned_in: i64, retry: bool, ask: impl FnOnce() -> Result<on_air::History, Failure>) -> Answer {
        let key = (uuid.to_string(), tuned_in);
        let slot = {
            let mut kept = self.0.lock().unwrap();
            match &*kept {
                Some((k, slot)) if *k == key => slot.clone(),
                _ => {
                    let slot = Slot::default();
                    *kept = Some((key, slot.clone()));
                    slot
                }
            }
        };
        if let Some(a) = slot.kept(retry) {
            return a;
        }
        // A second call for the same tune-in waits for the first one's answer.
        // While the user tries again, others have the failure meanwhile.
        let _busy = slot.busy.lock().unwrap();
        if let Some(a) = slot.kept(retry) {
            return a;
        }
        let a = ask().map_err(|e| {
            log::error!("live radio: couldn't ask what {uuid} played earlier: {}", e.message);
            if e.busy { "The radio service is busy." } else { "Couldn't reach the radio service." }.to_string()
        });
        *slot.answer.lock().unwrap() = Some(a.clone());
        a
    }
}

/// The songs before the one on the air on `station` (the user's copy).
pub fn earlier(db: &Database, station: &Station, player: &Player, bounds: Bounds, retry: bool) -> Result<Earlier, String> {
    earlier_with(db, station, player, bounds, &ASKED_FOR, now_ms(), retry, |uuid| on_air::played(uuid, ASKED))
}

#[allow(clippy::too_many_arguments)]
fn earlier_with(
    db: &Database,
    station: &Station,
    player: &Player,
    bounds: Bounds,
    asked: &Asked,
    now: i64,
    retry: bool,
    ask: impl FnOnce(&str) -> Result<on_air::History, Failure>,
) -> Result<Earlier, String> {
    let (plays, service, error) = match (player.tuned_in, station.uuid.as_deref().filter(|u| !u.is_empty())) {
        (None, _) => (Vec::new(), Service::NotAsked, None),
        (_, None) => (Vec::new(), Service::NotListed, None),
        (Some(at), Some(uuid)) => match asked.get(uuid, at, retry, || ask(uuid)) {
            Ok(h) if h.followed => (h.plays, Service::Followed, None),
            Ok(_) => (Vec::new(), Service::NotFollowed, None),
            Err(said) => (Vec::new(), Service::Failed, Some(said)),
        },
    };
    let from_service = |s: OnAirSong| Some(Play { at: s.at?, artist: s.artist, title: s.title, service: true });
    let service_plays: Vec<Play> = plays.into_iter().filter_map(from_service).collect();

    let urls = station.urls();
    let here = |t: &&HeardTitle| match &t.url {
        Some(u) => urls.contains(&u.as_str()),
        None => t.station == station.name,
    };
    let titles = player.titles.iter().filter(here);
    let on_air = player.on_air.and_then(|at| titles.clone().find(|t| t.at == at));
    // This process's songs come from the player, whose times are on one clock
    // with tuning in; the kept list may have shifted them (`Dealt::place`).
    let heard = titles
        .filter(|t| Some(t.at) != player.on_air && bounds.cleared.is_none_or(|c| t.at > c))
        .filter_map(play_of)
        .collect();
    let urls: Vec<String> = urls.into_iter().map(String::from).collect();
    let until = player.tuned_in.unwrap_or(now);
    let kept = db
        .live_radio_heard(KEPT_READ, Some(&urls), Some(&station.name))
        .map_err(|e| e.to_string())?
        .into_iter()
        // One from "the future" was kept while the clock was wrong: it has no
        // place here. This process's are the player's, but for those older than
        // the titles it still keeps (the last 200, of any station).
        .filter(|s| s.at < until && (bounds.before.is_none_or(|b| s.at <= b) || player.titles.first().is_some_and(|t| s.at < t.at)))
        .map(|s| Play { artist: s.artist, title: s.title, at: s.at, service: false })
        .collect();

    let songs = merge(heard, kept, service_plays, &air_of(on_air, player.tuned_in), player.tuned_in, now);
    let pairs: Vec<(String, Option<String>)> = songs.iter().map(|p| (p.title.clone(), Some(p.artist.clone()))).collect();
    let likes = db.get_track_like_states(&pairs).map_err(|e| e.to_string())?;
    let songs = songs
        .into_iter()
        .zip(likes)
        .map(|(p, like)| {
            let in_library = db.find_track_by_metadata(&p.title, Some(&p.artist), None).map_err(|e| e.to_string())?.is_some();
            Ok(EarlierSong { since: player.tuned_in.is_some_and(|t| p.at >= t), artist: p.artist, title: p.title, at: p.at, like, in_library })
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(Earlier { songs, tuned_in: player.tuned_in, service, error })
}

#[cfg(test)]
mod tests {
    use super::super::classify::Verdict;
        use super::*;
    use crate::db::live_radio::HeardSong;
    use serde_json::json;

    const MIN: i64 = 60 * 1000;
    /// Tuned in at minute 100.
    const IN: i64 = 100 * MIN;
    const ALL: Bounds = Bounds { before: None, cleared: None };

    fn title(min: i64, title: &str) -> HeardTitle {
        HeardTitle { at: min * MIN, station: "FIP".into(), url: Some("https://fip".into()), title: title.into(), verdict: Verdict::Local, again_at: None }
    }

    fn station(uuid: Option<&str>) -> Station {
        Station { uuid: uuid.map(String::from), ..Station::at("https://fip", Some("FIP"), None) }
    }

    fn player(titles: Vec<HeardTitle>, on_air: bool) -> Player {
        let on_air = on_air.then(|| titles.last().unwrap().at);
        Player { tuned_in: Some(IN), titles, on_air }
    }

    fn history(plays: &[(i64, &str, &str)]) -> on_air::History {
        let plays = plays.iter().map(|(min, artist, title)| OnAirSong { artist: artist.to_string(), title: title.to_string(), at: Some(min * MIN) });
        on_air::History { followed: true, plays: plays.collect(), ..on_air::History::default() }
    }

    fn failure(busy: bool) -> Failure {
        Failure { busy, missing: false, message: "down".into() }
    }

    fn get(db: &Database, player: &Player, bounds: Bounds, answer: on_air::History) -> Earlier {
        earlier_with(db, &station(Some("u")), player, bounds, &Asked::new(), 120 * MIN, false, |_| Ok(answer)).unwrap()
    }

    /// Each song as "minute title", with a `|` where the line goes.
    fn said(e: &Earlier) -> String {
        let row = |s: &EarlierSong| format!("{} {}", s.at / MIN, s.title);
        let side = |since: bool| e.songs.iter().filter(|s| s.since == since).map(row).collect::<Vec<_>>().join(", ");
        format!("{} | {}", side(true), side(false))
    }

    #[test]
    fn a_play_both_name_is_listed_once_on_its_side_of_the_line() {
        let db = Database::new_in_memory().unwrap();
        // "One" was noted before tuning in, "Two" later than the stream said it.
        let answer = history(&[(109, "B", "TWO (Remastered 2011)"), (98, "A", "Oné"), (94, "Z", "Zero"), (90, "Y", "Why")]);
        let p = player(vec![title(100, "A - One"), title(103, "B - Two"), title(110, "C - Three")], true);
        assert_eq!(said(&get(&db, &p, ALL, answer)), "103 Two, 100 One | 94 Zero, 90 Why");
        // Nothing shown is written to the songs heard.
        assert_eq!(db.live_radio_heard_count().unwrap(), 0);
    }

    #[test]
    fn the_song_on_the_air_isnt_earlier() {
        let db = Database::new_in_memory().unwrap();
        let answer = || history(&[(97, "A", "One"), (93, "Z", "Zero")]);
        // By the title's looks while its verdict is out.
        let waiting = HeardTitle { verdict: Verdict::Waiting, ..title(100, "A - One") };
        assert_eq!(said(&get(&db, &player(vec![waiting], true), ALL, answer())), " | 93 Zero");
        // The service is ahead of the stream.
        let ahead = history(&[(101, "B", "Two"), (97, "A", "One"), (93, "Z", "Zero")]);
        assert_eq!(said(&get(&db, &player(vec![title(100, "A - One")], true), ALL, ahead)), " | 93 Zero");
        // An hour's mix, joined near its end.
        let mix = history(&[(50, "A", "One"), (40, "Z", "Zero")]);
        assert_eq!(said(&get(&db, &player(vec![title(100, "A - One")], true), ALL, mix)), " | 40 Zero");
        // An ad is on: the last song is over.
        let ad = HeardTitle { verdict: Verdict::NotSong, ..title(101, "Ads - Now") };
        assert_eq!(said(&get(&db, &player(vec![ad], true), ALL, answer())), " | 97 One, 93 Zero");
    }

    #[test]
    fn until_the_station_names_a_song_the_services_latest_may_be_it() {
        let db = Database::new_in_memory().unwrap();
        let p = player(vec![], false);
        assert_eq!(said(&get(&db, &p, ALL, history(&[(110, "A", "One"), (93, "Z", "Zero")]))), " | 93 Zero");
        assert_eq!(said(&get(&db, &p, ALL, history(&[(96, "A", "One"), (93, "Z", "Zero")]))), " | 96 One, 93 Zero");
        // One heard since is later: that one is over.
        let p = player(vec![title(112, "B - Two")], false);
        assert_eq!(said(&get(&db, &p, ALL, history(&[(110, "A", "One")]))), "112 Two, 110 One | ");
    }

    #[test]
    fn songs_kept_from_before_this_start_join_in_once() {
        let db = Database::new_in_memory().unwrap();
        let keep = |min: i64, title: &str, url: &str| {
            let s = HeardSong { at: min * MIN, title: title.into(), artist: "K".into(), station: "FIP".into(), station_url: Some(url.into()) };
            db.live_radio_heard_add(&s).unwrap();
        };
        keep(60, "Old", "https://fip");
        keep(65, "Elsewhere", "https://other");
        keep(95, "Late", "https://fip");
        // Kept by this process too: the player has them, with their own times.
        keep(99, "Mine", "https://fip");
        let bounds = Bounds { before: Some(95 * MIN), cleared: None };
        let p = player(vec![title(96, "K - Mine"), title(100, "K - Now")], true);
        let answer = history(&[(97, "K", "Late"), (80, "Z", "Zero")]);
        assert_eq!(said(&get(&db, &p, bounds, answer)), " | 96 Mine, 95 Late, 80 Zero, 60 Old");
    }

    #[test]
    fn songs_the_player_no_longer_keeps_come_from_the_kept_ones() {
        let db = Database::new_in_memory().unwrap();
        for min in [70, 90] {
            let s = HeardSong { at: min * MIN, title: format!("Kept {min}"), artist: "K".into(), station: "FIP".into(), station_url: Some("https://fip".into()) };
            db.live_radio_heard_add(&s).unwrap();
        }
        // Both by this process; its titles now begin with the second.
        let bounds = Bounds { before: Some(10 * MIN), cleared: None };
        let p = player(vec![title(90, "K - Kept 90"), title(100, "A - Now")], true);
        assert_eq!(said(&get(&db, &p, bounds, history(&[]))), " | 90 Kept 90, 70 Kept 70");
    }

    #[test]
    fn a_song_still_on_after_a_pause_is_heard_since_tuning_in() {
        let db = Database::new_in_memory().unwrap();
        let (a, b) = (title(96, "A - One"), title(104, "B - Two"));
        let answer = || history(&[(106, "Y", "New"), (98, "X", "Between"), (97, "A", "One"), (93, "Z", "Zero")]);
        // The station hasn't said what is on now: "One", or the service's latest.
        assert_eq!(said(&get(&db, &player(vec![a.clone()], true), ALL, answer())), " | 98 Between, 93 Zero");
        // It is still on; then it is over.
        let still = HeardTitle { again_at: Some(100 * MIN), ..a.clone() };
        assert_eq!(said(&get(&db, &player(vec![still.clone()], true), ALL, answer())), " | 93 Zero");
        assert_eq!(said(&get(&db, &player(vec![still, b.clone()], true), ALL, history(&[(97, "A", "One")]))), "100 One | ");
        // Another one was on: that one is from before.
        assert_eq!(said(&get(&db, &player(vec![a, b], true), ALL, history(&[]))), " | 96 One");
    }

    #[test]
    fn a_slogan_in_the_middle_makes_no_second_song_and_no_later_one() {
        let db = Database::new_in_memory().unwrap();
        let slogan = |min| HeardTitle { verdict: Verdict::NotSong, ..title(min, "Best - Hits") };
        let p = player(vec![title(101, "A - One"), slogan(102), title(103, "A - One"), title(104, "B - Two")], true);
        assert_eq!(said(&get(&db, &p, ALL, history(&[]))), "101 One | ");
        // Begun before tuning in, it stays on the side it was heard on.
        let p = player(vec![title(99, "A - One"), slogan(100), title(103, "A - One"), title(104, "B - Two")], true);
        assert_eq!(said(&get(&db, &p, ALL, history(&[]))), "103 One | ");
    }

    #[test]
    fn with_a_clock_set_back_what_was_heard_since_stays_above_the_line() {
        let db = Database::new_in_memory().unwrap();
        // Kept while the clock was ahead; this process's songs went after it.
        for (min, title) in [(500, "Ahead"), (501, "One")] {
            let s = HeardSong { at: min * MIN, title: title.into(), artist: "A".into(), station: "FIP".into(), station_url: Some("https://fip".into()) };
            db.live_radio_heard_add(&s).unwrap();
        }
        let bounds = Bounds { before: Some(500 * MIN), cleared: None };
        let p = player(vec![title(100, "A - One"), title(104, "A - Two")], true);
        assert_eq!(said(&get(&db, &p, bounds, history(&[(90, "Z", "Zero")]))), "100 One | 90 Zero");
    }

    #[test]
    fn a_cleared_list_stays_cleared_here() {
        let db = Database::new_in_memory().unwrap();
        let p = player(vec![title(100, "A - One"), title(104, "A - Two"), title(108, "A - Three")], true);
        let bounds = Bounds { before: None, cleared: Some(100 * MIN) };
        assert_eq!(said(&get(&db, &p, bounds, history(&[]))), "104 Two | ");
    }

    #[test]
    fn only_the_last_five() {
        let db = Database::new_in_memory().unwrap();
        let titles = (0..9).map(|i| title(100 + i, &format!("A - Song {i}"))).collect();
        let e = get(&db, &player(titles, true), ALL, history(&[(90, "Z", "Zero")]));
        assert_eq!(said(&e), "107 Song 7, 106 Song 6, 105 Song 5, 104 Song 4, 103 Song 3 | ");
    }

    #[test]
    fn the_service_is_asked_once_per_tune_in_and_again_only_on_try_again() {
        let db = Database::new_in_memory().unwrap();
        let (asked, count) = (Asked::new(), std::cell::Cell::new(0));
        let go = |uuid: Option<&str>, tuned_in: Option<i64>, retry: bool, ok: bool| {
            let p = Player { tuned_in, titles: vec![], on_air: None };
            earlier_with(&db, &station(uuid), &p, ALL, &asked, 120 * MIN, retry, |u| {
                assert_eq!(u, "u");
                count.set(count.get() + 1);
                if ok { Ok(history(&[(90, "Z", "Zero")])) } else { Err(failure(true)) }
            })
            .unwrap()
        };
        assert_eq!(go(Some("u"), None, false, true).service, Service::NotAsked);
        assert_eq!(go(None, Some(IN), true, true).service, Service::NotListed);
        assert_eq!(count.get(), 0);
        let down = go(Some("u"), Some(IN), false, false);
        assert_eq!((down.service, down.error.as_deref()), (Service::Failed, Some("The radio service is busy.")));
        // A new song doesn't ask again; the user does.
        assert_eq!(go(Some("u"), Some(IN), false, true).service, Service::Failed);
        assert_eq!(count.get(), 1);
        assert_eq!(said(&go(Some("u"), Some(IN), true, true)), " | 90 Zero");
        go(Some("u"), Some(IN), true, false);
        assert_eq!(count.get(), 2);
        // While the user tries again, others don't wait.
        let down = Asked::new();
        let fail = || Err(failure(false));
        assert!(down.get("u", IN, false, fail).is_err());
        let tried = down.get("u", IN, true, || {
            assert!(down.get("u", IN, false, || unreachable!()).is_err());
            Ok(history(&[]))
        });
        assert!(tried.is_ok());
        // Tuned in again.
        go(Some("u"), Some(IN + 1), false, true);
        assert_eq!(count.get(), 3);
    }

    #[test]
    fn a_station_the_service_doesnt_follow_has_only_what_was_heard() {
        let db = Database::new_in_memory().unwrap();
        let p = player(vec![title(100, "A - One"), title(104, "A - Two")], true);
        let e = get(&db, &p, ALL, on_air::History::default());
        assert_eq!((e.service, said(&e).as_str()), (Service::NotFollowed, "100 One | "));
    }

    #[test]
    fn likes_go_by_the_folded_song() {
        let db = Database::new_in_memory().unwrap();
        let key = crate::db::likes::build_entity_key("track", "Oné", Some("A"));
        db.set_entity_like("track", &key, 1, None, 1).unwrap();
        let p = player(vec![title(100, "a - one"), title(104, "A - Two")], true);
        let e = get(&db, &p, ALL, history(&[]));
        assert_eq!((e.songs[0].like, e.songs[0].in_library), (1, false));
    }

    #[test]
    fn the_players_word_counts_only_for_the_entry_asked_about() {
        let state = json!({ "mediaId": "q1", "tunedInAt": 7, "streamTitle": "A - One", "heard": [
            { "at": 8, "station": "FIP", "url": "https://fip", "title": "A - One", "verdict": { "kind": "local" } }
        ]});
        let p = Player::read(&state, "q1");
        assert_eq!((p.tuned_in, p.on_air, p.titles.len()), (Some(7), Some(8), 1));
        let p = Player::read(&state, "q2");
        assert_eq!((p.tuned_in, p.on_air, p.titles.len()), (None, None, 1));
        // Between songs nothing is on the air.
        let p = Player::read(&json!({ "mediaId": "q1", "streamTitle": null, "heard": state["heard"] }), "q1");
        assert_eq!(p.on_air, None);
    }
}
