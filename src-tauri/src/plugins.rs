//! The plugin host's core side: which plugins there are, their storage, and
//! the network fetch their `network:<host>` permissions scope.
//!
//! Plugins run in the webview, one worker each (`src/pluginWorker/`, copied
//! from the desktop). Mobile has no plugin folder the user manages: the
//! Community and Artwork plugins are bundled (compiled into the core, so they are in the APK),
//! and its self-updates install into `<app data>/plugins/<id>/`, which takes
//! precedence over the bundled copy (design doc, Community plugin).
//!
//! The desktop's `commands/plugins.rs` holds these commands among many it
//! needs for helper programs, dev folders and its gallery; `plugin_fetch` and
//! `plugin_fetch_cancel` are copied from it unchanged.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Manager, Runtime, State};

use crate::AppState;

/// A plugin shipped inside the app.
struct Bundled {
    id: &'static str,
    manifest: &'static str,
    code: &'static str,
}

/// The plugins in the app (see UPSTREAM.md for their versions): Community,
/// pre-installed (design doc), from its release files; and the desktop's
/// built-in Artwork (artist photos and album covers), Lyrics (LRCLIB and
/// Lyrics.ovh) and Last.fm plugins; and Live Radio (internet radio), the one
/// plugin that may play (`src/plugins/mobileRules.ts` `GRANTS`).
const BUNDLED: &[Bundled] = &[
    Bundled {
        id: "community",
        manifest: include_str!("../bundled-plugins/community/manifest.json"),
        code: include_str!("../bundled-plugins/community/index.js"),
    },
    Bundled {
        id: "artwork",
        manifest: include_str!("../bundled-plugins/artwork/manifest.json"),
        code: include_str!("../bundled-plugins/artwork/index.js"),
    },
    Bundled {
        id: "lyrics",
        manifest: include_str!("../bundled-plugins/lyrics/manifest.json"),
        code: include_str!("../bundled-plugins/lyrics/index.js"),
    },
    Bundled {
        id: "lastfm",
        manifest: include_str!("../bundled-plugins/lastfm/manifest.json"),
        code: include_str!("../bundled-plugins/lastfm/index.js"),
    },
    Bundled {
        id: "live-radio",
        manifest: include_str!("../bundled-plugins/live-radio/manifest.json"),
        code: include_str!("../bundled-plugins/live-radio/index.js"),
    },
];

pub(crate) fn user_plugins_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("plugins"))
}

/// One plugin as the webview loads it: `{ id, manifest, code, builtin }`.
fn entry(id: &str, manifest: &str, code: &str, builtin: bool) -> Result<serde_json::Value, String> {
    let manifest: serde_json::Value =
        serde_json::from_str(manifest).map_err(|e| format!("plugin {id}: invalid manifest: {e}"))?;
    if manifest.get("id").and_then(|v| v.as_str()) != Some(id) {
        return Err(format!("plugin {id}: the manifest names another id"));
    }
    Ok(serde_json::json!({ "id": id, "manifest": manifest, "code": code, "builtin": builtin }))
}

/// An installed (updated) plugin's folder, if it has both files.
fn read_installed(dir: &Path, id: &str) -> Option<Result<serde_json::Value, String>> {
    let manifest = std::fs::read_to_string(dir.join("manifest.json")).ok()?;
    let code = std::fs::read_to_string(dir.join("index.js")).ok()?;
    Some(entry(id, &manifest, &code, false))
}

fn version_of(plugin: &serde_json::Value) -> &str {
    plugin.pointer("/manifest/version").and_then(|v| v.as_str()).unwrap_or("0.0.0")
}

