//! Artist photos and album covers from the information plugins, cached on
//! disk under a size cap. Mobile's own, after the desktop's entity images
//! (`entity_image.rs`, `image_provider/`): the desktop keeps every image it
//! fetched; a phone keeps the ones used most recently, up to `MAX_CACHE_BYTES`.
//!
//! The plugins run in the webview, so the webview walks their image
//! providers (`src/art/entityImages.ts`) and hands the answer here: a URL the
//! core downloads, or the bytes. `art.rs` serves what is cached.
//!
//! An image is keyed by the entity's folded name (an album by its artist and
//! title), as on the desktop: the same artist on two servers shares a photo.
//! A lookup every provider answered without an image leaves a `.none` marker
//! that holds for `NONE_TTL`, so an artist nobody has a photo of isn't asked
//! about on every screen (the desktop's 24 h failure record).

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, Runtime};

use crate::AppState;

/// The most the cache holds; past it, the least recently used images go.
pub const MAX_CACHE_BYTES: u64 = 64 * 1024 * 1024;
/// The largest single image kept: anything bigger is not a thumbnail.
const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
/// How long "no provider has an image" holds before the providers are asked again.
const NONE_TTL: Duration = Duration::from_secs(24 * 60 * 60);
const FETCH_TIMEOUT: Duration = Duration::from_secs(20);

/// Writes and evictions, one at a time.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Artist,
    Album,
}

impl Kind {
    fn parse(s: &str) -> Result<Kind, String> {
        match s {
            "artist" => Ok(Kind::Artist),
            "album" => Ok(Kind::Album),
            other => Err(format!("no images for \"{other}\": only artist and album")),
        }
    }
}

/// The cache key: `artist:<name>` or `album:<artist>:<title>`, folded (case
/// and accents ignored) like the library's own matching. Pure — tested.
pub fn entity_key(kind: Kind, name: &str, artist_name: Option<&str>) -> String {
    let fold = crate::media_server::fold_name;
    match kind {
        Kind::Artist => format!("artist:{}", fold(name)),
        Kind::Album => format!("album:{}:{}", fold(artist_name.unwrap_or("")), fold(name)),
    }
}

/// The file name stem for a key: a hash, since names hold any character.
fn stem(key: &str) -> String {
    let digest = Sha256::digest(key.as_bytes());
    digest.iter().take(16).map(|b| format!("{b:02x}")).collect()
}

fn image_file(dir: &Path, key: &str) -> PathBuf {
    dir.join(format!("{}.img", stem(key)))
}

fn none_file(dir: &Path, key: &str) -> PathBuf {
    dir.join(format!("{}.none", stem(key)))
}

pub fn cache_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(app.path().app_cache_dir().map_err(|e| e.to_string())?.join("entity-images"))
}

/// The cached image, if any. Reading it marks it as recently used.
pub fn cached(dir: &Path, key: &str) -> Option<Vec<u8>> {
    let path = image_file(dir, key);
    let bytes = std::fs::read(&path).ok()?;
    if let Err(e) = std::fs::File::options().write(true).open(&path).and_then(|f| f.set_modified(SystemTime::now())) {
        log::error!("marking the cached image {} as used failed: {e}", path.display());
    }
    Some(bytes)
}

/// Did every provider answer "no image" within `NONE_TTL`?
fn none_recent(dir: &Path, key: &str) -> bool {
    std::fs::metadata(none_file(dir, key))
        .and_then(|m| m.modified())
        .map(|t| t.elapsed().map(|age| age < NONE_TTL).unwrap_or(true))
        .unwrap_or(false)
}

/// Is this an image the webview can draw? By its first bytes. Pure — tested.
pub fn looks_like_image(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0xFF, 0xD8, 0xFF])
        || bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || bytes.starts_with(b"GIF87a")
        || bytes.starts_with(b"GIF89a")
        || (bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP")
        || (bytes.len() > 12 && &bytes[4..8] == b"ftyp" && (&bytes[8..12] == b"avif" || &bytes[8..12] == b"avis"))
}

/// Store an image and clear any "none" marker, then trim the cache.
fn store(dir: &Path, key: &str, bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(format!("the image is {} KB, more than the {} KB kept", bytes.len() / 1024, MAX_IMAGE_BYTES / 1024));
    }
    if !looks_like_image(bytes) {
        return Err("the answer is not an image".into());
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    std::fs::create_dir_all(dir).map_err(|e| format!("creating the image cache failed: {e}"))?;
    let path = image_file(dir, key);
    let partial = path.with_extension("part");
    std::fs::write(&partial, bytes)
        .and_then(|_| std::fs::rename(&partial, &path))
        .map_err(|e| format!("caching the image failed: {e}"))?;
    let none = none_file(dir, key);
    if none.exists() {
        if let Err(e) = std::fs::remove_file(&none) {
            log::error!("clearing the no-image marker {} failed: {e}", none.display());
        }
    }
    evict(dir, MAX_CACHE_BYTES);
    Ok(())
}

