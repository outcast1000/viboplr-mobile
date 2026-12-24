//! The one-time move from the Live Radio plugin's storage (#11): an existing
//! user's favorites, recent stations, songs heard, Discover's country and
//! the Home shelf's suggestions. It runs at every start until it has once
//! gone through (a `__core__` marker); each step is safe to run again. The
//! plugin's storage rows stay, untouched, should anything need reading again.
//!
//! Favorites: plugin 0.4.0 and later already kept them as saved items, which
//! the core now reads as they are (`favoritesSaved` in its storage); an older
//! plugin kept them in its storage, and they are written as saved items here,
//! in their order, as the plugin itself did when it moved them.

use serde_json::Value;

use crate::db::live_radio::HeardSong;
use crate::db::saved_items::SyncedSavedItem;
use crate::db::Database;

use super::{now_ms, store, Station, FAVORITES, OWNER};

const MARKER: &str = "live_radio_from_plugin";

fn stored(db: &Database, key: &str) -> Result<Option<Value>, String> {
    match db.plugin_storage_get(OWNER, key)? {
        None => Ok(None),
        Some(text) => serde_json::from_str(&text).map(Some).map_err(|e| format!("the plugin's {key} are unreadable: {e}")),
    }
}

fn stations(v: Option<&Value>) -> Vec<Station> {
    v.and_then(Value::as_array).into_iter().flatten().filter_map(|s| Station::from_json(&s.to_string())).collect()
}

/// What was moved.
#[derive(Debug, Default, PartialEq)]
pub struct Moved {
    pub favorites: usize,
    pub recents: usize,
    pub heard: usize,
    /// Favorites written as saved items, for the sync providers.
    pub changes: Vec<SyncedSavedItem>,
}

/// Move what the plugin kept, unless it was done already. None when it was.
pub fn run(db: &Database) -> Result<Option<Moved>, String> {
    if db.core_marker_set(MARKER).map_err(|e| e.to_string())? {
        return Ok(None);
    }
    let moved = move_all(db)?;
    db.core_marker_put(MARKER).map_err(|e| e.to_string())?;
    Ok(Some(moved))
}