/// The copy of a bundled plugin to run: its installed update while that is
/// newer than the copy in the app (an app update may bring a newer one).
/// A copy that can't be read falls back to the bundled one (logged), so a
/// broken update never leaves the app without the plugin.
fn pick(app: &AppHandle<impl Runtime>, b: &Bundled) -> Result<serde_json::Value, String> {
    let bundled = entry(b.id, b.manifest, b.code, true)?;
    let dir = user_plugins_dir(app)?;
    match read_installed(&dir.join(b.id), b.id) {
        Some(Ok(installed)) => {
            if crate::app_update::compare_versions(version_of(&installed), version_of(&bundled)) == Some(std::cmp::Ordering::Greater) {
                return Ok(installed);
            }
            log::info!(
                "plugin_list: the app's {} ({}) is as new as the installed update ({}); using the app's",
                b.id,
                version_of(&bundled),
                version_of(&installed)
            );
        }
        Some(Err(e)) => log::error!("plugin_list: the installed {} is unreadable, using the bundled one: {e}", b.id),
        None => {}
    }
    Ok(bundled)
}

/// The running copy's manifest of one plugin (its update feed and version).
pub(crate) fn current_plugin(app: &AppHandle<impl Runtime>, plugin_id: &str) -> Result<serde_json::Value, String> {
    let b = BUNDLED
        .iter()
        .find(|b| b.id == plugin_id)
        .ok_or_else(|| format!("{plugin_id} isn't a plugin that comes with the app"))?;
    Ok(pick(app, b)?["manifest"].clone())
}

/// Every plugin to load (see `pick`).
#[tauri::command]
pub async fn plugin_list<R: Runtime>(app: AppHandle<R>) -> Result<Vec<serde_json::Value>, String> {
    crate::commands::run_blocking(move || BUNDLED.iter().map(|b| pick(&app, b)).collect())
        .await
        .map_err(|e| {
            log::error!("plugin_list failed: {e}");
            e
        })
}

#[tauri::command]
pub async fn plugin_storage_get(state: State<'_, AppState>, plugin_id: String, key: String) -> Result<Option<String>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || db.plugin_storage_get(&plugin_id, &key)).await
}

#[tauri::command]
pub async fn plugin_storage_set(state: State<'_, AppState>, plugin_id: String, key: String, value: String) -> Result<(), String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || db.plugin_storage_set(&plugin_id, &key, &value)).await
}

#[tauri::command]
pub async fn plugin_storage_delete(state: State<'_, AppState>, plugin_id: String, key: String) -> Result<(), String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || db.plugin_storage_delete(&plugin_id, &key)).await
}

// --- Copied from ViboPLR src-tauri/src/commands/plugins.rs @ d41fd91f (worktree-1, uncommitted: the
// plugin_saved_* commands); mobile's `run_blocking` in place of `with_db`, failures logged. ---

fn saved_failed<T>(what: &'static str) -> impl FnOnce(String) -> Result<T, String> {
    move |e| {
        log::error!("{what} failed: {e}");
        Err(e)
    }
}

/// One collection of the calling plugin's saved items (`api.saved.list`).
#[tauri::command]
pub async fn plugin_saved_list(state: State<'_, AppState>, plugin_id: String, collection: String) -> Result<Vec<crate::db::saved_items::SavedItem>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || db.saved_list(&plugin_id, &collection)).await.or_else(saved_failed("plugin_saved_list"))
}

/// Save (`value` = JSON text) or remove (`value` = null) one of the calling
/// plugin's items (`api.saved.put` / `remove`). Returns the change as a sync
/// provider sends it, or null when nothing changed; the webview hands it to
/// the sync providers (`saved.sync.onLocalChange`).
#[tauri::command]
pub async fn plugin_saved_write(
    state: State<'_, AppState>,
    plugin_id: String,
    collection: String,
    key: String,
    value: Option<String>,
) -> Result<Option<crate::db::saved_items::SyncedSavedItem>, String> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let db = state.db.clone();
    crate::commands::run_blocking(move || db.saved_write(&plugin_id, &collection, &key, value.as_deref(), now_ms))
        .await
        .or_else(saved_failed("plugin_saved_write"))
}

/// Every plugin's saved items, removals included (`api.saved.sync.listAll`,
/// permission `saved:sync`).
#[tauri::command]
pub async fn plugin_saved_list_all(state: State<'_, AppState>) -> Result<Vec<crate::db::saved_items::SyncedSavedItem>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || db.saved_list_all()).await.or_else(saved_failed("plugin_saved_list_all"))
}

