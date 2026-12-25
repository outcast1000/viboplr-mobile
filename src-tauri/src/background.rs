//! The background sync job's way into the core (Android only).
//!
//! WorkManager runs `BackgroundSync` (Kotlin, in the app module) on Wi-Fi
//! while charging, also when the app isn't open (design doc, Sync). No Tauri
//! runtime exists then, so this module is called over JNI with what the app
//! would otherwise supply: the app's data folder, its Context (for the
//! certificate verifier) and, per server, the credential Kotlin decrypted with
//! the same Keystore key `tauri-plugin-vibo-secrets` uses.
//!
//! When the app's core is running in this process its own auto-update timer
//! does the work: the job then does nothing ("busy").

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use jni::objects::{JClass, JObject, JString};
use jni::sys::jlong;
use jni::EnvUnowned;

use crate::db::Database;

/// Set when the app's core starts (lib.rs setup).
pub static CORE_RUNNING: AtomicBool = AtomicBool::new(false);

/// The running core's database (lib.rs setup).
pub static CORE_DB: OnceLock<Arc<Database>> = OnceLock::new();

/// The database when no core runs, opened on first use and kept for the process.
static DB: Mutex<Option<Arc<Database>>> = Mutex::new(None);

/// The core's own database while it runs, else one opened here (the sync job,
/// and `narration.rs` for a service Android started without the app).
pub fn db(data_dir: &str) -> Result<Arc<Database>, String> {
    if let Some(db) = CORE_DB.get() {
        return Ok(db.clone());
    }
    let mut slot = DB.lock().unwrap();
    if let Some(db) = slot.as_ref() {
        return Ok(db.clone());
    }
    let db = Arc::new(Database::new(Path::new(data_dir)).map_err(|e| format!("opening the database failed: {e}"))?);
    *slot = Some(db.clone());
    Ok(db)
}

fn now_secs() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// `"busy"` when the app's core is running; otherwise a JSON array of the
/// servers whose auto-update is due: `[{id, name, ciphertext}]`. An error is
/// `"error: <why>"`.
fn due_servers(data_dir: &str) -> String {
    if CORE_RUNNING.load(Ordering::SeqCst) {
        return "busy".into();
    }
    let result = (|| -> Result<String, String> {
        let db = db(data_dir)?;
        let now = now_secs();
        let mut due = Vec::new();
        for c in db.get_collections().map_err(|e| e.to_string())? {
            if !crate::servers::is_due_for_auto_update(&c, now) || crate::servers::is_syncing(c.id) {
                continue;
            }
            let creds = db.get_collection_credentials(c.id).map_err(|e| e.to_string())?;
            due.push(serde_json::json!({ "id": c.id, "name": c.name, "ciphertext": creds.password_token }));
        }
        Ok(serde_json::Value::Array(due).to_string())
    })();
    result.unwrap_or_else(|e| format!("error: {e}"))
}

/// Sync one server with its decrypted credential: `""` on success, else why
/// it failed (also recorded as the server's last sync error).
fn sync_server(data_dir: &str, id: i64, secret: &str) -> String {
    if CORE_RUNNING.load(Ordering::SeqCst) {
        return String::new();
    }
    let db = match db(data_dir) {
        Ok(db) => db,
        Err(e) => return e,
    };
    if !crate::servers::begin_sync(id) {
        return String::new();
    }
    let result = crate::servers::client_with_secret(&db, id, secret)
        .and_then(|client| crate::servers::sync_with(&db, &client, id, |_, _| {}));
    crate::servers::end_sync(id);
    match result {
        Ok(_) => String::new(),
        Err(e) => {
            // Queued only: the app sends it at its next start.
            crate::servers::track_sync_failed(&db, id, &e, "background");
            if let Err(db_err) = db.update_collection_sync_error(id, &e) {
                return format!("{e} (and recording it failed: {db_err})");
            }
            e
        }
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_alex_viboplr_mobile_BackgroundSync_dueServers<'caller>(
    mut unowned_env: EnvUnowned<'caller>,
    _class: JClass<'caller>,
    context: JObject<'caller>,
    data_dir: JString<'caller>,
) -> JString<'caller> {
    unowned_env
        .with_env(|env| -> Result<_, jni::errors::Error> {
            // HTTPS goes through Android's trust store, which needs the Context
            // (in the app, android_tls does this from Tauri's).
            if let Err(e) = rustls_platform_verifier::android::init_with_env(env, context) {
                return JString::from_str(env, format!("error: certificate checks are unavailable: {e}"));
            }
            let dir = data_dir.try_to_string(env)?;
            JString::from_str(env, due_servers(&dir))
        })
        .resolve::<jni::errors::ThrowRuntimeExAndDefault>()
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_alex_viboplr_mobile_BackgroundSync_syncServer<'caller>(
    mut unowned_env: EnvUnowned<'caller>,
    _class: JClass<'caller>,
    data_dir: JString<'caller>,
    id: jlong,
    secret: JString<'caller>,
) -> JString<'caller> {
    unowned_env
        .with_env(|env| -> Result<_, jni::errors::Error> {
            let dir = data_dir.try_to_string(env)?;
            let secret = secret.try_to_string(env)?;
            JString::from_str(env, sync_server(&dir, id, &secret))
        })
        .resolve::<jni::errors::ThrowRuntimeExAndDefault>()
}
