//! Live radio's commands for the webview (`src/liveRadio/api.ts`). Each
//! failure is logged here and handed back as a sentence the user can read.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tauri_plugin_vibo_player::PlayerExt;

use crate::db::live_radio::HeardSong;
use crate::db::saved_items::SyncedSavedItem;
use crate::db::Database;
use crate::AppState;

use super::directory::{self, Choice, Filters, SearchPage};
use super::earlier::{self, Earlier, Player};
use super::listening::{self, ListenedStation};
use super::on_air::{self, AirList, History, OnAirSong};
use super::suggest::{self, Suggestions};
use super::{favorites, migrate, opened, playlist, store, trim, Station};

/// The webview hands these to the sync providers (`saved.sync.onLocalChange`),
/// as it does a plugin's own `saved.put`.
pub const SAVED_CHANGE_EVENT: &str = "saved-local-change";

fn run<T>(what: &str, r: Result<T, String>) -> Result<T, String> {
    r.map_err(|e| {
        log::error!("{what} failed: {e}");
        e
    })
}

async fn blocking<T: Send + 'static>(what: &'static str, f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    run(what, crate::commands::run_blocking(f).await)
}

fn announce<R: Runtime>(app: &AppHandle<R>, changes: Vec<SyncedSavedItem>) {
    if changes.is_empty() {
        return;
    }
    if let Err(e) = app.emit(SAVED_CHANGE_EVENT, changes) {
        log::error!("live radio: handing favorites to the sync providers failed: {e}");
    }
}

/// Today's numbers for stations the directory listed lately (listeners,
/// offline), by uuid: favorites and recents are kept without them.
static TODAY: LazyLock<Mutex<HashMap<String, Station>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn with_today(list: Vec<Station>) -> Vec<Station> {
    let today = TODAY.lock().unwrap();
    list.into_iter()
        .map(|s| match s.uuid.as_ref().and_then(|u| today.get(u)) {
            Some(t) => Station { listeners_today: t.listeners_today, offline: t.offline, worked_at: t.worked_at, ..s },
            None => s,
        })
        .collect()
}

/// The directory's own name for a station it listed lately, by uuid. Not the
/// name on the user's copy: that may be one they typed, also when it isn't
/// marked `own_name` (`favorites::edited` leaves a cleared name in place until
/// a refresh), and this one may leave the phone (`classify.rs`).
pub(super) fn listed_name(uuid: &str) -> Option<String> {
    TODAY.lock().unwrap().get(uuid).map(|s| s.name.clone())
}

/// Only stations as the directory answered them, never the user's copies:
/// `listed_name` goes by it.
fn remember_today(stations: &[Station]) {
    let mut today = TODAY.lock().unwrap();
    for s in stations {
        if let Some(u) = &s.uuid {
            today.insert(u.clone(), s.clone());
        }
    }
}

// ---- The one-time move from the plugin ------------------------------------

/// What the move from the plugin left for the webview: a failure to say, and
/// favorites to hand to the sync providers (it ran before they were up).
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub error: Option<String>,
    pub changes: Vec<SyncedSavedItem>,
}

pub struct MoveStatus(pub Mutex<Status>);

/// At startup: move what the plugin kept (once), and remove its last
/// installed update, which nothing loads any more.
pub fn start<R: Runtime>(app: &AppHandle<R>, db: &Database) {
    opened::start(app);
    let status = match migrate::run(db) {
        Ok(Some(m)) => {
            log::info!("live radio: moved from the plugin: {} favorites, {} recent stations, {} songs heard", m.favorites, m.recents, m.heard);
            Status { error: None, changes: m.changes }
        }
        Ok(None) => Status::default(),
        Err(e) => {
            log::error!("live radio: moving your stations from the Live Radio plugin failed: {e}");
            Status { error: Some(format!("Moving your radio stations over failed: {e}. It is tried again at the next start.")), changes: Vec::new() }
        }
    };
    app.manage(MoveStatus(Mutex::new(status)));
    match crate::plugins::user_plugins_dir(app).map(|d| d.join(super::OWNER)) {
        Ok(dir) if dir.exists() => {
            if let Err(e) = std::fs::remove_dir_all(&dir) {
                log::error!("live radio: removing the old plugin's update in {} failed: {e}", dir.display());
            }
        }
        Ok(_) => {}
        Err(e) => log::error!("live radio: finding the old plugin's folder failed: {e}"),
    }
}

