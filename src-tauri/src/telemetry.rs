// Copied from ViboPLR src-tauri/src/telemetry.rs @ 0626e32c; trimmed for mobile.
//! Anonymous usage telemetry, sent to the self-hosted Umami at
//! `stats.viboplr.com`, to the desktop app's website (`app.viboplr.com`), with
//! `platform: android` on every event (issue #13). A plain reqwest POST to
//! `/api/send`; no analytics SDK.
//!
//! **Build-time gate.** The Umami website id is compiled in from
//! `VIBO_UMAMI_WEBSITE_ID` (`option_env!`). Release CI sets it; dev and fork
//! builds don't, and then nothing is queued or sent.
//!
//! **Consent lives here, not in the webview.** Unlike the desktop, most events
//! happen while Android has the webview paused (a play counting with the screen
//! off, a background sync), so the core keeps the user's switch itself
//! (`telemetry_enabled` in its plugin-storage row, on by default). Off clears
//! the queue and refuses every later event, whoever reports it.
//!
//! **Fitting an app into a web analytics tool**, as on the desktop:
//! - The User-Agent is the Android WebView's own (`navigator.userAgent`, which
//!   the webview reports at start and the core keeps) with ` Vibo/<ver>`
//!   appended, so Umami reads Android and mobile and its bot filter keeps it.
//!   Nothing is sent until the webview has reported it once.
//! - A random per-launch `id` (Umami's distinct id) and the `x-umami-cache`
//!   token from each answer keep one launch one session. Both live in memory
//!   only; an event queued by an earlier launch keeps that launch's id and is
//!   sent without the current token.
//! - Pageviews (no `name`, no `data`) fill Umami's Overview; custom events
//!   carry `app_version`, `os_version` (Android release and SDK level),
//!   `engine_version` (the WebView's Chrome version) and `platform`.
//!
//! **Delivery.** Each event is put in a queue kept in the core's storage (at
//! most `MAX_QUEUED`, oldest dropped), because Android ends a backgrounded app
//! without warning and there is no exit flush: what's left is sent at the next
//! start. One sender thread drains it in order; a network error, 429 or 5xx
//! stops the drain for `RETRY_DELAY`, anything else (sent, a 4xx, a bot drop)
//! removes the event. The background sync job (no sender running) only queues.
//! Failures never reach the user: the first is logged, the rest are quiet.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager, Runtime, State};

use crate::db::Database;
use crate::AppState;

const UMAMI_SEND_URL: &str = "https://stats.viboplr.com/api/send";
/// The desktop's website: one Umami website for both apps (owner's decision,
/// #13), told apart by `platform`.
const HOSTNAME: &str = "app.viboplr.com";
const PLATFORM: &str = "android";
const WEBSITE_ID: Option<&str> = option_env!("VIBO_UMAMI_WEBSITE_ID");
const VERSION: &str = env!("CARGO_PKG_VERSION");
const SEND_TIMEOUT: Duration = Duration::from_secs(10);
/// Umami caps event names at 50 characters.
const MAX_EVENT_NAME: usize = 50;
/// Longest screen path sent. Real ones are short (`/plugin/<id>/settings`).
const MAX_PATH: usize = 120;
/// Kept small: it is stored, and read and written on every event.
const MAX_QUEUED: usize = 100;
const MAX_USER_AGENT: usize = 400;
const RETRY_DELAY: Duration = Duration::from_secs(60);

/// The core's own row in plugin storage.
const OWNER: &str = "__core__";
const KEY_ENABLED: &str = "telemetry_enabled";
const KEY_QUEUE: &str = "telemetry_queue";
const KEY_CLIENT: &str = "telemetry_client";
const KEY_INSTALLED: &str = "telemetry_installed";

/// Read-modify-write of the stored queue, one at a time.
static QUEUE: Mutex<()> = Mutex::new(());
/// Held from the sender's consent check through its POST, and taken by an
/// opt-out after it records the switch: once turning off has returned, no
/// request is in flight and none can start.
static SENDING: Mutex<()> = Mutex::new(());
/// Wakes the sender thread (set once it runs).
static WAKE: OnceLock<mpsc::Sender<()>> = OnceLock::new();
static WARNED: AtomicBool = AtomicBool::new(false);

fn website() -> Option<&'static str> {
    WEBSITE_ID.filter(|id| !id.is_empty())
}

/// The user's switch. On unless turned off; a storage error reads as off.
pub fn enabled(db: &Database) -> bool {
    match db.plugin_storage_get(OWNER, KEY_ENABLED) {
        Ok(Some(v)) => v != "0",
        Ok(None) => true,
        Err(e) => {
            log::error!("telemetry: reading the switch failed; sending nothing: {e}");
            false
        }
    }
}

/// Random per launch (per process), sent as Umami's distinct id. Never stored.
fn session_id() -> Option<&'static str> {
    static ID: OnceLock<Option<String>> = OnceLock::new();
    ID.get_or_init(new_session_id).as_deref()
}

