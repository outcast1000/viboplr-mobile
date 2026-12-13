// Copied from ViboPLR src-tauri/src/image_provider/server.rs @ b0749ef0; trimmed for mobile.
//! Whether a server's cover answer is a cover. Only the check
//! (`classify_cover_response`, `NAVIDROME_PLACEHOLDERS`) and its tests: the
//! fetching lives in `art.rs`.
//!
//! **A placeholder is not a cover.** Navidrome answers an album without art
//! with HTTP 200 and its stock image (the blue "navidrome" disc). It is
//! recognised by `Cache-Control: no-store` (Navidrome since its 2026 artwork
//! pipeline) and, for older servers, by the bytes of every placeholder
//! Navidrome has bundled: placeholders are served as-is, never resized, so the
//! hash holds whatever `size` was asked for.

use sha2::{Digest, Sha256};

/// sha256 of each placeholder Navidrome has shipped: the album ones —
/// `placeholder.png` (before and after the 2022 image optimisation) and
/// `album-placeholder.webp` (2024-12, and its 2025-03 replacement, still
/// current) — and `artist-placeholder.webp` (its only version).
const NAVIDROME_PLACEHOLDERS: &[&str] = &[
    "292b20b877469b8030a08d1a262e84280a2b3334b9a254fba2fa3dd5600fd74c",
    "6ee8f3c379050e52f8c5cdf7eb215f6d14c38cc7c4d8c59000d619d7a6a07888",
    "b502979c464ab7a61f79bfd820e23b8dc3eeb36034b0722f7588972fd9fa7392",
    "273a4dbd61dfbb0a12d5d8ffe780eb7a3d4d000bc9771c5411cc70ae4dfa8a1f",
    "521259c652af6d43cb124876106258d93b6b6f7fbe7ad2c73e8345875afe4dcf",
];

/// Whether these bytes are one of Navidrome's placeholders (mobile: also
/// checks covers cached before this check existed).
pub fn is_navidrome_placeholder(body: &[u8]) -> bool {
    let hash = format!("{:x}", Sha256::digest(body));
    NAVIDROME_PLACEHOLDERS.contains(&hash.as_str())
}

/// What a `getCoverArt` response is: the extension to store a cover under, or
/// why it isn't one.
pub fn classify_cover_response(
    status: u16,
    content_type: Option<&str>,
    cache_control: Option<&str>,
    body: &[u8],
) -> Result<&'static str, String> {
    if !(200..300).contains(&status) {
        return Err(format!("server answered HTTP {}", status));
    }
    let mime = content_type
        .and_then(|c| c.split(';').next())
        .map(|c| c.trim().to_ascii_lowercase())
        .unwrap_or_default();
    // Subsonic errors (Navidrome's "Artwork not found", error 70) come back as
    // HTTP 200 with a JSON or XML body.
    let ext = match mime.as_str() {
        "image/jpeg" | "image/jpg" => "jpg",
        "image/png" => "png",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "" => return Err("server sent no content type".into()),
        other if other.starts_with("image/") => "jpg",
        other => return Err(format!("server has no cover for it ({})", other)),
    };
    if body.is_empty() {
        return Err("server sent an empty image".into());
    }
    if cache_control.is_some_and(|c| c.to_ascii_lowercase().contains("no-store")) {
        return Err("server has no cover for it (placeholder)".into());
    }
    if is_navidrome_placeholder(body) {
        return Err("server has no cover for it (placeholder)".into());
    }
    Ok(ext)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_an_image_is_a_cover() {
        let jpeg = [0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3];
        assert_eq!(classify_cover_response(200, Some("image/jpeg"), Some("public, no-cache"), &jpeg), Ok("jpg"));
        assert_eq!(classify_cover_response(200, Some("image/png; charset=binary"), None, &jpeg), Ok("png"));
        assert_eq!(classify_cover_response(200, Some("IMAGE/WEBP"), None, &jpeg), Ok("webp"));
    }

    #[test]
    fn test_a_subsonic_error_is_not_a_cover() {
        // Navidrome's "Artwork not found" (error 70): HTTP 200, JSON body.
        let body = br#"{"subsonic-response":{"status":"failed","error":{"code":70}}}"#;
        assert!(classify_cover_response(200, Some("application/json"), None, body).is_err());
        assert!(classify_cover_response(200, Some("text/xml"), None, b"<error/>").is_err());
        assert!(classify_cover_response(404, Some("image/jpeg"), None, b"x").is_err());
        assert!(classify_cover_response(200, None, None, b"x").is_err());
        assert!(classify_cover_response(200, Some("image/jpeg"), None, b"").is_err());
    }

    #[test]
    fn test_a_placeholder_is_not_a_cover() {
        // Current Navidrome marks it uncacheable.
        assert!(classify_cover_response(200, Some("image/webp"), Some("no-store"), b"anything").is_err());
        // Older Navidrome sends no such header and is recognised by its bytes
        // (`NAVIDROME_PLACEHOLDERS`); a cover that isn't one of them passes.
        assert!(classify_cover_response(200, Some("image/webp"), Some("public, max-age=315360000"), b"cover").is_ok());
    }
}
