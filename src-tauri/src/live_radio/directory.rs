//! The Radio Browser directory (radio-browser.info): a community list of
//! stations with a free API on several mirror servers. A request that fails
//! moves on to another mirror (the plugin's `directory`).

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::db::strip_diacritics;

use super::{to_stations, trim, Station};

const DEFAULT_SERVER: &str = "de1.api.radio-browser.info";
const SERVER_LIST_URL: &str = "https://all.api.radio-browser.info/json/servers";
const TIMEOUT: Duration = Duration::from_secs(12);
/// Stations per Discover page.
pub const PAGE: u32 = 60;
/// Stations per `byuuid` request.
pub const BYUUID_CHUNK: usize = 100;
/// "More like this" starts from two tags and falls back to one when two find
/// fewer stations than this.
pub const SIMILAR_MIN: usize = 10;

/// Discover's sort orders, as the directory names them.
pub const ORDERS: [&str; 5] = ["clickcount", "clicktrend", "votes", "bitrate", "name"];

/// Languages whose name is inside another's: "malay" is in "malayalam" and
/// "pali" in "nepali", so these two are asked for exactly.
const EXACT_LANGUAGES: [&str; 2] = ["malay", "pali"];

/// The mirror that last answered.
static SERVER: LazyLock<Mutex<String>> = LazyLock::new(|| Mutex::new(DEFAULT_SERVER.to_string()));

pub(super) fn client() -> Result<&'static reqwest::blocking::Client, String> {
    static CLIENT: LazyLock<Result<reqwest::blocking::Client, String>> = LazyLock::new(|| {
        reqwest::blocking::Client::builder()
            .timeout(TIMEOUT)
            .user_agent(super::user_agent())
            .build()
            .map_err(|e| e.to_string())
    });
    CLIENT.as_ref().map_err(Clone::clone)
}

fn request(url: &str) -> Result<Value, String> {
    let res = client()?.get(url).send().map_err(|e| format!("couldn't reach the station directory: {e}"))?;
    let status = res.status();
    if !status.is_success() {
        return Err(format!("the station directory answered {}", status.as_u16()));
    }
    res.json().map_err(|e| format!("the station directory's answer was unreadable: {e}"))
}

/// Ask the directory, moving to another of its servers when one is down.
pub fn get(path: &str) -> Result<Value, String> {
    let server = SERVER.lock().unwrap().clone();
    let first = match request(&format!("https://{server}{path}")) {
        Ok(v) => return Ok(v),
        Err(e) => e,
    };
    log::error!("live radio: Radio Browser server {server} failed: {first}");
    let mut names: Vec<String> = Vec::new();
    match request(SERVER_LIST_URL) {
        Ok(list) => {
            for s in list.as_array().into_iter().flatten() {
                let name = trim(s["name"].as_str().unwrap_or("")).to_lowercase();
                if is_mirror(&name) && name != server && !names.contains(&name) {
                    names.push(name);
                }
            }
        }
        Err(e) => log::error!("live radio: couldn't list the Radio Browser servers: {e}"),
    }
    for name in names {
        match request(&format!("https://{name}{path}")) {
            Ok(v) => {
                *SERVER.lock().unwrap() = name;
                return Ok(v);
            }
            Err(e) => log::error!("live radio: Radio Browser server {name} failed: {e}"),
        }
    }
    Err(first)
}

/// `get` for a list of choices: anything else is a failure, or it would be
/// kept as a list with nothing in it.
fn get_list(path: &str) -> Result<Value, String> {
    let rows = get(path)?;
    if rows.is_array() { Ok(rows) } else { Err("the station directory's answer wasn't a list".to_string()) }
}

/// `<name>.api.radio-browser.info`, nothing else.
fn is_mirror(name: &str) -> bool {
    name.strip_suffix(".api.radio-browser.info")
        .is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'))
}

fn enc(s: &str) -> String {
    urlencoding::encode(s).into_owned()
}