/// 128 random bits as 32 hex characters (Umami allows 50). `None` only if the
/// OS has no randomness to give: then nothing is sent rather than falling back
/// to Umami's IP + UA session, which merges launches.
fn new_session_id() -> Option<String> {
    let mut bytes = [0u8; 16];
    if let Err(e) = getrandom::fill(&mut bytes) {
        log::error!("telemetry: no session id: {e}");
        return None;
    }
    Some(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// What the webview knows: its User-Agent, screen size and language.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClientFacts {
    user_agent: String,
    screen: Option<String>,
    language: Option<String>,
}

fn read_client(db: &Database) -> Option<ClientFacts> {
    match db.plugin_storage_get(OWNER, KEY_CLIENT) {
        Ok(Some(raw)) => serde_json::from_str(&raw)
            .inspect_err(|e| log::error!("telemetry: the stored client facts are unreadable: {e}"))
            .ok(),
        Ok(None) => None,
        Err(e) => {
            log::error!("telemetry: reading the client facts failed: {e}");
            None
        }
    }
}

/// What every event says about the phone.
#[derive(Debug, Clone, Default)]
struct SystemFacts {
    version: String,
    os_version: Option<String>,
    engine_version: Option<String>,
}

/// Android's release and SDK level ("14 (SDK 34)"), which a reduced UA may not
/// carry. Read once, from `getprop`; `None` off Android.
fn os_version() -> Option<String> {
    static V: OnceLock<Option<String>> = OnceLock::new();
    V.get_or_init(|| {
        let prop = |name: &str| {
            std::process::Command::new("getprop")
                .arg(name)
                .output()
                .ok()
                .and_then(|o| String::from_utf8(o.stdout).ok())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        };
        android_version(prop("ro.build.version.release").as_deref(), prop("ro.build.version.sdk").as_deref())
    })
    .clone()
}

fn android_version(release: Option<&str>, sdk: Option<&str>) -> Option<String> {
    let clean = |s: &str| s.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.').take(16).collect::<String>();
    match (release.map(clean).filter(|s| !s.is_empty()), sdk.map(clean).filter(|s| !s.is_empty())) {
        (Some(r), Some(s)) => Some(format!("{r} (SDK {s})")),
        (Some(r), None) => Some(r),
        (None, Some(s)) => Some(format!("SDK {s}")),
        (None, None) => None,
    }
}

/// The WebView's version, from its UA's `Chrome/<version>`.
fn engine_version(user_agent: &str) -> Option<String> {
    let rest = user_agent.split("Chrome/").nth(1)?;
    let v: String = rest.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
    (!v.is_empty()).then_some(v)
}

/// The UA sent: the WebView's, bounded, printable ASCII, ` Vibo/<ver>` last.
/// `None` when there is nothing browser-shaped to send.
fn user_agent(webview_ua: &str, version: &str) -> Option<String> {
    let clean: String = webview_ua
        .chars()
        .filter(|c| c.is_ascii() && !c.is_ascii_control())
        .take(MAX_USER_AGENT)
        .collect();
    let clean = clean.trim();
    if !clean.starts_with("Mozilla/5.0 (") {
        return None;
    }
    Some(format!("{clean} Vibo/{version}"))
}

fn now_unix_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// One event, plus when it happened.
struct Event<'a> {
    /// `None` is a pageview; `Some` a custom event.
    name: Option<&'a str>,
    /// The screen it happened on, already through `sanitize_path`.
    url: &'a str,
    props: Option<Map<String, Value>>,
    screen: Option<&'a str>,
    language: Option<&'a str>,
    timestamp: u64,
}

/// The `/api/send` body for one event. Pure, so the shape is unit-tested.
fn build_body(website: &str, session_id: &str, facts: &SystemFacts, event: Event<'_>) -> Value {
    let Event { name, url, props, screen, language, timestamp } = event;
    let mut data = props.unwrap_or_default();
    let mut put = |key: &str, value: Option<&str>| {
        if let Some(v) = value {
            data.insert(key.into(), Value::String(v.to_string()));
        }
    };
    put("app_version", Some(&facts.version));
    put("platform", Some(PLATFORM));
    put("os_version", facts.os_version.as_deref());
    put("engine_name", Some("Android WebView"));
    put("engine_version", facts.engine_version.as_deref());
    let mut body = serde_json::json!({
        "type": "event",
        "payload": {
            "website": website,
            "id": session_id,
            "hostname": HOSTNAME,
            "url": url,
            "referrer": "",
            "title": format!("Vibo Mobile {}", facts.version),
            "tag": facts.version,
            "language": language.unwrap_or(""),
            "screen": screen.unwrap_or(""),
            "timestamp": timestamp,
        }
    });
    // A pageview carries no `data`: Umami would store the facts as event data
    // on every screen change. Umami tells the two apart by `name`.
    if let Some(name) = name {
        body["payload"]["data"] = Value::Object(data);
        body["payload"]["name"] = Value::String(name.chars().take(MAX_EVENT_NAME).collect());
    }
    body
}

