//! The user's stations: favorites (saved items, as the plugin kept them, so
//! a sync plugin carries them to the user's other devices) and the recently
//! played ones (`db/live_radio.rs`), and keeping both fresh from the directory.

use std::collections::HashMap;
use std::sync::atomic::{AtomicI64, Ordering};

use crate::db::saved_items::SyncedSavedItem;
use crate::db::Database;

use super::favorites::{newest_stamp, sort};
use super::{directory, now_ms, Station, FAVORITES, OWNER};

/// The directory caches its answers for 10 minutes: asking sooner gets the
/// same numbers back.
pub const REFRESH_MS: i64 = 10 * 60 * 1000;
/// Addresses kept per station after the directory moved it.
pub(super) const MAX_FORMER_URLS: usize = 3;

/// The favorites, in the user's order.
pub fn favorites(db: &Database) -> Result<Vec<Station>, String> {
    Ok(favorites_read(db)?.into_iter().map(|(s, _)| s).collect())
}

/// The favorites with each one's value as stored, from one read.
pub(super) fn favorites_read(db: &Database) -> Result<Vec<(Station, String)>, String> {
    let items = db.saved_list(OWNER, FAVORITES)?;
    let out: Vec<(Station, String)> = items
        .into_iter()
        .filter_map(|i| {
            let mut s = Station::from_json(&i.value)?;
            s.id = i.key;
            Some((s, i.value))
        })
        .collect();
    Ok(sort(out, |(s, _)| s))
}

/// The copy of `station` in `list`: the one with its id, else the first at
/// one of its addresses (two copies of one stream may both be there).
pub fn find<'a>(list: &'a [Station], station: &Station) -> Option<&'a Station> {
    list.iter().find(|s| s.id == station.id).or_else(|| list.iter().find(|s| s.same(station)))
}

pub fn is_favorite(favorites: &[Station], station: &Station) -> bool {
    favorites.iter().any(|f| f.same(station))
}

/// The station with the details the user's copy has, when it is known only
/// by its address (the queue's name, address and logo): a favorite or
/// recent station at that address, so its directory id, tags and the name
/// the user typed are kept.
pub fn known(db: &Database, station: &Station) -> Result<Station, String> {
    if station.uuid.is_some() {
        return Ok(station.clone());
    }
    let mine = favorites(db)?.into_iter().chain(recents(db)?).find(|s| s.same(station));
    Ok(match mine {
        // A name the user just typed wins over the one kept.
        Some(m) if station.own_name => Station { name: station.name.clone(), own_name: true, matched: station.matched.clone(), ..m },
        // Its playlist file names a stream the copy doesn't know yet.
        Some(m) if !station.former_urls.is_empty() && !m.urls().contains(&station.url.as_str()) => {
            let mut former_urls: Vec<String> = Vec::new();
            for u in station.former_urls.iter().map(String::as_str).chain(m.urls()) {
                if u != station.url && former_urls.len() < MAX_FORMER_URLS && !former_urls.iter().any(|f| f == u) {
                    former_urls.push(u.to_string());
                }
            }
            Station { url: station.url.clone(), former_urls, matched: station.matched.clone(), ..m }
        }
        Some(m) => Station { matched: station.matched.clone(), ..m },
        None => station.clone(),
    })
}

/// The user's own copy of a station, a favorite before a recent one.
pub fn mine_at(db: &Database, station: &Station) -> Result<Option<Station>, String> {
    if let Some(mine) = find(&favorites(db)?, station) {
        return Ok(Some(mine.clone()));
    }
    Ok(find(&recents(db)?, station).cloned())
}

