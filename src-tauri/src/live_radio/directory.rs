//! The Radio Browser directory (radio-browser.info): a community list of
//! stations with a free API on several mirror servers. A request that fails
//! moves on to another mirror (the plugin's `directory`).

use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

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
    let mut out = Vec::new();
    for chunk in uuids.chunks(BYUUID_CHUNK) {
        let list = chunk.iter().map(|u| enc(u)).collect::<Vec<_>>().join(",");
        let rows = get(&format!("/json/stations/byuuid?uuids={list}"))?;
        out.extend(rows.as_array().into_iter().flatten().filter_map(super::to_station));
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

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Country {
    /// ISO 3166-1 code.
    pub value: String,
    pub label: String,
}

/// The countries with working stations, by name ("The Gambia" as "Gambia").
pub fn countries() -> Result<Vec<Country>, String> {
    static CACHE: LazyLock<Mutex<Vec<Country>>> = LazyLock::new(|| Mutex::new(Vec::new()));
    if let Some(list) = Some(CACHE.lock().unwrap().clone()).filter(|l| !l.is_empty()) {
        return Ok(list);
    }
    let list = to_countries(&get("/json/countries?order=name&hidebroken=true")?);
    *CACHE.lock().unwrap() = list.clone();
    Ok(list)
}

pub fn to_countries(rows: &Value) -> Vec<Country> {
    let mut out: Vec<Country> = rows
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| {
            let code = trim(c["iso_3166_1"].as_str().unwrap_or(""));
            let name = trim(c["name"].as_str().unwrap_or(""));
            if code.is_empty() || name.is_empty() {
                return None;
            }
            Some(Country { value: code, label: name.strip_prefix("The ").unwrap_or(&name).to_string() })
        })
        .collect();
    out.sort_by(|a, b| a.label.cmp(&b.label));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_search_path_carries_the_filters() {
        let f = Filters { query: " fip ".into(), genre: "classic rock".into(), country: "FR".into(), order: "name".into(), similar_tags: vec![] };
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
