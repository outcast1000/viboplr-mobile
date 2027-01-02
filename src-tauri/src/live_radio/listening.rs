//! How long each station was listened to (#29): the plugin's listening stats
//! (`addListening`, `foldStats`), counted by the playback service
//! (`StationListening.kt`), so time with the screen off counts, and kept here.
//!
//! The service holds what it counted until it was recorded. Each piece has an
//! id: the ids recorded last are kept with the totals, written in one
//! transaction, so a piece offered again (Android ended the process in
//! between) is not counted twice.
//!
//! It stays on this phone: never sent, synced, given to plugins or put in the
//! usage data.

use std::collections::{BTreeMap, HashSet};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};
use tauri_plugin_vibo_player::{ListeningPiece, PlayerExt};

use crate::db::Database;

use super::{store, Station};

/// Months kept for each station; its total is of all time.
const MONTHS: usize = 13;
/// Stations listened to for less aren't listed.
const LISTED_MS: i64 = 60_000;

/// One at a time: a recording reads the totals, adds to them and writes them
/// back, and nothing may be recorded between the two halves of a clear.
static RECORDING: Mutex<()> = Mutex::new(());

/// A station's listening time, as kept (`db/live_radio.rs`, by its id).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Listened {
    /// The station as last known: it may be in none of the user's lists.
    pub station: Station,
    pub ms: i64,
    /// Listens of two minutes or more.
    pub listens: i64,
    /// ms by month ("2027-01"), the last `MONTHS`.
    pub months: BTreeMap<String, i64>,
}

impl Listened {
    fn new(station: Station) -> Listened {
        Listened { station, ms: 0, listens: 0, months: BTreeMap::new() }
    }

    fn add(&mut self, ms: i64, listens: i64, months: impl IntoIterator<Item = (String, i64)>) {
        self.ms += ms;
        self.listens += listens;
        for (month, ms) in months {
            *self.months.entry(month).or_default() += ms;
        }
        while self.months.len() > MONTHS {
            self.months.pop_first();
        }
    }
}

/// `mine` as the totals keep it: without what is a favorite's or a day's, and
/// still known by the addresses `before` had (the directory moves stations).
fn remembered(mine: &Station, before: &Station) -> Station {
    let mut s = Station { added_at: None, rank: None, note: None, ..mine.kept() };
    for url in before.urls() {
        if !s.urls().contains(&url) && s.former_urls.len() < store::MAX_FORMER_URLS {
            s.former_urls.push(url.to_string());
        }
    }
    s
}

/// The user's stations: what says which station time belongs to.
struct Mine {
    favorites: Vec<Station>,
    recents: Vec<Station>,
}

impl Mine {
    fn read(db: &Database) -> Result<Mine, String> {
        Ok(Mine { favorites: store::favorites(db)?, recents: store::recents(db)? })
    }

    /// The one that `s` is. Its id or the address it has now goes before one
    /// it had: the directory may list another station there since. A recent
    /// copy of a favorite's stream is the favorite, as everywhere.
    fn find(&self, s: &Station) -> Option<&Station> {
        let now = |list: &'_ [Station]| list.iter().position(|m| m.id == s.id).or_else(|| list.iter().position(|m| m.url == s.url));
        now(&self.favorites)
            .map(|i| &self.favorites[i])
            .or_else(|| now(&self.recents).map(|i| &self.recents[i]))
            .or_else(|| self.favorites.iter().chain(&self.recents).find(|m| moved(m, s)))
    }
}

/// One station by an address either had before, unless the directory lists
/// them as two.
fn moved(a: &Station, b: &Station) -> bool {
    a.same(b) && (a.uuid.is_none() || b.uuid.is_none() || a.uuid == b.uuid)
}

/// The totals with each under the station's id among the user's stations,
/// when it is one: time kept under an address before the id was known, or
/// under an older address, goes to the station.
fn settled(all: Vec<Listened>, mine: &Mine) -> Vec<Listened> {
    let mut out: Vec<Listened> = Vec::new();
    for mut l in all {
        if let Some(known) = mine.find(&l.station) {
            l.station = remembered(known, &l.station);
        }
        match out.iter_mut().find(|o| o.station.id == l.station.id) {
            Some(o) => {
                o.station = remembered(&o.station, &l.station);
                o.add(l.ms, l.listens, l.months);
            }
            None => out.push(l),
        }
    }
    out
}

