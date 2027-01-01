//! The favorites' order, and the names and notes the user gives them: the
//! Live Radio plugin's rules exactly (v0.15.0), since the desktop keeps the
//! plugin and both write the same saved items.
//!
//! A favorite's place is its `rank` once the user has moved it, else when it
//! was starred (`added_at`), so a new favorite goes last and favorites nobody
//! moved keep the order they always had. Moving one writes only that one: its
//! rank goes halfway between its new neighbours'. Only when no number is left
//! between them is the whole list numbered again.

use std::cmp::Ordering;

use crate::db::saved_items::SyncedSavedItem;
use crate::db::Database;

use super::playlist::host_name;
use super::{now_ms, store, trim, Station};

/// The gap a moved favorite's `rank` leaves to its neighbour at either end.
const RANK_STEP: f64 = 1024.0;
/// At most this long, in UTF-16 units as JavaScript counts them.
const MAX_NOTE: usize = 500;
const MAX_NAME: usize = 120;
/// How often a change is worked out again when a sync or a refresh got in between.
const TRIES: usize = 5;

/// A favorite's place (the plugin's `favoritePos`).
pub fn position(s: &Station) -> f64 {
    s.rank.filter(|r| r.is_finite()).unwrap_or(s.added_at.unwrap_or(0) as f64)
}

/// The user's order; ties (two devices starring at once) by name, compared
/// as JavaScript does.
fn compare(a: &Station, b: &Station) -> Ordering {
    position(a).total_cmp(&position(b)).then_with(|| a.name.encode_utf16().cmp(b.name.encode_utf16()))
}

pub fn sort<T>(mut list: Vec<T>, station: impl Fn(&T) -> &Station) -> Vec<T> {
    list.sort_by(|a, b| compare(station(a), station(b)));
    list
}

/// When a new favorite counts as starred: now, or just after the last one's
/// place, so it goes last. `favorites` are in order.
pub fn newest_stamp(favorites: &[Station], now: i64) -> i64 {
    favorites.last().map_or(now, |last| now.max(position(last).floor() as i64 + 1))
}

/// The ranks that put the favorite at `from` at `to` (the plugin's
/// `placeAt`): the stations that change, by their index in `list`, which is
/// in order. Halfway between its new neighbours, else every station numbered.
pub fn place_at(list: &[Station], from: usize, to: usize) -> Vec<(usize, f64)> {
    if from >= list.len() {
        return Vec::new();
    }
    let to = to.min(list.len() - 1);
    if from == to {
        return Vec::new();
    }
    let mut order: Vec<usize> = (0..list.len()).collect();
    let moved = order.remove(from);
    order.insert(to, moved);
    let place = |i: usize| position(&list[order[i]]);
    let prev = to.checked_sub(1).map(place);
    let next = (to + 1 < order.len()).then(|| place(to + 1));
    let rank = match (prev, next) {
        (Some(p), Some(n)) => (p + n) / 2.0,
        (Some(p), None) => p + RANK_STEP,
        (None, Some(n)) => n - RANK_STEP,
        (None, None) => return Vec::new(),
    };
    if prev.is_none_or(|p| rank > p) && next.is_none_or(|n| rank < n) {
        return vec![(moved, rank)];
    }
    let numbered = order.into_iter().enumerate().map(|(i, station)| (station, (i + 1) as f64 * RANK_STEP));
    numbered.filter(|(station, rank)| list[*station].rank != Some(*rank)).collect()
}

/// Work a change out from the favorites as they are and write it, again if
/// something else wrote one of them meanwhile.
fn change<T>(db: &Database, mut work: impl FnMut(&[(Station, String)]) -> Result<(Vec<(usize, Station)>, T), String>) -> Result<(Vec<SyncedSavedItem>, T), String> {
    for _ in 0..TRIES {
        let favorites = store::favorites_read(db)?;
        let (changed, out) = work(&favorites)?;
        let items: Vec<_> = changed.into_iter().map(|(i, next)| (favorites[i].0.id.clone(), favorites[i].1.clone(), next.saved_value())).collect();
        if let Some(written) = db.live_radio_favorites_write(&items, now_ms())? {
            return Ok((written, out));
        }
    }
    Err("Your favorites kept changing meanwhile. Try again.".into())
}

fn index_of(favorites: &[(Station, String)], id: &str) -> Result<usize, String> {
    favorites.iter().position(|(s, _)| s.id == id).ok_or_else(|| "This station isn't in your favorites any more.".to_string())
}