/// A screen path fit to send: starts with `/`, only `[a-z0-9/_.:-]` (anything
/// else becomes `-`), at most `MAX_PATH` characters. Missing or empty → `/`.
fn sanitize_path(path: Option<&str>) -> String {
    let body = path.map(str::trim).unwrap_or("").trim_start_matches('/');
    let mut out = String::with_capacity(body.len() + 1);
    out.push('/');
    for c in body.chars().take(MAX_PATH - 1) {
        let c = c.to_ascii_lowercase();
        out.push(if c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '.' | ':' | '-') { c } else { '-' });
    }
    out
}

/// Every value a counted prop can take (`bucket`'s labels).
const BUCKETS: &[&str] = &["0", "1-99", "100-999", "1k-10k", "10k-50k", "50k+"];

/// The props an event may carry, each with every value it can take, or
/// `None` for a plain number. Anything else (another key, a value off its
/// list, text where a number goes) is dropped, so no name, title, address or
/// message can leave the app, whoever calls. A new prop is added here first.
fn allowed_values(key: &str) -> Option<Option<&'static [&'static str]>> {
    let values: &'static [&'static str] = match key {
        "source" => &[
            "stream", "download", "unknown", "home", "search", "radio_home", "radio_onair", "radio_discover", "radio_heard",
            "station", "now_playing", "other",
        ],
        "media" => &["audio", "video"],
        "network" => &["wifi", "mobile", "offline", "unknown"],
        "kind" => &["song", "station"],
        "error_kind" => crate::error_kind::KINDS,
        "server_kind" => &["subsonic", "jellyfin", "other", "unknown"],
        "server_kinds" => &["none", "subsonic", "jellyfin", "jellyfin+subsonic"],
        "outcome" => &["added", "failed", "installed", "cancelled", "not_allowed"],
        "when" => &["foreground", "background"],
        "quality" => &["original", "mp3_320"],
        "channel" => &["stable", "beta"],
        "where" => &["window", "promise"],
        "count" | "tracks_bucket" | "downloads_bucket" => BUCKETS,
        "servers" | "plugins_enabled" => return Some(None),
        _ => return None,
    };
    Some(Some(values))
}

/// Props fit to send: only those `allowed_values` lists, with a listed value
/// (or a number where a count goes). Callers send only these; this holds a
/// stray webview caller to them too.
fn sanitize_props(props: Option<Map<String, Value>>) -> Option<Map<String, Value>> {
    let props = props?;
    Some(
        props
            .into_iter()
            .filter(|(k, v)| match (allowed_values(k), v) {
                (Some(Some(values)), Value::String(s)) => values.contains(&s.as_str()),
                (Some(None), Value::Number(n)) => n.as_u64().is_some_and(|n| n <= 10_000),
                _ => false,
            })
            .collect(),
    )
}

/// A count as a coarse label (exact sizes could be near-identifying). As the
/// desktop's `bucketCount`.
pub fn bucket(n: i64) -> &'static str {
    match n {
        i64::MIN..=0 => "0",
        1..=99 => "1-99",
        100..=999 => "100-999",
        1000..=9999 => "1k-10k",
        10000..=49999 => "10k-50k",
        _ => "50k+",
    }
}

/// One stored event: the body, and a random key to remove it by once sent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Queued {
    key: String,
    body: Value,
}

fn read_queue(db: &Database) -> Vec<Queued> {
    match db.plugin_storage_get(OWNER, KEY_QUEUE) {
        Ok(Some(raw)) => serde_json::from_str(&raw).unwrap_or_else(|e| {
            log::error!("telemetry: the stored queue is unreadable; starting it afresh: {e}");
            Vec::new()
        }),
        Ok(None) => Vec::new(),
        Err(e) => {
            log::error!("telemetry: reading the queue failed: {e}");
            Vec::new()
        }
    }
}

fn write_queue(db: &Database, queue: &[Queued]) -> Result<(), String> {
    if queue.is_empty() {
        return db.plugin_storage_delete(OWNER, KEY_QUEUE);
    }
    let raw = serde_json::to_string(queue).map_err(|e| e.to_string())?;
    db.plugin_storage_set(OWNER, KEY_QUEUE, &raw)
}

/// Add an event, dropping the oldest past the cap.
fn enqueue(queue: &mut Vec<Queued>, item: Queued) {
    queue.push(item);
    let excess = queue.len().saturating_sub(MAX_QUEUED);
    queue.drain(..excess);
}

fn wake() {
    if let Some(tx) = WAKE.get() {
        let _ = tx.send(());
    }
}

/// Queue one event (`name` `None`: a pageview) and wake the sender. Nothing
/// when the switch is off or the build has no website id. `timestamp`: when
/// it happened (a play counted earlier), else now.
fn record(db: &Database, name: Option<&str>, url: Option<&str>, props: Option<Map<String, Value>>, timestamp: Option<u64>) -> Result<(), String> {
    let Some(website) = website() else { return Ok(()) };
    if !enabled(db) {
        return Ok(());
    }
    let Some(session) = session_id() else { return Ok(()) };
    let Some(key) = new_session_id() else { return Ok(()) };
    let client = read_client(db).unwrap_or_default();
    let facts = SystemFacts {
        version: VERSION.to_string(),
        os_version: os_version(),
        engine_version: engine_version(&client.user_agent),
    };
    let url = sanitize_path(url);
    let body = build_body(
        website,
        session,
        &facts,
        Event {
            name,
            url: &url,
            props: sanitize_props(props),
            screen: client.screen.as_deref(),
            language: client.language.as_deref(),
            timestamp: timestamp.unwrap_or_else(now_unix_secs),
        },
    );
    {
        let _guard = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
        // Again under the lock: an opt-out that cleared the queue while this
        // body was built must not be undone by it.
        if !enabled(db) {
            return Ok(());
        }
        let mut queue = read_queue(db);
        enqueue(&mut queue, Queued { key, body });
        write_queue(db, &queue)?;
    }
    wake();
    Ok(())
}

