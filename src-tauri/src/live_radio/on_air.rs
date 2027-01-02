//! What stations play, from the Viboplr Radio service
//! (github.com/outcast1000/viboplr-radio-api): now playing for any station by
//! its directory uuid, and a week of history for about 500 of the most played.
//! All of it is extra: when the service can't be reached, rows just say
//! nothing about what's on air.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{directory, now_ms, trim, SongMatch, Station};

const RADIO_API: &str = "https://radio.viboplr.com";
const TIMEOUT: Duration = Duration::from_secs(8);
/// Uuids per `/json/now` request (the service's most).
const BATCH: usize = 100;
/// Most uuids asked for at once.
const MAX: usize = 300;
/// A station is asked again after this.
pub const EVERY_MS: i64 = 2 * 60 * 1000;
/// A title last confirmed longer ago isn't on air: the service's slowest
/// scheduled check is every 10 minutes.
pub const FRESH_MS: i64 = 20 * 60 * 1000;
/// Stations asked for per song search (the service's most).
pub const SONG_SEARCH_LIMIT: u32 = 100;

/// A song a station plays.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnAirSong {
    pub artist: String,
    pub title: String,
    pub at: Option<i64>,
}

/// Why the service gave nothing.
#[derive(Debug)]
pub struct Failure {
    /// It said it is busy (429).
    pub busy: bool,
    /// It doesn't know the question (404).
    pub missing: bool,
    pub message: String,
}

impl Failure {
    /// What the user reads.
    pub fn said(&self) -> String {
        if self.busy {
            "The radio service is busy. Try again in a minute.".into()
        } else {
            "Couldn't reach the radio service. Check your connection and try again.".into()
        }
    }
}

pub(super) fn get(path: &str) -> Result<Value, Failure> {
    let failed = |message: String| Failure { busy: false, missing: false, message };
    let res = directory::client()
        .map_err(failed)?
        .get(format!("{RADIO_API}{path}"))
        .timeout(TIMEOUT)
        .send()
        .map_err(|e| failed(format!("couldn't reach the radio service: {e}")))?;
    let status = res.status();
    if !status.is_success() {
        return Err(Failure {
            busy: status.as_u16() == 429,
            missing: status.as_u16() == 404,
            message: format!("the radio service answered {}", status.as_u16()),
        });
    }
    res.json().map_err(|e| failed(format!("the radio service's answer was unreadable: {e}")))
}

/// A song from the service as `{ artist, title, at }`, or None for a jingle,
/// a show name, or (with `require_fresh`) a title nobody confirmed lately.
pub fn api_song(entry: &Value, now: i64, require_fresh: bool) -> Option<OnAirSong> {
    if entry["is_song"].as_bool() != Some(true) {
        return None;
    }
    let artist = trim(entry["artist"].as_str().unwrap_or(""));
    let title = trim(entry["title"].as_str().unwrap_or(""));
    if artist.is_empty() || title.is_empty() {
        return None;
    }
    let at = ["checked_at", "started_at", "since"]
        .iter()
        .find_map(|k| entry[*k].as_str().filter(|s| !s.trim().is_empty()))
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s.trim()).ok())
        .map(|d| d.timestamp_millis());
    if require_fresh && at.is_none_or(|at| now - at > FRESH_MS) {
        return None;
    }
    Some(OnAirSong { artist, title, at })
}

/// `/json/now`'s answer as uuid → the song on air now.
pub fn on_air_index(rows: &Value, now: i64) -> HashMap<String, OnAirSong> {
    rows.as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let uuid = trim(r["stationuuid"].as_str().unwrap_or(""));
            if uuid.is_empty() {
                return None;
            }
            Some((uuid, api_song(&r["now"], now, true)?))
        })
        .collect()
}