/// Remove the least recently used images until the cache fits in `cap`.
/// Markers are tiny and expire on their own; they don't count.
pub fn evict(dir: &Path, cap: u64) {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) => {
            log::error!("reading the image cache {} failed: {e}", dir.display());
            return;
        }
    };
    let mut images: Vec<(SystemTime, u64, PathBuf)> = entries
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().is_some_and(|x| x == "img"))
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            Some((m.modified().unwrap_or(SystemTime::UNIX_EPOCH), m.len(), e.path()))
        })
        .collect();
    let mut total: u64 = images.iter().map(|(_, len, _)| len).sum();
    if total <= cap {
        return;
    }
    images.sort_by_key(|(t, _, _)| *t);
    for (_, len, path) in images {
        if total <= cap {
            break;
        }
        match std::fs::remove_file(&path) {
            Ok(()) => total -= len,
            Err(e) => log::error!("evicting {} from the image cache failed: {e}", path.display()),
        }
    }
}

/// Who an `art.rs` subject is, by name: `(kind, name, artist name)`. `None`
/// for a placeholder ("Various Artists", "[Unknown Album]"), which no
/// provider has a picture of.
pub fn identify<R: Runtime>(app: &AppHandle<R>, kind: Kind, id: i64) -> Result<Option<(String, Option<String>)>, String> {
    let db = app.state::<AppState>().db.clone();
    match kind {
        Kind::Artist => {
            let a = db.get_artist_by_id(id).map_err(|e| format!("artist {id}: {e}"))?;
            Ok(a.filter(|a| !crate::placeholder_names::is_placeholder_artist_name(&a.name)).map(|a| (a.name, None)))
        }
        Kind::Album => {
            let a = db.get_album_by_id(id).map_err(|e| format!("album {id}: {e}"))?;
            Ok(a.filter(|a| !crate::placeholder_names::is_placeholder_album_title(&a.title))
                .map(|a| (a.title, crate::placeholder_names::real_artist_name(a.artist_name.as_deref()).map(str::to_string))))
        }
    }
}

/// The cached image of an artist or album, by library id (`art.rs`).
pub fn cached_for<R: Runtime>(app: &AppHandle<R>, kind: Kind, id: i64) -> Result<Option<Vec<u8>>, String> {
    let Some((name, artist)) = identify(app, kind, id)? else {
        return Ok(None);
    };
    Ok(cached(&cache_dir(app)?, &entity_key(kind, &name, artist.as_deref())))
}

/// What the webview needs to look an image up.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EntityImageStatus {
    pub kind: &'static str,
    pub name: String,
    pub artist_name: Option<String>,
    /// `cached`: there is one to show; `none`: no provider had one lately (or
    /// the entity is a placeholder); `missing`: ask the providers.
    pub state: &'static str,
}

/// Where an artist's or album's image stands, by library id.
#[tauri::command]
pub async fn entity_image_status<R: Runtime>(app: AppHandle<R>, kind: String, id: i64) -> Result<EntityImageStatus, String> {
    crate::commands::run_blocking(move || {
        let k = Kind::parse(&kind)?;
        let kind_name = if k == Kind::Artist { "artist" } else { "album" };
        let Some((name, artist_name)) = identify(&app, k, id)? else {
            return Ok(EntityImageStatus { kind: kind_name, name: String::new(), artist_name: None, state: "none" });
        };
        let dir = cache_dir(&app)?;
        let key = entity_key(k, &name, artist_name.as_deref());
        let state = if image_file(&dir, &key).exists() {
            "cached"
        } else if none_recent(&dir, &key) {
            "none"
        } else {
            "missing"
        };
        Ok(EntityImageStatus { kind: kind_name, name, artist_name, state })
    })
    .await
    .map_err(|e| {
        log::error!("entity_image_status failed: {e}");
        e
    })
}

fn http() -> Result<&'static reqwest::blocking::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::blocking::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .timeout(FETCH_TIMEOUT)
                // A redirect is checked like the URL itself (check_public_host).
                .redirect(reqwest::redirect::Policy::custom(|attempt| {
                    if attempt.previous().len() >= 5 {
                        return attempt.error("too many redirects");
                    }
                    match check_public_host(attempt.url()) {
                        Ok(()) => attempt.follow(),
                        Err(e) => attempt.error(e),
                    }
                }))
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(|e| format!("HTTP client error: {e}"))
}

