//! Counted plays: the playback service writes each one to its journal the
//! moment it counts (and reports it to the server itself); the core drains
//! the journal into the local history (design doc, Playback > Scrobbling).
//!
//! Draining runs when a play counts while the app is alive (the service's
//! `played` event), when the app starts, and whenever the webview catches up
//! (`plays_drain`). It is safe to repeat: plays go in with their own start
//! time and the history skips a play it already has at that exact time, so
//! a drain cut short between recording and clearing only offers them again.
//!
//! Each counted play is also filed in the plugins' outbox: the scrobbler
//! plugins (Community, Last.fm) run in the webview, which Android pauses in
//! the background, so their plays wait here until it runs again and sends
//! them (`plays_outbox_take` / `plays_outbox_ack`).

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Listener, Manager, Runtime, State};
use tauri_plugin_vibo_player::{JournalPlay, PlayerExt, PLAYER_EVENT};

use crate::db::Database;
use crate::AppState;

/// Where the outbox is kept: the core's own row in plugin storage.
const OUTBOX_OWNER: &str = "__core__";
const OUTBOX_KEY: &str = "plugin_scrobble_outbox";
/// Plays older than this are dropped unsent: Last.fm refuses them.
const OUTBOX_MAX_AGE_SECS: i64 = 14 * 24 * 3600;
/// The most plays kept for the plugins; the oldest go first.
const OUTBOX_MAX: usize = 1000;

static OUTBOX: Mutex<()> = Mutex::new(());

/// A counted play waiting for the scrobbler plugins.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxPlay {
    /// The journal's id for the play: a play filed twice is kept once.
    pub id: String,
    pub track_id: Option<i64>,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_secs: Option<f64>,
    /// Unix seconds the play started.
    pub started_at: i64,
    pub is_video: bool,
}

/// The outbox after filing `new` plays: by id once, the oldest dropped past
/// `OUTBOX_MAX`. Pure — tested.
pub fn outbox_with(mut current: Vec<OutboxPlay>, new: Vec<OutboxPlay>) -> Vec<OutboxPlay> {
    for p in new {
        if !current.iter().any(|c| c.id == p.id) {
            current.push(p);
        }
    }
    current.sort_by_key(|p| p.started_at);
    let excess = current.len().saturating_sub(OUTBOX_MAX);
    current.drain(..excess);
    current
}

fn read_outbox(db: &Database) -> Vec<OutboxPlay> {
    match db.plugin_storage_get(OUTBOX_OWNER, OUTBOX_KEY) {
        Ok(Some(raw)) => serde_json::from_str(&raw).unwrap_or_else(|e| {
            log::error!("plays: the plugin outbox is unreadable, starting it afresh: {e}");
            Vec::new()
        }),
        Ok(None) => Vec::new(),
        Err(e) => {
            log::error!("plays: reading the plugin outbox failed: {e}");
            Vec::new()
        }
    }
}

fn write_outbox(db: &Database, plays: &[OutboxPlay]) -> Result<(), String> {
    let raw = serde_json::to_string(plays).map_err(|e| e.to_string())?;
    db.plugin_storage_set(OUTBOX_OWNER, OUTBOX_KEY, &raw)
}

fn file_for_plugins(db: &Database, plays: &[JournalPlay]) -> Result<(), String> {
    let new: Vec<OutboxPlay> = plays
        .iter()
        .filter(|p| !p.title.trim().is_empty())
        .map(|p| OutboxPlay {
            id: p.id.clone(),
            track_id: p.track_id,
            title: p.title.clone(),
            artist: p.artist.clone(),
            album: p.album.clone(),
            duration_secs: (p.duration_ms > 0).then(|| p.duration_ms as f64 / 1000.0),
            started_at: p.started_at.div_euclid(1000),
            is_video: p
                .track_id
                .and_then(|id| db.get_track_by_id(id).ok())
                .is_some_and(|t| t.media_type == "video"),
        })
        .collect();
    let _guard = OUTBOX.lock().unwrap_or_else(|e| e.into_inner());
    write_outbox(db, &outbox_with(read_outbox(db), new))
}

/// One drain at a time: two would record the same plays twice over (harmless,
/// but wasted) and race to clear them.
static DRAINING: Mutex<()> = Mutex::new(());

/// The history rows for `plays` — (artist, title, played at, unix seconds) —
/// and the ids of every play handled. A play with no title can't be recorded
/// by name; it is logged and cleared rather than offered forever.
pub fn history_rows(plays: &[JournalPlay]) -> (Vec<(String, String, i64)>, Vec<String>) {
    let mut rows = Vec::with_capacity(plays.len());
    for p in plays {
        if p.title.trim().is_empty() {
            log::error!("plays: dropping a counted play with no title (track {:?})", p.track_id);
            continue;
        }
        rows.push((p.artist.clone().unwrap_or_default(), p.title.clone(), p.started_at.div_euclid(1000)));
    }
    (rows, plays.iter().map(|p| p.id.clone()).collect())
}