/// A custom event from the core. Never fails the caller: a problem is logged.
pub fn track(db: &Database, name: &str, props: Map<String, Value>) {
    track_at(db, name, props, None);
}

/// `track`, for something that happened at `timestamp` (unix seconds).
pub fn track_at(db: &Database, name: &str, props: Map<String, Value>, timestamp: Option<u64>) {
    if let Err(e) = record(db, Some(name), None, Some(props), timestamp) {
        log::error!("telemetry: queueing {name} failed: {e}");
    }
}

/// Props from fixed pairs: `props(&[("kind", "song")])`.
pub fn props(pairs: &[(&str, &str)]) -> Map<String, Value> {
    pairs.iter().map(|(k, v)| (k.to_string(), Value::String(v.to_string()))).collect()
}

/// At start: `app_installed` the first time the app runs, which is when the
/// database didn't exist before this start (`fresh`). An app updated from a
/// version without telemetry has a database but no flag: it is flagged and
/// not counted. The flag is kept even when the switch is off, so turning it
/// on later doesn't count an install.
pub fn note_install(db: &Database, fresh: bool) {
    match db.plugin_storage_get(OWNER, KEY_INSTALLED) {
        Ok(Some(_)) => {}
        Ok(None) => {
            if let Err(e) = db.plugin_storage_set(OWNER, KEY_INSTALLED, "1") {
                log::error!("telemetry: keeping the install flag failed: {e}");
                return;
            }
            if fresh {
                track(db, "app_installed", Map::new());
            }
        }
        Err(e) => log::error!("telemetry: reading the install flag failed: {e}"),
    }
}

/// Repeating failures (a dead server fails every song or every download) are
/// reported at most this many times a launch, as on the desktop, so one bad
/// server can't push everything else out of the queue.
const CAPPED_EVENT_LIMIT: u32 = 20;

/// Whether one more `name` may be reported this launch (counts it if so).
fn under_cap(name: &str) -> bool {
    static SENT: Mutex<Vec<(String, u32)>> = Mutex::new(Vec::new());
    let mut sent = SENT.lock().unwrap_or_else(|e| e.into_inner());
    match sent.iter_mut().find(|(n, _)| n == name) {
        Some((_, count)) if *count >= CAPPED_EVENT_LIMIT => false,
        Some((_, count)) => {
            *count += 1;
            true
        }
        None => {
            sent.push((name.to_string(), 1));
            true
        }
    }
}

/// `track` for a failure that can repeat: at most `CAPPED_EVENT_LIMIT` a launch.
pub fn track_capped(db: &Database, name: &str, props: Map<String, Value>) {
    if under_cap(name) {
        track(db, name, props);
    }
}

/// Telemetry's `playback_error`, from the player's `error` events (a song that
/// failed, a station given up on), which the core hears with the webview
/// paused. Only the kinds leave the app, never the message.
pub fn follow_player<R: Runtime>(app: &AppHandle<R>) {
    use tauri::Listener;
    let (tx, rx) = mpsc::channel::<Value>();
    app.listen(tauri_plugin_vibo_player::PLAYER_EVENT, move |event| {
        // Player events arrive on the main thread; the work is done on a worker.
        if !event.payload().contains("\"error\"") {
            return;
        }
        match serde_json::from_str::<Value>(event.payload()) {
            Ok(v) if v["type"] == "error" => {
                let _ = tx.send(v);
            }
            Ok(_) => {}
            Err(e) => log::error!("telemetry: unreadable player event: {e}"),
        }
    });
    let db = app.state::<AppState>().db.clone();
    let spawned = std::thread::Builder::new().name("telemetry-player".into()).spawn(move || {
        for ev in rx {
            let live = ev["live"].as_bool() == Some(true);
            // A station's `message` is its name: only the code is read for one.
            let message = if live { None } else { ev["message"].as_str() };
            let kind = crate::error_kind::of_player_error(ev["code"].as_str().unwrap_or(""), message);
            track_capped(&db, "playback_error", props(&[("kind", if live { "station" } else { "song" }), ("error_kind", kind)]));
        }
    });
    if let Err(e) = spawned {
        log::error!("telemetry: following the player's errors failed: {e}");
    }
}

/// How one send ended, as far as the queue is concerned.
#[derive(Debug, PartialEq)]
enum Outcome {
    /// Done with it: sent, or refused for good. `Some` carries a reason to log.
    Remove(Option<String>),
    /// Try again later: offline, timed out, 429 or 5xx.
    Keep(String),
}

