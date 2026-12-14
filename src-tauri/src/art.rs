//! Cover art for the webview, through the `vibo-art` URI scheme.
//!
//! A server's cover URL carries its credential (Subsonic's auth query,
//! Jellyfin's token), so the webview never sees one: it asks for
//! `vibo-art://localhost/track/<track id>/<px>` and the core fetches the
//! picture, caches it on disk and answers with the bytes. On Android the
//! webview spells that `http://vibo-art.localhost/track/<id>/<px>`
//! (`convertFileSrc`).
//!
//! `album/<id>/<px>` answers with the cover of the album's first track
//! (Subsonic and Jellyfin both hand out a track's album art, so one cache per
//! track serves both), or, when the server has none, the cover an information
//! plugin found (`entity_image`). `artist/<id>/<px>` answers with the photo
//! an information plugin found, as on the desktop: an album cover is not a
//! picture of the artist.
//!
//! No artwork answers 404, which the UI shows as its placeholder, and asks
//! the plugins for an artist's or album's (`src/art/entityImages.ts`).
//! A server's own placeholder (Navidrome's stock disc) counts as no artwork
//! (`cover_check`), as on the desktop.
//! A failed fetch answers 502 and is logged; it is not cached, so the next
//! view tries again.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use tauri::http::{Request, Response, StatusCode};
use tauri::{AppHandle, Manager, Runtime};

use crate::servers::ServerClient;
use crate::AppState;

pub const SCHEME: &str = "vibo-art";

const FETCH_TIMEOUT: Duration = Duration::from_secs(20);
/// Sizes the UI asks for; anything else is rounded up to one of them, so the
/// cache holds a few files per track, not one per pixel width.
const SIZES: [u32; 3] = [128, 512, 1024];

fn http() -> Result<&'static reqwest::blocking::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::blocking::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .timeout(FETCH_TIMEOUT)
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(|e| format!("HTTP client error: {e}"))
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Subject {
    Track,
    Album,
    Artist,
}

/// `/<track|album|artist>/<id>/<px>` → (subject, id, px snapped to `SIZES`).
fn parse_path(path: &str) -> Option<(Subject, i64, u32)> {
    let mut parts = path.trim_start_matches('/').split('/');
    let subject = match parts.next()? {
        "track" => Subject::Track,
        "album" => Subject::Album,
        "artist" => Subject::Artist,
        _ => return None,
    };
    let id = parts.next()?.parse().ok()?;
    let px: u32 = parts.next().and_then(|p| p.parse().ok()).unwrap_or(512);
    Some((subject, id, snap(px)))
}

/// The track whose cover stands for the subject; `None` when it has no tracks.
fn track_for<R: Runtime>(app: &AppHandle<R>, subject: Subject, id: i64) -> Result<Option<i64>, String> {
    let db = app.state::<AppState>().db.clone();
    let first_of_album = |album_id: i64| -> Result<Option<i64>, String> {
        let q = crate::models::TrackQuery { album_id: Some(album_id), limit: Some(1), ..Default::default() };
        Ok(db.get_tracks(&q).map_err(|e| format!("album {album_id}: {e}"))?.first().map(|t| t.id))
    };
    match subject {
        Subject::Track => Ok(Some(id)),
        Subject::Album => first_of_album(id),
        // An artist's picture is never a track's cover (art_for).
        Subject::Artist => Ok(None),
    }
}

fn art_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(app.path().app_cache_dir().map_err(|e| e.to_string())?.join("art"))
}

/// Where a track's cover is (or will be) cached, for the playback service's
/// notification and lock screen: the same cover the app shows, placeholders
/// already refused. The service waits for the file (see `prefetch`); a
/// `track-<id>.none` beside it means there is none.
pub fn cover_path<R: Runtime>(app: &AppHandle<R>, track_id: i64, px: u32) -> Result<PathBuf, String> {
    Ok(cache_file(&art_dir(app)?, track_id, snap(px)))
}