fn move_all(db: &Database) -> Result<Moved, String> {
    let mut moved = Moved::default();
    let now = now_ms();

    if stored(db, "favoritesSaved")?.and_then(|v| v.as_bool()) != Some(true) {
        let have = store::favorites(db)?;
        let old = stations(stored(db, "favorites")?.as_ref());
        let start = now - old.len() as i64;
        for (i, s) in old.into_iter().enumerate() {
            if have.iter().any(|h| h.same(&s)) {
                continue;
            }
            let s = Station { added_at: s.added_at.or(Some(start + i as i64)), ..s.kept() };
            moved.changes.extend(db.saved_write(OWNER, FAVORITES, &s.id, Some(&s.saved_value()), now)?);
            moved.favorites += 1;
        }
    }

    // The plugin's recents, newest first, all in one go: a move cut short
    // leaves none, and is tried whole at the next start.
    let rows = super::dedupe(stations(stored(db, "recents")?.as_ref()))
        .into_iter()
        .map(|s| {
            let k = s.kept();
            serde_json::to_string(&k).map(|json| (k.id.clone(), k.url.clone(), json)).map_err(|e| e.to_string())
        })
        .collect::<Result<Vec<_>, String>>()?;
    moved.recents = db.live_radio_recents_import(&rows, now).map_err(|e| e.to_string())?;

    let heard: Vec<HeardSong> = stored(db, "heard")?
        .as_ref()
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|h| {
            let text = |k: &str| h[k].as_str().map(super::trim).filter(|t| !t.is_empty());
            Some(HeardSong { at: h["at"].as_i64()?, title: text("title")?, artist: text("artist")?, station: text("station")?, station_url: None })
        })
        .collect();
    moved.heard = heard.len();
    db.live_radio_heard_import(&heard).map_err(|e| e.to_string())?;

    if let Some(country) = stored(db, "country")?.as_ref().and_then(Value::as_str).filter(|c| !c.is_empty()) {
        if store::setting(db, store::COUNTRY)?.is_none() {
            store::set_setting(db, store::COUNTRY, country)?;
        }
    }
    let picks = stations(stored(db, "suggested")?.as_ref());
    if !picks.is_empty() && store::setting(db, store::SHELF_PICKS)?.is_none() {
        let json = serde_json::to_string(&picks.iter().map(Station::kept).collect::<Vec<_>>()).map_err(|e| e.to_string())?;
        store::set_setting(db, store::SHELF_PICKS, &json)?;
    }
    Ok(moved)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(db: &Database, key: &str, value: &str) {
        db.plugin_storage_set(OWNER, key, value).unwrap();
    }

    #[test]
    fn an_old_plugins_stations_and_songs_move_once() {
        let db = Database::new_in_memory().unwrap();
        put(&db, "favorites", r#"[{"id":"u1","uuid":"u1","name":"FIP","url":"https://fip","image":null,"country":"France","tags":["jazz"],"codec":"MP3","bitrate":128},
                                  {"id":"https://mine","uuid":null,"name":"Mine","url":"https://mine","ownName":true},
                                  {"id":"bad","name":"No address","url":"nope"}]"#);
        put(&db, "recents", r#"[{"id":"r1","name":"Newest","url":"https://r1"},{"id":"r2","name":"Older","url":"https://r2"}]"#);
        put(&db, "heard", r#"[{"title":"One More Time","artist":"Daft Punk","station":"FIP","at":2000},{"title":"x","artist":"","station":"FIP","at":1000}]"#);
        put(&db, "country", r#""GR""#);
        put(&db, "suggested", r#"[{"id":"s1","name":"Pick","url":"https://s1"}]"#);

        let moved = run(&db).unwrap().unwrap();
        assert_eq!((moved.favorites, moved.recents, moved.heard, moved.changes.len()), (2, 2, 1, 2));
        let favs = store::favorites(&db).unwrap();
        assert_eq!(favs.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["FIP", "Mine"]);
        assert!(favs[1].own_name);
        assert_eq!(favs[0].tags, ["jazz"]);
        let recents: Vec<_> = store::recents(&db).unwrap().into_iter().map(|s| s.name).collect();
        assert_eq!(recents, ["Newest", "Older"]);
        let heard = db.live_radio_heard(10, None, None).unwrap();
        assert_eq!((heard[0].title.as_str(), heard[0].at), ("One More Time", 2000));
        assert_eq!(store::setting(&db, store::COUNTRY).unwrap().as_deref(), Some("GR"));
        assert_eq!(store::stations_setting(&db, store::SHELF_PICKS).len(), 1);

        // Once only.
        assert_eq!(run(&db).unwrap(), None);
    }

    #[test]
    fn favorites_a_newer_plugin_saved_are_left_as_they_are() {
        let db = Database::new_in_memory().unwrap();
        db.saved_write(OWNER, FAVORITES, "u1", Some(r#"{"id":"u1","name":"FIP","url":"https://fip","addedAt":5}"#), 10).unwrap();
        put(&db, "favoritesSaved", "true");
        put(&db, "favorites", r#"[{"id":"u2","name":"Old copy","url":"https://old"}]"#);
        let moved = run(&db).unwrap().unwrap();
        assert_eq!(moved.favorites, 0);
        assert_eq!(store::favorites(&db).unwrap().len(), 1);
    }

    #[test]
    fn a_new_user_has_nothing_to_move() {
        let db = Database::new_in_memory().unwrap();
        assert_eq!(run(&db).unwrap(), Some(Moved::default()));
    }

    #[test]
    fn unreadable_storage_is_an_error_and_is_tried_again() {
        let db = Database::new_in_memory().unwrap();
        put(&db, "recents", "{not json");
        assert!(run(&db).is_err());
        put(&db, "recents", "[]");
        assert!(run(&db).unwrap().is_some());
    }
}