/// Is this HTTP status worth sending again? Pure, so it is tested.
fn status_is_retryable(status: u16) -> bool {
    status == 429 || (500..600).contains(&status)
}

fn warn_once(problem: &str) {
    if !WARNED.swap(true, Ordering::SeqCst) {
        log::error!("telemetry: a send failed (further failures are not logged): {problem}");
    }
}

fn send_one(client: &reqwest::blocking::Client, ua: &str, cache: &mut Option<String>, body: &Value) -> Outcome {
    // The token belongs to this launch's session: an event left by an earlier
    // launch goes without it, and its answer's token isn't kept.
    let ours = body["payload"]["id"].as_str() == session_id();
    let mut req = client.post(UMAMI_SEND_URL).header("User-Agent", ua).json(body);
    if let (true, Some(token)) = (ours, cache.as_deref()) {
        req = req.header("x-umami-cache", token);
    }
    let resp = match req.send() {
        Ok(r) => r,
        Err(e) => return Outcome::Keep(format!("Umami send failed: {}", crate::error_chain::err_chain(&e))),
    };
    let status = resp.status();
    if !status.is_success() {
        let msg = format!("Umami answered HTTP {}", status.as_u16());
        return if status_is_retryable(status.as_u16()) { Outcome::Keep(msg) } else { Outcome::Remove(Some(msg)) };
    }
    // A 2xx means Umami took it; the body is read only for the token and the
    // bot flag, and only if it is JSON.
    let answer: Option<Value> = resp.bytes().ok().and_then(|b| serde_json::from_slice(&b).ok());
    if let Some(answer) = answer {
        if answer.get("beep").is_some() {
            return Outcome::Remove(Some("Umami dropped the event as a bot (check the User-Agent)".into()));
        }
        if let (true, Some(token)) = (ours, answer.get("cache").and_then(Value::as_str)) {
            *cache = Some(token.to_string());
        }
    }
    Outcome::Remove(None)
}

/// Send the queue in order. `false`: stopped on a problem worth a retry.
fn drain(db: &Database, client: &reqwest::blocking::Client, cache: &mut Option<String>) -> bool {
    loop {
        if !enabled(db) {
            clear_queue(db);
            return true;
        }
        // Nothing goes out before the webview has said what it is.
        let Some(ua) = read_client(db).and_then(|c| user_agent(&c.user_agent, VERSION)) else {
            return true;
        };
        let sending = SENDING.lock().unwrap_or_else(|e| e.into_inner());
        if !enabled(db) {
            drop(sending);
            clear_queue(db);
            return true;
        }
        let Some(next) = ({
            let _guard = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
            read_queue(db).into_iter().next()
        }) else {
            return true;
        };
        let body = with_client_facts(next.body.clone(), read_client(db).as_ref());
        let outcome = send_one(client, &ua, cache, &body);
        drop(sending);
        match outcome {
            Outcome::Remove(problem) => {
                if let Some(p) = problem {
                    warn_once(&p);
                }
                let _guard = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
                let left: Vec<Queued> = read_queue(db).into_iter().filter(|q| q.key != next.key).collect();
                if let Err(e) = write_queue(db, &left) {
                    log::error!("telemetry: removing a sent event failed: {e}");
                    return false;
                }
            }
            Outcome::Keep(problem) => {
                warn_once(&problem);
                return false;
            }
        }
    }
}

/// An event built before the webview reported itself (`app_installed` on a
/// first start, a play drained at start) gets the facts it lacks, as they are
/// now: screen, language and the WebView's version. What it has is kept.
fn with_client_facts(mut body: Value, client: Option<&ClientFacts>) -> Value {
    let Some(client) = client else { return body };
    let payload = &mut body["payload"];
    for (key, value) in [("screen", client.screen.as_deref()), ("language", client.language.as_deref())] {
        if let (Some(v), true) = (value, payload[key].as_str().is_none_or(str::is_empty)) {
            payload[key] = Value::String(v.to_string());
        }
    }
    if let (Some(data), Some(engine)) = (payload.get_mut("data").and_then(Value::as_object_mut), engine_version(&client.user_agent)) {
        data.entry("engine_version").or_insert(Value::String(engine));
    }
    body
}

fn clear_queue(db: &Database) {
    let _guard = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
    if let Err(e) = db.plugin_storage_delete(OWNER, KEY_QUEUE) {
        log::error!("telemetry: clearing the queue failed: {e}");
    }
}