/// Changes another device made (`api.saved.sync.apply`), each applied only
/// when newer. Returns those that changed something, which the webview
/// announces to the owning plugins (`saved.onChanged`) — never to the sync
/// providers, so nothing echoes back.
#[tauri::command]
pub async fn plugin_saved_apply(
    state: State<'_, AppState>,
    items: Vec<crate::db::saved_items::SyncedSavedItem>,
) -> Result<Vec<crate::db::saved_items::SyncedSavedItem>, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || db.saved_apply(&items)).await.or_else(saved_failed("plugin_saved_apply"))
}

// --- Copied from ViboPLR src-tauri/src/commands/plugins.rs @ 848276f9 (plugin_getenv); trimmed for mobile. ---

/// The only names `env.get` answers: the Last.fm plugin's key and secret,
/// compiled in at build time (CI secrets), as on the desktop. Not the phone's
/// environment: every other name stays denied (`src/plugins/mobileRules.ts`).
pub const PLUGIN_ENV_NAMES: [&str; 2] = ["LASTFM_API_KEY", "LASTFM_API_SECRET"];

const LASTFM_API_KEY: Option<&str> = option_env!("LASTFM_API_KEY");
const LASTFM_API_SECRET: Option<&str> = option_env!("LASTFM_API_SECRET");

/// One of `PLUGIN_ENV_NAMES`, or `None` when this build has no value for it.
#[tauri::command]
pub fn plugin_getenv(key: String) -> Result<Option<String>, String> {
    let value = match key.as_str() {
        "LASTFM_API_KEY" => LASTFM_API_KEY,
        "LASTFM_API_SECRET" => LASTFM_API_SECRET,
        _ => {
            log::error!("plugin_getenv: {key} is not one of the names plugins may read");
            return Err(format!("UNSUPPORTED_ON_MOBILE: env:{key} — not available on mobile"));
        }
    };
    Ok(value.filter(|v| !v.is_empty()).map(str::to_string))
}

#[cfg(test)]
mod env_tests {
    use super::*;

    #[test]
    fn only_the_two_lastfm_names_are_served() {
        for name in PLUGIN_ENV_NAMES {
            assert!(plugin_getenv(name.to_string()).is_ok(), "{name}");
        }
        for name in ["HOME", "PATH", "AWS_SECRET_ACCESS_KEY", "lastfm_api_key"] {
            let err = plugin_getenv(name.to_string()).unwrap_err();
            assert!(err.starts_with("UNSUPPORTED_ON_MOBILE"), "{name}: {err}");
        }
    }
}

// --- Copied from ViboPLR src-tauri/src/commands/plugins.rs @ b0749ef0 (plugin_fetch). ---

fn flatten_response_headers(headers: &reqwest::header::HeaderMap) -> Vec<(String, String)> {
    headers
        .iter()
        .filter_map(|(k, v)| v.to_str().ok().map(|v| (k.as_str().to_lowercase(), v.to_string())))
        .collect()
}

/// Error a cancelled `plugin_fetch` rejects with. The frontend matches this
/// exact string and turns it into an `AbortError`, the name a plugin checks.
pub const FETCH_ABORTED: &str = "__fetch_aborted__";

/// Bound on remembered early cancels (see `FetchCancel::Early`).
const MAX_EARLY_CANCELS: usize = 256;

enum FetchCancel {
    /// A request in flight, abortable.
    Running(tokio::task::AbortHandle),
    /// The cancel arrived before the request registered: IPC calls are not
    /// ordered, so `plugin_fetch_cancel` can beat the `plugin_fetch` it names.
    Early,
}

fn fetch_cancels() -> &'static Mutex<HashMap<String, FetchCancel>> {
    static CANCELS: std::sync::OnceLock<Mutex<HashMap<String, FetchCancel>>> = std::sync::OnceLock::new();
    CANCELS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Abort the `plugin_fetch` started with this `request_id`; returns whether one was running.
