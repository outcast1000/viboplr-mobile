// Copied from ViboPLR src-tauri/src/commands/history.rs (build_radio_station,
// pick_radio_seeds) @ d0c97b9e; trimmed for mobile.
//! Radio: a station of library tracks like a seed song (its artist and its
//! tag neighbourhood, weighted by plays and likes), and the seeds Home offers.
//! Built by the copied `db/history.rs`. The desktop's fallback for a seed the
//! library lacks (provider hints) needs plugins: milestone 3.

use tauri::State;

use crate::models::{RadioOptions, RadioStation, Track};
use crate::AppState;

/// A station for the song `seed_title` by `seed_artist`: the seed first when
/// the library has it, then up to `target_count - 1` tracks like it.
#[tauri::command]
pub async fn build_radio_station(
    state: State<'_, AppState>,
    seed_title: String,
    seed_artist: Option<String>,
    target_count: u32,
    options: Option<RadioOptions>,
) -> Result<RadioStation, String> {
    let options = options.unwrap_or_default();
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.build_radio_station(&seed_title, seed_artist.as_deref(), target_count, &options).map_err(|e| {
            log::error!("build_radio_station(\"{seed_title}\") failed: {e}");
            e.to_string()
        })
    })
    .await
}

/// Seeds for Home's Radio shelf; `exclude` is the shown-seed cooldown.
#[tauri::command]
pub async fn pick_radio_seeds(state: State<'_, AppState>, count: u32, exclude: Option<Vec<i64>>) -> Result<Vec<Track>, String> {
    let exclude = exclude.unwrap_or_default();
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.pick_radio_seeds(count, &exclude).map_err(|e| {
            log::error!("pick_radio_seeds failed: {e}");
            e.to_string()
        })
    })
    .await
}
