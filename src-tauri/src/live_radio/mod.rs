// Ported from the Live Radio plugin (outcast1000/viboplr-live-radio index.js
// @ da8b84c, v0.7.0) into the core (#11); the desktop keeps the plugin. Cut:
// the plugin's own view (the app draws native screens: src/liveRadio/), its
// assistant tools (mobile has no assistant) and its desktop dialog switch.
//! Live radio: internet stations from the Radio Browser directory
//! (`directory`), what they play now from the Viboplr Radio service
//! (`on_air`), whether a stream title is a song (`classify`), suggestions
//! from the library's genres (`suggest`), the user's favorites, recent
//! stations and songs heard (`store`), the favorites' order, names and notes
//! (`favorites`), the last songs before the one on the air, for Now Playing
//! (`earlier`), a station opened from a link or a file (`opened`, `station_file`), how long each station was listened to (`listening`), the one-time move
//! from the plugin's storage (`migrate`), and the songs heard recorded from
//! the player's own events (`heard`), so they are kept with the screen off.
//!
//! A station plays as a queue entry with `live` (`queue::queue_play_stations`).
//! Formatting what a row says (listeners, "Offline since", times) is the
//! webview's: it knows the phone's clock and language.

// Only the playback service asks: Android's own way in.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub mod classify;
pub mod commands;
pub mod directory;
pub mod earlier;
pub mod heard;
pub mod favorites;
pub mod listening;
pub mod migrate;
pub mod on_air;
// What Android opens the app with: only its own way in hands anything over.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub mod opened;
pub mod playlist;
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub mod station_file;
pub mod store;
pub mod suggest;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// The owner of the favorites among saved items, and of the old plugin's
/// storage: the Live Radio plugin's id, kept so favorites still sync with
/// the desktop's plugin through the Community plugin.
pub const OWNER: &str = "live-radio";
/// The saved items collection of favorite stations.
pub const FAVORITES: &str = "favorites";

/// Radio Browser asks every client for "AppName/version".
pub fn user_agent() -> String {
    format!("ViboMobile/{}", env!("CARGO_PKG_VERSION"))
}

/// What a search by song found a station playing.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SongMatch {
    pub artist: String,
    pub title: String,
    /// When it was checked or started (unix ms).
    pub at: Option<i64>,
    /// Playing it now, rather than earlier this week.
    pub on_air: bool,
    /// Matching plays this week.
    pub plays: u32,
    /// For a station that played it earlier: what it is on now, if known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now: Option<on_air::OnAirSong>,
    /// All the station's tags by `tag_key` (it keeps three), for the genre filter.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keys: Vec<String>,
}

/// A station: the plugin's shape, field for field, since favorites are kept
/// as the plugin kept them (saved items another device's plugin reads).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Station {
    /// The directory's uuid, or the stream address for a station of the user's own.
    pub id: String,
    #[serde(default)]
    pub uuid: Option<String>,
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub image: Option<String>,
    /// The station's own website, as the directory gives it. Another device's
    /// may be anything: it is checked again before it is opened.
    #[serde(default, deserialize_with = "text_or_none")]
    pub homepage: Option<String>,
    #[serde(default)]
    pub country: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub codec: Option<String>,
    #[serde(default)]
    pub bitrate: Option<i64>,
    /// The name is the one the user typed: a refresh keeps it.
    #[serde(default, skip_serializing_if = "is_false")]
    pub own_name: bool,
    /// When it was starred (unix ms): its place among the favorites, until
    /// the user moves it (`rank`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added_at: Option<i64>,
    /// A favorite's place once the user moved it (`favorites::position`).
    #[serde(default, deserialize_with = "number_or_none", skip_serializing_if = "Option::is_none")]
    pub rank: Option<f64>,
    /// The user's note on a favorite (`favorites::clean_note`).
    #[serde(default, deserialize_with = "text_or_none", skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Addresses a directory refresh replaced, which a queue entry may still play.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub former_urls: Vec<String>,
    // What changes daily: never saved (`kept`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub listeners_today: Option<i64>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub offline: bool,
    /// When its stream last passed the directory's check (unix ms).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worked_at: Option<i64>,
    #[serde(default, rename = "match", skip_serializing_if = "Option::is_none")]
    pub matched: Option<SongMatch>,
    /// Fields a newer plugin on another device wrote: kept as they are.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

fn is_false(b: &bool) -> bool {
    !*b
}

/// Another device's `rank` that isn't a number counts as none, as in the
/// plugin, and so does a note or a website that isn't text, rather than making the whole favorite unreadable.
fn number_or_none<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<f64>, D::Error> {
    Ok(Value::deserialize(d)?.as_f64())
}

fn text_or_none<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Ok(Value::deserialize(d)?.as_str().map(String::from))
}

