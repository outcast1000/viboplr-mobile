//! The bundled plugins update themselves from their release feed (CLAUDE.md:
//! Community, pre-installed, self-updating). The manifest's `updateUrl`
//! names an `update.json` (`version`, `file`: the release zip, `changelog`);
//! the zip holds `manifest.json`, `index.js` and `signature.sig`.
//!
//! An update installs only when Vibo's plugin key signed exactly those files
//! (`plugin_signing.rs`, copied from the desktop; design doc, Trust: no
//! side-loading). It goes into `<app data>/plugins/<id>/`, which `plugin_list`
//! loads instead of the bundled copy while it is the newer of the two.
//!
//! `minAppVersion` in `update.json` is the desktop app's version, which a
//! phone can't be compared with; what mobile doesn't serve fails loudly in the
//! plugin API instead (NOT_YET_ON_MOBILE / UNSUPPORTED_ON_MOBILE).

use std::io::Read;
use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};

use crate::app_update::compare_versions;
use crate::commands::run_blocking;
use crate::error_chain::err_chain;
use crate::plugin_signing::{bind_to_folder, verify_with_keys, SignatureStatus, SIGNATURE_FILE, TRUSTED_PLUGIN_KEYS};
use crate::plugins::{current_plugin, user_plugins_dir};

/// Largest release zip, and largest file inside it, accepted.
const MAX_ZIP_BYTES: u64 = 20 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;

#[derive(Debug, Deserialize)]
struct UpdateInfo {
    version: String,
    file: String,
    #[serde(default)]
    changelog: Option<String>,
}

/// A newer version of a plugin, as Settings and the notice show it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginUpdate {
    pub id: String,
    pub current: String,
    pub version: String,
    pub changelog: String,
}

fn http() -> Result<&'static reqwest::blocking::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::blocking::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(15))
                .timeout(Duration::from_secs(120))
                .user_agent("vibo-mobile-plugin-updater")
                .build()
                .map_err(|e| err_chain(&e))
        })
        .as_ref()
        .map_err(|e| format!("HTTP client error: {e}"))
}

fn https(url: &str, what: &str) -> Result<(), String> {
    if url.starts_with("https://") {
        Ok(())
    } else {
        Err(format!("the {what} is not an https URL: {url}"))
    }
}

/// The plugin's update feed and the version running now.
fn feed(app: &AppHandle<impl Runtime>, plugin_id: &str) -> Result<(String, String), String> {
    let manifest = current_plugin(app, plugin_id)?;
    let current = manifest.get("version").and_then(|v| v.as_str()).unwrap_or("0.0.0").to_string();
    let url = manifest
        .get("updateUrl")
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("{plugin_id} has no update feed"))?
        .to_string();
    https(&url, "update feed")?;
    Ok((url, current))
}

fn fetch_info(url: &str) -> Result<UpdateInfo, String> {
    http()?
        .get(url)
        .timeout(Duration::from_secs(20))
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.json::<UpdateInfo>())
        .map_err(|e| format!("reading the update feed failed: {}", err_chain(&e)))
}

/// Whether `remote` is newer than `current`. Pure — tested.
fn is_newer(remote: &str, current: &str) -> bool {
    compare_versions(remote, current) == Some(std::cmp::Ordering::Greater)
}

/// One file of the release zip, size-capped.
fn zip_file(zip: &mut zip::ZipArchive<std::io::Cursor<Vec<u8>>>, name: &str) -> Result<Vec<u8>, String> {
    let mut f = zip.by_name(name).map_err(|e| format!("the release has no {name}: {e}"))?;
    if f.size() > MAX_FILE_BYTES {
        return Err(format!("{name} in the release is too large ({} bytes)", f.size()));
    }
    let mut out = Vec::with_capacity(f.size() as usize);
    f.read_to_end(&mut out).map_err(|e| format!("reading {name} from the release failed: {e}"))?;
    Ok(out)
}

