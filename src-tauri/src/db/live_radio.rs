// Mobile's own (not copied from the desktop): live radio's tables (#11). The
// favorite stations are not here: they are saved items (`saved_items.rs`,
// plugin id "live-radio", collection "favorites"), as the Live Radio plugin
// kept them, so they still follow the user to their other devices.
//
// - `live_radio_recents`: the stations played lately, newest first, each the
//   station as JSON (`live_radio::Station`), keyed by its id and its address.
// - `live_radio_heard`: the songs the stations said they played. `at` is when
//   (unix ms) and also the row's id: two songs never share one.
// - `live_radio_settings`: small values (the country picked in Discover, the
//   Home shelf's last suggestions).
// - `live_radio_listening`: how long each station was listened to, by its id,
//   as JSON (`live_radio::listening::Listened`), and `live_radio_listening_taken`
//   the ids of the player's pieces recorded in it last, each to be added once.
use super::*;

/// Most recent stations kept.
pub const LIVE_RADIO_MAX_RECENT: i64 = 12;
/// Most songs heard kept.
pub const LIVE_RADIO_MAX_HEARD: i64 = 500;

/// A song a station played.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeardSong {
    pub at: i64,
    pub title: String,
    pub artist: String,
    /// The station's name.
    pub station: String,
    /// The station's address, when known (not for songs the plugin kept).
    pub station_url: Option<String>,
}

impl Database {
    /// The tables, created when missing. Runs at every open.
    pub(super) fn ensure_live_radio(&self) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS live_radio_recents (
                id        TEXT PRIMARY KEY,
                url       TEXT NOT NULL,
                station   TEXT NOT NULL,
                played_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS live_radio_heard (
                at          INTEGER PRIMARY KEY,
                title       TEXT NOT NULL,
                artist      TEXT NOT NULL,
                station     TEXT NOT NULL,
                station_url TEXT
            );
            CREATE TABLE IF NOT EXISTS live_radio_settings (
                key   TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS live_radio_listening (
                id       TEXT PRIMARY KEY,
                listened TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS live_radio_listening_taken (
                id TEXT PRIMARY KEY
            );",
        )
    }

    /// The recent stations' JSON, newest first.
    pub fn live_radio_recents(&self) -> SqlResult<Vec<String>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare_cached("SELECT station FROM live_radio_recents ORDER BY played_at DESC, id")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.collect()
    }