/// Asked and answered, per uuid: (when asked, the song then).
static CACHE: LazyLock<Mutex<HashMap<String, (i64, Option<OnAirSong>)>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// What these stations play now, by uuid: the ones not asked for in
/// `EVERY_MS` are asked (from the service's cache only), the rest come from
/// here. Never fails: a failure leaves stations without a song, and waits
/// `EVERY_MS` like an answer.
pub fn now_playing(uuids: &[String]) -> HashMap<String, OnAirSong> {
    let now = now_ms();
    let ask: Vec<String> = {
        let mut cache = CACHE.lock().unwrap();
        // Stations not asked for in an hour have scrolled away.
        cache.retain(|_, (asked, _)| now - *asked <= 60 * 60 * 1000);
        let mut seen = std::collections::HashSet::new();
        let ask: Vec<String> = uuids
            .iter()
            .filter(|u| !u.is_empty() && seen.insert(u.as_str()))
            .filter(|u| cache.get(*u).is_none_or(|(asked, _)| now - asked >= EVERY_MS))
            .take(MAX)
            .cloned()
            .collect();
        for u in &ask {
            let before = cache.get(u).and_then(|(_, s)| s.clone());
            cache.insert(u.clone(), (now, before));
        }
        ask
    };
    for chunk in ask.chunks(BATCH) {
        let list = chunk.iter().map(|u| urlencoding::encode(u).into_owned()).collect::<Vec<_>>().join(",");
        match get(&format!("/json/now?uuids={list}")) {
            Ok(rows) => {
                let index = on_air_index(&rows, now_ms());
                let mut cache = CACHE.lock().unwrap();
                for u in chunk {
                    cache.insert(u.clone(), (now, index.get(u).cloned()));
                }
            }
            Err(e) => log::error!("live radio: couldn't ask what stations are playing: {}", e.message),
        }
    }
    let cache = CACHE.lock().unwrap();
    let now = now_ms();
    uuids
        .iter()
        .filter_map(|u| {
            let song = cache.get(u)?.1.clone()?;
            song.at.is_some_and(|at| now - at <= FRESH_MS).then(|| (u.clone(), song))
        })
        .collect()
}

/// At least two letters or digits: what the service needs to search.
pub fn song_query_ok(query: &str) -> bool {
    query.chars().filter(|c| !c.is_whitespace() && !c.is_ascii_punctuation()).count() >= 2
}

/// Stations playing a song now or this week, one each; every word of `query`
/// has to match the artist or the title.
pub fn station_search_path(query: &str, limit: u32) -> String {
    format!("/json/search/stations?q={}&limit={limit}", urlencoding::encode(&trim(query)))
}

/// A station a song search found: its uuid, and what matched.
#[derive(Debug, Clone, PartialEq)]
pub struct Found {
    pub uuid: String,
    pub matched: SongMatch,
}

/// `/json/search/stations`' answer, in its order (on air first, then the
/// latest play first). A station on air with a match has that song; one that
/// played it earlier its latest matching play, plus what it is on now when
/// that is known.
pub fn station_matches(answer: &Value, now: i64) -> Vec<Found> {
    let mut seen = std::collections::HashSet::new();
    answer["stations"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| {
            let uuid = trim(s["stationuuid"].as_str().unwrap_or(""));
            if uuid.is_empty() || seen.contains(&uuid) {
                return None;
            }
            let on_air = s["on_air"].as_bool() == Some(true);
            let current = api_song(&s["now"], now, false);
            let (song, current) = if on_air { (current?, None) } else { (api_song(&s["last_played"], now, false)?, current) };
            seen.insert(uuid.clone());
            let plays = s["plays"].as_u64().and_then(|n| u32::try_from(n).ok()).unwrap_or(0);
            let matched = SongMatch { artist: song.artist, title: song.title, at: song.at, on_air, plays, now: current, keys: Vec::new() };
            Some(Found { uuid, matched })
        })
        .collect()
}

/// Up to `limit` of a song search's stations, on air first, keeping room for
/// the ones that played it earlier (a third at least, when there are that
/// many), so neither half crowds out the other.
pub fn mix_matches(stations: Vec<Station>, limit: usize) -> Vec<Station> {
    let (mut on, mut off): (Vec<Station>, Vec<Station>) = stations.into_iter().partition(|s| s.matched.as_ref().is_some_and(|m| m.on_air));
    off.truncate(limit.saturating_sub(on.len()).max(limit.div_ceil(3)));
    on.truncate(limit - off.len());
    on.extend(off);
    on
}