/// Start the sender thread: it sends what an earlier launch (or the background
/// job) left, then whatever is queued, retrying `RETRY_DELAY` after a failure.
/// Nothing runs in a build without a website id.
pub fn start(db: Arc<Database>) {
    if website().is_none() {
        log::info!("telemetry: no Umami website id in this build; nothing is sent");
        return;
    }
    let (tx, rx) = mpsc::channel::<()>();
    if WAKE.set(tx).is_err() {
        log::error!("telemetry: the sender was started twice; keeping the first");
        return;
    }
    let spawned = std::thread::Builder::new().name("telemetry".into()).spawn(move || {
        let client = match reqwest::blocking::Client::builder().timeout(SEND_TIMEOUT).build() {
            Ok(c) => c,
            Err(e) => {
                log::error!("telemetry: no HTTP client, nothing will be sent: {}", crate::error_chain::err_chain(&e));
                return;
            }
        };
        let mut cache: Option<String> = None;
        loop {
            if drain(&db, &client, &mut cache) {
                if rx.recv().is_err() {
                    return;
                }
            } else {
                // Back off the full delay: new events while offline or
                // rate-limited wait in the queue, they don't hurry a retry.
                let until = std::time::Instant::now() + RETRY_DELAY;
                while let Some(left) = until.checked_duration_since(std::time::Instant::now()).filter(|d| !d.is_zero()) {
                    if rx.recv_timeout(left) == Err(RecvTimeoutError::Disconnected) {
                        return;
                    }
                }
            }
            // Several wakes in a row are one drain.
            while rx.try_recv().is_ok() {}
        }
    });
    if let Err(e) = spawned {
        log::error!("telemetry: starting the sender failed: {e}");
    }
}

/// A custom event from the webview. `url` is the screen it happened on.
#[tauri::command]
pub async fn telemetry_track(state: State<'_, AppState>, name: String, url: Option<String>, props: Option<Map<String, Value>>) -> Result<(), String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || record(&db, Some(&name), url.as_deref(), props, None)).await
}

/// A pageview: the user opened a screen (what fills Umami's Overview).
#[tauri::command]
pub async fn telemetry_pageview(state: State<'_, AppState>, url: String) -> Result<(), String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || record(&db, None, Some(&url), None, None)).await
}