/// The move's outcome, once: what it says is handed over and forgotten.
#[tauri::command]
pub fn live_radio_status(status: State<'_, MoveStatus>) -> Status {
    std::mem::take(&mut *status.0.lock().unwrap())
}

// ---- The user's stations --------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mine {
    pub favorites: Vec<Station>,
    /// Recently played, favorites left out.
    pub recents: Vec<Station>,
}

fn mine(db: &Database) -> Result<Mine, String> {
    let favorites = store::favorites(db)?;
    let recents = store::recents(db)?.into_iter().filter(|r| !store::is_favorite(&favorites, r)).collect();
    Ok(Mine { favorites: with_today(favorites), recents: with_today(recents) })
}

/// Favorites and recent stations, as kept (no network).
#[tauri::command]
pub async fn live_radio_mine(state: State<'_, AppState>) -> Result<Mine, String> {
    let db = state.db.clone();
    blocking("live_radio_mine", move || mine(&db)).await
}

/// Favorites and recent stations fresh from the directory (at most every 10
/// minutes unless `force`).
#[tauri::command]
pub async fn live_radio_refresh<R: Runtime>(app: AppHandle<R>, state: State<'_, AppState>, force: bool) -> Result<Mine, String> {
    let db = state.db.clone();
    blocking("live_radio_refresh", move || {
        if let Some(r) = store::refresh(&db, force).map_err(|e| format!("Couldn't refresh your stations: {e}"))? {
            remember_today(&r.fresh.into_values().collect::<Vec<_>>());
            announce(&app, r.changes);
        }
        mine(&db)
    })
    .await
}

/// Star or unstar a station; the favorites after.
#[tauri::command]
pub async fn live_radio_set_favorite<R: Runtime>(app: AppHandle<R>, state: State<'_, AppState>, station: Station, on: bool) -> Result<Mine, String> {
    let db = state.db.clone();
    blocking("live_radio_set_favorite", move || {
        announce(&app, store::set_favorite(&db, &station, on)?);
        mine(&db)
    })
    .await
}

/// Move a favorite to just after the favorite `after`, or to the top.
#[tauri::command]
pub async fn live_radio_move_favorite<R: Runtime>(app: AppHandle<R>, state: State<'_, AppState>, id: String, after: Option<String>) -> Result<(), String> {
    let db = state.db.clone();
    blocking("live_radio_move_favorite", move || {
        announce(&app, favorites::move_after(&db, &id, after.as_deref())?);
        Ok(())
    })
    .await
}

/// Change a favorite's name and note; what is left out stays. An empty name
/// gives back the directory's, asked for at once. Returns why that name
/// couldn't be had yet, to tell the user.
#[tauri::command]
pub async fn live_radio_edit_favorite<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    id: String,
    name: Option<String>,
    note: Option<String>,
) -> Result<Option<String>, String> {
    let db = state.db.clone();
    blocking("live_radio_edit_favorite", move || {
        let edited = favorites::edit(&db, &id, name.as_deref(), note.as_deref())?;
        announce(&app, edited.changes);
        let Some(uuid) = edited.listed_name_of else { return Ok(None) };
        match store::refresh(&db, true) {
            Ok(r) => {
                let (fresh, changes) = r.map(|r| (r.fresh, r.changes)).unwrap_or_default();
                let listed = fresh.contains_key(&uuid);
                remember_today(&fresh.into_values().collect::<Vec<_>>());
                announce(&app, changes);
                Ok((!listed).then(|| "The station directory doesn't list this station any more, so it keeps the name it had.".to_string()))
            }
            // The edit is kept; the next refresh that works brings the name.
            Err(e) => {
                log::error!("live radio: asking the directory for the name of {uuid} failed: {e}");
                Ok(Some("Couldn't reach the station directory. Its name for this station comes back once it can be reached.".to_string()))
            }
        }
    })
    .await
}