    /// Put a station first among the recent ones. `same` are the ids and
    /// addresses it is known by: rows matching any are the same station and
    /// go. The oldest past `LIVE_RADIO_MAX_RECENT` go too.
    pub fn live_radio_recent_put(&self, id: &str, url: &str, station_json: &str, same: &[String], played_at: i64) -> SqlResult<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        for s in same {
            tx.execute("DELETE FROM live_radio_recents WHERE id = ?1 OR url = ?1", [s])?;
        }
        // Two plays in one millisecond still have an order.
        let newest: Option<i64> = tx.query_row("SELECT MAX(played_at) FROM live_radio_recents", [], |r| r.get(0))?;
        let played_at = newest.map_or(played_at, |n| played_at.max(n + 1));
        tx.execute(
            "INSERT INTO live_radio_recents (id, url, station, played_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET url = excluded.url, station = excluded.station, played_at = excluded.played_at",
            params![id, url, station_json, played_at],
        )?;
        tx.execute(
            "DELETE FROM live_radio_recents WHERE id NOT IN (
                SELECT id FROM live_radio_recents ORDER BY played_at DESC, id LIMIT ?1
             )",
            [LIVE_RADIO_MAX_RECENT],
        )?;
        tx.commit()
    }

    /// A favorite's refreshed value (`saved_items`), written only if it still
    /// holds `expected`. None when it changed meanwhile, or nothing would.
    pub fn live_radio_favorite_refresh(&self, key: &str, expected: &str, value: &str, now_ms: i64) -> Result<Option<crate::db::saved_items::SyncedSavedItem>, String> {
        let written = self.live_radio_favorites_write(&[(key.to_string(), expected.to_string(), value.to_string())], now_ms)?;
        Ok(written.and_then(|w| w.into_iter().next()))
    }

    /// Favorites' new values (`(key, expected, value)`), written only if each
    /// still holds `expected`: they were worked out from what was read before
    /// (a refresh asks the directory in between), and the user or a sync may
    /// have changed or removed one since. All or none, checked and written in
    /// one transaction, so nothing comes between. Stamped as `saved_write`
    /// does. None when one changed meanwhile; a value already there is left out.
    pub fn live_radio_favorites_write(&self, items: &[(String, String, String)], now_ms: i64) -> Result<Option<Vec<crate::db::saved_items::SyncedSavedItem>>, String> {
        let owner = crate::live_radio::OWNER;
        let collection = crate::live_radio::FAVORITES;
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut written = Vec::new();
        for (key, expected, value) in items {
            let have: Option<(Option<String>, i64)> = tx
                .query_row(
                    "SELECT value, changed_at FROM plugin_saved_items WHERE plugin_id = ?1 AND collection = ?2 AND key = ?3",
                    params![owner, collection, key],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((Some(before), at)) = have else { return Ok(None) };
            if before != *expected {
                return Ok(None);
            }
            if before == *value {
                continue;
            }
            let changed_at = now_ms.max(at + 1);
            tx.execute(
                "UPDATE plugin_saved_items SET value = ?4, changed_at = ?5 WHERE plugin_id = ?1 AND collection = ?2 AND key = ?3",
                params![owner, collection, key, value, changed_at],
            )
            .map_err(|e| e.to_string())?;
            written.push(crate::db::saved_items::SyncedSavedItem {
                collection: format!("{owner}/{collection}"),
                key: key.clone(),
                value: Some(value.clone()),
                changed_at,
            });
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(Some(written))
    }

    /// The old plugin's recent stations (`(id, url, JSON)`, newest first),
    /// in one transaction, and only into an empty table: a move cut short
    /// leaves nothing behind, and one that ran already is not repeated.
    /// Returns how many went in.
    pub fn live_radio_recents_import(&self, rows: &[(String, String, String)], now_ms: i64) -> SqlResult<usize> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let have: i64 = tx.query_row("SELECT COUNT(*) FROM live_radio_recents", [], |r| r.get(0))?;
        if have > 0 {
            return Ok(0);
        }
        let rows = &rows[..rows.len().min(LIVE_RADIO_MAX_RECENT as usize)];
        for (i, (id, url, json)) in rows.iter().enumerate() {
            tx.execute(
                "INSERT OR IGNORE INTO live_radio_recents (id, url, station, played_at) VALUES (?1, ?2, ?3, ?4)",
                params![id, url, json, now_ms - i as i64],
            )?;
        }
        tx.commit()?;
        Ok(rows.len())
    }

    /// Replace a recent station's JSON (fresh from the directory), keeping
    /// its place, if it still holds `expected` (what a refresh read before
    /// asking the directory: the station may have been played again since).
    /// Returns whether it was replaced.
    pub fn live_radio_recent_update(&self, id: &str, expected: &str, url: &str, station_json: &str) -> SqlResult<bool> {
        let conn = self.conn.lock().unwrap();
        let n = conn.execute(
            "UPDATE live_radio_recents SET url = ?2, station = ?3 WHERE id = ?1 AND station = ?4",
            params![id, url, station_json, expected],
        )?;
        Ok(n > 0)
    }

    /// Keep a song a station played at the time it started, which may be
    /// before the newest one's (its verdict came later), unless the song just
    /// before or after it is the same (a reconnect, a restart): folded, since
    /// the radio service may spell it other than the station did. Returns it
    /// as kept (its `at` moved on when another song has it), or None when it
    /// was a repeat.
    pub fn live_radio_heard_add(&self, song: &HeardSong) -> SqlResult<Option<HeardSong>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        for beside in ["at <= ?1 ORDER BY at DESC", "at > ?1 ORDER BY at"] {
            let repeat: Option<bool> = tx
                .query_row(
                    &format!("SELECT strip_diacritics(unicode_lower(title)) = strip_diacritics(unicode_lower(?2))
                             AND strip_diacritics(unicode_lower(artist)) = strip_diacritics(unicode_lower(?3)) AND station = ?4
                         FROM live_radio_heard WHERE {beside} LIMIT 1"),
                    params![song.at, song.title, song.artist, song.station],
                    |r| r.get(0),
                )
                .optional()?;
            if repeat == Some(true) {
                return Ok(None);
            }
        }
        let mut kept = song.clone();
        while tx.query_row("SELECT EXISTS (SELECT 1 FROM live_radio_heard WHERE at = ?1)", [kept.at], |r| r.get(0))? {
            kept.at += 1;
        }
        tx.execute(
            "INSERT INTO live_radio_heard (at, title, artist, station, station_url) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![kept.at, kept.title, kept.artist, kept.station, kept.station_url],
        )?;
        tx.execute(
            "DELETE FROM live_radio_heard WHERE at NOT IN (SELECT at FROM live_radio_heard ORDER BY at DESC LIMIT ?1)",
            [LIVE_RADIO_MAX_HEARD],
        )?;
        tx.commit()?;
        Ok(Some(kept))
    }

    /// Songs the plugin kept, as they were (its own `at`s): rows already
    /// there stay. For the one-time move from the plugin's storage.
    pub fn live_radio_heard_import(&self, songs: &[HeardSong]) -> SqlResult<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        for s in songs {
            tx.execute(
                "INSERT OR IGNORE INTO live_radio_heard (at, title, artist, station, station_url) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![s.at, s.title, s.artist, s.station, s.station_url],
            )?;
        }
        tx.execute(
            "DELETE FROM live_radio_heard WHERE at NOT IN (SELECT at FROM live_radio_heard ORDER BY at DESC LIMIT ?1)",
            [LIVE_RADIO_MAX_HEARD],
        )?;
        tx.commit()
    }

    /// The songs heard, newest first; with `station_urls`, that station's only
    /// (by any address it is known by, or by `station_name` for rows without
    /// one, which the old plugin kept).
    pub fn live_radio_heard(&self, limit: i64, station_urls: Option<&[String]>, station_name: Option<&str>) -> SqlResult<Vec<HeardSong>> {
        let conn = self.conn.lock().unwrap();
        let map = |r: &rusqlite::Row| {
            Ok(HeardSong { at: r.get(0)?, title: r.get(1)?, artist: r.get(2)?, station: r.get(3)?, station_url: r.get(4)? })
        };
        let cols = "SELECT at, title, artist, station, station_url FROM live_radio_heard";
        if let Some(urls) = station_urls {
            let marks = (0..urls.len()).map(|i| format!("?{}", i + 3)).collect::<Vec<_>>().join(", ");
            let any = if urls.is_empty() { "0".to_string() } else { format!("station_url IN ({marks})") };
            let mut stmt = conn.prepare(&format!(
                "{cols} WHERE {any} OR (station_url IS NULL AND station = ?1) ORDER BY at DESC LIMIT ?2"
            ))?;
            let mut values: Vec<rusqlite::types::Value> = vec![station_name.unwrap_or("").to_string().into(), limit.into()];
            values.extend(urls.iter().map(|u| u.clone().into()));
            let rows = stmt.query_map(rusqlite::params_from_iter(values), map)?;
            return rows.collect();
        }
        let mut stmt = conn.prepare_cached(&format!("{cols} ORDER BY at DESC LIMIT ?1"))?;
        let rows = stmt.query_map([limit], map)?;
        rows.collect()
    }

    /// A station the user is renaming: the songs the old plugin kept, which
    /// only its name `station` tells, get its address, so they stay found.
    pub fn live_radio_heard_set_address(&self, station: &str, url: &str) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("UPDATE live_radio_heard SET station_url = ?2 WHERE station_url IS NULL AND station = ?1", params![station, url])?;
        Ok(())
    }

    /// When the newest song heard was kept (unix ms), or 0 when none is.
    pub fn live_radio_heard_newest(&self) -> SqlResult<i64> {
        let conn = self.conn.lock().unwrap();
        conn.query_row("SELECT COALESCE(MAX(at), 0) FROM live_radio_heard", [], |r| r.get(0))
    }

    pub fn live_radio_heard_count(&self) -> SqlResult<i64> {
        let conn = self.conn.lock().unwrap();
        conn.query_row("SELECT COUNT(*) FROM live_radio_heard", [], |r| r.get(0))
    }

    pub fn live_radio_heard_clear(&self) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM live_radio_heard", [])?;
        Ok(())
    }

    /// Each station's listening time (JSON), and the ids recorded last.
    pub fn live_radio_listening(&self) -> SqlResult<(Vec<String>, Vec<String>)> {
        let conn = self.conn.lock().unwrap();
        let read = |sql: &str| -> SqlResult<Vec<String>> { conn.prepare_cached(sql)?.query_map([], |r| r.get(0))?.collect() };
        Ok((read("SELECT listened FROM live_radio_listening ORDER BY id")?, read("SELECT id FROM live_radio_listening_taken ORDER BY id")?))
    }

    /// Replace the listening time (`(id, JSON)`) and, with `taken`, the ids
    /// recorded in it: both or neither.
    pub fn live_radio_listening_put(&self, rows: &[(String, String)], taken: Option<&[&str]>) -> SqlResult<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM live_radio_listening", [])?;
        for (id, listened) in rows {
            tx.execute("INSERT INTO live_radio_listening (id, listened) VALUES (?1, ?2)", params![id, listened])?;
        }
        if let Some(ids) = taken {
            tx.execute("DELETE FROM live_radio_listening_taken", [])?;
            for id in ids {
                tx.execute("INSERT OR IGNORE INTO live_radio_listening_taken (id) VALUES (?1)", [id])?;
            }
        }
        tx.commit()
    }

    pub fn live_radio_listening_clear(&self) -> SqlResult<()> {
        self.live_radio_listening_put(&[], Some(&[]))
    }

    pub fn live_radio_setting(&self, key: &str) -> SqlResult<Option<String>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row("SELECT value FROM live_radio_settings WHERE key = ?1", [key], |r| r.get(0)).optional()
    }

    pub fn live_radio_set_setting(&self, key: &str, value: &str) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO live_radio_settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    /// Whether a one-time pass has run (the `__core__` markers `run_once` keeps).
    pub fn core_marker_set(&self, marker: &str) -> SqlResult<bool> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT COUNT(*) FROM plugin_storage WHERE plugin_id = '__core__' AND key = ?1",
            [marker],
            |r| r.get::<_, i64>(0),
        )
        .map(|n| n > 0)
    }

    pub fn core_marker_put(&self, marker: &str) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("INSERT OR REPLACE INTO plugin_storage (plugin_id, key, value) VALUES ('__core__', ?1, '1')", [marker])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn song(at: i64, title: &str) -> HeardSong {
        HeardSong { at, title: title.into(), artist: "A".into(), station: "FIP".into(), station_url: Some("https://fip".into()) }
    }

    #[test]
    fn a_song_is_kept_once_in_its_place() {
        let db = Database::new_in_memory().unwrap();
        assert!(db.live_radio_heard_add(&song(1000, "One")).unwrap().is_some());
        assert!(db.live_radio_heard_add(&song(2000, "One")).unwrap().is_none());
        // Known late: it goes where it was heard, and a repeat there is one too.
        assert_eq!(db.live_radio_heard_add(&song(900, "Two")).unwrap().unwrap().at, 900);
        assert!(db.live_radio_heard_add(&song(950, "One")).unwrap().is_none());
        assert!(db.live_radio_heard_add(&song(1500, "ÓNE")).unwrap().is_none());
        // Another song has the time: moved just past it, so ids stay unique.
        assert_eq!(db.live_radio_heard_add(&song(1000, "Three")).unwrap().unwrap().at, 1001);
        let titles: Vec<_> = db.live_radio_heard(10, None, None).unwrap().into_iter().map(|s| s.title).collect();
        assert_eq!(titles, ["Three", "One", "Two"]);
    }

    #[test]
    fn a_station_played_again_moves_first_and_old_ones_go() {
        let db = Database::new_in_memory().unwrap();
        for i in 0..14 {
            let id = format!("s{i}");
            db.live_radio_recent_put(&id, &format!("https://{id}"), "{}", &[id.clone()], i).unwrap();
        }
        assert_eq!(db.live_radio_recents().unwrap().len(), LIVE_RADIO_MAX_RECENT as usize);
        // Same address under another id: the old row goes.
        db.live_radio_recent_put("new", "https://s5", r#"{"n":1}"#, &["new".into(), "https://s5".into()], 100).unwrap();
        let rows = db.live_radio_recents().unwrap();
        assert_eq!(rows[0], r#"{"n":1}"#);
        assert_eq!(rows.len(), LIVE_RADIO_MAX_RECENT as usize);
    }

    #[test]
    fn a_stations_songs_are_found_by_address_or_by_name() {
        let db = Database::new_in_memory().unwrap();
        db.live_radio_heard_add(&song(1, "One")).unwrap();
        db.live_radio_heard_import(&[HeardSong { station_url: None, ..song(0, "Old") }]).unwrap();
        db.live_radio_heard_add(&HeardSong { station: "Other".into(), station_url: Some("https://other".into()), ..song(2, "Three") })
            .unwrap();
        // An address the station moved from finds the songs heard there.
        db.live_radio_heard_add(&HeardSong { station_url: Some("https://fip-old".into()), ..song(3, "Moved") }).unwrap();
        let urls = ["https://fip".to_string(), "https://fip-old".to_string()];
        let fip: Vec<_> = db.live_radio_heard(10, Some(&urls), Some("FIP")).unwrap().into_iter().map(|s| s.title).collect();
        assert_eq!(fip, ["Moved", "One", "Old"]);
        // Renamed: the old plugin's songs are found by the address now.
        db.live_radio_heard_set_address("FIP", "https://fip").unwrap();
        assert_eq!(db.live_radio_heard(10, Some(&urls), Some("My FIP")).unwrap().len(), 3);
    }

    #[test]
    fn a_refreshed_recent_is_written_only_if_unchanged_meanwhile() {
        let db = Database::new_in_memory().unwrap();
        db.live_radio_recent_put("a", "https://a", r#"{"n":1}"#, &["a".into()], 1).unwrap();
        db.live_radio_recent_put("a", "https://a", r#"{"n":2}"#, &["a".into()], 2).unwrap();
        assert!(!db.live_radio_recent_update("a", r#"{"n":1}"#, "https://a", r#"{"n":3}"#).unwrap());
        assert!(db.live_radio_recent_update("a", r#"{"n":2}"#, "https://a2", r#"{"n":3}"#).unwrap());
        assert_eq!(db.live_radio_recents().unwrap(), [r#"{"n":3}"#]);
    }

    #[test]
    fn recents_are_imported_whole_and_only_into_an_empty_table() {
        let db = Database::new_in_memory().unwrap();
        let rows: Vec<(String, String, String)> = (0..3).map(|i| (format!("s{i}"), format!("https://s{i}"), format!(r#"{{"n":{i}}}"#))).collect();
        assert_eq!(db.live_radio_recents_import(&rows, 1000).unwrap(), 3);
        assert_eq!(db.live_radio_recents().unwrap(), [r#"{"n":0}"#, r#"{"n":1}"#, r#"{"n":2}"#]);
        assert_eq!(db.live_radio_recents_import(&rows, 2000).unwrap(), 0);
        assert_eq!(db.live_radio_recents().unwrap().len(), 3);
    }

    #[test]
    fn a_refreshed_favorite_is_written_only_if_unchanged_meanwhile() {
        use crate::live_radio::{FAVORITES, OWNER};
        let db = Database::new_in_memory().unwrap();
        db.saved_write(OWNER, FAVORITES, "u1", Some(r#""old""#), 10).unwrap();
        // The user changed it while the directory was asked: the refresh loses.
        db.saved_write(OWNER, FAVORITES, "u1", Some(r#""theirs""#), 20).unwrap();
        assert!(db.live_radio_favorite_refresh("u1", r#""old""#, r#""fresh""#, 30).unwrap().is_none());
        // Removed meanwhile: not brought back.
        db.saved_write(OWNER, FAVORITES, "u1", None, 40).unwrap();
        assert!(db.live_radio_favorite_refresh("u1", r#""theirs""#, r#""fresh""#, 50).unwrap().is_none());
        assert!(db.saved_list(OWNER, FAVORITES).unwrap().is_empty());
        // Unchanged: written, stamped after the last change.
        db.saved_write(OWNER, FAVORITES, "u2", Some(r#""old""#), 60).unwrap();
        let change = db.live_radio_favorite_refresh("u2", r#""old""#, r#""fresh""#, 5).unwrap().unwrap();
        assert_eq!((change.value.as_deref(), change.changed_at), (Some(r#""fresh""#), 61));
    }
}
