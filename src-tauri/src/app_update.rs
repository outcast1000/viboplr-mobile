//! App self-update, channel-aware (stable / beta), after the desktop's
//! `commands/updates.rs`. The desktop drives `tauri-plugin-updater`, which has
//! no Android side, so here the core does the work itself:
//!
//! - **Check**: the GitHub releases list of `outcast1000/viboplr-mobile`. The
//!   newest non-draft release that carries an APK is the candidate; the stable
//!   channel skips prereleases (hyphenated tags, see `release.yml`), the beta
//!   channel takes them, so a beta user also gets the next stable when it ships.
//! - **Download**: the APK into the cache, with progress (`app-update-progress`)
//!   and retries, checked against the size and SHA-256 GitHub publishes for it.
//! - **Install**: `tauri-plugin-vibo-update` hands it to Android's
//!   PackageInstaller. Android only accepts an APK signed with the installed
//!   app's key, which is what the desktop's minisign signature stands for.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tauri_plugin_vibo_update::{InstallStatus, UpdateExt};

use crate::commands::run_blocking;
use crate::error_chain::err_chain;

const REPO: &str = "outcast1000/viboplr-mobile";
const PROGRESS_EVENT: &str = "app-update-progress";
/// Transient failures (GitHub's 5xx and refused connections) are retried this
/// many times before the user sees them, as on the desktop.
const ATTEMPTS: u32 = 3;

/// The update the last check found, for the install to fetch.
#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Candidate>>);

#[derive(Debug, Deserialize)]
struct GhAsset {
    name: String,
    browser_download_url: String,
    size: u64,
    /// `sha256:<hex>`; GitHub fills it for assets uploaded since mid-2025.
    #[serde(default)]
    digest: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    #[serde(default)]
    body: Option<String>,
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    assets: Vec<GhAsset>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Candidate {
    version: String,
    body: String,
    url: String,
    size: u64,
    sha256: Option<String>,
}

/// What the webview is told about an available update.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateMeta {
    pub version: String,
    pub body: String,
    pub size: u64,
}

// ---------------------------------------------------------------------------
// Versions

/// `1.2.3` or `v1.2.3-beta.4` → ([1, 2, 3], ["beta", "4"]). Build metadata
/// (`+…`) is ignored, as semver says.
fn parse_version(v: &str) -> Option<(Vec<u64>, Vec<String>)> {
    let v = v.trim().trim_start_matches('v');
    let v = v.split('+').next()?;
    let (core, pre) = match v.split_once('-') {
        Some((c, p)) => (c, p.split('.').map(str::to_string).collect()),
        None => (v, Vec::new()),
    };
    let nums: Option<Vec<u64>> = core.split('.').map(|p| p.parse().ok()).collect();
    let mut nums = nums?;
    if nums.is_empty() || nums.len() > 3 {
        return None;
    }
    nums.resize(3, 0);
    Some((nums, pre))
}

/// Semver precedence: a prerelease sorts before its release, and prerelease
/// identifiers compare numerically when both are numbers.
pub(crate) fn compare_versions(a: &str, b: &str) -> Option<std::cmp::Ordering> {
    use std::cmp::Ordering::*;
    let (an, ap) = parse_version(a)?;
    let (bn, bp) = parse_version(b)?;
    let core = an.cmp(&bn);
    if core != Equal {
        return Some(core);
    }
    Some(match (ap.is_empty(), bp.is_empty()) {
        (true, true) => Equal,
        (true, false) => Greater,
        (false, true) => Less,
        (false, false) => {
            for (x, y) in ap.iter().zip(bp.iter()) {
                let o = match (x.parse::<u64>(), y.parse::<u64>()) {
                    (Ok(x), Ok(y)) => x.cmp(&y),
                    (Ok(_), Err(_)) => Less,
                    (Err(_), Ok(_)) => Greater,
                    (Err(_), Err(_)) => x.cmp(y),
                };
                if o != Equal {
                    return Some(o);
                }
            }
            ap.len().cmp(&bp.len())
        }
    })
}