/// What the search found as stations, in its order: the directory's rows for
/// them, each carrying its `match`. Ones the directory no longer lists are left
/// out, and of two copies of one stream the better match stays.
fn listed(found: Vec<Found>, rows: &[Value]) -> Vec<Station> {
    let rows: HashMap<String, (Station, Vec<String>)> = rows
        .iter()
        .filter_map(|r| {
            let s = super::to_station(r)?;
            Some((s.uuid.clone()?, (s, tag_keys(r))))
        })
        .collect();
    super::dedupe(
        found
            .into_iter()
            .filter_map(|f| {
                let (station, keys) = rows.get(&f.uuid)?.clone();
                Some(Station { matched: Some(SongMatch { keys, ..f.matched }), ..station })
            })
            .collect(),
    )
}

/// All a directory row's tags by `tag_key`.
fn tag_keys(row: &Value) -> Vec<String> {
    row["tags"].as_str().unwrap_or("").split(',').map(super::suggest::tag_key).filter(|k| !k.is_empty()).collect()
}

/// What a song search's stations are on now, by uuid.
fn songs_now(found: &[Found]) -> impl Iterator<Item = (String, OnAirSong)> + '_ {
    found.iter().filter_map(|f| {
        let m = &f.matched;
        let song = if m.on_air { Some(OnAirSong { artist: m.artist.clone(), title: m.title.clone(), at: m.at }) } else { m.now.clone() };
        Some((f.uuid.clone(), song?))
    })
}

/// Stations by a song or artist they play, now or earlier this week (at most
/// `limit`, see `mix_matches`), as directory stations carrying `match`: the
/// ones on air first.
pub fn stations_playing(query: &str, limit: Option<usize>) -> Result<Vec<Station>, Failure> {
    let answer = get(&station_search_path(query, SONG_SEARCH_LIMIT))?;
    let now = now_ms();
    let found = station_matches(&answer, now);
    {
        // Every other list showing these stations knows what they play too.
        let mut cache = CACHE.lock().unwrap();
        for (uuid, song) in songs_now(&found) {
            cache.insert(uuid, (now, Some(song)));
        }
    }
    if found.is_empty() {
        return Ok(Vec::new());
    }
    let uuids: Vec<String> = found.iter().map(|f| f.uuid.clone()).collect();
    let rows = directory::rows_by_uuids(&uuids).map_err(|message| Failure { busy: false, missing: false, message })?;
    let stations = listed(found, &rows);
    Ok(match limit {
        Some(n) => mix_matches(stations, n),
        None => stations,
    })
}

// ---- On air: what the watched stations play now --------------------------

/// `/json/onair` is cached at the service for a minute.
pub const AIR_REFRESH_MS: i64 = 60 * 1000;

/// A row of the On air tab: a station, the song it is on, when that song
/// started, its rank among the most played, and all its tags by `tag_key`
/// (the station keeps three), for the genre filter.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AirEntry {
    pub station: Station,
    pub song: OnAirSong,
    pub since: Option<i64>,
    pub rank: Option<i64>,
    pub keys: Vec<String>,
    /// ISO 3166-1, upper case.
    pub country_code: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AirList {
    pub rows: Vec<AirEntry>,
    /// When it was loaded (unix ms).
    pub at: i64,
}

/// `/json/onair`'s answer as rows, in its order (the song that started last
/// first). Rows that can't be played or aren't a song are left out.
pub fn air_entries(answer: &Value, now: i64) -> Vec<AirEntry> {
    let mut seen = std::collections::HashSet::new();
    answer["stations"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let station = super::to_station(r)?;
            let uuid = station.uuid.clone()?;
            if seen.contains(&uuid) {
                return None;
            }
            let song = api_song(&r["now"], now, true)?;
            seen.insert(uuid);
            let since = r["now"]["since"]
                .as_str()
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(s.trim()).ok())
                .map(|d| d.timestamp_millis())
                .or(song.at);
            let keys = tag_keys(r);
            let code = trim(r["countrycode"].as_str().unwrap_or("")).to_uppercase();
            Some(AirEntry {
                station,
                song,
                since,
                rank: r["top_rank"].as_i64().filter(|n| *n > 0),
                keys,
                country_code: (!code.is_empty()).then_some(code),
            })
        })
        .collect()
}

static AIR: LazyLock<Mutex<AirList>> = LazyLock::new(|| Mutex::new(AirList::default()));