/// Move a favorite to just after the favorite `after`, or to the top. By its
/// neighbour, not a number: a sync may have added or removed others since the
/// user saw the list. Returns the changes for the sync providers.
pub fn move_after(db: &Database, id: &str, after: Option<&str>) -> Result<Vec<SyncedSavedItem>, String> {
    let (changes, ()) = change(db, |favorites| {
        let from = index_of(favorites, id)?;
        let to = match after {
            None => 0,
            Some(after) => {
                let at = index_of(favorites, after).map_err(|_| "The station above it isn't in your favorites any more.")?;
                // Taken out first, what is below it moves up one.
                if from <= at { at } else { at + 1 }
            }
        };
        let list: Vec<Station> = favorites.iter().map(|(s, _)| s.clone()).collect();
        let ranks = place_at(&list, from, to);
        Ok((ranks.into_iter().map(|(i, rank)| (i, Station { rank: Some(rank), ..list[i].clone() })).collect(), ()))
    })?;
    Ok(changes)
}

/// JavaScript's `\s`, which differs from Rust's whitespace in two characters.
fn is_js_space(c: char) -> bool {
    c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace())
}

/// The first `max` UTF-16 units (a character the cut would split is left out).
fn cut(s: &str, max: usize) -> &str {
    let mut units = 0;
    for (at, c) in s.char_indices() {
        units += c.len_utf16();
        if units > max {
            return &s[..at];
        }
    }
    s
}

/// A note as kept: its lines trimmed, at most one empty line in a row, at
/// most `MAX_NOTE` long. Empty means no note.
pub fn clean_note(text: &str) -> String {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut out = String::new();
    let mut empty = 0;
    for line in text.split('\n') {
        let mut clean = String::new();
        for c in line.chars() {
            match c {
                ' ' | '\t' | '\u{c}' | '\u{b}' | '\u{a0}' if clean.ends_with(' ') => {}
                ' ' | '\t' | '\u{c}' | '\u{b}' | '\u{a0}' => clean.push(' '),
                c => clean.push(c),
            }
        }
        let clean = clean.trim_matches(is_js_space);
        if clean.is_empty() {
            empty += 1;
            continue;
        }
        if !out.is_empty() {
            out.push_str(if empty > 0 { "\n\n" } else { "\n" });
        }
        empty = 0;
        out.push_str(clean);
    }
    cut(&out, MAX_NOTE).trim_matches(is_js_space).to_string()
}

/// A favorite with the name and note typed (the plugin's `editFavorite`),
/// and whether the directory must be asked for its name: the field was
/// cleared. A name is only the user's own if it differs from the one it had.
fn edited(s: &Station, name: Option<&str>, note: Option<&str>) -> (Station, bool) {
    let mut next = s.clone();
    let mut ask = false;
    match name.map(trim) {
        Some(typed) if typed.is_empty() => {
            if s.uuid.is_none() {
                next.name = host_name(&s.url);
            }
            // Also when it isn't marked as theirs: the last time it was
            // cleared the directory may have been out of reach.
            ask = s.uuid.is_some();
            next.own_name = false;
        }
        Some(typed) if typed != s.name => {
            next.name = cut(&typed, MAX_NAME).to_string();
            next.own_name = true;
        }
        _ => {}
    }
    if let Some(note) = note {
        next.note = Some(clean_note(note)).filter(|n| !n.is_empty());
    }
    (next, ask)
}

/// What an edit did.
pub struct Edited {
    /// For the sync providers.
    pub changes: Vec<SyncedSavedItem>,
    /// The name was cleared: the directory id whose name to fetch.
    pub listed_name_of: Option<String>,
}

/// Change a favorite's name and note; None leaves one as it is.
pub fn edit(db: &Database, id: &str, name: Option<&str>, note: Option<&str>) -> Result<Edited, String> {
    let (changes, listed_name_of, before) = change(db, |favorites| {
        let i = index_of(favorites, id)?;
        let (next, ask) = edited(&favorites[i].0, name, note);
        let uuid = next.uuid.clone().filter(|_| ask);
        let changed = if next == favorites[i].0 { Vec::new() } else { vec![(i, next)] };
        Ok((changed, (uuid, favorites[i].0.clone())))
    })
    .map(|(changes, (uuid, before))| (changes, uuid, before))?;
    if !changes.is_empty() && name.is_some() {
        if let Err(e) = db.live_radio_heard_set_address(&before.name, &before.url) {
            log::error!("live radio: keeping the songs heard on {} with it under its new name failed: {e}", before.url);
        }
    }
    Ok(Edited { changes, listed_name_of })
}

/// The user's stations `needle` (lower case, trimmed) finds: by name, then by note.
pub fn matching(stations: Vec<Station>, needle: &str) -> Vec<Station> {
    let (mut named, rest): (Vec<_>, Vec<_>) = stations.into_iter().partition(|s| s.name.to_lowercase().contains(needle));
    named.extend(rest.into_iter().filter(|s| s.note.as_ref().is_some_and(|n| trim(n).to_lowercase().contains(needle))));
    named
}