/// May the core fetch from this address for a plugin? Not the phone itself,
/// nor the local network: a plugin's own requests are limited to the hosts
/// its `network:` permissions name, and an image URL must not reach past that
/// into the user's LAN. Pure — tested.
pub fn is_public_ip(ip: std::net::IpAddr) -> bool {
    use std::net::IpAddr;
    match ip {
        IpAddr::V4(v4) => {
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.octets()[0] == 100 && (64..128).contains(&v4.octets()[1])) // carrier-grade NAT
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public_ip(IpAddr::V4(v4));
            }
            let first = v6.segments()[0];
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (first & 0xfe00) == 0xfc00 // unique local
                || (first & 0xffc0) == 0xfe80) // link-local
        }
    }
}

/// Refuse an image URL whose host is, or resolves to, a non-public address.
fn check_public_host(url: &reqwest::Url) -> Result<(), String> {
    use std::net::ToSocketAddrs;
    let host = url.host_str().ok_or("the image URL has no host")?;
    let port = url.port_or_known_default().unwrap_or(443);
    let addrs: Vec<_> = (host.trim_start_matches('[').trim_end_matches(']'), port)
        .to_socket_addrs()
        .map_err(|e| format!("the image host {host} can't be found: {e}"))?
        .collect();
    if addrs.is_empty() || addrs.iter().any(|a| !is_public_ip(a.ip())) {
        return Err(format!("the image host {host} is on this device or the local network; only internet hosts are fetched"));
    }
    Ok(())
}

/// Download an image a provider pointed at.
fn download(url: &str, headers: &std::collections::HashMap<String, String>) -> Result<Vec<u8>, String> {
    let parsed = reqwest::Url::parse(url).map_err(|e| format!("the image URL is not valid: {e}"))?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err(format!("the image URL is {}:, not http(s)", parsed.scheme()));
    }
    check_public_host(&parsed)?;
    let mut req = http()?.get(parsed);
    for (k, v) in headers {
        req = req.header(k.as_str(), v.as_str());
    }
    let resp = req.send().map_err(|e| format!("fetching the image failed: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("the image host answered {status}"));
    }
    if resp.content_length().is_some_and(|n| n as usize > MAX_IMAGE_BYTES) {
        return Err("the image is larger than the cache keeps".into());
    }
    Ok(resp.bytes().map_err(|e| format!("reading the image failed: {e}"))?.to_vec())
}

/// Bytes a provider handed over itself: base64, or a `data:` URL.
fn decode_data(data: &str) -> Result<Vec<u8>, String> {
    use base64::Engine;
    let b64 = match data.strip_prefix("data:") {
        Some(rest) => rest.split_once(";base64,").map(|(_, b)| b).ok_or("a data: URL without base64 data")?,
        None => data,
    };
    base64::engine::general_purpose::STANDARD.decode(b64.trim()).map_err(|e| format!("the image data is not base64: {e}"))
}

/// Keep the image a provider found for an artist or album: `url` (with the
/// request `headers` the provider asks for) or `data`.
#[tauri::command]
pub async fn entity_image_save<R: Runtime>(
    app: AppHandle<R>,
    kind: String,
    name: String,
    artist_name: Option<String>,
    url: Option<String>,
    headers: Option<std::collections::HashMap<String, String>>,
    data: Option<String>,
) -> Result<(), String> {
    crate::commands::run_blocking(move || {
        let k = Kind::parse(&kind)?;
        let bytes = match (url, data) {
            (Some(url), _) => download(&url, &headers.unwrap_or_default())?,
            (None, Some(data)) => decode_data(&data)?,
            (None, None) => return Err("entity_image_save: a url or data is required".into()),
        };
        store(&cache_dir(&app)?, &entity_key(k, &name, artist_name.as_deref()), &bytes)
    })
    .await
    .map_err(|e| {
        log::error!("entity_image_save failed: {e}");
        e
    })
}

/// Every provider was asked and none had an image: don't ask again for a while.
#[tauri::command]
pub async fn entity_image_mark_none<R: Runtime>(
    app: AppHandle<R>,
    kind: String,
    name: String,
    artist_name: Option<String>,
) -> Result<(), String> {
    crate::commands::run_blocking(move || {
        let k = Kind::parse(&kind)?;
        let dir = cache_dir(&app)?;
        std::fs::create_dir_all(&dir)
            .and_then(|_| std::fs::write(none_file(&dir, &entity_key(k, &name, artist_name.as_deref())), b""))
            .map_err(|e| format!("recording that there is no image failed: {e}"))
    })
    .await
    .map_err(|e| {
        log::error!("entity_image_mark_none failed: {e}");
        e
    })
}