#[tauri::command]
pub fn plugin_fetch_cancel(request_id: String) -> bool {
    let Ok(mut map) = fetch_cancels().lock() else { return false };
    if let Some(FetchCancel::Running(handle)) = map.remove(&request_id) {
        handle.abort();
        return true;
    }
    if map.values().filter(|c| matches!(c, FetchCancel::Early)).count() >= MAX_EARLY_CANCELS {
        map.retain(|_, c| matches!(c, FetchCancel::Running(_)));
    }
    map.insert(request_id, FetchCancel::Early);
    false
}

/// A plugin's HTTP request. Mobile drops the desktop's `insecure` flag: a
/// worker plugin is always scoped (`allowed_hosts`), and certificates are
/// always checked through Android's trust store.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn plugin_fetch(
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    timeout_ms: Option<u64>,
    allowed_hosts: Option<Vec<String>>,
    request_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let mut builder = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36");
    // Worker-runtime plugins send their network grant; hold every hop to it.
    // On mobile every plugin is a worker plugin: no grant means no network.
    let scope = crate::plugin_worker::NetworkScope::from_arg(Some(allowed_hosts.unwrap_or_default()))
        .ok_or("plugin_fetch: no network scope")?;
    scope.check(&url)?;
    builder = builder.redirect(scope.redirect_policy());
    if let Some(ms) = timeout_ms.filter(|ms| *ms > 0) {
        builder = builder.timeout(std::time::Duration::from_millis(ms));
    }
    let client = builder.build().map_err(|e| e.to_string())?;
    let method_str = method.as_deref().unwrap_or("GET");
    let mut req = match method_str {
        "POST" => client.post(&url),
        "PUT" => client.put(&url),
        "DELETE" => client.delete(&url),
        "PATCH" => client.patch(&url),
        _ => client.get(&url),
    };
    if let Some(hdrs) = headers {
        for (k, v) in hdrs {
            req = req.header(&k, &v);
        }
    }
    if let Some(b) = body {
        req = req.body(b);
    }
    let method_owned = method_str.to_string();
    let work = async move {
        let start = std::time::Instant::now();
        let resp = req.send().await.map_err(|e| crate::error_chain::err_chain(&e))?;
        let status = resp.status().as_u16();
        // The host only: a plugin URL can carry a token in its query.
        let host = reqwest::Url::parse(&url).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
        log::info!("HTTP {} plugin_fetch {} -> {} ({:.0}ms)", method_owned, host, status, start.elapsed().as_secs_f64() * 1000.0);
        let final_url = resp.url().to_string();
        let resp_headers = flatten_response_headers(resp.headers());
        let text = resp.text().await.map_err(|e| crate::error_chain::err_chain(&e))?;
        Ok::<_, String>(serde_json::json!({
            "status": status,
            "body": text,
            "headers": resp_headers,
            "url": final_url,
        }))
    };
    let Some(id) = request_id else { return work.await };

    let task = tokio::spawn(work);
    {
        let mut map = fetch_cancels().lock().map_err(|e| e.to_string())?;
        if matches!(map.remove(&id), Some(FetchCancel::Early)) {
            task.abort();
            return Err(FETCH_ABORTED.to_string());
        }
        map.insert(id.clone(), FetchCancel::Running(task.abort_handle()));
    }
    let out = task.await;
    if let Ok(mut map) = fetch_cancels().lock() {
        if matches!(map.get(&id), Some(FetchCancel::Running(_))) {
            map.remove(&id);
        }
    }
    match out {
        Ok(result) => result,
        Err(e) if e.is_cancelled() => Err(FETCH_ABORTED.to_string()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_plugins_parse_and_name_themselves() {
        for b in BUNDLED {
            let p = entry(b.id, b.manifest, b.code, true).expect("bundled plugin loads");
            assert_eq!(p["manifest"]["id"], b.id);
            assert!(!b.code.is_empty());
        }
    }

    #[test]
    fn a_manifest_naming_another_id_is_refused() {
        assert!(entry("community", r#"{"id":"other"}"#, "x", false).is_err());
    }
}