/// The newest release this channel may install, if it is newer than
/// `current`. GitHub lists releases newest first. Pure, for tests.
fn pick_update(releases: &[GhRelease], beta: bool, current: &str) -> Option<Candidate> {
    let release = releases.iter().find(|r| {
        !r.draft && (beta || !r.prerelease) && r.assets.iter().any(|a| a.name.ends_with(".apk"))
    })?;
    let version = release.tag_name.trim_start_matches('v').to_string();
    match compare_versions(&version, current) {
        Some(std::cmp::Ordering::Greater) => {}
        Some(_) => return None,
        None => {
            log::error!("app-update: can't compare release {version} with {current}");
            return None;
        }
    }
    let asset = release.assets.iter().find(|a| a.name.ends_with(".apk"))?;
    Some(Candidate {
        version,
        body: release.body.clone().unwrap_or_default(),
        url: asset.browser_download_url.clone(),
        size: asset.size,
        sha256: asset
            .digest
            .as_deref()
            .and_then(|d| d.strip_prefix("sha256:"))
            .map(str::to_ascii_lowercase),
    })
}

// ---------------------------------------------------------------------------
// HTTP

fn http() -> Result<&'static reqwest::blocking::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::blocking::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(15))
                // The whole APK download; the check sets its own, shorter one.
                .timeout(Duration::from_secs(15 * 60))
                .user_agent("vibo-mobile-updater")
                .build()
                .map_err(|e| err_chain(&e))
        })
        .as_ref()
        .map_err(|e| format!("HTTP client error: {e}"))
}

/// An error worth another try: no answer, a dropped connection, or GitHub
/// shedding load (5xx, 429).
struct Failure {
    message: String,
    transient: bool,
}

fn request_failure(what: &str, e: reqwest::Error) -> Failure {
    let transient = e.is_connect() || e.is_timeout() || e.is_request() || e.is_body()
        || e.status().is_some_and(|s| s.is_server_error() || s.as_u16() == 429);
    Failure { message: format!("{what}: {}", err_chain(&e)), transient }
}

fn with_retries<T>(what: &str, mut f: impl FnMut() -> Result<T, Failure>) -> Result<T, String> {
    for attempt in 1..=ATTEMPTS {
        match f() {
            Ok(v) => return Ok(v),
            Err(e) if e.transient && attempt < ATTEMPTS => {
                log::warn!("app-update: {what} attempt {attempt} failed ({}); retrying", e.message);
                std::thread::sleep(Duration::from_secs(attempt as u64 * 2 - 1));
            }
            Err(e) => return Err(e.message),
        }
    }
    Err(format!("{what} failed"))
}

fn fetch_releases() -> Result<Vec<GhRelease>, String> {
    let client = http()?;
    with_retries("checking GitHub releases", || {
        client
            .get(format!("https://api.github.com/repos/{REPO}/releases?per_page=20"))
            .header("Accept", "application/vnd.github+json")
            .timeout(Duration::from_secs(30))
            .send()
            .and_then(|r| r.error_for_status())
            .and_then(|r| r.json::<Vec<GhRelease>>())
            .map_err(|e| request_failure("GitHub releases request failed", e))
    })
}

// ---------------------------------------------------------------------------
// Files

fn updates_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("no cache directory: {e}"))?
        .join("updates");
    fs::create_dir_all(&dir).map_err(|e| format!("creating {} failed: {e}", dir.display()))?;
    Ok(dir)
}

