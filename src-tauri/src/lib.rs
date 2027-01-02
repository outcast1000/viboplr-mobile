// Rust core copied from the desktop app (see UPSTREAM.md).
#[cfg(target_os = "android")]
mod android_tls;
mod app_update;
mod art;
#[cfg(target_os = "android")]
mod background;
mod commands;
mod continuity;
mod cover_check;
pub mod cue_sheets;
mod cues;
mod entity_image;
pub mod db;
mod downloader;
mod downloads;
pub mod error_chain;
mod error_kind;
pub mod image_provider;
pub mod jellyfin;
mod history;
mod home;
mod information;
mod library;
mod live_radio;
mod likes;
mod main_playlist;
pub mod media_server;
pub mod models;
// Called by the playback service only (JNI).
#[cfg(any(target_os = "android", test))]
mod narration;
pub mod placeholder_names;
mod plays;
mod plugin_answers;
mod plugin_signing;
mod plugin_update;
mod plugin_worker;
mod plugins;
mod queue;
mod radio;
pub mod scanner;
pub mod server_detect;
mod servers;
mod stream_titles;
pub mod subsonic;
pub mod sync;
mod telemetry;
pub mod timing;
pub mod user_url;
mod waveforms;

use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::Manager;

use db::Database;

/// Shared app state: the one database, opened at startup. (Which servers are
/// syncing is `servers::SYNCING`, shared with the background job.)
pub struct AppState {
    pub db: Arc<Database>,
}

#[derive(Serialize)]
struct CoreInfo {
    version: &'static str,
    os: &'static str,
    arch: &'static str,
    collections: usize,
    tracks: i64,
}