/// Record every journal play in the history and clear it from the journal.
/// Returns how many plays were new to the history.
pub fn drain<R: Runtime>(app: &AppHandle<R>) -> Result<u64, String> {
    let _guard = DRAINING.lock().unwrap_or_else(|e| e.into_inner());
    let plays = app.player().read_journal()?;
    if plays.is_empty() {
        return Ok(0);
    }
    let (rows, ids) = history_rows(&plays);
    let db = app.state::<AppState>().db.clone();
    let (recorded, already) = db.record_history_plays_batch(&rows).map_err(|e| format!("recording {} plays failed: {e}", rows.len()))?;
    file_for_plugins(&db, &plays).map_err(|e| format!("filing {} plays for the plugins failed: {e}", plays.len()))?;
    app.player().remove_journal(&ids)?;
    log::info!("plays: recorded {recorded} counted plays ({already} were already in the history)");
    track_plays(app, &db, &plays);
    Ok(recorded)
}

/// A play counted this long ago or less is reported on the network the
/// phone is on now; an older one (left by a process Android ended) isn't.
const NETWORK_FRESH_MS: i64 = 5 * 60 * 1000;

/// Telemetry's `track_played`, one per counted play, at the time it counted.
/// Only the play's kind leaves the app: where it played from, audio or
/// video, and the network.
fn track_plays<R: Runtime>(app: &AppHandle<R>, db: &Database, plays: &[JournalPlay]) {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let mut network: Option<&'static str> = None;
    for p in plays {
        let track = p.track_id.and_then(|id| {
            db.get_track_by_id(id)
                .inspect_err(|e| log::error!("plays: reading track {id} for telemetry failed: {e}"))
                .ok()
        });
        let media = if track.as_ref().is_some_and(|t| t.media_type == "video") { "video" } else { "audio" };
        let source = match &track {
            Some(t) if crate::downloads::local_url(app, &t.path).is_some() => "download",
            Some(_) => "stream",
            None => "unknown",
        };
        let net = if now_ms - p.counted_at <= NETWORK_FRESH_MS {
            *network.get_or_insert_with(|| match app.player().network() {
                Ok(n) if !n.connected => "offline",
                Ok(n) if n.metered => "mobile",
                Ok(_) => "wifi",
                Err(e) => {
                    log::error!("plays: reading the network for telemetry failed: {e}");
                    "unknown"
                }
            })
        } else {
            "unknown"
        };
        crate::telemetry::track_at(
            db,
            "track_played",
            crate::telemetry::props(&[("source", source), ("media", media), ("network", net)]),
            Some(p.counted_at.div_euclid(1000).max(0) as u64),
        );
    }
}

fn drain_logged<R: Runtime>(app: &AppHandle<R>, when: &str) {
    if let Err(e) = drain(app) {
        log::error!("plays: draining the journal ({when}) failed: {e}");
    }
}

/// Drain at start and whenever the service says a play counted. Player events
/// arrive on the main thread; the drain runs on a worker.
pub fn follow<R: Runtime>(app: &AppHandle<R>) {
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    app.listen(PLAYER_EVENT, move |event| {
        if event.payload().contains("\"played\"") {
            let _ = tx.send(());
        }
    });
    let app = app.clone();
    std::thread::spawn(move || {
        drain_logged(&app, "at start");
        for () in rx {
            drain_logged(&app, "after a play counted");
        }
    });
}

/// The webview's catch-up: record what counted while it was paused.
#[tauri::command]
pub async fn plays_drain<R: Runtime>(app: AppHandle<R>) -> Result<u64, String> {
    crate::commands::run_blocking(move || {
        drain(&app).map_err(|e| {
            log::error!("plays_drain failed: {e}");
            e
        })
    })
    .await
}

/// The plays waiting for the scrobbler plugins, oldest first; any older than
/// 14 days are dropped. They stay until `plays_outbox_ack`.
#[tauri::command]
pub async fn plays_outbox_take(state: State<'_, AppState>) -> Result<Vec<OutboxPlay>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        let _guard = OUTBOX.lock().unwrap_or_else(|e| e.into_inner());
        let now = chrono::Utc::now().timestamp();
        let all = read_outbox(&db);
        let fresh: Vec<OutboxPlay> = all.iter().filter(|p| now - p.started_at <= OUTBOX_MAX_AGE_SECS).cloned().collect();
        if fresh.len() != all.len() {
            log::info!("plays: dropped {} plays too old for the plugins", all.len() - fresh.len());
            write_outbox(&db, &fresh).map_err(|e| {
                log::error!("plays_outbox_take: {e}");
                e
            })?;
        }
        Ok(fresh)
    })
    .await
}