/// Star or unstar a station. Starring one that is a favorite already (found
/// in Discover, added by its address) keeps what the user's copy has: its
/// place, name, note and any field a newer plugin wrote. A new one goes last,
/// with no note. Returns the changes for the sync providers.
pub fn set_favorite(db: &Database, station: &Station, on: bool) -> Result<Vec<SyncedSavedItem>, String> {
    let station = &known(db, station)?;
    let now = now_ms();
    let (gone, others): (Vec<Station>, Vec<Station>) = favorites(db)?.into_iter().partition(|f| f.same(station));
    let added = on.then(|| {
        let stamp = Some(newest_stamp(&others, now));
        match gone.first() {
            Some(mine) => {
                let mut again = freshened(mine, &station.kept());
                // A name typed just now wins over the one kept.
                if station.own_name {
                    again.name = station.name.clone();
                    again.own_name = true;
                }
                again.added_at = again.added_at.or(stamp);
                again
            }
            None => Station { added_at: stamp, rank: None, note: None, ..station.kept() },
        }
    });
    if !on {
        for g in &gone {
            if let Err(e) = name_recent(db, g) {
                log::error!("live radio: giving the recent station {} its last name failed: {e}", g.url);
            }
        }
    }
    let mut changes = Vec::new();
    for g in gone.iter().filter(|g| added.as_ref().is_none_or(|a| a.id != g.id)) {
        changes.extend(db.saved_write(OWNER, FAVORITES, &g.id, None, now)?);
    }
    if let Some(a) = added {
        changes.extend(db.saved_write(OWNER, FAVORITES, &a.id, Some(&a.saved_value()), now)?);
    }
    Ok(changes)
}