/// Add the pieces not recorded yet to the totals, and answer with them all.
pub fn record(db: &Database, pieces: &[ListeningPiece]) -> Result<Vec<Listened>, String> {
    let (rows, recorded) = db.live_radio_listening().map_err(|e| e.to_string())?;
    let kept: Vec<Listened> = rows
        .iter()
        .filter_map(|json| serde_json::from_str(json).inspect_err(|e| log::error!("live radio: unreadable listening time: {e}")).ok())
        .collect();
    let recorded: HashSet<String> = recorded.into_iter().collect();
    let mine = Mine::read(db)?;
    let mut all = settled(kept.clone(), &mine);
    for p in pieces.iter().filter(|p| !recorded.contains(&p.id)) {
        let at = Station::at(&p.url, Some(&p.station), None);
        let station = mine.find(&at).map(|known| remembered(known, &at));
        let i = match &station {
            Some(s) => all.iter().position(|l| l.station.id == s.id),
            // One not among the user's stations any more.
            None => all.iter().position(|l| l.station.url == at.url).or_else(|| all.iter().position(|l| l.station.same(&at))),
        };
        let i = i.unwrap_or_else(|| {
            all.push(Listened::new(station.unwrap_or(at)));
            all.len() - 1
        });
        all[i].add(p.ms, p.listens, [(p.month.clone(), p.ms)]);
    }
    if !pieces.is_empty() || all != kept {
        let rows = all
            .iter()
            .map(|l| Ok((l.station.id.clone(), serde_json::to_string(l).map_err(|e| e.to_string())?)))
            .collect::<Result<Vec<_>, String>>()?;
        // The service offers a piece until it is removed: only the ids it
        // offers now can come again. With none, the kept ones do no harm.
        let ids: Option<Vec<&str>> = (!pieces.is_empty()).then(|| pieces.iter().map(|p| p.id.as_str()).collect());
        db.live_radio_listening_put(&rows, ids.as_deref()).map_err(|e| e.to_string())?;
    }
    Ok(all)
}

/// Record what the service counted until now, and answer with the totals. A
/// service that can't be asked is logged: what is kept is still right.
pub fn take<R: Runtime>(app: &AppHandle<R>, db: &Database) -> Result<Vec<Listened>, String> {
    let _guard = RECORDING.lock().unwrap_or_else(|e| e.into_inner());
    let player = app.player();
    let pieces = player.read_listening().unwrap_or_else(|e| {
        log::error!("live radio: reading the listening time the player counted failed: {e}");
        Vec::new()
    });
    let all = record(db, &pieces)?;
    if !pieces.is_empty() {
        let ids: Vec<String> = pieces.into_iter().map(|p| p.id).collect();
        if let Err(e) = player.remove_listening(&ids) {
            log::error!("live radio: {} recorded pieces of listening time stay with the player: {e}", ids.len());
        }
    }
    Ok(all)
}

/// `take` where nobody waits for the totals: soon after the time was counted,
/// while the station is still among the user's own, which know its id.
pub fn catch_up<R: Runtime>(app: &AppHandle<R>, db: &Database) {
    if let Err(e) = take(app, db) {
        log::error!("live radio: recording the listening time failed: {e}");
    }
}

/// Forget all of it, also what the service still holds and is counting now.
pub fn clear<R: Runtime>(app: &AppHandle<R>, db: &Database) -> Result<(), String> {
    let _guard = RECORDING.lock().unwrap_or_else(|e| e.into_inner());
    app.player().clear_listening()?;
    db.live_radio_listening_clear().map_err(|e| e.to_string())
}

/// A station with the time listened to it, for the webview.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListenedStation {
    /// The user's own copy when there is one.
    pub station: Station,
    pub secs: i64,
    pub month_secs: i64,
    pub listens: i64,
}