/// A station the app plays (a queue entry, Now Playing) as live radio knows
/// it: a favorite or recent one with that id (when it is known) or at that
/// address, else one made from it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Known {
    pub station: Station,
    pub favorite: bool,
}

#[tauri::command]
pub async fn live_radio_station_at(state: State<'_, AppState>, id: Option<String>, url: String, name: Option<String>, image: Option<String>) -> Result<Known, String> {
    let db = state.db.clone();
    blocking("live_radio_station_at", move || {
        let m = mine(&db)?;
        let at = Station::at(&url, name.as_deref(), image.as_deref());
        let asked = Station { id: id.unwrap_or_else(|| url.clone()), ..at.clone() };
        let favorite = store::find(&m.favorites, &asked);
        let known = favorite.or_else(|| store::find(&m.recents, &asked)).cloned();
        Ok(Known { favorite: favorite.is_some(), station: known.unwrap_or(at) })
    })
    .await
}

/// A station started playing (the webview plays it through the queue): it
/// goes first among the recent ones, and the play is counted at the
/// directory, which ranks stations by it.
#[tauri::command]
pub async fn live_radio_played<R: Runtime>(app: AppHandle<R>, state: State<'_, AppState>, station: Station) -> Result<(), String> {
    let db = state.db.clone();
    if let Some(uuid) = station.uuid.clone() {
        std::thread::spawn(move || {
            if let Err(e) = directory::count_play(&uuid) {
                log::error!("live radio: couldn't count the play of {uuid}: {e}");
            }
        });
    }
    blocking("live_radio_played", move || {
        // First: the recent station that goes may be one just listened to.
        listening::catch_up(&app, &db);
        store::played(&db, &station)
    })
    .await
}

// ---- Listening time --------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listening {
    pub stations: Vec<ListenedStation>,
    /// The Radio page lists the favorites most listened first.
    pub favorites_by_listening: bool,
}

/// How long each station was listened to, until now: in all, and in `month`
/// ("2027-01", the webview's: it knows the phone's clock).
#[tauri::command]
pub async fn live_radio_listening<R: Runtime>(app: AppHandle<R>, state: State<'_, AppState>, month: String) -> Result<Listening, String> {
    let db = state.db.clone();
    blocking("live_radio_listening", move || {
        let all = listening::take(&app, &db)?;
        let m = mine(&db)?;
        let stations: Vec<Station> = m.favorites.into_iter().chain(m.recents).collect();
        Ok(Listening {
            stations: listening::listed(all, &stations, &month),
            favorites_by_listening: store::setting(&db, store::FAVORITES_ORDER)?.as_deref() == Some(store::BY_LISTENING),
        })
    })
    .await
}

/// Forget how long each station was listened to. What plays on counts from here.
#[tauri::command]
pub async fn live_radio_listening_clear<R: Runtime>(app: AppHandle<R>, state: State<'_, AppState>) -> Result<(), String> {
    let db = state.db.clone();
    blocking("live_radio_listening_clear", move || listening::clear(&app, &db)).await
}

/// How the Radio page lists the favorites; Home keeps the user's order.
#[tauri::command]
pub async fn live_radio_set_favorites_order(state: State<'_, AppState>, by_listening: bool) -> Result<(), String> {
    let db = state.db.clone();
    blocking("live_radio_set_favorites_order", move || {
        store::set_setting(&db, store::FAVORITES_ORDER, if by_listening { store::BY_LISTENING } else { "yours" })
    })
    .await
}