/// A favorite's name as it was last goes to the recent station it was played
/// as, whose copy is from then: unstarred, that copy is what shows.
fn name_recent(db: &Database, favorite: &Station) -> Result<(), String> {
    for before in db.live_radio_recents().map_err(|e| e.to_string())? {
        let Some(recent) = Station::from_json(&before).filter(|r| r.same(favorite)) else { continue };
        let next = Station { name: favorite.name.clone(), own_name: favorite.own_name, ..recent };
        let json = serde_json::to_string(&next).map_err(|e| e.to_string())?;
        db.live_radio_recent_update(&next.id, &before, &next.url, &json).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The recent stations, newest first.
pub fn recents(db: &Database) -> Result<Vec<Station>, String> {
    Ok(db.live_radio_recents().map_err(|e| e.to_string())?.iter().filter_map(|j| Station::from_json(j)).collect())
}

/// A station just played goes first among the recent ones. Its place and its
/// note stay the favorite's: a copy here would be out of date after an edit.
pub fn played(db: &Database, station: &Station) -> Result<(), String> {
    let kept = Station { rank: None, note: None, ..known(db, station)?.kept() };
    let json = serde_json::to_string(&kept).map_err(|e| e.to_string())?;
    let mut same: Vec<String> = vec![kept.id.clone()];
    same.extend(kept.urls().into_iter().map(String::from));
    // Rows of the same station under another id (an address it moved from).
    for r in recents(db)? {
        if r.same(&kept) {
            same.push(r.id);
        }
    }
    db.live_radio_recent_put(&kept.id, &kept.url, &json, &same, now_ms()).map_err(|e| e.to_string())
}

/// A station as the directory has it now, with what the user's copy keeps:
/// the name they typed, its place, their note, any field a newer plugin
/// wrote, and the addresses it moved from (a queue entry may still play one).
pub fn freshened(mine: &Station, fresh: &Station) -> Station {
    let mut f = fresh.clone();
    if mine.own_name {
        f.name = mine.name.clone();
        f.own_name = true;
    }
    f.added_at = mine.added_at;
    f.rank = mine.rank;
    f.note = mine.note.clone();
    f.extra.extend(mine.extra.clone());
    f.former_urls = mine.urls().into_iter().filter(|u| *u != f.url).take(MAX_FORMER_URLS).map(String::from).collect();
    f
}

static REFRESHED_AT: AtomicI64 = AtomicI64::new(0);

/// What a refresh found.
pub struct Refreshed {
    /// Today's numbers by uuid (listeners, offline), for the rows on screen.
    pub fresh: HashMap<String, Station>,
    /// Changes to the favorites, for the sync providers.
    pub changes: Vec<SyncedSavedItem>,
}

/// Favorites and recent stations as the directory has them now: logo,
/// address, quality, today's listeners and whether the stream works. One
/// request per 100 stations, at most once per `REFRESH_MS` unless `force`.
/// Stations the directory no longer lists are left as they are. None when
/// it wasn't time yet.
pub fn refresh(db: &Database, force: bool) -> Result<Option<Refreshed>, String> {
    let now = now_ms();
    if !force && now - REFRESHED_AT.load(Ordering::SeqCst) < REFRESH_MS {
        return Ok(None);
    }
    // Each with its value as stored, read once, so a write can check that
    // nothing (a star, a play, a sync) changed it while the directory was asked.
    let favs = favorites_read(db)?;
    let recent: Vec<(Station, String)> = db
        .live_radio_recents()
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter_map(|j| Some((Station::from_json(&j)?, j)))
        .collect();
    let mut uuids: Vec<String> = Vec::new();
    for (s, _) in favs.iter().chain(recent.iter()) {
        if let Some(u) = &s.uuid {
            if !uuids.contains(u) {
                uuids.push(u.clone());
            }
        }
    }
    if uuids.is_empty() {
        return Ok(Some(Refreshed { fresh: HashMap::new(), changes: Vec::new() }));
    }
    REFRESHED_AT.store(now, Ordering::SeqCst);
    let fresh: HashMap<String, Station> = match directory::by_uuids(&uuids) {
        Ok(list) => list.into_iter().filter_map(|s| Some((s.uuid.clone()?, s))).collect(),
        Err(e) => {
            REFRESHED_AT.store(0, Ordering::SeqCst);
            return Err(e);
        }
    };
    let changes = refresh_favorites(db, &favs, &fresh)?;
    for (mine, before) in &recent {
        let Some(f) = mine.uuid.as_ref().and_then(|u| fresh.get(u)) else { continue };
        let next = freshened(mine, f).kept();
        if next != mine.kept() {
            let json = serde_json::to_string(&next).map_err(|e| e.to_string())?;
            db.live_radio_recent_update(&mine.id, before, &next.url, &json).map_err(|e| e.to_string())?;
        }
    }
    Ok(Some(Refreshed { fresh, changes }))
}

/// Write the favorites (each with its value as stored) that the directory's
/// answer changes, and only those: each write goes to the user's other devices.
fn refresh_favorites(db: &Database, favs: &[(Station, String)], fresh: &HashMap<String, Station>) -> Result<Vec<SyncedSavedItem>, String> {
    let mut changes = Vec::new();
    for (mine, before) in favs {
        let Some(f) = mine.uuid.as_ref().and_then(|u| fresh.get(u)) else { continue };
        let value = freshened(mine, f).saved_value();
        // By what is read, not by the text stored: a field this version added
        // (`homepage`) is no change while the directory has nothing for it.
        if value != mine.saved_value() {
            changes.extend(db.live_radio_favorite_refresh(&mine.id, before, &value, now_ms())?);
        }
    }
    Ok(changes)
}

/// A small value of live radio's own.
pub fn setting(db: &Database, key: &str) -> Result<Option<String>, String> {
    db.live_radio_setting(key).map_err(|e| e.to_string())
}

pub fn set_setting(db: &Database, key: &str, value: &str) -> Result<(), String> {
    db.live_radio_set_setting(key, value).map_err(|e| e.to_string())
}

/// Discover's country (ISO code), also "Popular in …"; empty for any.
pub const COUNTRY: &str = "country";
/// Discover's language, by its name in the directory; empty for any.
pub const LANGUAGE: &str = "language";
/// How the Radio page lists the favorites: `BY_LISTENING`, else the user's order.
pub const FAVORITES_ORDER: &str = "favoritesOrder";
pub const BY_LISTENING: &str = "listened";
/// The Home shelf's last suggestions, so it has an answer at once.
pub const SHELF_PICKS: &str = "suggested";

pub fn stations_setting(db: &Database, key: &str) -> Vec<Station> {
    match setting(db, key) {
        Ok(Some(json)) => serde_json::from_str::<Vec<serde_json::Value>>(&json)
            .map(|v| v.iter().filter_map(|s| Station::from_json(&s.to_string())).collect())
            .unwrap_or_else(|e| {
                log::error!("live radio: the kept {key} are unreadable: {e}");
                Vec::new()
            }),
        Ok(None) => Vec::new(),
        Err(e) => {
            log::error!("live radio: reading the kept {key} failed: {e}");
            Vec::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn station(id: &str, url: &str) -> Station {
        Station { id: id.into(), uuid: Some(id.into()), name: id.to_uppercase(), url: url.into(), ..Station::default() }
    }

    #[test]
    fn favorites_keep_their_order_and_a_second_star_keeps_the_place() {
        let db = Database::new_in_memory().unwrap();
        let a = station("a", "https://a");
        let b = station("b", "https://b");
        assert_eq!(set_favorite(&db, &a, true).unwrap().len(), 1);
        std::thread::sleep(std::time::Duration::from_millis(2));
        set_favorite(&db, &b, true).unwrap();
        // `a` again, fresh from the directory: same place.
        set_favorite(&db, &Station { listeners_today: Some(9), ..a.clone() }, true).unwrap();
        let names: Vec<_> = favorites(&db).unwrap().into_iter().map(|s| s.name).collect();
        assert_eq!(names, ["A", "B"]);
        // Unstarred by its address under another id.
        let changes = set_favorite(&db, &Station::at("https://a", None, None), false).unwrap();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].value, None);
        assert_eq!(favorites(&db).unwrap().len(), 1);
    }

    #[test]
    fn a_favorite_starred_again_keeps_its_name_note_place_and_unknown_fields() {
        let db = Database::new_in_memory().unwrap();
        set_favorite(&db, &station("b", "https://b"), true).unwrap();
        let mine = r#"{"id":"a","uuid":"a","name":"Mine","ownName":true,"url":"https://a","addedAt":9,"rank":3.5,"note":"Jazz","votes":3}"#;
        db.saved_write(OWNER, FAVORITES, "a", Some(mine), 1).unwrap();
        let keeps = |name: &str| {
            let favs = favorites(&db).unwrap();
            assert_eq!(favs.len(), 2);
            let a = &favs[0];
            assert_eq!((a.id.as_str(), a.name.as_str(), a.own_name), ("a", name, true));
            assert_eq!((a.added_at, a.rank, a.note.as_deref()), (Some(9), Some(3.5), Some("Jazz")));
            assert_eq!(a.extra.get("votes"), Some(&serde_json::json!(3)));
        };
        // The directory's copy, from Discover.
        set_favorite(&db, &Station { image: Some("https://logo".into()), ..station("a", "https://a") }, true).unwrap();
        keeps("Mine");
        assert_eq!(favorites(&db).unwrap()[0].image.as_deref(), Some("https://logo"));
        // Added by its address, known there by the directory or not.
        set_favorite(&db, &Station::at("https://a", Some("a.example"), None), true).unwrap();
        keeps("Mine");
        // With a name typed in "Add a station".
        set_favorite(&db, &Station { own_name: true, name: "Typed".into(), ..station("a", "https://a") }, true).unwrap();
        keeps("Typed");
        // Added by its address before the directory listed it: one favorite still.
        set_favorite(&db, &Station { url: "https://a".into(), ..station("new-id", "https://a") }, true).unwrap();
        let favs = favorites(&db).unwrap();
        assert_eq!(favs.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["new-id", "b"]);
        assert_eq!(favs[0].note.as_deref(), Some("Jazz"));
    }

    #[test]
    fn a_new_favorite_goes_last_without_an_old_copys_place_or_note() {
        let db = Database::new_in_memory().unwrap();
        // Moved last, past any time it could be starred at.
        let far = now_ms() as f64 + 1e9 + 0.5;
        db.saved_write(OWNER, FAVORITES, "a", Some(&Station { rank: Some(far), ..station("a", "https://a") }.saved_value()), 1).unwrap();
        set_favorite(&db, &Station { rank: Some(1.0), note: Some("old".into()), added_at: Some(1), ..station("b", "https://b") }, true).unwrap();
        let favs = favorites(&db).unwrap();
        assert_eq!(favs.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        assert_eq!((favs[1].rank, favs[1].note.as_deref(), favs[1].added_at), (None, None, Some(far.floor() as i64 + 1)));
    }

    #[test]
    fn a_station_whose_playlist_file_names_a_new_stream_moves_there() {
        let db = Database::new_in_memory().unwrap();
        let file = "https://x/listen.pls";
        let own = Station { former_urls: vec![file.into()], ..Station::at("https://old", Some("X"), None) };
        set_favorite(&db, &own, true).unwrap();
        played(&db, &own).unwrap();
        // Opened by its file again, which names another stream now.
        let mine = mine_at(&db, &Station::at(file, None, None)).unwrap().unwrap();
        let at_file = super::super::playlist::at_file(mine, file.into());
        assert_eq!((at_file.url.as_str(), at_file.former_urls.clone()), (file, vec!["https://old".to_string()]));
        let moved = Station { id: "https://new".into(), url: "https://new".into(), former_urls: vec![file.into(), "https://old".into()], ..at_file };
        played(&db, &moved).unwrap();
        set_favorite(&db, &moved, true).unwrap();
        for kept in [recents(&db).unwrap(), favorites(&db).unwrap()] {
            assert_eq!(kept.len(), 1);
            assert_eq!(kept[0].url, "https://new");
            assert!(kept[0].urls().contains(&file) && kept[0].urls().contains(&"https://old"), "{:?}", kept[0].former_urls);
        }
        // A queue entry still at the old stream is that station, where it is now.
        assert_eq!(known(&db, &Station::at("https://old", None, None)).unwrap().url, "https://new");
    }

    #[test]
    fn an_unstarred_station_has_its_last_name_among_the_recent_ones() {
        let db = Database::new_in_memory().unwrap();
        let mine = Station { own_name: true, name: "Mine".into(), ..station("a", "https://a") };
        set_favorite(&db, &mine, true).unwrap();
        played(&db, &mine).unwrap();
        // The name was given back since.
        db.saved_write(OWNER, FAVORITES, "a", Some(&station("a", "https://a").saved_value()), now_ms()).unwrap();
        set_favorite(&db, &station("a", "https://a"), false).unwrap();
        let r = &recents(&db).unwrap()[0];
        assert_eq!((r.name.as_str(), r.own_name), ("A", false));
    }

    #[test]
    fn of_two_copies_of_a_stream_the_one_asked_for_is_found() {
        let db = Database::new_in_memory().unwrap();
        for id in ["a", "b"] {
            db.saved_write(OWNER, FAVORITES, id, Some(&station(id, "https://same").saved_value()), 1).unwrap();
        }
        let favs = favorites(&db).unwrap();
        assert_eq!(find(&favs, &station("b", "https://same")).unwrap().id, "b");
        assert_eq!(find(&favs, &Station::at("https://same", None, None)).unwrap().id, "a");
        assert!(find(&favs, &Station::at("https://else", None, None)).is_none());
    }

    #[test]
    fn a_recent_station_has_no_place_or_note() {
        let db = Database::new_in_memory().unwrap();
        played(&db, &Station { rank: Some(1.0), note: Some("n".into()), ..station("a", "https://a") }).unwrap();
        let r = &recents(&db).unwrap()[0];
        assert_eq!((r.rank, r.note.as_deref()), (None, None));
    }

    #[test]
    fn a_refreshed_station_keeps_the_users_name_and_old_address() {
        let mine = Station { own_name: true, name: "Mine".into(), added_at: Some(7), rank: Some(2.5), note: Some("n".into()), ..station("u", "https://old") };
        let fresh = Station { listeners_today: Some(3), ..station("u", "https://new") };
        let next = freshened(&mine, &fresh);
        assert_eq!((next.name.as_str(), next.own_name, next.added_at), ("Mine", true, Some(7)));
        assert_eq!((next.rank, next.note.as_deref()), (Some(2.5), Some("n")));
        assert_eq!(next.former_urls, ["https://old"]);
        assert_eq!(next.url, "https://new");
    }

    #[test]
    fn a_refresh_writes_a_website_only_when_the_directory_changes_it() {
        let db = Database::new_in_memory().unwrap();
        let refreshed = |stored: &str, homepage: Option<&str>| {
            db.saved_write(OWNER, FAVORITES, "a", Some(stored), 1).unwrap();
            let fresh = Station { homepage: homepage.map(String::from), ..station("a", "https://a") };
            let changes = refresh_favorites(&db, &favorites_read(&db).unwrap(), &HashMap::from([("a".to_string(), fresh)])).unwrap();
            let now = favorites_read(&db).unwrap().remove(0).1;
            assert_eq!(changes.len(), usize::from(now != stored));
            now
        };
        // As mobile saved it before it knew websites, and as the plugin does.
        let old = r#"{"addedAt":5,"bitrate":null,"codec":null,"country":null,"id":"a","image":null,"name":"A","tags":[],"url":"https://a","uuid":"a"}"#;
        let with = |homepage: &str| old.replace(r#""id""#, &format!(r#""homepage":{homepage},"id""#));
        assert_eq!(refreshed(old, None), old);
        assert_eq!(refreshed(&with("null"), None), with("null"));
        assert_eq!(refreshed(&with(r#""https://a.fm""#), Some("https://a.fm")), with(r#""https://a.fm""#));
        // What the directory says now is taken, a website gone too.
        assert_eq!(refreshed(old, Some("https://a.fm")), with(r#""https://a.fm""#));
        assert_eq!(refreshed(&with(r#""https://old.fm""#), Some("https://a.fm")), with(r#""https://a.fm""#));
        assert_eq!(refreshed(&with(r#""https://old.fm""#), None), with("null"));
    }

    #[test]
    fn a_station_played_again_replaces_its_old_row() {
        let db = Database::new_in_memory().unwrap();
        played(&db, &station("a", "https://a")).unwrap();
        played(&db, &station("b", "https://b")).unwrap();
        // Played again from the queue, known by its address only: it moves
        // first and keeps the directory's details.
        played(&db, &Station::at("https://a", Some("A by address"), None)).unwrap();
        let got: Vec<_> = recents(&db).unwrap().into_iter().map(|s| (s.name, s.uuid)).collect();
        assert_eq!(got, [("A".to_string(), Some("a".to_string())), ("B".to_string(), Some("b".to_string()))]);
        // Starred that way too: the favorite is the directory's station.
        set_favorite(&db, &Station::at("https://b", Some("B by address"), None), true).unwrap();
        assert_eq!(favorites(&db).unwrap()[0].uuid.as_deref(), Some("b"));
        // Added again with a typed name: the name is kept, as the user's own.
        set_favorite(&db, &Station { own_name: true, ..Station::at("https://b", Some("My B"), None) }, true).unwrap();
        let b = &favorites(&db).unwrap()[0];
        assert_eq!((b.name.as_str(), b.own_name, b.uuid.as_deref()), ("My B", true, Some("b")));
    }
}