/// The release's files, checked: the plugin's own id, a worker plugin, newer
/// than `current`, and signed by Vibo's plugin key over exactly these bytes.
/// Pure over the zip's bytes — tested.
pub(crate) fn checked_release(
    zip_bytes: Vec<u8>,
    plugin_id: &str,
    current: &str,
    keys: &[&str],
) -> Result<(Vec<u8>, Vec<u8>, Vec<u8>, String), String> {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(zip_bytes)).map_err(|e| format!("the release is not a zip: {e}"))?;
    let manifest = zip_file(&mut zip, "manifest.json")?;
    let code = zip_file(&mut zip, "index.js")?;
    let signature = zip_file(&mut zip, SIGNATURE_FILE)?;
    let parsed: serde_json::Value = serde_json::from_slice(&manifest).map_err(|e| format!("the release's manifest is invalid: {e}"))?;
    let sig_text = String::from_utf8(signature).map_err(|_| "the release's signature is not text".to_string())?;
    let status = bind_to_folder(
        verify_with_keys(&manifest, &code, &sig_text, keys),
        parsed.get("id").and_then(|v| v.as_str()),
        plugin_id,
    );
    match status {
        SignatureStatus::Verified => {}
        SignatureStatus::Unsigned => return Err("the release isn't signed by Vibo's plugin key, so it wasn't installed".into()),
        SignatureStatus::Invalid(why) => {
            return Err(format!("the release's signature doesn't match its files ({why}), so it wasn't installed"))
        }
    }
    let version = parsed.get("version").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if !is_newer(&version, current) {
        return Err(format!("the release ({version}) is not newer than {current}"));
    }
    if parsed.get("runtime").and_then(|v| v.as_str()) != Some("worker") {
        return Err("the release is not a worker plugin, which is all mobile runs".into());
    }
    Ok((manifest, code, sig_text.into_bytes(), version))
}

/// Put the files in place of the plugin's installed copy, never leaving a
/// half-written folder where `plugin_list` would read it.
fn install_files(dir: &Path, plugin_id: &str, files: [(&str, &[u8]); 3]) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("creating {} failed: {e}", dir.display()))?;
    let fresh = dir.join(format!("{plugin_id}.new"));
    let old = dir.join(format!("{plugin_id}.old"));
    let target = dir.join(plugin_id);
    for stale in [&fresh, &old] {
        if stale.exists() {
            std::fs::remove_dir_all(stale).map_err(|e| format!("clearing {} failed: {e}", stale.display()))?;
        }
    }
    std::fs::create_dir_all(&fresh).map_err(|e| format!("creating {} failed: {e}", fresh.display()))?;
    for (name, bytes) in files {
        std::fs::write(fresh.join(name), bytes).map_err(|e| format!("writing {name} failed: {e}"))?;
    }
    if target.exists() {
        std::fs::rename(&target, &old).map_err(|e| format!("moving the old copy aside failed: {e}"))?;
    }
    std::fs::rename(&fresh, &target).map_err(|e| format!("putting the update in place failed: {e}"))?;
    if old.exists() {
        if let Err(e) = std::fs::remove_dir_all(&old) {
            log::error!("plugin-update: removing the old copy of {plugin_id} failed: {e}");
        }
    }
    Ok(())
}

/// A newer version of the plugin on its feed, or `None`.
#[tauri::command]
pub async fn plugin_update_check<R: Runtime>(app: AppHandle<R>, plugin_id: String) -> Result<Option<PluginUpdate>, String> {
    run_blocking(move || {
        let (url, current) = feed(&app, &plugin_id)?;
        let info = fetch_info(&url).map_err(|e| {
            log::error!("plugin-update: checking {plugin_id}: {e}");
            e
        })?;
        log::info!("plugin-update: {plugin_id} running {current}, feed has {}", info.version);
        Ok(is_newer(&info.version, &current).then(|| PluginUpdate {
            id: plugin_id.clone(),
            current,
            version: info.version,
            changelog: info.changelog.unwrap_or_default(),
        }))
    })
    .await
}