/// A station of the user's own, by its stream address or a .pls / .m3u
/// file, added to the favorites. Returns it.
#[tauri::command]
pub async fn live_radio_add<R: Runtime>(app: AppHandle<R>, state: State<'_, AppState>, url: String, name: Option<String>) -> Result<Station, String> {
    let db = state.db.clone();
    blocking("live_radio_add", move || {
        let url = trim(&url);
        if !super::is_http(&url) {
            return Err("Enter the station's stream address, starting with http:// or https://".into());
        }
        let station = playlist::station_at(&url, name.as_deref()).map_err(|e| {
            log::error!("live radio: reading {url} failed: {e}");
            "Couldn't read a stream address from that playlist file. Try the station's direct stream address.".to_string()
        })?;
        announce(&app, store::set_favorite(&db, &station, true)?);
        // One that was a favorite already keeps the name it has there.
        Ok(store::favorites(&db)?.into_iter().find(|f| f.same(&station)).unwrap_or(station))
    })
    .await
}

// ---- A station from outside: a link, a file, an address typed in Search ----

/// The station at an address nobody vouches for: the user's own copy, else the
/// directory's entry, still playing the address given; None when neither knows
/// it. Only the directory is asked, never the address itself.
#[tauri::command]
pub async fn live_radio_identify(state: State<'_, AppState>, url: String) -> Result<Option<Station>, String> {
    let db = state.db.clone();
    blocking("live_radio_identify", move || {
        if !super::is_http(&url) {
            return Err("Not a station's address".into());
        }
        if let Some(mine) = store::mine_at(&db, &Station::at(&url, None, None))? {
            // A playlist file is read again: it may name a newer stream than
            // the one the copy was last played at.
            let mine = if playlist::is_playlist_url(&url) { playlist::at_file(mine, url) } else { mine };
            return Ok(with_today(vec![mine]).pop());
        }
        let listed = directory::by_url(&url).map_err(|e| unreachable("looking a station up by its address failed", &e))?;
        remember_today(listed.as_slice());
        Ok(listed.map(|s| Station { url, ..s }))
    })
    .await
}

/// A station whose address is a .pls / .m3u file, with the stream it names:
/// asked only once the user plays or stars it. Any other comes back as it is.
#[tauri::command]
pub async fn live_radio_with_stream(station: Station) -> Result<Station, String> {
    blocking("live_radio_with_stream", move || {
        playlist::with_stream(station).map_err(|e| {
            log::error!("live radio: reading a station's playlist file failed: {e}");
            "Couldn't read a stream address from its playlist file.".to_string()
        })
    })
    .await
}

// ---- Discover -------------------------------------------------------------

/// The directory didn't answer: logged with what was asked, said in words.
fn unreachable(what: &str, e: &str) -> String {
    log::error!("live radio: {what}: {e}");
    "Couldn't reach the station directory. Check your connection and try again.".to_string()
}

/// One page of Discover's search by name and filters, or like a station.
#[tauri::command]
pub async fn live_radio_search(filters: Filters, offset: u32, similar_id: Option<String>) -> Result<SearchPage, String> {
    blocking("live_radio_search", move || {
        directory::search(&filters, offset, directory::PAGE, similar_id.as_deref())
            .map_err(|e| unreachable("station search failed", &e))
            .inspect(|p| remember_today(&p.stations))
    })
    .await
}

/// Stations by a song or an artist they play, now or earlier this week, one
/// each; with `limit`, a short list with room for both. Empty when the query
/// is too short to search by.
#[tauri::command]
pub async fn live_radio_search_songs(query: String, limit: Option<usize>) -> Result<Vec<Station>, String> {
    blocking("live_radio_search_songs", move || {
        if !on_air::song_query_ok(&query) {
            return Ok(Vec::new());
        }
        let found = on_air::stations_playing(&query, limit).map_err(|e| {
            log::error!("live radio: song search failed: {}", e.message);
            e.said()
        })?;
        remember_today(&found);
        Ok(found)
    })
    .await
}

#[tauri::command]
pub async fn live_radio_countries() -> Result<Vec<Choice>, String> {
    blocking("live_radio_countries", || directory::countries().map_err(|e| unreachable("couldn't load the country list", &e))).await
}

#[tauri::command]
pub async fn live_radio_languages() -> Result<Vec<Choice>, String> {
    blocking("live_radio_languages", || directory::languages().map_err(|e| unreachable("couldn't load the language list", &e))).await
}