/// The stations listened to for a minute or more, `month` ("2027-01") beside
/// the total. `mine`: the user's stations, as shown elsewhere (each total is
/// under its station's id).
pub fn listed(all: Vec<Listened>, mine: &[Station], month: &str) -> Vec<ListenedStation> {
    all.into_iter()
        .filter(|l| l.ms >= LISTED_MS)
        .map(|l| ListenedStation {
            secs: l.ms / 1000,
            month_secs: l.months.get(month).copied().unwrap_or(0) / 1000,
            listens: l.listens,
            station: mine.iter().find(|s| s.id == l.station.id).cloned().unwrap_or(l.station),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::live_radio::{now_ms, FAVORITES, OWNER};

    fn station(id: &str, url: &str) -> Station {
        Station { id: id.into(), uuid: Some(id.into()), name: id.to_uppercase(), url: url.into(), ..Station::default() }
    }

    fn piece(id: &str, url: &str, month: &str, secs: i64) -> ListeningPiece {
        ListeningPiece { id: id.into(), url: url.into(), station: "As played".into(), month: month.into(), ms: secs * 1000, listens: 1 }
    }

    fn favorite(db: &Database, s: &Station) {
        db.saved_write(OWNER, FAVORITES, &s.id, Some(&s.saved_value()), 1).unwrap();
    }

    /// (id, seconds, listens), as kept.
    fn totals(db: &Database) -> Vec<(String, i64, i64)> {
        let mut t: Vec<_> = record(db, &[]).unwrap().into_iter().map(|l| (l.station.id, l.ms / 1000, l.listens)).collect();
        t.sort();
        t
    }

    fn total(id: &str, secs: i64, listens: i64) -> (String, i64, i64) {
        (id.into(), secs, listens)
    }

    #[test]
    fn a_piece_offered_again_is_recorded_once() {
        let db = Database::new_in_memory().unwrap();
        let (a, b) = (piece("1", "https://a", "2027-01", 60), piece("2", "https://a", "2027-01", 30));
        record(&db, std::slice::from_ref(&a)).unwrap();
        // The process ended before the service heard: both come, one is new.
        record(&db, &[a.clone(), b.clone()]).unwrap();
        // Reading the totals in between forgets no id.
        assert_eq!(totals(&db), [total("https://a", 90, 2)]);
        record(&db, &[a, b]).unwrap();
        assert_eq!(totals(&db), [total("https://a", 90, 2)]);
        // The service let go of them: so do we.
        record(&db, &[piece("3", "https://a", "2027-01", 10)]).unwrap();
        assert_eq!(db.live_radio_listening().unwrap().1, ["3"]);
        assert_eq!(totals(&db), [total("https://a", 100, 3)]);
    }

    #[test]
    fn a_month_has_its_own_time_and_only_the_last_thirteen_are_kept() {
        let db = Database::new_in_memory().unwrap();
        let mut pieces: Vec<_> = (1..=12).map(|m| piece(&format!("p{m}"), "https://a", &format!("2026-{m:02}"), 60)).collect();
        pieces.push(piece("x", "https://a", "2027-01", 90));
        pieces.push(piece("y", "https://a", "2027-02", 30));
        pieces.push(piece("z", "https://b", "2027-02", 59));
        let all = record(&db, &pieces).unwrap();
        assert_eq!(all[0].months.len(), 13);
        assert_eq!(all[0].months.keys().next().unwrap(), "2026-02");
        let january = listed(all.clone(), &[], "2027-01");
        // The all-time total keeps the month that went; under a minute isn't listed.
        assert_eq!(january.iter().map(|l| (l.secs, l.month_secs)).collect::<Vec<_>>(), [(840, 90)]);
        assert_eq!(listed(all, &[], "2027-03")[0].month_secs, 0);
    }

    #[test]
    fn time_goes_to_the_station_when_its_id_is_found_later() {
        let db = Database::new_in_memory().unwrap();
        record(&db, &[piece("1", "https://a", "2026-12", 60)]).unwrap();
        assert_eq!(totals(&db), [total("https://a", 60, 1)]);
        favorite(&db, &station("a", "https://a"));
        assert_eq!(totals(&db), [total("a", 60, 1)]);
        record(&db, &[piece("2", "https://a", "2027-01", 60)]).unwrap();
        let all = record(&db, &[]).unwrap();
        assert_eq!((all.len(), all[0].ms, all[0].months.len()), (1, 120_000, 2));
    }

    #[test]
    fn time_stays_with_a_station_the_directory_moved() {
        let db = Database::new_in_memory().unwrap();
        favorite(&db, &station("a", "https://old"));
        record(&db, &[piece("1", "https://old", "2027-01", 60)]).unwrap();
        // A refresh gave it a new address; the queue may still play the old one.
        favorite(&db, &Station { former_urls: vec!["https://old".into()], ..station("a", "https://new") });
        record(&db, &[piece("2", "https://new", "2027-01", 60), piece("3", "https://old", "2027-01", 60)]).unwrap();
        assert_eq!(totals(&db), [total("a", 180, 3)]);
        // Known anew from Discover, without the old address: ours remembers it,
        // also when the station is in none of the user's lists any more.
        favorite(&db, &station("a", "https://new"));
        record(&db, &[]).unwrap();
        db.saved_write(OWNER, FAVORITES, "a", None, 2).unwrap();
        record(&db, &[piece("4", "https://old", "2027-01", 60)]).unwrap();
        assert_eq!(totals(&db), [total("a", 240, 4)]);
    }

    #[test]
    fn a_copy_of_a_favorites_stream_is_one_station_with_it() {
        let db = Database::new_in_memory().unwrap();
        store::played(&db, &station("b", "https://same")).unwrap();
        record(&db, &[piece("1", "https://same", "2027-01", 600)]).unwrap();
        assert_eq!(totals(&db), [total("b", 600, 1)]);
        // Another directory entry of the same stream is starred.
        favorite(&db, &station("a", "https://same"));
        record(&db, &[piece("2", "https://same", "2027-01", 60)]).unwrap();
        assert_eq!(totals(&db), [total("a", 660, 2)]);
    }

    #[test]
    fn a_station_at_an_address_another_had_keeps_its_own_time() {
        let db = Database::new_in_memory().unwrap();
        favorite(&db, &Station { former_urls: vec!["https://x".into()], ..station("a", "https://y") });
        record(&db, &[piece("1", "https://y", "2027-01", 60)]).unwrap();
        store::played(&db, &station("b", "https://x")).unwrap();
        record(&db, &[piece("2", "https://x", "2027-01", 300)]).unwrap();
        let both = [total("a", 60, 1), total("b", 300, 1)];
        assert_eq!(totals(&db), both);
        // Also once it is no recent station any more.
        db.live_radio_recent_put("c", "https://c", "{}", &["b".into()], now_ms()).unwrap();
        assert_eq!(totals(&db), both);
    }

    #[test]
    fn two_favorites_of_one_stream_dont_pass_the_time_back_and_forth() {
        let db = Database::new_in_memory().unwrap();
        favorite(&db, &station("a", "https://same"));
        favorite(&db, &station("b", "https://same"));
        record(&db, &[piece("1", "https://same", "2027-01", 60)]).unwrap();
        let before = db.live_radio_listening().unwrap();
        assert_eq!(totals(&db), [total("a", 60, 1)]);
        assert_eq!(db.live_radio_listening().unwrap(), before);
    }

    #[test]
    fn the_users_copy_is_shown_and_its_note_and_place_stay_the_favorites() {
        let db = Database::new_in_memory().unwrap();
        let mine = Station { name: "Mine".into(), own_name: true, note: Some("Jazz".into()), rank: Some(2.0), ..station("a", "https://a") };
        favorite(&db, &mine);
        let all = record(&db, &[piece("1", "https://a", "2027-01", 60)]).unwrap();
        assert_eq!((all[0].station.note.as_deref(), all[0].station.rank), (None, None));
        let shown = listed(all.clone(), &store::favorites(&db).unwrap(), "2027-01");
        assert_eq!(shown[0].station.note.as_deref(), Some("Jazz"));
        // In none of the lists: as last known.
        assert_eq!(listed(all, &[], "2027-01")[0].station.name, "Mine");
    }

    #[test]
    fn a_clear_forgets_the_totals() {
        let db = Database::new_in_memory().unwrap();
        record(&db, &[piece("1", "https://a", "2027-01", 60)]).unwrap();
        db.live_radio_listening_clear().unwrap();
        assert!(totals(&db).is_empty());
        assert_eq!(db.live_radio_listening().unwrap(), (Vec::new(), Vec::new()));
    }
}