/// A number as JavaScript writes it: `1024`, `0.00001`, `1e-7`, where serde
/// writes `1024.0` and `1e-5`.
pub fn js_number(n: f64) -> String {
    if n == 0.0 || !n.is_finite() {
        return if n == 0.0 { "0" } else { "null" }.to_string();
    }
    // Rust's shortest digits that read back the same, as JavaScript's.
    let sci = format!("{:e}", n.abs());
    let (mantissa, exponent) = sci.split_once('e').unwrap_or((&sci, "0"));
    let digits = mantissa.replace('.', "");
    let exponent: i32 = exponent.parse().unwrap_or(0);
    // Where the point goes, counted from the first digit.
    let point = exponent + 1;
    let len = digits.len() as i32;
    let body = if (len..=21).contains(&point) {
        format!("{digits}{}", "0".repeat((point - len) as usize))
    } else if (1..=21).contains(&point) {
        format!("{}.{}", &digits[..point as usize], &digits[point as usize..])
    } else if (-5..=0).contains(&point) {
        format!("0.{}{digits}", "0".repeat(-point as usize))
    } else {
        let sign = if exponent < 0 { '-' } else { '+' };
        let rest = if len > 1 { format!(".{}", &digits[1..]) } else { String::new() };
        format!("{}{rest}e{sign}{}", &digits[..1], exponent.abs())
    };
    if n < 0.0 { format!("-{body}") } else { body }
}

/// Compact JSON with its fractions as JavaScript writes them.
struct JsFormatter;

impl serde_json::ser::Formatter for JsFormatter {
    fn write_f64<W: ?Sized + std::io::Write>(&mut self, writer: &mut W, value: f64) -> std::io::Result<()> {
        writer.write_all(js_number(value).as_bytes())
    }
}

