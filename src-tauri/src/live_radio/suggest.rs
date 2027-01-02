//! Suggestions: stations in the genres the user's library is tagged with
//! most (and the genres of the stations they play), and the directory's most
//! played today, in their country when Discover has one.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use serde::Serialize;
use serde_json::Value;

use crate::db::Database;
use crate::models::Tag;

use super::{directory, now_ms, store, to_stations, trim, Station};

/// This many of the user's tags, this many stations under each, and this
/// many popular ones.
pub const SUGGEST_TAGS: usize = 4;
pub const SUGGEST_PER_TAG: usize = 5;
pub const SUGGEST_POPULAR: usize = 8;
/// A tag counts only with at least this many working stations under it.
const SUGGEST_MIN_STATIONS: i64 = 10;
const DIRECTORY_TAGS: u32 = 3000;
/// Most suggestions kept for Home's shelf.
pub const MAX_SHELF: usize = 20;

/// Tags that say nothing about what a station plays.
const VAGUE_TAGS: &[&str] = &[
    "music", "radio", "fm", "am", "online", "internet", "web", "live", "seen live", "favorites", "favourites", "favorite",
    "favourite", "love", "awesome", "all", "various", "various artists", "unknown", "other", "misc", "hits", "top", "top 40",
    "mix", "variety", "station", "stations",
];

/// A tag as the directory and a library can both spell it: "Hip-Hop",
/// "hip_hop" and "hip hop" are one, and so are "Drum & Bass" and
/// "drum and bass".
pub fn tag_key(name: &str) -> String {
    let lower = trim(name).to_lowercase().replace('&', " and ");
    let dashed: String = lower.chars().map(|c| if matches!(c, '-' | '_' | '/') { ' ' } else { c }).collect();
    trim(&dashed)
}

/// A directory tag: its most used spelling and its station count.
#[derive(Debug, Clone, PartialEq)]
pub struct DirectoryTag {
    pub name: String,
    pub stations: i64,
}

/// The directory's tags by `tag_key`. Vague and rarely used ones are left out.
pub fn directory_tag_index(rows: &Value) -> HashMap<String, DirectoryTag> {
    let mut index: HashMap<String, DirectoryTag> = HashMap::new();
    for r in rows.as_array().into_iter().flatten() {
        let name = trim(r["name"].as_str().unwrap_or(""));
        let count = r["stationcount"].as_i64().unwrap_or(0);
        let key = tag_key(&name);
        if key.is_empty() || count < SUGGEST_MIN_STATIONS || VAGUE_TAGS.contains(&key.as_str()) {
            continue;
        }
        if index.get(&key).is_none_or(|t| t.stations < count) {
            index.insert(key, DirectoryTag { name, stations: count });
        }
    }
    index
}

/// A genre the user seems to like, and why.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Taste {
    pub tag: String,
    pub label: String,
    pub why: String,
}

/// What the user likes, as directory tags, strongest first.
///
/// - a library tag weighs by its share of tagged tracks (the most used one
///   counts 1), and one they liked counts 1 more;
/// - their favorite stations' tags weigh by the share of favorites carrying
///   them, recently played ones half that.
///
/// A tag they disliked is never suggested.
pub fn taste_tags(library: &[Tag], favorites: &[Station], recents: &[Station], index: &HashMap<String, DirectoryTag>, max: usize) -> Vec<Taste> {
    struct Score {
        tag: String,
        score: f64,
        library: i64,
    }
    let disliked: std::collections::HashSet<String> = library.iter().filter(|t| t.liked == -1).map(|t| tag_key(&t.name)).collect();
    // Measured against the most used tag that could be suggested: a vague
    // "music" on every track would otherwise make every real genre look small.
    let top = library
        .iter()
        .filter(|t| index.contains_key(&tag_key(&t.name)) && !disliked.contains(&tag_key(&t.name)))
        .map(|t| t.track_count)
        .max()
        .unwrap_or(0);
    let mut scores: HashMap<String, Score> = HashMap::new();
    let mut add = |name: &str, score: f64, library: Option<i64>| {
        let key = tag_key(name);
        let Some(hit) = index.get(&key) else { return };
        if score <= 0.0 {
            return;
        }
        let s = scores.entry(key).or_insert_with(|| Score { tag: hit.name.clone(), score: 0.0, library: 0 });
        s.score += score;
        if let Some(n) = library {
            s.library = s.library.max(n);
        }
    };
    for t in library {
        if disliked.contains(&tag_key(&t.name)) {
            continue;
        }
        let share = if top > 0 { t.track_count as f64 / top as f64 } else { 0.0 };
        add(&t.name, share + if t.liked == 1 { 1.0 } else { 0.0 }, Some(t.track_count));
    }
    for (list, weight) in [(favorites, 1.0), (recents, 0.5)] {
        for st in list {
            for t in &st.tags {
                if !disliked.contains(&tag_key(t)) {
                    add(t, weight / list.len() as f64, None);
                }
            }
        }
    }
    let mut all: Vec<(String, Score)> = scores.into_iter().collect();
    all.sort_by(|(ka, a), (kb, b)| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal).then_with(|| ka.cmp(kb)));
    all.into_iter()
        .take(max)
        .map(|(_, s)| {
            let why = if s.library > 0 {
                format!("{} {} in your library", s.library, if s.library == 1 { "track" } else { "tracks" })
            } else {
                "Like stations you play".to_string()
            };
            let mut chars = s.tag.chars();
            let label = chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default();
            Taste { tag: s.tag, label, why }
        })
        .collect()
}