/// Download, check and install the feed's version. Returns the version
/// installed; the webview restarts the plugins to run it.
#[tauri::command]
pub async fn plugin_update_install<R: Runtime>(app: AppHandle<R>, plugin_id: String) -> Result<String, String> {
    run_blocking(move || {
        let result = (|| {
            let (url, current) = feed(&app, &plugin_id)?;
            let info = fetch_info(&url)?;
            https(&info.file, "release file")?;
            let resp = http()?
                .get(&info.file)
                .send()
                .and_then(|r| r.error_for_status())
                .map_err(|e| format!("downloading the release failed: {}", err_chain(&e)))?;
            if resp.content_length().is_some_and(|n| n > MAX_ZIP_BYTES) {
                return Err("the release is too large".to_string());
            }
            let mut bytes = Vec::new();
            resp.take(MAX_ZIP_BYTES + 1)
                .read_to_end(&mut bytes)
                .map_err(|e| format!("downloading the release failed: {e}"))?;
            if bytes.len() as u64 > MAX_ZIP_BYTES {
                return Err("the release is too large".to_string());
            }
            let (manifest, code, signature, version) = checked_release(bytes, &plugin_id, &current, TRUSTED_PLUGIN_KEYS)?;
            install_files(
                &user_plugins_dir(&app)?,
                &plugin_id,
                [("manifest.json", &manifest), ("index.js", &code), (SIGNATURE_FILE, &signature)],
            )?;
            log::info!("plugin-update: installed {plugin_id} {version} (was {current})");
            Ok(version)
        })();
        result.map_err(|e: String| {
            log::error!("plugin-update: installing {plugin_id} failed: {e}");
            e
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const TEST_PUBKEY: &str = include_str!("../tests/fixtures/plugin-signing/test.key.pub");
    const MANIFEST: &[u8] = include_bytes!("../tests/fixtures/plugin-signing/plugin/manifest.json");
    const CODE: &[u8] = include_bytes!("../tests/fixtures/plugin-signing/plugin/index.js");
    const SIG: &str = include_str!("../tests/fixtures/plugin-signing/plugin/signature.sig");

    fn zip_of(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        {
            let mut z = zip::ZipWriter::new(&mut out);
            for (name, bytes) in files {
                z.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
                z.write_all(bytes).unwrap();
            }
            z.finish().unwrap();
        }
        out.into_inner()
    }

    fn fixture_id() -> String {
        let m: serde_json::Value = serde_json::from_slice(MANIFEST).unwrap();
        m["id"].as_str().unwrap().to_string()
    }

    fn release(code: &[u8], with_sig: bool) -> Vec<u8> {
        if with_sig {
            zip_of(&[("manifest.json", MANIFEST), ("index.js", code), ("signature.sig", SIG.as_bytes())])
        } else {
            zip_of(&[("manifest.json", MANIFEST), ("index.js", code)])
        }
    }

    #[test]
    fn a_signed_release_passes_the_signature_and_then_the_worker_rule_applies() {
        // The fixture is the desktop's main-realm example: it gets past the
        // signature and the version, and is refused only as not a worker.
        let err = checked_release(release(CODE, true), &fixture_id(), "0.0.0", &[TEST_PUBKEY.trim()]).unwrap_err();
        assert!(err.contains("worker"), "{err}");
    }

    #[test]
    fn changed_code_an_unknown_key_or_no_signature_is_refused() {
        let mut code = CODE.to_vec();
        code.extend_from_slice(b"\n// injected\n");
        let err = checked_release(release(&code, true), &fixture_id(), "0.0.0", &[TEST_PUBKEY.trim()]).unwrap_err();
        assert!(err.contains("doesn't match"), "{err}");
        let err = checked_release(release(CODE, true), &fixture_id(), "0.0.0", TRUSTED_PLUGIN_KEYS).unwrap_err();
        assert!(err.contains("isn't signed by Vibo"), "{err}");
        let err = checked_release(release(CODE, false), &fixture_id(), "0.0.0", &[TEST_PUBKEY.trim()]).unwrap_err();
        assert!(err.contains("signature.sig"), "{err}");
    }

    #[test]
    fn a_signature_for_another_plugin_id_is_refused() {
        let err = checked_release(release(CODE, true), "community", "0.0.0", &[TEST_PUBKEY.trim()]).unwrap_err();
        assert!(err.contains("doesn't match"), "{err}");
    }

    #[test]
    fn an_older_or_equal_release_is_refused() {
        let err = checked_release(release(CODE, true), &fixture_id(), "1.0.0", &[TEST_PUBKEY.trim()]).unwrap_err();
        assert!(err.contains("not newer"), "{err}");
    }

    #[test]
    fn install_replaces_the_folder_whole() {
        let dir = tempfile::tempdir().unwrap();
        install_files(dir.path(), "p", [("manifest.json", b"1"), ("index.js", b"a"), ("signature.sig", b"s")]).unwrap();
        install_files(dir.path(), "p", [("manifest.json", b"2"), ("index.js", b"b"), ("signature.sig", b"t")]).unwrap();
        assert_eq!(std::fs::read(dir.path().join("p/manifest.json")).unwrap(), b"2");
        assert!(!dir.path().join("p.old").exists() && !dir.path().join("p.new").exists());
    }

    #[test]
    fn versions_compare_as_semver() {
        assert!(is_newer("1.14.0", "1.13.0"));
        assert!(!is_newer("1.13.0", "1.13.0"));
        assert!(!is_newer("1.9.0", "1.13.0"));
    }
}