/// What Discover asks for.
#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Filters {
    #[serde(default)]
    pub query: String,
    #[serde(default)]
    pub genre: String,
    /// ISO 3166-1 code.
    #[serde(default)]
    pub country: String,
    /// One of the country's regions, spelled as the directory lists it.
    #[serde(default)]
    pub state: String,
    /// A language's name, as the directory lists it.
    #[serde(default)]
    pub language: String,
    /// The least bitrate in kbps; 0 for any.
    #[serde(default)]
    pub min_bitrate: u32,
    #[serde(default)]
    pub order: String,
    /// "More like this": every one of these tags has to match; name and
    /// genre are then left out.
    #[serde(default)]
    pub similar_tags: Vec<String>,
}

/// The search request's path (the plugin's `searchPath`).
pub fn search_path(f: &Filters, offset: u32, limit: u32) -> String {
    let order = if ORDERS.contains(&f.order.as_str()) { f.order.as_str() } else { "clickcount" };
    let mut q = vec![
        format!("limit={limit}"),
        format!("offset={offset}"),
        "hidebroken=true".to_string(),
        format!("order={}", enc(order)),
        format!("reverse={}", order != "name"),
    ];
    if !f.similar_tags.is_empty() {
        q.push(format!("tagList={}", enc(&f.similar_tags.join(","))));
    } else {
        if !f.query.trim().is_empty() {
            q.push(format!("name={}", enc(f.query.trim())));
        }
        if !f.genre.trim().is_empty() {
            q.push(format!("tag={}", enc(f.genre.trim())));
        }
    }
    if !f.country.trim().is_empty() {
        q.push(format!("countrycode={}", enc(f.country.trim())));
    }
    // Exact, or "Virginia" also finds West Virginia. Not trimmed: the
    // directory finds a region by its name as listed.
    if !f.state.trim().is_empty() {
        q.push(format!("state={}", enc(&f.state)));
        q.push("stateExact=true".to_string());
    }
    // Loose on purpose: "english" also finds "american english".
    let language = f.language.trim();
    if !language.is_empty() {
        q.push(format!("language={}", enc(language)));
        if EXACT_LANGUAGES.contains(&language) {
            q.push("languageExact=true".to_string());
        }
    }
    if f.min_bitrate > 0 {
        q.push(format!("bitrateMin={}", f.min_bitrate));
    }
    format!("/json/stations/search?{}", q.join("&"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPage {
    pub stations: Vec<Station>,
    /// Another page may follow.
    pub more: bool,
    /// The tags "More like this" used in the end (one, when two found too few).
    pub similar_tags: Vec<String>,
}

/// One page of Discover. With `similar_id`, the station itself is left out.
pub fn search(f: &Filters, offset: u32, limit: u32, similar_id: Option<&str>) -> Result<SearchPage, String> {
    let mut f = f.clone();
    let mut rows = get(&search_path(&f, offset, limit))?;
    let count = |rows: &Value| rows.as_array().map_or(0, Vec::len);
    if offset == 0 && f.similar_tags.len() > 1 && count(&rows) < SIMILAR_MIN {
        f.similar_tags.truncate(1);
        rows = get(&search_path(&f, offset, limit))?;
    }
    let stations = to_stations(&rows).into_iter().filter(|s| Some(s.id.as_str()) != similar_id).collect();
    Ok(SearchPage { stations, more: count(&rows) == limit as usize, similar_tags: f.similar_tags })
}

/// The directory's entries for these uuids, in its order: each one asked for,
/// two copies of one stream too.
pub fn by_uuids(uuids: &[String]) -> Result<Vec<Station>, String> {
    Ok(rows_by_uuids(uuids)?.iter().filter_map(super::to_station).collect())
}

/// `by_uuids`' rows as the directory answers them, with all their tags.
pub fn rows_by_uuids(uuids: &[String]) -> Result<Vec<Value>, String> {
    let mut out = Vec::new();
    for chunk in uuids.chunks(BYUUID_CHUNK) {
        let list = chunk.iter().map(|u| enc(u)).collect::<Vec<_>>().join(",");
        let rows = get(&format!("/json/stations/byuuid?uuids={list}"))?;
        if let Value::Array(rows) = rows {
            out.extend(rows);
        }
    }
    Ok(out)
}

/// The directory's entry for a stream address, or None.
pub fn by_url(url: &str) -> Result<Option<Station>, String> {
    Ok(to_stations(&get(&format!("/json/stations/byurl?url={}", enc(url)))?).into_iter().next())
}

/// Radio Browser asks players to report a play: it is what it ranks by.
pub fn count_play(uuid: &str) -> Result<(), String> {
    get(&format!("/json/url/{}", enc(uuid))).map(|_| ())
}

/// One option of a Discover filter: what the directory is asked for (a
/// country's ISO 3166-1 code, a language's or a region's name as listed) and
/// how it reads.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Choice {
    pub value: String,
    pub label: String,
}

impl Choice {
    /// Sorted as people read a list: case and accents aside.
    fn sort(list: &mut [Choice]) {
        list.sort_by_cached_key(|c| strip_diacritics(&c.label.to_lowercase()));
    }
}

/// The countries with working stations, by name ("The Gambia" as "Gambia").
pub fn countries() -> Result<Vec<Choice>, String> {
    static CACHE: LazyLock<Mutex<Vec<Choice>>> = LazyLock::new(|| Mutex::new(Vec::new()));
    if let Some(list) = Some(CACHE.lock().unwrap().clone()).filter(|l| !l.is_empty()) {
        return Ok(list);
    }
    let list = to_countries(&get_list("/json/countries?order=name&hidebroken=true")?);
    *CACHE.lock().unwrap() = list.clone();
    Ok(list)
}

pub fn to_countries(rows: &Value) -> Vec<Choice> {
    let mut out: Vec<Choice> = rows
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| {
            let code = trim(c["iso_3166_1"].as_str().unwrap_or(""));
            let name = trim(c["name"].as_str().unwrap_or(""));
            if code.is_empty() || name.is_empty() {
                return None;
            }
            Some(Choice { value: code, label: name.strip_prefix("The ").unwrap_or(&name).to_string() })
        })
        .collect();
    out.sort_by(|a, b| a.label.cmp(&b.label));
    out
}

/// The languages stations say they speak, by name.
pub fn languages() -> Result<Vec<Choice>, String> {
    static CACHE: LazyLock<Mutex<Vec<Choice>>> = LazyLock::new(|| Mutex::new(Vec::new()));
    if let Some(list) = Some(CACHE.lock().unwrap().clone()).filter(|l| !l.is_empty()) {
        return Ok(list);
    }
    let list = to_languages(&get_list("/json/languages?hidebroken=true")?);
    *CACHE.lock().unwrap() = list.clone();
    Ok(list)
}

/// Stations type their languages in ("español mexico"), so only the rows the
/// directory has a language code for.
pub fn to_languages(rows: &Value) -> Vec<Choice> {
    let mut out: Vec<Choice> = rows
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|l| {
            let name = trim(l["name"].as_str().unwrap_or(""));
            if name.is_empty() || l["iso_639"].as_str().unwrap_or("").is_empty() {
                return None;
            }
            let label = name.chars().take(1).flat_map(char::to_uppercase).chain(name.chars().skip(1)).collect();
            Some(Choice { value: name, label })
        })
        .collect();
    Choice::sort(&mut out);
    out
}