/// What the watched stations play now, loaded at most every
/// `AIR_REFRESH_MS` unless `force`. Every other list knows these songs too.
pub fn air(force: bool) -> Result<AirList, Failure> {
    {
        let kept = AIR.lock().unwrap();
        if !force && kept.at > 0 && now_ms() - kept.at < AIR_REFRESH_MS {
            return Ok(kept.clone());
        }
    }
    let answer = get("/json/onair")?;
    let now = now_ms();
    let mut rows = air_entries(&answer, now);
    // The answer has only the country's code; the directory's list names it.
    match directory::countries() {
        Ok(list) => {
            let names: HashMap<String, String> = list.into_iter().map(|c| (c.value.to_uppercase(), c.label)).collect();
            for e in &mut rows {
                if let Some(name) = e.country_code.as_ref().and_then(|c| names.get(c)) {
                    e.station.country = Some(name.clone());
                }
            }
        }
        Err(e) => log::error!("live radio: couldn't name the countries of the stations on air: {e}"),
    }
    {
        let mut cache = CACHE.lock().unwrap();
        for e in &rows {
            if let Some(u) = &e.station.uuid {
                cache.insert(u.clone(), (now, Some(e.song.clone())));
            }
        }
    }
    let list = AirList { rows, at: now };
    *AIR.lock().unwrap() = list.clone();
    Ok(list)
}

// ---- What a station played ------------------------------------------------

pub const HISTORY_PAGE: u32 = 50;

/// A page of what a station played, newest first.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    /// The station's directory uuid, when it is listed there.
    pub uuid: Option<String>,
    /// The service follows it all the time (keeps its playlist).
    pub followed: bool,
    pub plays: Vec<OnAirSong>,
    pub more: bool,
    /// Where the next page starts (the last play's start, as the service said it).
    pub before: Option<String>,
    /// For a station the service doesn't follow: what it is on now.
    pub now: Option<OnAirSong>,
}

pub fn history_path(uuid: &str, before: Option<&str>, limit: u32) -> String {
    let mut path = format!("/json/stations/{}/history?limit={limit}", urlencoding::encode(uuid));
    if let Some(b) = before.filter(|b| !b.is_empty()) {
        path.push_str(&format!("&before={}", urlencoding::encode(b)));
    }
    path
}

/// The service's history answer as a page.
pub fn history_page(uuid: &str, answer: &Value, limit: u32) -> History {
    let rows = answer["plays"].as_array().cloned().unwrap_or_default();
    History {
        uuid: Some(uuid.to_string()),
        followed: answer["monitored"].as_bool() != Some(false),
        plays: rows.iter().filter_map(|p| api_song(p, 0, false)).collect(),
        more: rows.len() == limit as usize,
        before: rows.last().map(|p| trim(p["started_at"].as_str().unwrap_or(""))).filter(|s| !s.is_empty()),
        now: None,
    }
}

/// The last `limit` songs the station `uuid` played, and whether the service
/// follows it. Nothing else is asked.
pub fn played(uuid: &str, limit: u32) -> Result<History, Failure> {
    Ok(history_page(uuid, &get(&history_path(uuid, None, limit))?, limit))
}