/// How much the cache holds now, and its cap (Settings).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityImageUsage {
    pub bytes: u64,
    pub count: u64,
    pub cap_bytes: u64,
}

#[tauri::command]
pub async fn entity_image_usage<R: Runtime>(app: AppHandle<R>) -> Result<EntityImageUsage, String> {
    crate::commands::run_blocking(move || {
        let dir = cache_dir(&app)?;
        let (mut bytes, mut count) = (0u64, 0u64);
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for e in entries.filter_map(|e| e.ok()) {
                if e.path().extension().is_some_and(|x| x == "img") {
                    bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
                    count += 1;
                }
            }
        }
        Ok(EntityImageUsage { bytes, count, cap_bytes: MAX_CACHE_BYTES })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n0000";

    fn temp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("vibo-entity-images-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn keys_fold_case_and_accents() {
        assert_eq!(entity_key(Kind::Artist, " Björk ", None), "artist:bjork");
        assert_eq!(entity_key(Kind::Album, "Homogenic", Some("BJÖRK")), "album:bjork:homogenic");
        assert_eq!(entity_key(Kind::Album, "Homogenic", None), "album::homogenic");
        assert_ne!(stem("artist:a"), stem("artist:b"));
    }

    #[test]
    fn recognises_images_by_their_first_bytes() {
        assert!(looks_like_image(b"\xFF\xD8\xFF\xE0rest"));
        assert!(looks_like_image(PNG));
        assert!(looks_like_image(b"RIFF\0\0\0\0WEBPVP8 "));
        assert!(!looks_like_image(b"<html>not found</html>"));
        assert!(!looks_like_image(b"{\"error\":1}"));
    }

    #[test]
    fn only_internet_addresses_are_fetched() {
        let ip = |s: &str| s.parse::<std::net::IpAddr>().unwrap();
        assert!(is_public_ip(ip("93.184.216.34")));
        assert!(is_public_ip(ip("2606:4700::1111")));
        for local in ["127.0.0.1", "10.0.0.2", "192.168.1.1", "172.16.5.4", "169.254.1.1", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:192.168.1.1"] {
            assert!(!is_public_ip(ip(local)), "{local} must be refused");
        }
        assert!(check_public_host(&reqwest::Url::parse("http://127.0.0.1/x.jpg").unwrap()).is_err());
        assert!(check_public_host(&reqwest::Url::parse("http://[::1]/x.jpg").unwrap()).is_err());
    }

    #[test]
    fn decodes_base64_and_data_urls() {
        assert_eq!(decode_data("aGk=").unwrap(), b"hi");
        assert_eq!(decode_data("data:image/png;base64,aGk=").unwrap(), b"hi");
        assert!(decode_data("data:image/png,hi").is_err());
    }

    #[test]
    fn stores_clears_the_marker_and_refuses_non_images() {
        let dir = temp_dir("store");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(none_file(&dir, "artist:x"), b"").unwrap();
        assert!(none_recent(&dir, "artist:x"));
        store(&dir, "artist:x", PNG).unwrap();
        assert_eq!(cached(&dir, "artist:x").as_deref(), Some(PNG));
        assert!(!none_recent(&dir, "artist:x"));
        assert!(store(&dir, "artist:y", b"<html>").is_err());
        assert!(cached(&dir, "artist:y").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn evicts_the_least_recently_used_first() {
        let dir = temp_dir("evict");
        std::fs::create_dir_all(&dir).unwrap();
        let old = SystemTime::now() - Duration::from_secs(3600);
        for (i, key) in ["artist:a", "artist:b", "artist:c"].iter().enumerate() {
            let p = image_file(&dir, key);
            std::fs::write(&p, vec![0u8; 100]).unwrap();
            let f = std::fs::File::options().write(true).open(&p).unwrap();
            f.set_modified(old + Duration::from_secs(i as u64 * 60)).unwrap();
        }
        // "a" is the oldest, but reading it makes it the most recent.
        assert!(cached(&dir, "artist:a").is_some());
        evict(&dir, 200);
        assert!(image_file(&dir, "artist:a").exists());
        assert!(!image_file(&dir, "artist:b").exists());
        assert!(image_file(&dir, "artist:c").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
