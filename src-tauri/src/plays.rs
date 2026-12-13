//! Counted plays: the playback service writes each one to its journal the
//! moment it counts (and reports it to the server itself); the core drains
//! the journal into the local history (design doc, Playback > Scrobbling).
//!
//! Draining runs when a play counts while the app is alive (the service's
//! `played` event), when the app starts, and whenever the webview catches up
//! (`plays_drain`). It is safe to repeat: plays go in with their own start
//! time and the history skips a play it already has at that exact time, so
//! a drain cut short between recording and clearing only offers them again.

use std::sync::Mutex;

use tauri::{AppHandle, Listener, Manager, Runtime};
use tauri_plugin_vibo_player::{JournalPlay, PlayerExt, PLAYER_EVENT};

use crate::AppState;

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
    app.player().remove_journal(&ids)?;
    log::info!("plays: recorded {recorded} counted plays ({already} were already in the history)");
    Ok(recorded)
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