#[derive(Debug, Clone, Serialize)]
pub struct Group {
    #[serde(flatten)]
    pub taste: Taste,
    pub stations: Vec<Station>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Suggestions {
    /// "For you", by genre.
    pub groups: Vec<Group>,
    pub popular: Vec<Station>,
    /// "Popular today" or "Popular in Greece".
    pub popular_label: String,
    /// When they were fetched (unix ms).
    pub at: i64,
}

static CACHE: LazyLock<Mutex<Option<Suggestions>>> = LazyLock::new(|| Mutex::new(None));
static TAG_INDEX: LazyLock<Mutex<Option<HashMap<String, DirectoryTag>>>> = LazyLock::new(|| Mutex::new(None));
/// One fetch at a time: a second caller waits for the first's answer.
static FETCHING: Mutex<()> = Mutex::new(());

fn directory_tags() -> Result<HashMap<String, DirectoryTag>, String> {
    if let Some(index) = TAG_INDEX.lock().unwrap().clone() {
        return Ok(index);
    }
    let index = directory_tag_index(&directory::get(&format!(
        "/json/tags?order=stationcount&reverse=true&hidebroken=true&limit={DIRECTORY_TAGS}"
    ))?);
    *TAG_INDEX.lock().unwrap() = Some(index.clone());
    Ok(index)
}

/// The suggestions, fetched at most once per `REFRESH_MS` unless `force`.
/// The Home shelf's picks are kept as they change.
pub fn suggestions(db: &Database, force: bool) -> Result<Suggestions, String> {
    let fresh = |s: &Suggestions| now_ms() - s.at < store::REFRESH_MS;
    if !force {
        if let Some(s) = CACHE.lock().unwrap().clone().filter(fresh) {
            return Ok(s);
        }
    }
    let _one = FETCHING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(s) = CACHE.lock().unwrap().clone().filter(|s| fresh(s) && (!force || now_ms() - s.at < 2000)) {
        return Ok(s);
    }
    let s = fetch(db)?;
    let picks: Vec<Station> = pick(&s, &store::favorites(db)?, &store::recents(db)?, MAX_SHELF).iter().map(Station::kept).collect();
    if let Err(e) = serde_json::to_string(&picks).map_err(|e| e.to_string()).and_then(|j| store::set_setting(db, store::SHELF_PICKS, &j)) {
        log::error!("live radio: keeping the shelf's suggestions failed: {e}");
    }
    *CACHE.lock().unwrap() = Some(s.clone());
    Ok(s)
}

/// Forget the suggestions (the country changed: "Popular in …" follows it).
pub fn forget() {
    *CACHE.lock().unwrap() = None;
}

fn fetch(db: &Database) -> Result<Suggestions, String> {
    let country = store::setting(db, store::COUNTRY)?.unwrap_or_default();
    let popular_path = format!(
        "/json/stations/search?limit={}&hidebroken=true&order=clickcount&reverse=true{}",
        SUGGEST_POPULAR * 3,
        if country.is_empty() { String::new() } else { format!("&countrycode={}", urlencoding::encode(&country)) }
    );
    let library = db.get_tags(None, None).unwrap_or_else(|e| {
        log::error!("live radio: couldn't read the library's tags: {e}");
        Vec::new()
    });
    let favorites = store::favorites(db)?;
    let recents = store::recents(db)?;
    let (popular, groups) = std::thread::scope(|s| {
        let popular = s.spawn(|| directory::get(&popular_path));
        let tastes = match directory_tags() {
            Ok(index) => taste_tags(&library, &favorites, &recents, &index, SUGGEST_TAGS),
            Err(e) => {
                log::error!("live radio: couldn't work out stations for you: {e}");
                Vec::new()
            }
        };
        let groups: Vec<Group> = tastes
            .into_iter()
            .map(|t| {
                s.spawn(move || {
                    let path = format!(
                        "/json/stations/search?limit={}&hidebroken=true&order=clickcount&reverse=true&tagExact=true&tag={}",
                        SUGGEST_PER_TAG * 4,
                        urlencoding::encode(&t.tag)
                    );
                    match directory::get(&path) {
                        Ok(rows) => Group { taste: t, stations: to_stations(&rows) },
                        Err(e) => {
                            log::error!("live radio: couldn't load {} stations: {e}", t.tag);
                            Group { taste: t, stations: Vec::new() }
                        }
                    }
                })
            })
            .collect::<Vec<_>>()
            .into_iter()
            .filter_map(|h| h.join().ok())
            .filter(|g| !g.stations.is_empty())
            .collect();
        let popular = popular.join().unwrap_or_else(|_| Err("the popular stations' request stopped".into()));
        (popular, groups)
    });
    let popular = match popular {
        Ok(rows) => to_stations(&rows),
        Err(e) if groups.is_empty() => return Err(e),
        Err(e) => {
            log::error!("live radio: couldn't load popular stations: {e}");
            Vec::new()
        }
    };
    let popular_label = if country.is_empty() {
        "Popular today".to_string()
    } else {
        let name = directory::countries()
            .ok()
            .and_then(|list| list.into_iter().find(|c| c.value == country).map(|c| c.label))
            .unwrap_or_else(|| country.clone());
        format!("Popular in {name}")
    };
    Ok(Suggestions { groups, popular, popular_label, at: now_ms() })
}

/// Suggestions in Home's order (For you, then Popular), without the user's
/// own stations or repeats.
pub fn pick(s: &Suggestions, favorites: &[Station], recents: &[Station], max: usize) -> Vec<Station> {
    let mut shown: Vec<Station> = favorites.iter().chain(recents).cloned().collect();
    let mut picked = Vec::new();
    let mut take = |list: &[Station], per: usize, picked: &mut Vec<Station>| {
        let mut n = 0;
        for st in list {
            if picked.len() < max && n < per && !shown.iter().any(|x| x.same(st)) {
                picked.push(st.clone());
                shown.push(st.clone());
                n += 1;
            }
        }
    };
    for g in &s.groups {
        take(&g.stations, SUGGEST_PER_TAG, &mut picked);
    }
    take(&s.popular, SUGGEST_POPULAR, &mut picked);
    picked
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tag(name: &str, count: i64, liked: i32) -> Tag {
        Tag { id: 0, name: name.into(), track_count: count, liked }
    }

    fn index() -> HashMap<String, DirectoryTag> {
        directory_tag_index(&json!([
            { "name": "jazz", "stationcount": 900 },
            { "name": "Jazz", "stationcount": 50 },
            { "name": "hip hop", "stationcount": 400 },
            { "name": "drum and bass", "stationcount": 80 },
            { "name": "rock", "stationcount": 2000 },
            { "name": "music", "stationcount": 9000 },
            { "name": "tiny", "stationcount": 3 }
        ]))
    }

    #[test]
    fn tags_are_one_however_they_are_spelled() {
        assert_eq!(tag_key(" Hip-Hop "), "hip hop");
        assert_eq!(tag_key("hip_hop"), "hip hop");
        assert_eq!(tag_key("Drum & Bass"), "drum and bass");
        let ix = index();
        assert_eq!(ix["jazz"], DirectoryTag { name: "jazz".into(), stations: 900 });
        assert!(!ix.contains_key("music"));
        assert!(!ix.contains_key("tiny"));
    }

    #[test]
    fn the_library_and_the_stations_played_say_what_is_liked() {
        let library = [tag("Hip-Hop", 100, 0), tag("Jazz", 50, 1), tag("Rock", 300, -1), tag("Music", 1000, 0)];
        let fav = Station { tags: vec!["Drum & Bass".into()], ..Station::default() };
        let got = taste_tags(&library, &[fav], &[], &index(), 4);
        let tags: Vec<_> = got.iter().map(|t| (t.tag.as_str(), t.why.as_str())).collect();
        // Jazz: 0.5 + 1 (liked); hip hop: 1; drum and bass: 1 (a favorite); rock: disliked.
        assert_eq!(tags, [("jazz", "50 tracks in your library"), ("drum and bass", "Like stations you play"), ("hip hop", "100 tracks in your library")]);
        assert_eq!(got[0].label, "Jazz");
    }

    #[test]
    fn the_shelf_picks_leave_out_the_users_own_and_repeats() {
        let st = |id: &str| Station { id: id.into(), url: format!("https://{id}"), ..Station::default() };
        let s = Suggestions {
            groups: vec![Group { taste: Taste { tag: "jazz".into(), label: "Jazz".into(), why: String::new() }, stations: vec![st("a"), st("b"), st("c")] }],
            popular: vec![st("c"), st("d")],
            popular_label: String::new(),
            at: 0,
        };
        let ids: Vec<_> = pick(&s, &[st("a")], &[], 20).into_iter().map(|s| s.id).collect();
        assert_eq!(ids, ["b", "c", "d"]);
        assert_eq!(pick(&s, &[], &[], 2).len(), 2);
    }
}