/// The regions of a country (ISO code).
#[tauri::command]
pub async fn live_radio_regions(country: String) -> Result<Vec<Choice>, String> {
    blocking("live_radio_regions", move || {
        directory::regions(&country).map_err(|e| unreachable(&format!("couldn't load the regions of {country}"), &e))
    })
    .await
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub country: String,
    pub language: String,
}

#[tauri::command]
pub async fn live_radio_settings(state: State<'_, AppState>) -> Result<Settings, String> {
    let db = state.db.clone();
    blocking("live_radio_settings", move || {
        Ok(Settings {
            country: store::setting(&db, store::COUNTRY)?.unwrap_or_default(),
            language: store::setting(&db, store::LANGUAGE)?.unwrap_or_default(),
        })
    })
    .await
}

/// Discover's country, which "Popular in …" follows too.
#[tauri::command]
pub async fn live_radio_set_country(state: State<'_, AppState>, country: String) -> Result<(), String> {
    let db = state.db.clone();
    blocking("live_radio_set_country", move || {
        store::set_setting(&db, store::COUNTRY, country.trim())?;
        suggest::forget();
        Ok(())
    })
    .await
}

/// Discover's language. "Popular in …" doesn't follow it.
#[tauri::command]
pub async fn live_radio_set_language(state: State<'_, AppState>, language: String) -> Result<(), String> {
    let db = state.db.clone();
    blocking("live_radio_set_language", move || store::set_setting(&db, store::LANGUAGE, language.trim())).await
}

/// Home's suggestions (at most every 10 minutes unless `force`).
#[tauri::command]
pub async fn live_radio_suggestions(state: State<'_, AppState>, force: bool) -> Result<Suggestions, String> {
    let db = state.db.clone();
    blocking("live_radio_suggestions", move || {
        suggest::suggestions(&db, force)
            .map_err(|e| {
                log::error!("live radio: couldn't load suggested stations: {e}");
                "Couldn't reach the station directory for suggestions.".to_string()
            })
            .inspect(|s| {
                remember_today(&s.popular);
                for g in &s.groups {
                    remember_today(&g.stations);
                }
            })
    })
    .await
}

// ---- The app's Home shelves and Search -----------------------------------

/// Home's two live radio shelves. No station is on both.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shelves {
    /// The user's favorites, in their order.
    pub favorites: Vec<Station>,
    /// Stations picked for them.
    pub suggested: Vec<Station>,
}

/// Both as kept. The suggestions may have been picked before a favorite was
/// starred (or came by sync), so the user's own stations are left out again.
/// With no favorites they are as picked: a station just tried stays on Home.
fn kept_shelves(db: &Database) -> Result<Shelves, String> {
    let favorites = store::favorites(db)?;
    let mut suggested = store::stations_setting(db, store::SHELF_PICKS);
    if !favorites.is_empty() {
        let recents = store::recents(db)?;
        suggested.retain(|s| !favorites.iter().chain(&recents).any(|mine| mine.same(s)));
    }
    Ok(Shelves { favorites: with_today(favorites), suggested: with_today(suggested) })
}

/// Home's shelves as kept: a local read, for Home's first frame.
#[tauri::command]
pub async fn live_radio_shelves_kept(state: State<'_, AppState>) -> Result<Shelves, String> {
    let db = state.db.clone();
    blocking("live_radio_shelves_kept", move || kept_shelves(&db)).await
}

/// Home's shelves with fresh suggestions (at most every 10 minutes). The
/// favorites are as kept: they are refreshed on their own
/// (`live_radio_refresh`), so neither shelf fails with the other.
#[tauri::command]
pub async fn live_radio_shelves(state: State<'_, AppState>) -> Result<Shelves, String> {
    let db = state.db.clone();
    blocking("live_radio_shelves", move || {
        suggest::suggestions(&db, false).map_err(|e| format!("Couldn't reach the station directory: {e}"))?;
        kept_shelves(&db)
    })
    .await
}

