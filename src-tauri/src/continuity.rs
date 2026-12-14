//! Continue on this phone what another device was playing: the listening
//! session the Community plugin reads from Vibo Community
//! (`api.continuity.onFetch`, desktop `types/plugin.ts` → `ContinuitySession`).
//! The session names its entries; this finds each one in the library.
//!
//! An entry the other device played from a Subsonic or Jellyfin server names
//! that server by a scheme-less address (`host[:port][/path]`, as a
//! `subsonic://` path spells it) and the item's id there. When one of this
//! phone's servers has that address, the entry is that server's item — the
//! very same file, found by its path. Anything else (a local file on the
//! desktop, a stream, a server this phone doesn't have, an item gone since)
//! is matched by name with the playback match (`find_tracks_by_metadata_loose`:
//! an edition tag such as "2011 Remaster" doesn't keep a song from playing).
//! What matches neither is left out, and the card says how many.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::models::Collection;
use crate::AppState;

#[derive(Debug, Deserialize)]
pub struct SessionServer {
    #[serde(rename = "ref")]
    pub reference: String,
    pub kind: String,
    pub address: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerItem {
    #[serde(rename = "ref")]
    pub reference: String,
    pub item_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionEntry {
    pub title: String,
    #[serde(default)]
    pub artist_name: Option<String>,
    #[serde(default)]
    pub album_name: Option<String>,
    #[serde(default)]
    pub server: Option<ServerItem>,
}

/// One entry's library track, and how it was found: `server` (the same
/// item on the same server) or `name`; both `None` when nothing matched.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EntryMatch {
    pub track_id: Option<i64>,
    pub by: Option<&'static str>,
}

/// A server address in the form Vibo Community stores and compares: host
/// (lower case), port and path, without scheme, user info, query, fragment or
/// a trailing slash. Takes an http(s) URL or a bare `host[:port][/path]`.
/// Same rule as the server's `validate::session_server_address`.
pub fn server_address(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let with_scheme = if raw.contains("://") { raw.to_string() } else { format!("http://{raw}") };
    let u = reqwest::Url::parse(&with_scheme).ok()?;
    if u.scheme() != "http" && u.scheme() != "https" {
        return None;
    }
    let host = u.host_str()?.to_lowercase();
    let port = u.port().map(|p| format!(":{p}")).unwrap_or_default();
    let path = u.path().trim_end_matches('/');
    Some(format!("{host}{port}{path}"))
}

/// What a collection's track paths start with: `PATH_EXPR` (`db/mod.rs`)
/// with an empty track path — the URL with its trailing slash and scheme
/// taken off, after `kind://`.
fn path_prefix(kind: &str, url: &str) -> String {
    let base = url.trim_end_matches('/').replace("https://", "").replace("http://", "");
    format!("{kind}://{base}")
}

/// For each session server (`ref`), the path prefixes of this phone's
/// enabled collections at the same address and of the same kind.
pub fn server_prefixes(collections: &[Collection], servers: &[SessionServer]) -> HashMap<String, Vec<String>> {
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    for s in servers {
        let Some(wanted) = server_address(&s.address) else { continue };
        for c in collections {
            if !c.enabled || c.kind != s.kind {
                continue;
            }
            let Some(url) = c.url.as_deref() else { continue };
            if server_address(url).as_deref() == Some(wanted.as_str()) {
                out.entry(s.reference.clone()).or_default().push(path_prefix(&c.kind, url));
            }
        }
    }
    out
}

/// The paths an entry's server item would have here, in collection order.
fn candidate_paths(entry: &SessionEntry, prefixes: &HashMap<String, Vec<String>>) -> Vec<String> {
    let Some(item) = &entry.server else { return Vec::new() };
    let id = item.item_id.trim();
    if id.is_empty() {
        return Vec::new();
    }
    prefixes.get(&item.reference).map(|ps| ps.iter().map(|p| format!("{p}/{id}")).collect()).unwrap_or_default()
}

/// Each entry's library track, in the session's order.
#[tauri::command]
pub async fn continue_match(state: State<'_, AppState>, servers: Vec<SessionServer>, entries: Vec<SessionEntry>) -> Result<Vec<EntryMatch>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        let collections = db.get_collections().map_err(|e| e.to_string())?;
        let prefixes = server_prefixes(&collections, &servers);
        let candidates: Vec<Vec<String>> = entries.iter().map(|e| candidate_paths(e, &prefixes)).collect();
        let all: Vec<String> = candidates.iter().flatten().cloned().collect();
        let by_path: HashMap<String, i64> = db.get_tracks_by_paths(&all).map_err(|e| e.to_string())?.into_iter().map(|t| (t.path, t.id)).collect();
        let mut out = Vec::with_capacity(entries.len());
        for (entry, paths) in entries.iter().zip(&candidates) {
            if let Some(id) = paths.iter().find_map(|p| by_path.get(p).copied()) {
                out.push(EntryMatch { track_id: Some(id), by: Some("server") });
                continue;
            }
            let title = entry.title.trim();
            let found = if title.is_empty() {
                None
            } else {
                db.find_tracks_by_metadata_loose(title, entry.artist_name.as_deref(), entry.album_name.as_deref())
                    .map_err(|e| e.to_string())?
                    .into_iter()
                    .next()
            };
            out.push(match found {
                Some(t) => EntryMatch { track_id: Some(t.id), by: Some("name") },
                None => EntryMatch { track_id: None, by: None },
            });
        }
        Ok(out)
    })
    .await
    .map_err(|e| {
        log::error!("continue_match failed: {e}");
        e
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn collection(id: i64, kind: &str, url: &str, enabled: bool) -> Collection {
        serde_json::from_value(serde_json::json!({
            "id": id, "kind": kind, "name": "c", "path": null, "url": url, "username": "alice",
            "last_synced_at": null, "auto_update": false, "auto_update_interval_mins": 60, "enabled": enabled,
            "last_sync_duration_secs": null, "last_sync_error": null
        }))
        .unwrap()
    }

    fn server(reference: &str, kind: &str, address: &str) -> SessionServer {
        SessionServer { reference: reference.into(), kind: kind.into(), address: address.into() }
    }

    #[test]
    fn an_address_is_compared_without_scheme_case_or_credentials() {
        assert_eq!(server_address("https://alice:pw@Music.Example.com:4533/navi/?p=x#y").as_deref(), Some("music.example.com:4533/navi"));
        assert_eq!(server_address("music.example.com:4533/navi"), server_address("http://music.example.com:4533/navi/"));
        assert_eq!(server_address("ftp://music.example.com"), None);
        assert_eq!(server_address(""), None);
    }

    #[test]
    fn a_session_server_finds_this_phones_collection_at_the_same_address() {
        let cols = vec![
            collection(1, "subsonic", "https://Music.Example.com:4533/navi/", true),
            collection(2, "jellyfin", "https://music.example.com:4533/navi", true), // other kind
            collection(3, "subsonic", "https://other.example.com", true),
            collection(4, "subsonic", "http://music.example.com:4533/navi", false), // disabled
        ];
        let p = server_prefixes(&cols, &[server("s1", "subsonic", "music.example.com:4533/navi"), server("s2", "subsonic", "nowhere.example.com")]);
        // The prefix is what PATH_EXPR builds from this collection's own URL.
        assert_eq!(p.get("s1"), Some(&vec!["subsonic://Music.Example.com:4533/navi".to_string()]));
        assert_eq!(p.get("s2"), None);
    }

    #[test]
    fn an_entry_becomes_the_paths_its_item_would_have_here() {
        let mut prefixes = HashMap::new();
        prefixes.insert("s1".to_string(), vec!["subsonic://music.example.com/navi".to_string()]);
        let entry = |reference: &str, id: &str| SessionEntry {
            title: "Jóga".into(),
            artist_name: Some("Björk".into()),
            album_name: None,
            server: Some(ServerItem { reference: reference.into(), item_id: id.into() }),
        };
        assert_eq!(candidate_paths(&entry("s1", "tr-42"), &prefixes), vec!["subsonic://music.example.com/navi/tr-42".to_string()]);
        assert!(candidate_paths(&entry("s9", "tr-42"), &prefixes).is_empty());
        assert!(candidate_paths(&entry("s1", " "), &prefixes).is_empty());
        let no_server = SessionEntry { title: "Jóga".into(), artist_name: None, album_name: None, server: None };
        assert!(candidate_paths(&no_server, &prefixes).is_empty());
    }
}