/// Milestone 1 smoke check: the webview reaches the Rust core, and the core
/// has its SQLite database open.
#[tauri::command]
fn core_info(state: tauri::State<'_, AppState>) -> Result<CoreInfo, String> {
    let collections = state.db.get_collections().map_err(|e| {
        log::error!("core_info: reading collections failed: {e}");
        format!("reading collections failed: {e}")
    })?;
    let tracks = state.db.get_track_count().map_err(|e| {
        log::error!("core_info: counting tracks failed: {e}");
        format!("counting tracks failed: {e}")
    })?;
    Ok(CoreInfo {
        version: env!("CARGO_PKG_VERSION"),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        collections: collections.len(),
        tracks,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Routes `log` to logcat on Android and stdout on desktop.
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        // Plugins open sign-in pages in the browser (network.openUrl), and the
        // website sends the user back with a viboplr:// link (network.onDeepLink).
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_vibo_secrets::init())
        .plugin(tauri_plugin_vibo_menu::init())
        .plugin(tauri_plugin_vibo_player::init())
        // Installs the app's own update APK (app_update.rs).
        .plugin(tauri_plugin_vibo_update::init())
        .manage(app_update::PendingUpdate::default())
        .manage(downloads::Downloads::default())
        // Cover art for the webview, fetched by the core (art.rs).
        .register_asynchronous_uri_scheme_protocol(art::SCHEME, |ctx, request, responder| {
            art::handle(ctx.app_handle().clone(), request, responder)
        })
        .setup(|app| {
            // The background sync job stands down while the core runs.
            #[cfg(target_os = "android")]
            background::CORE_RUNNING.store(true, std::sync::atomic::Ordering::SeqCst);
            // Before anything can make an HTTPS request.
            #[cfg(target_os = "android")]
            if let Err(e) = android_tls::init() {
                log::error!("HTTPS will not work: {e}");
            }
            let app_dir = app.path().app_data_dir()?;
            // No database before this start: a new install (telemetry).
            let fresh_install = !app_dir.join("viboplr.db").exists();
            let timer = timing::init_timer();
            let db = timer.time("Database::new", || Database::new(&app_dir)).map_err(|e| {
                log::error!("opening the database in {} failed: {e}", app_dir.display());
                e
            })?;
            for entry in timer.get_entries() {
                log::info!("startup: {} {:.1} ms", entry.label, entry.duration_ms);
            }
            if let Err(e) = db.info_retire_providers(information::RETIRED_CORE_PROVIDERS) {
                log::error!("switching off the built-in providers mobile can't answer failed: {e}");
            }
            let db = Arc::new(db);
            #[cfg(target_os = "android")]
            if background::CORE_DB.set(db.clone()).is_err() {
                log::error!("the core started twice in one process: background work keeps the first database");
            }
            // Built here, not by config, for the plugin worker's CSP header
            // (plugin_worker.rs), as on the desktop.
            main_window(app.handle(), None)?;
            app.manage(AppState { db: db.clone() });
            // Managed before it is filled: the webview's first calls can come
            // while the restore still waits on the database (a sync holding it),
            // and must wait on the queue's lock, not find no queue at all.
            app.manage(queue::QueueState(Mutex::new(queue::Queue::default())));
            {
                let state = app.state::<queue::QueueState>();
                let mut q = state.0.lock().unwrap();
                *q = queue::restore(app.handle());
            }
            queue::follow_player(app.handle());
            plays::follow(app.handle());
            live_radio::heard::follow(app.handle());
            live_radio::commands::start(app.handle(), &db);
            if let Err(e) = downloads::start(app.handle()) {
                log::error!("downloads won't run: {e}");
            }
            servers::start_auto_update(app.handle(), &db);
            // Anonymous usage data (#13): what an earlier launch left, then
            // this one's events; off unless the build has a website id.
            telemetry::note_install(&db, fresh_install);
            telemetry::follow_player(app.handle());
            telemetry::start(db.clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            core_info,
            entity_image::entity_image_status,
            entity_image::entity_image_save,
            entity_image::entity_image_mark_none,
            entity_image::entity_image_usage,
            commands::detect_media_server,
            servers::add_server,
            servers::list_servers,
            servers::resync_server,
            servers::remove_server,
            plugins::plugin_list,
            plugin_update::plugin_update_check,
            plugin_update::plugin_update_install,
            plugins::plugin_storage_get,
            plugins::plugin_storage_set,
            plugins::plugin_storage_delete,
            plugins::plugin_saved_list,
            plugins::plugin_saved_write,
            plugins::plugin_saved_list_all,
            plugins::plugin_saved_apply,
            plugins::plugin_fetch,
            plugins::plugin_fetch_cancel,
            plugins::plugin_getenv,
            servers::update_server,
            servers::update_server_connection,
            servers::test_server_connection,
            library::browse_artists,
            library::browse_albums,
            library::album_tracks,
            library::search_library,
            library::search_kind,
            library::tag_tracks,
            library::album_by_id,
            library::find_tracks_by_metadata,
            library::artist_by_id,
            library::find_artist_by_name,
            library::find_album_by_name,
            likes::set_entity_like_state,
            likes::get_track_like_states,
            likes::get_entity_like_state,
            likes::plugin_list_likes,
            likes::plugin_apply_likes,
            likes::liked_tracks,
            likes::menu_show,
            radio::build_radio_station,
            radio::pick_radio_seeds,
            home::home_mixes,
            home::pick_forgotten_mixes,
            home::your_lists,
            continuity::continue_match,
            queue::queue_get,
            queue::queue_play,
            queue::queue_play_stations,
            live_radio::commands::live_radio_status,
            live_radio::commands::live_radio_mine,
            live_radio::commands::live_radio_refresh,
            live_radio::commands::live_radio_set_favorite,
            live_radio::commands::live_radio_move_favorite,
            live_radio::commands::live_radio_edit_favorite,
            live_radio::commands::live_radio_station_at,
            live_radio::commands::live_radio_played,
            live_radio::commands::live_radio_listening,
            live_radio::commands::live_radio_listening_clear,
            live_radio::commands::live_radio_set_favorites_order,
            live_radio::commands::live_radio_add,
            live_radio::commands::live_radio_identify,
            live_radio::commands::live_radio_with_stream,
            live_radio::opened::live_radio_opened,
            live_radio::commands::live_radio_search,
            live_radio::commands::live_radio_search_songs,
            live_radio::commands::live_radio_countries,
            live_radio::commands::live_radio_languages,
            live_radio::commands::live_radio_regions,
            live_radio::commands::live_radio_settings,
            live_radio::commands::live_radio_set_country,
            live_radio::commands::live_radio_set_language,
            live_radio::commands::live_radio_suggestions,
            live_radio::commands::live_radio_shelves_kept,
            live_radio::commands::live_radio_shelves,
            live_radio::commands::live_radio_find,
            live_radio::commands::live_radio_on_air,
            live_radio::commands::live_radio_on_air_list,
            live_radio::commands::live_radio_history,
            live_radio::commands::live_radio_earlier,
            live_radio::commands::live_radio_heard,
            live_radio::commands::live_radio_heard_clear,
            queue::queue_insert,
            queue::queue_remove,
            queue::queue_move,
            queue::queue_play_at,
            queue::queue_set_mode,
            queue::queue_randomize,
            queue::player_control,
            queue::player_state,
            queue::player_set_radio_host,
            queue::stream_quality_get,
            queue::stream_quality_set,
            queue::player_show_video,
            queue::player_inline_video,
            plays::plays_drain,
            telemetry::telemetry_track,
            telemetry::telemetry_pageview,
            telemetry::telemetry_set_client,
            telemetry::telemetry_get_enabled,
            telemetry::telemetry_set_enabled,
            telemetry::telemetry_app_started,
            history::history_recent_page,
            history::history_tracks_page,
            history::history_artists_page,
            history::get_history_play_count,
            history::get_history_plays_page,
            history::plugin_record_history_plays_batch,
            plays::plays_report_get,
            plays::plays_report_set,
            plays::plays_pending_reports,
            plays::plays_flush_reports,
            plays::plays_outbox_take,
            plays::plays_outbox_ack,
            information::info_sync_types,
            plugin_answers::plugin_answers_get,
            plugin_answers::plugin_answers_put,
            plugin_answers::plugin_answers_delete,
            information::info_get_types_for_entity,
            information::info_get_values_for_entity,
            information::info_upsert_value,
            information::info_delete_value,
            information::info_delete_type_values,
            information::get_server_lyrics,
            app_update::app_update_check,
            app_update::app_update_install,
            cues::cue_sheet_get,
            cues::cue_sheet_list,
            cues::cue_sheet_set,
            cues::cue_sheet_delete,
            waveforms::get_cached_waveform,
            waveforms::cache_waveform,
            waveforms::track_audio_extras,
            downloads::downloads_add,
            downloads::downloads_remove,
            downloads::downloads_clear,
            downloads::downloads_retry,
            downloads::downloads_states,
            downloads::downloads_overview,
            downloads::downloads_set_settings,
        ])
        .build(tauri::generate_context!())
        .unwrap_or_else(|e| {
            log::error!("Vibo failed to start: {e}");
            panic!("error while running Vibo: {e}");
        })
        .run(|_app, event| match event {
            // Backing out of the app closes its last window, and Tauri would
            // then end the process: the playback service with it, mid-song.
            // The process stays; Android ends it when nothing runs in it.
            tauri::RunEvent::ExitRequested { code: None, api, .. } => {
                log::info!("the app's window closed; the process stays for playback");
                api.prevent_exit();
            }
            // Launched again in that surviving process: the new activity has
            // no window until one is made for it, or it stays blank.
            #[cfg(target_os = "android")]
            tauri::RunEvent::ActivityRequested { activity_id, .. } => reopen_window(_app, activity_id),
            _ => {}
        });
}

/// The main window, from its `tauri.conf.json` entry (`"create": false`), with
/// the worker CSP hook; on `activity` when Android made one for it.
fn main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>, activity: Option<i32>) -> tauri::Result<()> {
    let config = app.config().app.windows.first().cloned().ok_or_else(|| {
        tauri::Error::AssetNotFound("the main window's config".into())
    })?;
    #[allow(unused_mut)]
    let mut builder = tauri::WebviewWindowBuilder::from_config(app, &config)?
        .on_web_resource_request(|request, response| plugin_worker::apply_csp(request, response));
    #[cfg(target_os = "android")]
    if let Some(id) = activity {
        builder = builder.activity_id(id);
    }
    #[cfg(not(target_os = "android"))]
    let _ = activity;
    builder.build()?;
    Ok(())
}

/// The main window again on the activity Android created.
#[cfg(target_os = "android")]
fn reopen_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>, activity_id: i32) {
    if let Some(old) = app.get_webview_window("main") {
        // Gone with its activity; its label must be free for the new one.
        if let Err(e) = old.destroy() {
            log::error!("reopening the app: removing the old window failed: {e}");
        }
    }
    match main_window(app, Some(activity_id)) {
        Ok(()) => log::info!("reopened the app's window on activity {activity_id}"),
        Err(e) => log::error!("reopening the app's window failed: {e}"),
    }
}