/// Search's stations: the user's own matching ones first, by name, then by
/// their note (a station added by its address is in no directory), then the
/// directory's by name.
#[tauri::command]
pub async fn live_radio_find(state: State<'_, AppState>, query: String, limit: usize) -> Result<Vec<Station>, String> {
    let db = state.db.clone();
    blocking("live_radio_find", move || {
        let needle = trim(&query).to_lowercase();
        let m = mine(&db)?;
        let own: Vec<Station> = if needle.is_empty() {
            Vec::new()
        } else {
            favorites::matching(m.favorites.into_iter().chain(m.recents).collect(), &needle)
        };
        let f = Filters { query: trim(&query), order: "clickcount".into(), ..Filters::default() };
        let listed = match directory::get(&directory::search_path(&f, 0, limit.max(10) as u32)) {
            Ok(rows) => super::to_stations(&rows),
            Err(e) if own.is_empty() => {
                log::error!("live radio: station search failed: {e}");
                return Err("Couldn't reach the station directory".into());
            }
            Err(e) => {
                log::error!("live radio: station search failed; answering with your own stations: {e}");
                Vec::new()
            }
        };
        remember_today(&listed);
        let mut found = super::dedupe(own.into_iter().chain(listed).collect());
        found.truncate(limit);
        Ok(found)
    })
    .await
}

/// What these stations (by uuid) play now. Never fails.
#[tauri::command]
pub async fn live_radio_on_air(uuids: Vec<String>) -> Result<HashMap<String, OnAirSong>, String> {
    blocking("live_radio_on_air", move || Ok(on_air::now_playing(&uuids))).await
}

/// The On air tab: what the stations the radio service watches play now (at
/// most every minute unless `force`).
#[tauri::command]
pub async fn live_radio_on_air_list(force: bool) -> Result<AirList, String> {
    blocking("live_radio_on_air_list", move || {
        on_air::air(force).map_err(|e| {
            log::error!("live radio: couldn't load what stations are playing: {}", e.message);
            e.said()
        })
    })
    .await
}

/// A page of what a station played, newest first; `before` is the last
/// page's `before`. A station known by its address only is looked up in the
/// directory first; one that isn't listed there has no history (`uuid` null).
#[tauri::command]
pub async fn live_radio_history(station: Station, before: Option<String>) -> Result<History, String> {
    blocking("live_radio_history", move || {
        let uuid = match station.uuid.clone() {
            Some(u) => Some(u),
            None => {
                let mut found = None;
                for url in station.urls() {
                    match directory::by_url(&url) {
                        Ok(Some(s)) => {
                            found = s.uuid;
                            break;
                        }
                        Ok(None) => {}
                        Err(e) => {
                            log::error!("live radio: looking up {url} in the directory failed: {e}");
                            return Err("Couldn't reach the station directory. Check your connection and try again.".to_string());
                        }
                    }
                }
                found
            }
        };
        let Some(uuid) = uuid else { return Ok(History::default()) };
        on_air::history(&uuid, before.as_deref()).map_err(|e| {
            log::error!("live radio: couldn't load what {uuid} played: {}", e.message);
            e.said()
        })
    })
    .await
}

/// Now Playing's "Earlier on this station": the songs before the one on the
/// air on the station at `url`, which the queue entry `key` plays. The radio
/// service is asked once each time the user tunes in, and with `retry` again
/// after it failed.
#[tauri::command]
pub async fn live_radio_earlier<R: Runtime>(app: AppHandle<R>, state: State<'_, AppState>, key: String, url: String, name: String, retry: bool) -> Result<Earlier, String> {
    let db = state.db.clone();
    blocking("live_radio_earlier", move || {
        let player = app.player().state().map_err(|e| format!("Couldn't ask the player what it heard: {e}"))?;
        // The user's copy has the directory id.
        let at = Station::at(&url, Some(&name), None);
        let m = mine(&db)?;
        let station = store::find(&m.favorites, &at).or_else(|| store::find(&m.recents, &at)).cloned().unwrap_or(at);
        earlier::earlier(&db, &station, &Player::read(&player, &key), super::heard::bounds(), retry)
    })
    .await
}

