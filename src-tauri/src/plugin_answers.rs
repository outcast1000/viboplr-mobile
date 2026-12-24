//! The plugins' last answers (`db/plugin_answers.rs`): the webview keeps each
//! answer here as it arrives and reads it back when a screen opens, so the
//! screen draws it on its first frame and asks the plugin again in the
//! background (issue #12, part 1). A value is JSON, as the plugin gave it.

use tauri::State;

use crate::commands::run_blocking;
use crate::AppState;

/// One kept answer: the key it was kept under, the value, when it was fetched
/// (Unix seconds).
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginAnswer {
    pub key: String,
    pub value: serde_json::Value,
    pub fetched_at: i64,
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[tauri::command]
pub async fn plugin_answers_get(state: State<'_, AppState>, kind: String, keys: Vec<String>) -> Result<Vec<PluginAnswer>, String> {
    let db = state.db.clone();
    run_blocking(move || {
        let rows = db.plugin_answers_get(&kind, &keys).map_err(|e| {
            log::error!("plugin_answers_get({kind}): {e}");
            format!("reading the kept {kind} answers failed: {e}")
        })?;
        Ok(rows
            .into_iter()
            .filter_map(|(key, value, fetched_at)| match serde_json::from_str(&value) {
                Ok(value) => Some(PluginAnswer { key, value, fetched_at }),
                Err(e) => {
                    log::error!("plugin_answers_get({kind}): the answer kept for {key:?} isn't JSON: {e}");
                    None
                }
            })
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn plugin_answers_put(state: State<'_, AppState>, kind: String, key: String, value: serde_json::Value) -> Result<(), String> {
    let db = state.db.clone();
    run_blocking(move || {
        db.plugin_answers_put(&kind, &key, &value.to_string(), now_secs()).map_err(|e| {
            log::error!("plugin_answers_put({kind}, {key:?}): {e}");
            format!("keeping the {kind} answer failed: {e}")
        })
    })
    .await
}

#[tauri::command]
pub async fn plugin_answers_delete(state: State<'_, AppState>, kind: String, key: String) -> Result<(), String> {
    let db = state.db.clone();
    run_blocking(move || {
        db.plugin_answers_delete(&kind, &key).map_err(|e| {
            log::error!("plugin_answers_delete({kind}, {key:?}): {e}");
            format!("forgetting the {kind} answer failed: {e}")
        })
    })
    .await
}