/// The webview's User-Agent, screen size and language, kept for every send
/// (the core's events happen while the webview is paused).
#[tauri::command]
pub async fn telemetry_set_client(state: State<'_, AppState>, user_agent: String, screen: Option<String>, language: Option<String>) -> Result<(), String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        let short = |s: Option<String>| s.map(|s| s.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, 'x' | '-' | '_')).take(20).collect::<String>());
        let facts = ClientFacts { user_agent: user_agent.chars().take(MAX_USER_AGENT).collect(), screen: short(screen), language: short(language) };
        if read_client(&db).as_ref() != Some(&facts) {
            let raw = serde_json::to_string(&facts).map_err(|e| e.to_string())?;
            db.plugin_storage_set(OWNER, KEY_CLIENT, &raw)?;
        }
        wake();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn telemetry_get_enabled(state: State<'_, AppState>) -> Result<bool, String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || Ok(enabled(&db))).await
}

/// The user's switch. Off clears what is queued; nothing is sent while off.
#[tauri::command]
pub async fn telemetry_set_enabled(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    let db = state.db.clone();
    crate::commands::run_blocking(move || {
        db.plugin_storage_set(OWNER, KEY_ENABLED, if enabled { "1" } else { "0" })?;
        if !enabled {
            // Waits out a POST already under way (at most SEND_TIMEOUT).
            let _sending = SENDING.lock().unwrap_or_else(|e| e.into_inner());
            clear_queue(&db);
        }
        wake();
        Ok(())
    })
    .await
}

/// `app_started`, with what the core knows (counts as buckets) and what the
/// webview passes (the update channel and how many plugins run).
#[tauri::command]
pub async fn telemetry_app_started<R: Runtime>(app: AppHandle<R>, channel: String, plugins_enabled: u32) -> Result<(), String> {
    crate::commands::run_blocking(move || {
        let db = app.state::<AppState>().db.clone();
        let servers = db.get_collections().map_err(|e| e.to_string())?;
        let servers: Vec<_> = servers.iter().filter(|c| c.kind == "subsonic" || c.kind == "jellyfin").collect();
        let mut kinds: Vec<&str> = servers.iter().map(|c| c.kind.as_str()).collect();
        kinds.sort_unstable();
        kinds.dedup();
        let kinds = if kinds.is_empty() { "none".to_string() } else { kinds.join("+") };
        let tracks = db.get_track_count().map_err(|e| e.to_string())?;
        let mut p = props(&[
            ("channel", if channel == "beta" { "beta" } else { "stable" }),
            ("server_kinds", &kinds),
            ("tracks_bucket", bucket(tracks)),
            ("downloads_bucket", bucket(crate::downloads::downloaded_count(&app) as i64)),
        ]);
        p.insert("servers".into(), Value::from(servers.len()));
        p.insert("plugins_enabled".into(), Value::from(plugins_enabled));
        record(&db, Some("app_started"), None, Some(p), None)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const WEBVIEW_UA: &str = "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36";

    fn facts() -> SystemFacts {
        SystemFacts { version: "1.2.3".into(), os_version: Some("14 (SDK 34)".into()), engine_version: Some("131.0.6778.135".into()) }
    }

    fn bare_event(name: &str) -> Event<'_> {
        Event { name: Some(name), url: "/", props: None, screen: None, language: None, timestamp: 0 }
    }

    #[test]
    fn body_has_every_field_umami_requires() {
        let body = build_body(
            "w-1",
            "s-1",
            &facts(),
            Event {
                name: Some("track_played"),
                url: "/now-playing",
                props: Some(props(&[("source", "stream")])),
                screen: Some("412x915"),
                language: Some("el-GR"),
                timestamp: 1_700_000_000,
            },
        );
        let p = &body["payload"];
        assert_eq!(body["type"], "event");
        for field in ["website", "hostname", "url", "referrer", "title", "tag", "language", "screen", "name"] {
            assert!(p.get(field).is_some(), "missing payload.{field}");
        }
        assert_eq!(p["hostname"], HOSTNAME);
        assert_eq!(p["id"], "s-1");
        assert_eq!(p["tag"], "1.2.3");
        assert_eq!(p["timestamp"], 1_700_000_000u64);
        assert_eq!(p["data"]["source"], "stream");
        assert_eq!(p["data"]["platform"], "android");
        assert_eq!(p["data"]["app_version"], "1.2.3");
        assert_eq!(p["data"]["os_version"], "14 (SDK 34)");
        assert_eq!(p["data"]["engine_version"], "131.0.6778.135");
    }

    #[test]
    fn an_unknown_fact_is_left_out_not_sent_empty() {
        let bare = SystemFacts { version: "1.2.3".into(), os_version: None, engine_version: None };
        let body = build_body("w-1", "s-1", &bare, bare_event("app_started"));
        let data = body["payload"]["data"].as_object().unwrap();
        assert!(data.get("os_version").is_none() && data.get("engine_version").is_none());
        assert_eq!(data["platform"], "android");
    }

    #[test]
    fn pageview_has_no_name_and_no_data() {
        let body = build_body("w-1", "s-1", &facts(), Event { name: None, url: "/artist", props: None, screen: None, language: None, timestamp: 0 });
        let p = &body["payload"];
        assert!(p.get("name").is_none(), "a name would make Umami file it as a custom event");
        assert!(p.get("data").is_none());
        assert_eq!(p["url"], "/artist");
    }

    #[test]
    fn paths_are_coarse_and_bounded() {
        assert_eq!(sanitize_path(Some("/home")), "/home");
        assert_eq!(sanitize_path(Some("plugin/community/settings")), "/plugin/community/settings");
        assert_eq!(sanitize_path(Some("/Artist/Björk G?x=1")), "/artist/bj-rk-g-x-1");
        assert_eq!(sanitize_path(None), "/");
        assert_eq!(sanitize_path(Some(&"a".repeat(500))).len(), MAX_PATH);
    }

    #[test]
    fn props_carry_only_enums_and_counts() {
        let mut p = props(&[("source", "stream"), ("error_kind", "not_found"), ("count", "1k-10k")]);
        p.insert("servers".into(), Value::from(2));
        p.insert("title".into(), Value::String("Imagine".into()));
        p.insert("message".into(), Value::String("couldn't reach https://music.example.com".into()));
        p.insert("nested".into(), serde_json::json!({ "a": 1 }));
        p.insert("Bad Key".into(), Value::String("x".into()));
        // A known key with a value off its list, or text where a number goes.
        p.insert("server_kind".into(), Value::String("music.example.com".into()));
        p.insert("plugins_enabled".into(), Value::String("Imagine".into()));
        let out = sanitize_props(Some(p)).unwrap();
        let mut keys: Vec<&str> = out.keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["count", "error_kind", "servers", "source"]);
    }

    #[test]
    fn event_name_is_capped_at_umamis_limit() {
        let long = "x".repeat(80);
        let body = build_body("w-1", "s-1", &facts(), bare_event(&long));
        assert_eq!(body["payload"]["name"].as_str().unwrap().len(), MAX_EVENT_NAME);
    }

    #[test]
    fn user_agent_is_the_webviews_and_names_the_app() {
        let ua = user_agent(WEBVIEW_UA, "0.6.0").unwrap();
        assert!(ua.starts_with("Mozilla/5.0 (Linux; Android 14;"), "{ua}");
        assert!(ua.contains("Mobile Safari/537.36"), "Umami reads mobile from it: {ua}");
        assert!(ua.ends_with(" Vibo/0.6.0"), "{ua}");
        // Words that trip Umami's bot filter (isbot).
        for bad in ["bot", "crawl", "spider", "http", "headless"] {
            assert!(!ua.to_lowercase().contains(bad), "UA contains {bad}: {ua}");
        }
        assert_eq!(user_agent("", "0.6.0"), None);
        assert_eq!(user_agent("curl/8.0", "0.6.0"), None);
        let noisy = user_agent(&format!("{WEBVIEW_UA}\n\u{7}é{}", "x".repeat(1000)), "1").unwrap();
        assert!(noisy.len() <= MAX_USER_AGENT + " Vibo/1".len() && noisy.is_ascii() && !noisy.contains('\n'));
    }

    #[test]
    fn engine_and_os_versions() {
        assert_eq!(engine_version(WEBVIEW_UA).as_deref(), Some("131.0.6778.135"));
        assert_eq!(engine_version("Mozilla/5.0 (X11)"), None);
        assert_eq!(android_version(Some("14"), Some("34")).as_deref(), Some("14 (SDK 34)"));
        assert_eq!(android_version(Some("16\n"), None).as_deref(), Some("16"));
        assert_eq!(android_version(None, None), None);
    }

    #[test]
    fn session_ids_are_random_hex_within_umamis_limit() {
        let a = new_session_id().unwrap();
        let b = new_session_id().unwrap();
        assert_eq!(a.len(), 32);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn queue_drops_the_oldest_past_its_cap() {
        let mut q = Vec::new();
        for i in 0..(MAX_QUEUED + 5) {
            enqueue(&mut q, Queued { key: i.to_string(), body: Value::from(i) });
        }
        assert_eq!(q.len(), MAX_QUEUED);
        assert_eq!(q.first().unwrap().key, "5");
        assert_eq!(q.last().unwrap().key, (MAX_QUEUED + 4).to_string());
    }

    #[test]
    fn only_server_trouble_is_retried() {
        for s in [429, 500, 502, 503, 504] {
            assert!(status_is_retryable(s), "{s} should be retried");
        }
        for s in [200, 400, 403, 404, 413] {
            assert!(!status_is_retryable(s), "{s} should not be retried");
        }
    }

    #[test]
    fn repeating_failures_are_capped_per_launch_and_per_event() {
        let name = "test_capped_event";
        let allowed = (0..CAPPED_EVENT_LIMIT + 10).filter(|_| under_cap(name)).count();
        assert_eq!(allowed, CAPPED_EVENT_LIMIT as usize);
        assert!(under_cap("test_capped_other"), "each event has its own allowance");
    }

    #[test]
    fn an_update_from_before_telemetry_is_not_an_install() {
        let (_dir, db) = db();
        note_install(&db, false);
        assert_eq!(db.plugin_storage_get(OWNER, KEY_INSTALLED).unwrap().as_deref(), Some("1"));
        // Flagged: a later fresh-looking start counts nothing either.
        note_install(&db, true);
        assert!(read_queue(&db).is_empty());
    }

    #[test]
    fn an_event_built_before_the_webview_reported_gets_its_facts_at_send() {
        let body = build_body("w-1", "s-1", &SystemFacts { version: "1".into(), ..Default::default() }, bare_event("app_installed"));
        let client = ClientFacts { user_agent: WEBVIEW_UA.into(), screen: Some("412x915".into()), language: Some("el-GR".into()) };
        let filled = with_client_facts(body, Some(&client));
        let p = &filled["payload"];
        assert_eq!(p["screen"], "412x915");
        assert_eq!(p["language"], "el-GR");
        assert_eq!(p["data"]["engine_version"], "131.0.6778.135");
        // What the event already carried is kept, and a pageview gets no data.
        let mut kept = build_body("w-1", "s-1", &facts(), Event { name: None, url: "/", props: None, screen: Some("1x1"), language: None, timestamp: 0 });
        kept = with_client_facts(kept, Some(&client));
        assert_eq!(kept["payload"]["screen"], "1x1");
        assert!(kept["payload"].get("data").is_none());
    }

    #[test]
    fn every_value_the_app_sends_is_on_its_list() {
        for b in BUCKETS {
            assert!(sanitize_props(Some(props(&[("count", b)]))).unwrap().contains_key("count"));
        }
        for n in [0, 1, 99, 100, 999, 1000, 12_000, 80_000] {
            assert!(BUCKETS.contains(&bucket(n)));
        }
        for k in crate::error_kind::KINDS {
            assert!(!sanitize_props(Some(props(&[("error_kind", k)]))).unwrap().is_empty());
        }
    }

    #[test]
    fn counts_are_bucketed() {
        assert_eq!(bucket(0), "0");
        assert_eq!(bucket(1), "1-99");
        assert_eq!(bucket(999), "100-999");
        assert_eq!(bucket(12_000), "10k-50k");
        assert_eq!(bucket(80_000), "50k+");
    }

    fn db() -> (tempfile::TempDir, Database) {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::new(dir.path()).unwrap();
        (dir, db)
    }

    #[test]
    fn the_switch_is_on_by_default_and_kept() {
        let (_dir, db) = db();
        assert!(enabled(&db));
        db.plugin_storage_set(OWNER, KEY_ENABLED, "0").unwrap();
        assert!(!enabled(&db));
    }

    #[test]
    fn nothing_is_queued_without_a_website_id_or_while_off() {
        let (_dir, db) = db();
        // Test builds have no website id: an event is accepted and dropped.
        if website().is_none() {
            track(&db, "app_started", Map::new());
            assert!(read_queue(&db).is_empty());
        }
        db.plugin_storage_set(OWNER, KEY_ENABLED, "0").unwrap();
        record(&db, Some("app_started"), None, None, None).unwrap();
        assert!(read_queue(&db).is_empty());
    }

    #[test]
    fn the_stored_queue_round_trips_and_clears() {
        let (_dir, db) = db();
        let mut q = read_queue(&db);
        enqueue(&mut q, Queued { key: "a".into(), body: serde_json::json!({ "type": "event" }) });
        write_queue(&db, &q).unwrap();
        assert_eq!(read_queue(&db), q);
        clear_queue(&db);
        assert!(read_queue(&db).is_empty());
        assert_eq!(db.plugin_storage_get(OWNER, KEY_QUEUE).unwrap(), None);
    }
}