/// The plays the webview handed to the plugins: out of the outbox.
#[tauri::command]
pub async fn plays_outbox_ack(state: State<'_, AppState>, ids: Vec<String>) -> Result<(), String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        let _guard = OUTBOX.lock().unwrap_or_else(|e| e.into_inner());
        let left: Vec<OutboxPlay> = read_outbox(&db).into_iter().filter(|p| !ids.contains(&p.id)).collect();
        write_outbox(&db, &left).map_err(|e| {
            log::error!("plays_outbox_ack: {e}");
            e
        })
    })
    .await
}

/// Settings: whether counted plays are reported to the user's servers.
#[tauri::command]
pub async fn plays_report_get<R: Runtime>(app: AppHandle<R>) -> Result<bool, String> {
    crate::commands::run_blocking(move || {
        app.player().report_plays().map_err(|e| {
            log::error!("plays_report_get failed: {e}");
            e
        })
    })
    .await
}

#[tauri::command]
pub async fn plays_report_set<R: Runtime>(app: AppHandle<R>, enabled: bool) -> Result<(), String> {
    crate::commands::run_blocking(move || {
        app.player().set_report_plays(enabled).map_err(|e| {
            log::error!("plays_report_set({enabled}) failed: {e}");
            e
        })
    })
    .await
}

/// Library's History row: play reports still waiting to be sent.
#[tauri::command]
pub async fn plays_pending_reports<R: Runtime>(app: AppHandle<R>) -> Result<u64, String> {
    crate::commands::run_blocking(move || {
        app.player().pending_reports().map_err(|e| {
            log::error!("plays_pending_reports failed: {e}");
            e
        })
    })
    .await
}

/// Retry: send the waiting play reports now.
#[tauri::command]
pub async fn plays_flush_reports<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    crate::commands::run_blocking(move || {
        app.player().flush_reports().map_err(|e| {
            log::error!("plays_flush_reports failed: {e}");
            e
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn outbox_play(id: &str, at: i64) -> OutboxPlay {
        OutboxPlay {
            id: id.into(),
            track_id: None,
            title: "t".into(),
            artist: None,
            album: None,
            duration_secs: None,
            started_at: at,
            is_video: false,
        }
    }

    #[test]
    fn a_play_filed_twice_is_kept_once_and_the_oldest_go_past_the_cap() {
        let out = outbox_with(vec![outbox_play("a", 1)], vec![outbox_play("a", 1), outbox_play("b", 2)]);
        assert_eq!(out.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), vec!["a", "b"]);
        let many: Vec<OutboxPlay> = (0..OUTBOX_MAX as i64 + 5).map(|i| outbox_play(&i.to_string(), i)).collect();
        let out = outbox_with(Vec::new(), many);
        assert_eq!(out.len(), OUTBOX_MAX);
        assert_eq!(out[0].id, "5");
    }

    fn play(id: &str, title: &str, artist: Option<&str>, started_at: i64) -> JournalPlay {
        JournalPlay {
            id: id.into(),
            track_id: Some(1),
            title: title.into(),
            artist: artist.map(Into::into),
            album: None,
            duration_ms: 200_000,
            listened_ms: 100_000,
            started_at,
            counted_at: started_at + 100_000,
        }
    }

    #[test]
    fn rows_carry_the_start_in_seconds_and_every_id_is_cleared() {
        let plays = [play("a", "Teardrop", Some("Massive Attack"), 1_700_000_000_999), play("b", "  ", None, 5), play("c", "Intro", None, 1_000)];
        let (rows, ids) = history_rows(&plays);
        assert_eq!(
            rows,
            vec![("Massive Attack".into(), "Teardrop".into(), 1_700_000_000), ("".into(), "Intro".into(), 1)]
        );
        assert_eq!(ids, vec!["a", "b", "c"]);
    }

    #[test]
    fn journal_entries_parse_as_the_service_writes_them() {
        let v = serde_json::json!({"id":"x","mediaId":"k1","trackId":42,"title":"T","artist":null,"album":null,
            "durationMs":200000,"listenedMs":100250,"startedAt":1700000000000i64,"countedAt":1700000100250i64});
        let p: JournalPlay = serde_json::from_value(v).unwrap();
        assert_eq!(p.track_id, Some(42));
        assert_eq!(p.artist, None);
        assert_eq!(p.started_at, 1_700_000_000_000);
    }

    #[test]
    fn draining_the_same_plays_twice_records_them_once() {
        let db = crate::db::Database::new_in_memory().unwrap();
        let (rows, _) = history_rows(&[play("a", "Teardrop", Some("Massive Attack"), 1_700_000_000_000)]);
        assert_eq!(db.record_history_plays_batch(&rows).unwrap(), (1, 0));
        assert_eq!(db.record_history_plays_batch(&rows).unwrap(), (0, 1));
    }
}