/// The regions of a country (ISO 3166-1 code) with working stations, by name.
pub fn regions(country: &str) -> Result<Vec<Choice>, String> {
    static CACHE: LazyLock<Mutex<HashMap<String, Vec<Choice>>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
    if let Some(list) = CACHE.lock().unwrap().get(country) {
        return Ok(list.clone());
    }
    let list = to_regions(&get_list(&format!("/json/states/{}/?hidebroken=true", enc(country)))?);
    // None is an answer too: some countries' stations name no region.
    CACHE.lock().unwrap().insert(country.to_string(), list.clone());
    Ok(list)
}

/// Small regions too: Cork has one station. The value stays as listed.
pub fn to_regions(rows: &Value) -> Vec<Choice> {
    let mut out: Vec<Choice> = rows
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let name = r["name"].as_str().unwrap_or("");
            let label = trim(name);
            (!label.is_empty()).then(|| Choice { value: name.to_string(), label })
        })
        .collect();
    Choice::sort(&mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_search_path_carries_the_filters() {
        let f = Filters { query: " fip ".into(), genre: "classic rock".into(), country: "FR".into(), order: "name".into(), ..Filters::default() };
        assert_eq!(
            search_path(&f, 60, 60),
            "/json/stations/search?limit=60&offset=60&hidebroken=true&order=name&reverse=false&name=fip&tag=classic%20rock&countrycode=FR"
        );
        let like = Filters { query: "x".into(), similar_tags: vec!["jazz".into(), "bebop".into()], order: "bogus".into(), ..Filters::default() };
        assert_eq!(
            search_path(&like, 0, 10),
            "/json/stations/search?limit=10&offset=0&hidebroken=true&order=clickcount&reverse=true&tagList=jazz%2Cbebop"
        );
    }

    #[test]
    fn the_search_path_carries_region_language_and_quality() {
        let f = Filters { country: "US".into(), state: "Virginia".into(), language: "english".into(), min_bitrate: 192, ..Filters::default() };
        let asked = "countrycode=US&state=Virginia&stateExact=true&language=english&bitrateMin=192";
        assert_eq!(
            search_path(&f, 60, 60),
            format!("/json/stations/search?limit=60&offset=60&hidebroken=true&order=clickcount&reverse=true&{asked}")
        );
        // "More like this" keeps them.
        let like = Filters { similar_tags: vec!["jazz".into()], ..f };
        assert!(search_path(&like, 0, 60).ends_with(&format!("&tagList=jazz&{asked}")));
        // A region as it is listed, stray spaces too.
        let odd = Filters { state: "Attik\u{ed} ".into(), ..Filters::default() };
        assert!(search_path(&odd, 0, 60).ends_with("&state=Attik%C3%AD%20&stateExact=true"));
        // "malay" is inside "malayalam", "pali" inside "nepali".
        for (language, exact) in [("malay", true), ("pali", true), ("malayalam", false)] {
            let f = Filters { language: language.into(), ..Filters::default() };
            assert_eq!(search_path(&f, 0, 60).ends_with(&format!("&language={language}&languageExact=true")), exact);
        }
    }

    #[test]
    fn languages_are_the_ones_with_a_code_by_name() {
        let rows = json!([
            { "name": "swedish", "iso_639": "sv" },
            { "name": "espa\u{f1}ol mexico", "iso_639": null },
            { "name": " ", "iso_639": "xx" },
            { "name": "greek", "iso_639": "el" },
            { "name": "english", "iso_639": "" }
        ]);
        let list = to_languages(&rows);
        assert_eq!(list, [
            Choice { value: "greek".into(), label: "Greek".into() },
            Choice { value: "swedish".into(), label: "Swedish".into() }
        ]);
    }

    #[test]
    fn regions_keep_their_spelling_and_small_ones_stay() {
        let rows = json!([
            { "name": "Cork", "stationcount": 1 },
            { "name": "Attik\u{ed} ", "stationcount": 289 },
            { "name": "\u{c1}gion \u{d3}ros", "stationcount": 2 },
            { "name": "", "stationcount": 9 }
        ]);
        let list = to_regions(&rows);
        let labels: Vec<_> = list.iter().map(|r| r.label.as_str()).collect();
        assert_eq!(labels, ["\u{c1}gion \u{d3}ros", "Attik\u{ed}", "Cork"]);
        assert_eq!(list[1].value, "Attik\u{ed} ");
    }

    #[test]
    fn only_radio_browser_mirrors_are_asked() {
        assert!(is_mirror("de1.api.radio-browser.info"));
        assert!(is_mirror("at-2.api.radio-browser.info"));
        assert!(!is_mirror("evil.com"));
        assert!(!is_mirror(".api.radio-browser.info"));
        assert!(!is_mirror("a.b.api.radio-browser.info"));
    }

    #[test]
    fn countries_are_sorted_by_name_without_the() {
        let rows = json!([
            { "iso_3166_1": "GR", "name": "Greece" },
            { "iso_3166_1": "GM", "name": "The Gambia" },
            { "iso_3166_1": "", "name": "Nowhere" }
        ]);
        let labels: Vec<_> = to_countries(&rows).into_iter().map(|c| c.label).collect();
        assert_eq!(labels, ["Gambia", "Greece"]);
    }
}