/// A page of what the station `uuid` played; for the first page of a station
/// the service doesn't follow, what it is on now (the service checks its
/// stream when nobody did lately).
pub fn history(uuid: &str, before: Option<&str>) -> Result<History, Failure> {
    let mut page = history_page(uuid, &get(&history_path(uuid, before, HISTORY_PAGE))?, HISTORY_PAGE);
    if before.is_none() && !page.followed {
        match get(&format!("/json/stations/{}/now", urlencoding::encode(uuid))) {
            Ok(answer) => page.now = api_song(&answer["now"], now_ms(), false),
            Err(e) => log::error!("live radio: couldn't ask what {uuid} is playing: {}", e.message),
        }
    }
    Ok(page)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: i64 = 1_796_119_200_000; // 2026-12-01T10:00:00Z

    #[test]
    fn a_song_is_an_artist_and_a_title_said_to_be_one() {
        let fresh = json!({ "is_song": true, "artist": " Daft Punk ", "title": "One More Time", "checked_at": "2026-12-01T09:50:00Z" });
        assert_eq!(api_song(&fresh, NOW, true).unwrap().at, Some(NOW - 10 * 60 * 1000));
        let stale = json!({ "is_song": true, "artist": "A", "title": "B", "checked_at": "2026-12-01T09:00:00Z" });
        assert!(api_song(&stale, NOW, true).is_none());
        assert!(api_song(&stale, NOW, false).is_some());
        assert!(api_song(&json!({ "is_song": false, "artist": "A", "title": "B" }), NOW, false).is_none());
        assert!(api_song(&json!({ "is_song": true, "artist": "", "title": "B" }), NOW, false).is_none());
    }

    #[test]
    fn the_now_answer_is_indexed_by_station() {
        let rows = json!([
            { "stationuuid": "a", "now": { "is_song": true, "artist": "A", "title": "T", "checked_at": "2026-12-01T09:59:00Z" } },
            { "stationuuid": "b", "now": { "is_song": false } },
            { "stationuuid": "", "now": { "is_song": true, "artist": "A", "title": "T", "checked_at": "2026-12-01T09:59:00Z" } }
        ]);
        let index = on_air_index(&rows, NOW);
        assert_eq!(index.len(), 1);
        assert_eq!(index["a"].title, "T");
    }

    fn found(uuid: &str, on_air: bool) -> Found {
        Found { uuid: uuid.into(), matched: SongMatch { artist: "A".into(), title: "T".into(), at: None, on_air, plays: 1, now: None, keys: Vec::new() } }
    }

    #[test]
    fn what_a_search_found_is_listed_in_its_order_with_every_tag() {
        let row = |uuid: &str, url: &str| json!({ "stationuuid": uuid, "name": uuid, "url": url, "tags": "pop,hits,80s,Classic-Rock" });
        // The directory answers in its own order; "copy" is the stream of "b", "gone" isn't listed.
        let rows = [row("copy", "https://s.example/b"), row("a", "https://s.example/a"), row("b", "http://s.example/b/")];
        let got = listed(vec![found("b", true), found("gone", true), found("copy", false), found("a", false)], &rows);
        assert_eq!(got.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["b", "a"]);
        assert_eq!(got[0].tags.len(), 3);
        assert_eq!(got[0].matched.as_ref().unwrap().keys, ["pop", "hits", "80s", "classic rock"]);
    }

    #[test]
    fn a_song_search_says_what_matched_and_what_is_on_now() {
        let song = |artist: &str, title: &str| json!({ "is_song": true, "artist": artist, "title": title, "checked_at": "2026-12-01T09:59:00Z" });
        let played = |title: &str| json!({ "is_song": true, "artist": "ABBA", "title": title, "started_at": "2026-12-01T08:00:00Z" });
        let answer = json!({ "stations": [
            { "stationuuid": "x", "on_air": true, "plays": 3, "last_played": played("SOS"), "now": song("ABBA", "Waterloo") },
            { "stationuuid": "y", "on_air": false, "plays": 2, "last_played": played("SOS"), "now": song("Blur", "Song 2") },
            { "stationuuid": "y", "on_air": false, "plays": 9, "last_played": played("Fernando"), "now": null },
            { "stationuuid": "z", "on_air": false, "plays": 1, "last_played": played("Fernando"), "now": null },
            { "stationuuid": "news", "on_air": false, "plays": 1, "last_played": played("Fernando"), "now": { "is_song": false, "title": "News" } },
            { "stationuuid": "no-play", "on_air": false, "plays": 0, "last_played": null, "now": song("Blur", "Song 2") },
            { "stationuuid": "", "on_air": true, "plays": 1, "now": song("ABBA", "Waterloo") }
        ]});
        let got = station_matches(&answer, NOW);
        let said: Vec<_> = got
            .iter()
            .map(|f| (f.uuid.as_str(), f.matched.on_air, f.matched.plays, f.matched.title.as_str(), f.matched.now.as_ref().map(|s| s.title.as_str())))
            .collect();
        assert_eq!(said, [
            ("x", true, 3, "Waterloo", None),
            ("y", false, 2, "SOS", Some("Song 2")),
            ("z", false, 1, "Fernando", None),
            ("news", false, 1, "Fernando", None),
        ]);
        assert_eq!(got[1].matched.at, Some(NOW - 2 * 60 * 60 * 1000));
        // What other lists learn: the song on now, never the one played earlier.
        let now: Vec<_> = songs_now(&got).map(|(u, s)| (u, s.title)).collect();
        assert_eq!(now, [("x".to_string(), "Waterloo".to_string()), ("y".to_string(), "Song 2".to_string())]);
        assert!(station_matches(&json!({}), NOW).is_empty());
    }

    #[test]
    fn a_short_list_keeps_room_for_earlier_plays() {
        let station = |id: String, on_air: bool| Station { matched: Some(found(&id, on_air).matched), id, ..Station::default() };
        let list = |on: usize, off: usize| -> Vec<Station> {
            (0..on).map(|i| station(format!("on{i}"), true)).chain((0..off).map(|i| station(format!("off{i}"), false))).collect()
        };
        let got = |on, off, limit| mix_matches(list(on, off), limit).into_iter().map(|s| s.id).collect::<Vec<_>>();
        assert_eq!(got(9, 9, 5), ["on0", "on1", "on2", "off0", "off1"]);
        assert_eq!(got(9, 1, 5), ["on0", "on1", "on2", "on3", "off0"]);
        assert_eq!(got(1, 9, 5), ["on0", "off0", "off1", "off2", "off3"]);
        assert_eq!(got(9, 0, 5).len(), 5);
        assert_eq!(got(1, 1, 5), ["on0", "off0"]);
        assert!(got(3, 3, 0).is_empty());
    }

    #[test]
    fn a_song_query_needs_two_letters() {
        assert!(song_query_ok("ab"));
        assert!(song_query_ok("Μά"));
        assert!(!song_query_ok(" a - "));
        assert_eq!(station_search_path(" daft  punk ", 100), "/json/search/stations?q=daft%20punk&limit=100");
    }

    #[test]
    fn on_air_rows_are_songs_only_with_every_tag() {
        let row = |n: u32, artist: &str, title: &str, tags: &str, song: bool| json!({
            "stationuuid": format!("uuid-{n}"), "name": format!("Station {n}"), "url": format!("https://s.example/{n}"),
            "countrycode": "gr", "tags": tags, "codec": "MP3", "bitrate": 128, "top_rank": n,
            "now": { "artist": artist, "title": title, "is_song": song, "since": "2026-12-01T09:58:00Z", "checked_at": "2026-12-01T09:59:00Z" }
        });
        let answer = json!({ "stations": [
            row(3, "Daft Punk", "One More Time", "electronic,house,dance,french", true),
            row(1, "Beyoncé", "Halo", "pop,Classic-Rock", true),
            row(4, "", "Station 4", "jazz", false),
            row(3, "Daft Punk", "One More Time", "electronic", true)
        ]});
        let rows = air_entries(&answer, NOW);
        assert_eq!(rows.iter().map(|e| e.station.id.as_str()).collect::<Vec<_>>(), ["uuid-3", "uuid-1"]);
        assert_eq!(rows[0].keys, ["electronic", "house", "dance", "french"]);
        assert_eq!(rows[0].station.tags.len(), 3);
        assert_eq!(rows[1].keys, ["pop", "classic rock"]);
        assert_eq!(rows[1].country_code.as_deref(), Some("GR"));
        assert_eq!(rows[1].rank, Some(1));
        assert_eq!(rows[0].since, Some(NOW - 2 * 60 * 1000));
        assert_eq!(rows[0].song.at, Some(NOW - 60 * 1000));
    }

    #[test]
    fn a_history_page_says_where_the_next_starts() {
        assert_eq!(history_path("u 1", None, 50), "/json/stations/u%201/history?limit=50");
        assert_eq!(history_path("u", Some("2026-12-01T09:00:00Z"), 2), "/json/stations/u/history?limit=2&before=2026-12-01T09%3A00%3A00Z");
        let answer = json!({ "monitored": true, "plays": [
            { "is_song": true, "artist": "A", "title": "One", "started_at": "2026-12-01T09:02:00Z" },
            { "is_song": false, "artist": "", "title": "News", "started_at": "2026-12-01T09:00:00Z" }
        ]});
        let page = history_page("u", &answer, 2);
        assert!(page.followed && page.more);
        assert_eq!(page.plays.len(), 1);
        assert_eq!(page.before.as_deref(), Some("2026-12-01T09:00:00Z"));
        let unfollowed = history_page("u", &json!({ "monitored": false, "plays": [] }), 50);
        assert!(!unfollowed.followed && !unfollowed.more && unfollowed.before.is_none());
    }
}