#[cfg(test)]
mod tests {
    use super::super::{FAVORITES, OWNER};
    use super::*;

    fn fav(id: &str, at: i64) -> Station {
        Station { id: id.into(), uuid: Some(id.into()), name: id.into(), url: format!("https://{id}"), added_at: Some(at), ..Station::default() }
    }

    fn with(stations: &[Station]) -> Database {
        let db = Database::new_in_memory().unwrap();
        for s in stations {
            db.saved_write(OWNER, FAVORITES, &s.id, Some(&s.saved_value()), 1).unwrap();
        }
        db
    }

    fn ids(list: &[Station]) -> Vec<&str> {
        list.iter().map(|s| s.id.as_str()).collect()
    }

    fn apply(list: &[Station], ranks: &[(usize, f64)]) -> Vec<Station> {
        let mut out = list.to_vec();
        for (i, r) in ranks {
            out[*i].rank = Some(*r);
        }
        sort(out, |s| s)
    }

    #[test]
    fn the_order_is_the_rank_else_when_it_was_starred_then_the_name() {
        let list = vec![fav("c", 30), Station { rank: Some(5.5), ..fav("z", 99) }, fav("b", 30), fav("a", 2), Station { added_at: None, ..fav("none", 0) }];
        assert_eq!(ids(&sort(list, |s| s)), ["none", "a", "z", "b", "c"]);
    }

    // The plugin's test of `placeAt`, case for case.
    #[test]
    fn a_move_goes_halfway_and_numbers_all_only_when_no_number_is_left() {
        let list = [fav("a", 100), fav("b", 200), fav("c", 300)];
        assert_eq!(place_at(&list, 2, 0), [(2, 100.0 - 1024.0)]);
        assert_eq!(place_at(&list, 0, 1), [(0, 250.0)]);
        assert_eq!(place_at(&list, 0, 2), [(0, 300.0 + 1024.0)]);
        assert_eq!(place_at(&list, 0, 99), [(0, 300.0 + 1024.0)]);
        assert!(place_at(&list, 1, 1).is_empty());
        assert!(place_at(&list, 3, 0).is_empty());
        // All tied: numbered.
        let tied = [fav("x", 0), fav("y", 0), fav("z", 0)];
        let ranks = place_at(&tied, 2, 1);
        assert_eq!(ranks, [(0, 1024.0), (2, 2048.0), (1, 3072.0)]);
        assert_eq!(ids(&apply(&tied, &ranks)), ["x", "z", "y"]);
        // A station that has its number already isn't written again.
        let half = [Station { rank: Some(1024.0), ..fav("x", 0) }, Station { rank: Some(1024.0), ..fav("y", 0) }, Station { rank: Some(1024.0), ..fav("z", 0) }];
        assert_eq!(place_at(&half, 2, 1), [(2, 2048.0), (1, 3072.0)]);
        // Back and forth in one gap until no number is left between them.
        let mut order = vec![fav("a", 1), fav("b", 2), fav("c", 3)];
        let mut numbered = false;
        for _ in 0..80 {
            let want = [order[0].id.clone(), order[2].id.clone(), order[1].id.clone()];
            let ranks = place_at(&order, 2, 1);
            numbered |= ranks.len() > 1;
            order = apply(&order, &ranks);
            assert_eq!(ids(&order), want);
        }
        assert!(numbered);
    }