// ---- Songs heard ----------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Heard {
    pub songs: Vec<HeardSong>,
    pub total: i64,
}

/// Songs heard, newest first; with `station_urls` (every address the
/// station is known by), that station's.
#[tauri::command]
pub async fn live_radio_heard(state: State<'_, AppState>, limit: i64, station_urls: Option<Vec<String>>, station_name: Option<String>) -> Result<Heard, String> {
    let db = state.db.clone();
    blocking("live_radio_heard", move || {
        let songs = db.live_radio_heard(limit, station_urls.as_deref(), station_name.as_deref()).map_err(|e| e.to_string())?;
        let total = db.live_radio_heard_count().map_err(|e| e.to_string())?;
        Ok(Heard { songs, total })
    })
    .await
}

#[tauri::command]
pub async fn live_radio_heard_clear<R: Runtime>(app: AppHandle<R>, state: State<'_, AppState>) -> Result<(), String> {
    let db = state.db.clone();
    blocking("live_radio_heard_clear", move || {
        db.live_radio_heard_clear().map_err(|e| e.to_string())?;
        super::heard::cleared();
        Ok(())
    })
    .await?;
    // Every list of songs heard on screen reads them again.
    if let Err(e) = app.emit(super::heard::HEARD_EVENT, ()) {
        log::error!("live radio: telling the screens the songs heard were cleared failed: {e}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_listed_name_is_the_directorys_not_the_one_on_the_users_copy() {
        let listed = Station { uuid: Some("listed-name-test".into()), name: "Jazz FM".into(), ..Station::default() };
        assert_eq!(listed_name("listed-name-test"), None);
        remember_today(std::slice::from_ref(&listed));
        // Showing the user's copy with today's numbers changes nothing here.
        with_today(vec![Station { name: "My secret jazz".into(), ..listed }]);
        assert_eq!(listed_name("listed-name-test").as_deref(), Some("Jazz FM"));
    }
    fn station(id: &str) -> Station {
        Station { id: id.into(), uuid: Some(id.into()), name: id.to_uppercase(), url: format!("https://{id}"), ..Station::default() }
    }

    fn keep_suggestions(db: &Database, picks: &[Station]) {
        store::set_setting(db, store::SHELF_PICKS, &serde_json::to_string(picks).unwrap()).unwrap();
    }

    fn ids(list: &[Station]) -> Vec<&str> {
        list.iter().map(|s| s.id.as_str()).collect()
    }

    #[test]
    fn with_no_favorites_the_suggestions_are_as_picked() {
        let db = Database::new_in_memory().unwrap();
        let none = kept_shelves(&db).unwrap();
        assert!(none.favorites.is_empty() && none.suggested.is_empty());
        keep_suggestions(&db, &[station("a"), station("b")]);
        // One that was only tried stays where it is.
        store::played(&db, &station("a")).unwrap();
        let s = kept_shelves(&db).unwrap();
        assert!(s.favorites.is_empty());
        assert_eq!(ids(&s.suggested), ["a", "b"]);
    }

    #[test]
    fn a_station_starred_after_the_suggestions_were_picked_is_on_one_shelf() {
        let db = Database::new_in_memory().unwrap();
        keep_suggestions(&db, &[station("a"), station("b"), station("c"), station("d")]);
        store::set_favorite(&db, &station("c"), true).unwrap();
        // The same stream under another id, as a station added by its address is.
        store::set_favorite(&db, &Station::at("https://a", Some("Mine"), None), true).unwrap();
        store::played(&db, &station("d")).unwrap();
        let s = kept_shelves(&db).unwrap();
        assert_eq!(ids(&s.favorites), ["c", "https://a"]);
        assert_eq!(ids(&s.suggested), ["b"]);
        // The last favorite unstarred: the suggestions are still there, whole.
        for f in s.favorites {
            store::set_favorite(&db, &f, false).unwrap();
        }
        assert_eq!(ids(&kept_shelves(&db).unwrap().suggested), ["a", "b", "c", "d"]);
    }
}
