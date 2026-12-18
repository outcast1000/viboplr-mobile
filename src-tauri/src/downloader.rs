// Copied from ViboPLR src-tauri/src/downloader.rs @ 8b36a15b; trimmed for mobile.
//! The desktop downloader's file helpers that mobile's offline copies use
//! (`downloads.rs`): a container named from the first bytes when the
//! server didn't say. The rest (formats, layouts, tag
//! writing, library indexing) is the desktop's own: mobile keeps its copies
//! in app storage and never tags or scans them.

/// Sniff a downloaded file's container from its first bytes. For a download
/// whose source named no extension (a bare stream URL, a Subsonic original of
/// unknown format): naming it from the bytes is what lets the scanner index it.
/// `video` settles the one ambiguous case: `ftyp` opens every MP4 and M4A
/// alike, and the major brand can't tell them apart (a DASH audio stream is
/// branded `dash`, as is its video), so the caller says what it downloaded.
pub fn sniff_media_ext(bytes: &[u8], video: bool) -> Option<&'static str> {
    if bytes.len() < 12 {
        return None;
    }
    if &bytes[0..4] == b"fLaC" {
        return Some("flac");
    }
    if &bytes[0..4] == b"OggS" {
        return Some("ogg");
    }
    if &bytes[0..3] == b"ID3" || (bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0) {
        return Some("mp3");
    }
    if &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return Some("wav");
    }
    if &bytes[0..4] == b"FORM" && (&bytes[8..12] == b"AIFF" || &bytes[8..12] == b"AIFC") {
        return Some("aiff");
    }
    if &bytes[4..8] == b"ftyp" {
        return Some(if video { "mp4" } else { "m4a" });
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sniff_media_ext_names_common_containers() {
        let pad = |head: &[u8]| { let mut v = head.to_vec(); v.resize(16, 0); v };
        assert_eq!(sniff_media_ext(&pad(b"fLaC"), false), Some("flac"));
        assert_eq!(sniff_media_ext(&pad(b"ID3\x04"), false), Some("mp3"));
        assert_eq!(sniff_media_ext(&pad(b"OggS"), false), Some("ogg"));
        assert_eq!(sniff_media_ext(&pad(b"RIFF\x00\x00\x00\x00WAVE"), false), Some("wav"));
        assert_eq!(sniff_media_ext(&pad(b"FORM\x00\x00\x00\x00AIFF"), false), Some("aiff"));
        assert_eq!(sniff_media_ext(&pad(b"\x00\x00\x00 ftypM4A "), false), Some("m4a"));
        assert_eq!(sniff_media_ext(&pad(b"<html>"), false), None);
        assert_eq!(sniff_media_ext(b"fLaC", false), None, "too short to judge");
    }

    #[test]
    fn test_sniff_media_ext_names_an_mp4_video_by_the_downloaded_kind() {
        let pad = |head: &[u8]| { let mut v = head.to_vec(); v.resize(16, 0); v };
        // `ftyp` opens MP4 and M4A alike, so the downloaded kind decides.
        assert_eq!(sniff_media_ext(&pad(b"\x00\x00\x00 ftypisom"), true), Some("mp4"));
        assert_eq!(sniff_media_ext(&pad(b"\x00\x00\x00 ftypdash"), false), Some("m4a"));
        assert_eq!(sniff_media_ext(&pad(b"fLaC"), true), Some("flac"));
    }








}