fn snap(px: u32) -> u32 {
    SIZES.iter().copied().find(|s| *s >= px).unwrap_or(SIZES[SIZES.len() - 1])
}

/// Fetch these tracks' covers into the cache in the background, in order,
/// one at a time (a queue's worth must not flood the server). The service's
/// artwork loader waits for them.
pub fn prefetch<R: Runtime>(app: &AppHandle<R>, track_ids: Vec<i64>, px: u32) {
    if track_ids.is_empty() {
        return;
    }
    let app = app.clone();
    let px = snap(px);
    std::thread::spawn(move || {
        for id in track_ids {
            if let Err(e) = cover(&app, id, px) {
                log::error!("prefetching the cover of track {id} failed: {e}");
            }
        }
    });
}

fn cache_file(dir: &Path, track_id: i64, px: u32) -> PathBuf {
    dir.join(format!("track-{track_id}-{px}.img"))
}

/// The marker left when a track has no artwork, so it isn't asked again.
fn none_file(dir: &Path, track_id: i64) -> PathBuf {
    dir.join(format!("track-{track_id}.none"))
}

/// The cover's bytes, `Ok(None)` when the track has none.
fn cover<R: Runtime>(app: &AppHandle<R>, track_id: i64, px: u32) -> Result<Option<Vec<u8>>, String> {
    let dir = art_dir(app)?;
    let cached = cache_file(&dir, track_id, px);
    if let Ok(bytes) = std::fs::read(&cached) {
        // Cached before placeholders were recognised: drop it for good.
        if !crate::cover_check::is_navidrome_placeholder(&bytes) {
            return Ok(Some(bytes));
        }
        if let Err(e) = std::fs::remove_file(&cached) {
            log::error!("removing the cached placeholder of track {track_id} failed: {e}");
        }
        mark_none(&dir, track_id);
        return Ok(None);
    }
    if none_file(&dir, track_id).exists() {
        return Ok(None);
    }

    let db = app.state::<AppState>().db.clone();
    let track = db.get_track_by_id(track_id).map_err(|e| format!("track {track_id}: {e}"))?;
    let remote = crate::queue::remote_id(&track)?.to_string();
    let collection_id = track.collection_id.ok_or_else(|| format!("track {track_id} has no server"))?;
    let url = match crate::servers::client_for(app, &db, collection_id)? {
        ServerClient::Subsonic(c) => Some(c.cover_art_url(&remote, px)),
        ServerClient::Jellyfin(c) => c.cover_url_for_item(&remote, px, FETCH_TIMEOUT).map_err(|e| e.to_string())?,
    };
    let Some(url) = url else {
        mark_none(&dir, track_id);
        return Ok(None);
    };

    // The URL carries the credential: errors are reported without it.
    let resp = http()?.get(&url).send().map_err(|e| format!("fetching cover failed: {}", e.without_url()))?;
    let status = resp.status();
    if status == reqwest::StatusCode::NOT_FOUND {
        mark_none(&dir, track_id);
        return Ok(None);
    }
    if !status.is_success() {
        return Err(format!("the server answered {status} for the cover"));
    }
    let header = |name: reqwest::header::HeaderName| {
        resp.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string)
    };
    let (content_type, cache_control) = (header(reqwest::header::CONTENT_TYPE), header(reqwest::header::CACHE_CONTROL));
    let bytes = resp.bytes().map_err(|e| format!("reading cover failed: {}", e.without_url()))?.to_vec();
    // Subsonic answers "no art" with a JSON/XML error, and Navidrome with its
    // stock image: neither is a cover.
    if let Err(why) =
        crate::cover_check::classify_cover_response(status.as_u16(), content_type.as_deref(), cache_control.as_deref(), &bytes)
    {
        log::info!("track {track_id} has no cover: {why}");
        mark_none(&dir, track_id);
        return Ok(None);
    }
    // Written aside and renamed: the service may be waiting for this file.
    let partial = cached.with_extension("part");
    if let Err(e) = std::fs::create_dir_all(&dir)
        .and_then(|_| std::fs::write(&partial, &bytes))
        .and_then(|_| std::fs::rename(&partial, &cached))
    {
        log::error!("caching cover for track {track_id} failed: {e}");
    }
    Ok(Some(bytes))
}