/// Remove downloaded APKs other than `keep`: an installed update's file is
/// 50 MB the cache doesn't need.
fn clear_downloads(dir: &Path, keep: Option<&Path>) {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) => {
            log::error!("app-update: listing {} failed: {e}", dir.display());
            return;
        }
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if Some(path.as_path()) == keep {
            continue;
        }
        if let Err(e) = fs::remove_file(&path) {
            log::error!("app-update: removing {} failed: {e}", path.display());
        }
    }
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| format!("opening {} failed: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    loop {
        let n = file.read(&mut buf).map_err(|e| format!("reading {} failed: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex(&hasher.finalize()))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The file is the release's APK: its size, and its SHA-256 when GitHub
/// published one.
fn verify(path: &Path, c: &Candidate, sha256: Option<&str>) -> Result<(), String> {
    let size = fs::metadata(path).map_err(|e| format!("reading {} failed: {e}", path.display()))?.len();
    if size != c.size {
        return Err(format!("the download is {size} bytes, the release says {}", c.size));
    }
    if let Some(expected) = &c.sha256 {
        let actual = match sha256 {
            Some(s) => s.to_string(),
            None => sha256_file(path)?,
        };
        if &actual != expected {
            return Err(format!("checksum mismatch: the download is sha256:{actual}, the release says sha256:{expected}"));
        }
    }
    Ok(())
}

fn download<R: Runtime>(app: &AppHandle<R>, c: &Candidate, dest: &Path) -> Result<(), String> {
    let client = http()?;
    let part = dest.with_extension("apk.part");
    with_retries("downloading the update", || {
        let mut resp = client
            .get(&c.url)
            .send()
            .and_then(|r| r.error_for_status())
            .map_err(|e| request_failure("download failed", e))?;
        let total = resp.content_length().unwrap_or(c.size);
        let mut out = fs::File::create(&part)
            .map_err(|e| Failure { message: format!("creating {} failed: {e}", part.display()), transient: false })?;
        let mut hasher = Sha256::new();
        let mut buf = vec![0u8; 1 << 16];
        let mut downloaded: u64 = 0;
        let mut last = Instant::now();
        loop {
            let n = resp.read(&mut buf).map_err(|e| Failure {
                message: format!("download interrupted: {e}"),
                transient: true,
            })?;
            if n == 0 {
                break;
            }
            out.write_all(&buf[..n]).map_err(|e| Failure {
                message: format!("writing the update failed (is the phone out of space?): {e}"),
                transient: false,
            })?;
            hasher.update(&buf[..n]);
            downloaded += n as u64;
            // Each event is a React render; four a second is plenty.
            if last.elapsed() >= Duration::from_millis(250) || downloaded >= total {
                last = Instant::now();
                if let Err(e) = app.emit(PROGRESS_EVENT, serde_json::json!({ "downloaded": downloaded, "total": total })) {
                    log::error!("app-update: progress event failed: {e}");
                }
            }
        }
        out.sync_all()
            .map_err(|e| Failure { message: format!("saving the update failed: {e}"), transient: false })?;
        drop(out);
        let digest = hex(&hasher.finalize());
        verify(&part, c, Some(&digest)).map_err(|message| Failure { message, transient: false })?;
        fs::rename(&part, dest).map_err(|e| Failure {
            message: format!("moving the update into place failed: {e}"),
            transient: false,
        })
    })
    .inspect_err(|_| {
        if part.exists() {
            if let Err(e) = fs::remove_file(&part) {
                log::error!("app-update: removing {} failed: {e}", part.display());
            }
        }
    })
}

// ---------------------------------------------------------------------------
// Commands

/// The available update for `channel` (`stable` or `beta`), or `None` when
/// this is the newest. Remembers it for `app_update_install`.
#[tauri::command]
pub async fn app_update_check<R: Runtime>(
    app: AppHandle<R>,
    channel: String,
) -> Result<Option<AppUpdateMeta>, String> {
    run_blocking(move || {
        let current = app.package_info().version.to_string();
        let releases = fetch_releases().map_err(|e| {
            log::error!("app-update: check failed: {e}");
            e
        })?;
        let found = pick_update(&releases, channel == "beta", &current);
        log::info!(
            "app-update: {channel} channel, running {current}, {}",
            found.as_ref().map_or("no update".to_string(), |c| format!("{} available", c.version))
        );
        if found.is_none() {
            // Up to date: an APK left from the last update is done with.
            match updates_dir(&app) {
                Ok(dir) => clear_downloads(&dir, None),
                Err(e) => log::error!("app-update: {e}"),
            }
        }
        let meta = found.as_ref().map(|c| AppUpdateMeta { version: c.version.clone(), body: c.body.clone(), size: c.size });
        *app.state::<PendingUpdate>().0.lock().unwrap() = found;
        Ok(meta)
    })
    .await
}

/// Download the update the last check found, then ask Android to install it.
/// `installed`, `cancelled` (the user said no) or `notAllowed` (installs from
/// Vibo not allowed); on success Android usually ends the process first.
#[tauri::command]
pub async fn app_update_install<R: Runtime>(
    app: AppHandle<R>,
    pending: State<'_, PendingUpdate>,
) -> Result<InstallStatus, String> {
    let candidate = pending
        .0
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "no pending update: check for updates again".to_string())?;
    run_blocking(move || {
        let dir = updates_dir(&app)?;
        let dest = dir.join(format!("vibo-mobile-{}.apk", candidate.version));
        clear_downloads(&dir, Some(&dest));
        // A finished download from an attempt the user cancelled is reused.
        let reuse = dest.exists() && verify(&dest, &candidate, None).is_ok();
        if reuse {
            log::info!("app-update: reusing {}", dest.display());
        } else {
            download(&app, &candidate, &dest).map_err(|e| {
                log::error!("app-update: downloading {} failed: {e}", candidate.version);
                e
            })?;
        }
        let path = dest.to_str().ok_or_else(|| format!("unusable path {}", dest.display()))?;
        log::info!("app-update: installing {}", candidate.version);
        app.update_installer().install(path).map_err(|e| {
            log::error!("app-update: installing {} failed: {e}", candidate.version);
            e
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cmp::Ordering::*;

    fn release(tag: &str, prerelease: bool, draft: bool, apk: bool) -> GhRelease {
        GhRelease {
            tag_name: tag.into(),
            body: Some(format!("notes for {tag}")),
            draft,
            prerelease,
            assets: if apk {
                vec![
                    GhAsset { name: "notes.txt".into(), browser_download_url: "x".into(), size: 1, digest: None },
                    GhAsset {
                        name: format!("vibo-mobile-{tag}.apk"),
                        browser_download_url: format!("https://example.test/{tag}.apk"),
                        size: 42,
                        digest: Some("sha256:ABCDEF".into()),
                    },
                ]
            } else {
                vec![]
            },
        }
    }

    #[test]
    fn versions_compare_as_semver() {
        assert_eq!(compare_versions("0.2.0", "0.1.9"), Some(Greater));
        assert_eq!(compare_versions("v0.10.0", "0.9.0"), Some(Greater));
        assert_eq!(compare_versions("0.2.0", "0.2.0"), Some(Equal));
        assert_eq!(compare_versions("0.2.0-beta.1", "0.2.0"), Some(Less));
        assert_eq!(compare_versions("0.2.0-beta.2", "0.2.0-beta.10"), Some(Less));
        assert_eq!(compare_versions("0.2.0-beta.1", "0.1.0"), Some(Greater));
        assert_eq!(compare_versions("0.2.0-beta", "0.2.0-beta.1"), Some(Less));
        assert_eq!(compare_versions("1.0", "1.0.0"), Some(Equal));
        assert_eq!(compare_versions("nonsense", "1.0.0"), None);
    }

    #[test]
    fn stable_skips_prereleases_drafts_and_releases_without_an_apk() {
        let releases = vec![
            release("v0.4.0", false, true, true),        // draft
            release("v0.3.1-beta.1", true, false, true), // prerelease
            release("v0.3.0", false, false, false),      // no APK (a build failed)
            release("v0.2.0", false, false, true),
        ];
        let c = pick_update(&releases, false, "0.1.0").unwrap();
        assert_eq!(c.version, "0.2.0");
        assert_eq!(c.url, "https://example.test/v0.2.0.apk");
        assert_eq!(c.size, 42);
        assert_eq!(c.sha256.as_deref(), Some("abcdef"));
        assert_eq!(c.body, "notes for v0.2.0");
    }

    #[test]
    fn beta_takes_the_newest_release_of_either_kind() {
        let releases = vec![release("v0.3.0-beta.1", true, false, true), release("v0.2.0", false, false, true)];
        assert_eq!(pick_update(&releases, true, "0.2.0").unwrap().version, "0.3.0-beta.1");
        // The stable that follows a beta reaches beta users too.
        let releases = vec![release("v0.3.0", false, false, true), release("v0.3.0-beta.1", true, false, true)];
        assert_eq!(pick_update(&releases, true, "0.3.0-beta.1").unwrap().version, "0.3.0");
    }

    #[test]
    fn nothing_when_current_is_newest_or_newer() {
        let releases = vec![release("v0.2.0", false, false, true)];
        assert_eq!(pick_update(&releases, false, "0.2.0"), None);
        assert_eq!(pick_update(&releases, false, "0.3.0-beta.1"), None);
        assert_eq!(pick_update(&[], false, "0.1.0"), None);
    }

    #[test]
    fn verify_checks_size_and_checksum() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.apk");
        fs::write(&path, b"hello").unwrap();
        let sum = sha256_file(&path).unwrap();
        let mut c = Candidate { version: "1".into(), body: String::new(), url: String::new(), size: 5, sha256: Some(sum) };
        assert!(verify(&path, &c, None).is_ok());
        c.size = 6;
        assert!(verify(&path, &c, None).unwrap_err().contains("bytes"));
        c.size = 5;
        c.sha256 = Some("00".into());
        assert!(verify(&path, &c, None).unwrap_err().contains("checksum"));
        c.sha256 = None;
        assert!(verify(&path, &c, None).is_ok());
    }
}