/// Whitespace runs as one space, trimmed (the plugin's `trim`).
pub fn trim(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The plugin's `isHttp`: an http(s) address with a host.
pub fn is_http(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    let rest = lower.strip_prefix("https://").or_else(|| lower.strip_prefix("http://"));
    rest.is_some_and(|r| r.chars().next().is_some_and(|c| !c.is_whitespace() && c != '/'))
}

fn text(v: &Value) -> String {
    match v {
        Value::String(s) => trim(s),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

fn filled(s: String) -> Option<String> {
    (!s.is_empty()).then_some(s)
}

/// People who started a station through Radio Browser in the last 24 hours:
/// `clickcount` covers 48 hours and `clicktrend` is the last 24 minus the 24
/// before, so the last day is (count + trend) / 2.
pub fn listeners_today(count: Option<f64>, trend: Option<f64>) -> Option<i64> {
    let (count, trend) = (count?, trend?);
    if count <= 0.0 {
        return None;
    }
    let n = ((count + trend) / 2.0).round().clamp(0.0, count) as i64;
    (n > 0).then_some(n)
}

/// A Radio Browser row as a station, or None when it can't be played.
pub fn to_station(row: &Value) -> Option<Station> {
    let url = filled(text(&row["url_resolved"])).unwrap_or_else(|| text(&row["url"]));
    let name = text(&row["name"]);
    if name.is_empty() || !is_http(&url) {
        return None;
    }
    let uuid = filled(text(&row["stationuuid"]));
    let favicon = text(&row["favicon"]);
    let homepage = text(&row["homepage"]);
    let codec = text(&row["codec"]);
    let tags: Vec<String> = text(&row["tags"]).split(',').map(trim).filter(|t| !t.is_empty()).take(3).collect();
    let worked_at = chrono::DateTime::parse_from_rfc3339(&text(&row["lastcheckoktime_iso8601"]))
        .ok()
        .map(|d| d.timestamp_millis());
    Some(Station {
        id: uuid.clone().unwrap_or_else(|| url.clone()),
        uuid,
        name,
        url,
        image: is_http(&favicon).then_some(favicon),
        homepage: is_http(&homepage).then_some(homepage),
        country: filled(text(&row["country"])),
        tags,
        codec: (!codec.is_empty() && !codec.eq_ignore_ascii_case("unknown")).then_some(codec),
        bitrate: row["bitrate"].as_i64().filter(|b| *b > 0),
        listeners_today: listeners_today(row["clickcount"].as_f64(), row["clicktrend"].as_f64()),
        // Radio Browser tests each stream from several countries; this is
        // their majority verdict.
        offline: row["lastcheckok"].as_i64() == Some(0),
        worked_at,
        ..Station::default()
    })
}

/// The key two rows of one stream share: the directory holds many copies.
fn url_key(url: &str) -> String {
    let lower = url.to_lowercase();
    let bare = lower.strip_prefix("https://").or_else(|| lower.strip_prefix("http://")).unwrap_or(&lower);
    bare.trim_end_matches('/').to_string()
}

/// One station per stream address, the first kept.
pub fn dedupe(stations: Vec<Station>) -> Vec<Station> {
    let mut seen = std::collections::HashSet::new();
    stations.into_iter().filter(|s| seen.insert(url_key(&s.url))).collect()
}

/// A directory answer (a list of rows) as stations, one per address.
pub fn to_stations(rows: &Value) -> Vec<Station> {
    dedupe(rows.as_array().map(|a| a.iter().filter_map(to_station).collect()).unwrap_or_default())
}

impl Station {
    /// A station known only by its address (the user's own, or one the queue
    /// plays that is in none of the lists).
    pub fn at(url: &str, name: Option<&str>, image: Option<&str>) -> Station {
        let name = name.map(trim).filter(|n| !n.is_empty()).unwrap_or_else(|| url.to_string());
        Station {
            id: url.to_string(),
            name,
            url: url.to_string(),
            image: image.map(trim).filter(|i| is_http(i)),
            ..Station::default()
        }
    }

    /// Every address it is known by: its own, then the ones it moved from.
    pub fn urls(&self) -> Vec<&str> {
        std::iter::once(self.url.as_str()).chain(self.former_urls.iter().map(String::as_str)).collect()
    }

    /// One station: the same id, or an address in common.
    pub fn same(&self, other: &Station) -> bool {
        self.id == other.id || other.urls().iter().any(|u| self.urls().contains(u))
    }

    /// Without what changes daily: what favorites and recents keep.
    pub fn kept(&self) -> Station {
        Station { listeners_today: None, offline: false, worked_at: None, matched: None, ..self.clone() }
    }

    /// A favorite as a saved item's value: what `kept` keeps, its keys in one
    /// order and its numbers as JavaScript writes them (the plugin's
    /// `savedValue`, as the desktop stores it), so an unchanged station is
    /// never written, and sent to the other devices, again.
    pub fn saved_value(&self) -> String {
        let value = serde_json::to_value(self.kept()).unwrap_or(Value::Null);
        let sorted: std::collections::BTreeMap<String, Value> =
            value.as_object().map(|m| m.clone().into_iter().collect()).unwrap_or_default();
        let mut out = Vec::new();
        if let Err(e) = sorted.serialize(&mut serde_json::Serializer::with_formatter(&mut out, JsFormatter)) {
            log::error!("live radio: writing the favorite {} as JSON failed: {e}", self.id);
        }
        String::from_utf8(out).unwrap_or_default()
    }

    /// A playable station read back from JSON, or None.
    pub fn from_json(value: &str) -> Option<Station> {
        let s: Station = serde_json::from_str(value).ok()?;
        (is_http(&s.url) && !s.name.trim().is_empty()).then_some(s)
    }
}

/// Unix ms now.
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_directory_row_keeps_what_plays_and_drops_what_cant() {
        let row = json!({
            "stationuuid": "u1", "name": "  FIP \n Jazz ", "url": "http://a", "url_resolved": "https://icecast.fip/jazz",
            "favicon": "https://fip/logo.png", "homepage": " https://www.fip.fr/ ", "country": "France", "tags": "jazz, smooth jazz,,bebop,swing",
            "codec": "AAC", "bitrate": 128, "clickcount": 100, "clicktrend": -20, "lastcheckok": 1,
            "lastcheckoktime_iso8601": "2026-12-01T10:00:00Z"
        });
        let s = to_station(&row).unwrap();
        assert_eq!((s.id.as_str(), s.name.as_str(), s.url.as_str()), ("u1", "FIP Jazz", "https://icecast.fip/jazz"));
        assert_eq!(s.homepage.as_deref(), Some("https://www.fip.fr/"));
        assert_eq!(s.tags, ["jazz", "smooth jazz", "bebop"]);
        assert_eq!((s.codec.as_deref(), s.bitrate, s.listeners_today, s.offline), (Some("AAC"), Some(128), Some(40), false));
        assert_eq!(s.worked_at, Some(1_796_119_200_000));
        assert!(to_station(&json!({ "name": "x", "url": "ftp://x" })).is_none());
        assert!(to_station(&json!({ "name": "", "url": "http://x" })).is_none());
        let bare = to_station(&json!({ "name": "x", "url": "http://x", "codec": "UNKNOWN", "favicon": "nope", "bitrate": 0 })).unwrap();
        assert_eq!((bare.id.as_str(), bare.codec, bare.image, bare.bitrate), ("http://x", None, None, None));
        for odd in [json!(null), json!(""), json!("www.fip.fr"), json!("javascript:alert(1)"), json!("intent://x"), json!(7)] {
            assert_eq!(to_station(&json!({ "name": "x", "url": "http://x", "homepage": odd })).unwrap().homepage, None, "{odd}");
        }
    }

    #[test]
    fn listeners_today_is_the_last_day_of_two() {
        assert_eq!(listeners_today(Some(100.0), Some(20.0)), Some(60));
        assert_eq!(listeners_today(Some(10.0), Some(-30.0)), None);
        assert_eq!(listeners_today(Some(10.0), Some(50.0)), Some(10));
        assert_eq!(listeners_today(Some(0.0), Some(5.0)), None);
        assert_eq!(listeners_today(Some(5.0), None), None);
    }

    #[test]
    fn copies_of_one_stream_are_one_station() {
        let a = Station::at("https://Radio.example/live/", Some("A"), None);
        let b = Station::at("http://radio.example/live", Some("B"), None);
        let c = Station::at("https://other", Some("C"), None);
        let names: Vec<_> = dedupe(vec![a, b, c]).into_iter().map(|s| s.name).collect();
        assert_eq!(names, ["A", "C"]);
    }

    #[test]
    fn a_station_that_moved_is_still_known_at_its_old_address() {
        let moved = Station { id: "u".into(), url: "https://new".into(), former_urls: vec!["https://old".into()], ..Station::default() };
        assert!(moved.same(&Station::at("https://old", None, None)));
        assert!(!moved.same(&Station::at("https://else", None, None)));
    }

    #[test]
    fn the_saved_value_is_the_plugins_sorted_and_without_todays_fields() {
        let s = Station {
            listeners_today: Some(4),
            offline: true,
            added_at: Some(5),
            own_name: true,
            ..Station::at("https://x", Some("X"), None)
        };
        assert_eq!(
            s.saved_value(),
            r#"{"addedAt":5,"bitrate":null,"codec":null,"country":null,"homepage":null,"id":"https://x","image":null,"name":"X","ownName":true,"tags":[],"url":"https://x","uuid":null}"#
        );
        // What another device's newer plugin added rides along.
        let read = Station::from_json(r#"{"id":"a","name":"A","url":"https://a","votes":3}"#).unwrap();
        assert!(read.saved_value().contains(r#""votes":3"#));
        assert!(Station::from_json(r#"{"id":"a","name":"A","url":"nope"}"#).is_none());
    }

    #[test]
    fn a_favorites_numbers_are_written_as_javascript_writes_them() {
        // Each as `JSON.stringify` gives it.
        for (n, js) in [
            (1024.0, "1024"),
            (0.0, "0"),
            (-0.0, "0"),
            (-1024.0, "-1024"),
            (1_796_119_200_000.5, "1796119200000.5"),
            (1536.25, "1536.25"),
            (0.5, "0.5"),
            (0.00001, "0.00001"),
            (1024.0 / (1u64 << 30) as f64, "9.5367431640625e-7"),
            (1e-7, "1e-7"),
            (1e20, "100000000000000000000"),
            (1e21, "1e+21"),
            (1.5e21, "1.5e+21"),
            (0.1 + 0.2, "0.30000000000000004"),
        ] {
            assert_eq!(js_number(n), js);
        }
    }

    #[test]
    fn a_favorite_the_desktop_wrote_is_written_back_the_same() {
        for rank in ["1024", "1536.5", "-1024", "0.00001", "9.5367431640625e-7", "1796119200000.0002", "256.00000000000006", "0.30000000000000004"] {
            let desktop = format!(
                r#"{{"addedAt":5,"bitrate":128,"codec":"MP3","country":null,"homepage":null,"id":"u","image":null,"name":"X","note":"a\nb — \"c\"","ownName":true,"rank":{rank},"tags":["jazz"],"url":"https://x","uuid":"u","votes":0.5}}"#
            );
            let s = Station::from_json(&desktop).unwrap();
            assert_eq!(s.note.as_deref(), Some("a\nb — \"c\""));
            assert!(!s.extra.contains_key("rank"));
            assert_eq!(s.saved_value(), desktop);
        }
        // With a website: a field of its own, written once.
        let desktop = r#"{"addedAt":5,"bitrate":128,"codec":"MP3","country":"France","homepage":"https://www.fip.fr/","id":"u","image":null,"name":"X","tags":["jazz"],"url":"https://x","uuid":"u"}"#;
        let s = Station::from_json(desktop).unwrap();
        assert_eq!(s.homepage.as_deref(), Some("https://www.fip.fr/"));
        assert!(s.extra.is_empty());
        assert_eq!(s.saved_value(), desktop);
        assert_eq!(serde_json::to_string(&s).unwrap().matches("homepage").count(), 1);
        // Never moved, no note: neither is written.
        assert!(!Station::at("https://x", None, None).saved_value().contains("rank"));
        // A rank, note or website of another kind is none, and the station is still read.
        let odd = Station::from_json(r#"{"id":"a","name":"A","url":"https://a","rank":"first","note":7,"homepage":{"a":1}}"#).unwrap();
        assert_eq!((odd.rank, odd.note, odd.homepage), (None, None, None));
    }
}