    #[test]
    fn a_move_writes_only_the_moved_station_and_its_order_is_kept() {
        let db = with(&[fav("a", 10), fav("b", 20), fav("c", 30)]);
        let changes = move_after(&db, "c", None).unwrap();
        assert_eq!(changes.iter().map(|c| c.key.as_str()).collect::<Vec<_>>(), ["c"]);
        assert_eq!(changes[0].collection, "live-radio/favorites");
        assert!(changes[0].value.as_ref().unwrap().contains(r#""rank":-1014,"#));
        assert_eq!(ids(&store::favorites(&db).unwrap()), ["c", "a", "b"]);
        assert!(move_after(&db, "c", None).unwrap().is_empty());
        // Down and up, just after the one named.
        for (id, after, want) in [("c", "a", ["a", "c", "b"]), ("a", "b", ["c", "b", "a"]), ("a", "c", ["c", "a", "b"]), ("b", "c", ["c", "b", "a"])] {
            move_after(&db, id, Some(after)).unwrap();
            assert_eq!(ids(&store::favorites(&db).unwrap()), want);
            assert!(move_after(&db, id, Some(after)).unwrap().is_empty());
        }
        // A sync removed the one it was dropped under, or the station itself.
        assert!(move_after(&db, "a", Some("gone")).is_err());
        assert!(move_after(&db, "gone", None).is_err());
    }

    #[test]
    fn favorites_are_written_all_or_none_and_only_over_what_was_read() {
        let db = with(&[fav("a", 10), fav("b", 20)]);
        let read = store::favorites_read(&db).unwrap();
        let item = |i: usize, value: &str| (read[i].0.id.clone(), read[i].1.clone(), value.to_string());
        let note = Station { note: Some("sync".into()), ..fav("b", 20) }.saved_value();
        db.saved_write(OWNER, FAVORITES, "b", Some(&note), 2).unwrap();
        assert!(db.live_radio_favorites_write(&[item(0, "{}"), item(1, "{}")], 3).unwrap().is_none());
        assert_eq!(store::favorites_read(&db).unwrap()[0].1, read[0].1);
        assert_eq!(store::favorites(&db).unwrap()[1].note.as_deref(), Some("sync"));
    }

    // The plugin's test of `cleanNote`, and what JavaScript counts and trims.
    #[test]
    fn a_note_keeps_its_lines_trimmed_and_is_capped_as_in_javascript() {
        assert_eq!(clean_note("  Jazz   mornings \r\n\n\n\n ads at :30  "), "Jazz mornings\n\nads at :30");
        assert_eq!(clean_note("a\rb\n\nc\t\u{a0}d"), "a\nb\n\nc d");
        assert_eq!(clean_note("   \n "), "");
        assert_eq!(clean_note(&"x".repeat(600)).len(), 500);
        assert_eq!(clean_note(&"😀".repeat(300)).chars().count(), 250);
        assert_eq!(clean_note(&format!("{} y", "x".repeat(499))), "x".repeat(499));
        assert_eq!(clean_note("\u{feff}a\u{feff}"), "a");
    }

    #[test]
    fn a_name_is_the_users_only_when_it_differs_and_clearing_it_gives_it_back() {
        let listed = fav("u", 1);
        let (s, ask) = edited(&listed, Some("  My   station "), None);
        assert_eq!((s.name.as_str(), s.own_name, ask), ("My station", true, false));
        // Cleared: the directory's name comes with a refresh.
        let (s, ask) = edited(&s, Some(" "), None);
        assert_eq!((s.own_name, ask), (false, true));
        // Cleared again, the directory having been out of reach: asked again.
        assert_eq!(edited(&listed, Some(""), None), (listed.clone(), true));
        // A station of the user's own gets its host's.
        let own = Station { name: "Mine".into(), own_name: true, ..Station::at("https://www.radio.example:80/live", None, None) };
        let (s, ask) = edited(&own, Some(""), None);
        assert_eq!((s.name.as_str(), s.own_name, ask), ("radio.example", false, false));
        // Saving only a note leaves a long directory name alone.
        let long = Station { name: "A".repeat(150), ..fav("u", 1) };
        let (s, _) = edited(&long, Some(&long.name), Some(" hi "));
        assert_eq!((s.name.len(), s.own_name, s.note.as_deref()), (150, false, Some("hi")));
        assert_eq!(edited(&listed, Some(&"B".repeat(150)), None).0.name.len(), 120);
        // A cleared note is no note; one left out stays.
        assert_eq!(edited(&s, None, Some(" \n ")).0.note, None);
        assert_eq!(edited(&s, None, None).0, s);
    }

    #[test]
    fn an_edit_is_written_once_and_says_when_to_ask_the_directory() {
        let db = with(&[fav("a", 10)]);
        let e = edit(&db, "a", Some("Mine"), Some("n")).unwrap();
        assert_eq!((e.changes.len(), e.listed_name_of), (1, None));
        assert!(edit(&db, "a", Some("Mine"), Some("n")).unwrap().changes.is_empty());
        let e = edit(&db, "a", Some(""), None).unwrap();
        assert_eq!((e.changes.len(), e.listed_name_of.as_deref()), (1, Some("a")));
        assert_eq!(store::favorites(&db).unwrap()[0].note.as_deref(), Some("n"));
        assert!(edit(&db, "gone", None, Some("x")).is_err());
    }

    #[test]
    fn a_station_is_found_by_its_note_after_the_ones_found_by_name() {
        let noted = Station { note: Some("Best\nbefore 10am Jazz".into()), ..fav("a", 1) };
        let list = vec![noted, fav("jazz fm", 2), fav("c", 3)];
        assert_eq!(ids(&matching(list.clone(), "jazz")), ["jazz fm", "a"]);
        assert_eq!(ids(&matching(list, "best before 10")), ["a"]);
    }
}