fn mark_none(dir: &Path, track_id: i64) {
    if let Err(e) = std::fs::create_dir_all(dir).and_then(|_| std::fs::write(none_file(dir, track_id), b"")) {
        log::error!("recording that track {track_id} has no cover failed: {e}");
    }
}

fn respond(status: StatusCode, body: Vec<u8>) -> Response<Vec<u8>> {
    let mut builder = Response::builder().status(status).header("Access-Control-Allow-Origin", "*");
    if status == StatusCode::OK {
        // Sniffed by the webview; covers are JPEG or PNG.
        builder = builder.header("Cache-Control", "max-age=86400");
    }
    builder.body(body).unwrap_or_else(|e| {
        log::error!("building the cover response failed: {e}");
        Response::new(Vec::new())
    })
}

/// The picture for a subject, `Ok(None)` when there is none (see the module doc).
fn art_for<R: Runtime>(app: &AppHandle<R>, subject: Subject, id: i64, px: u32) -> Result<Option<Vec<u8>>, String> {
    use crate::entity_image::{cached_for, Kind};
    match subject {
        Subject::Artist => cached_for(app, Kind::Artist, id),
        Subject::Track | Subject::Album => {
            let server = match track_for(app, subject, id)? {
                Some(track_id) => cover(app, track_id, px),
                None => Ok(None),
            };
            match server {
                Ok(Some(bytes)) => Ok(Some(bytes)),
                Ok(None) if subject == Subject::Album => cached_for(app, Kind::Album, id),
                Ok(None) => Ok(None),
                // The server is unreachable: a plugin's cover still shows; the error stands without one.
                Err(e) if subject == Subject::Album => match cached_for(app, Kind::Album, id) {
                    Ok(Some(bytes)) => {
                        log::info!("album {id}: the server's cover failed ({e}); showing the cached plugin cover");
                        Ok(Some(bytes))
                    }
                    _ => Err(e),
                },
                Err(e) => Err(e),
            }
        }
    }
}

/// The scheme's handler: answers on a worker thread, since a fetch can take seconds.
pub fn handle<R: Runtime>(app: AppHandle<R>, request: Request<Vec<u8>>, responder: tauri::UriSchemeResponder) {
    std::thread::spawn(move || {
        let path = request.uri().path().to_string();
        let response = match parse_path(&path) {
            None => respond(StatusCode::BAD_REQUEST, Vec::new()),
            Some((subject, id, px)) => match art_for(&app, subject, id, px) {
                Ok(Some(bytes)) => respond(StatusCode::OK, bytes),
                Ok(None) => respond(StatusCode::NOT_FOUND, Vec::new()),
                Err(e) => {
                    log::error!("cover for {subject:?} {id} failed: {e}");
                    respond(StatusCode::BAD_GATEWAY, Vec::new())
                }
            },
        };
        responder.respond(response);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_subject_paths_and_snaps_sizes() {
        assert_eq!(parse_path("/track/42/512"), Some((Subject::Track, 42, 512)));
        assert_eq!(parse_path("/track/42/100"), Some((Subject::Track, 42, 128)));
        assert_eq!(parse_path("/track/42/600"), Some((Subject::Track, 42, 1024)));
        assert_eq!(parse_path("/track/42/4000"), Some((Subject::Track, 42, 1024)));
        assert_eq!(parse_path("/track/42"), Some((Subject::Track, 42, 512)));
        assert_eq!(parse_path("/album/42/512"), Some((Subject::Album, 42, 512)));
        assert_eq!(parse_path("/artist/7/128"), Some((Subject::Artist, 7, 128)));
        assert_eq!(parse_path("/genre/7/128"), None);
        assert_eq!(parse_path("/track/x/512"), None);
    }
}
