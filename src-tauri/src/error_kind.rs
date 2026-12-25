//! Coarse, closed classification of an error for telemetry: the Rust twin of
//! `src/utils/errorKind.ts` (copied from the desktop), so errors the core sees
//! with the webview paused (a sync, a download, the player) are bucketed the
//! same way. The two are pinned by `tests/fixtures/error-kinds.json`. Only one
//! of the fixed kinds ever leaves the app, never any part of the message.

use std::sync::OnceLock;

use regex::Regex;

/// Every kind `classify` and `of_player_error` can answer (telemetry sends
/// nothing else).
pub const KINDS: &[&str] = &[
    "network", "timeout", "not_found", "permission", "auth", "rate_limit", "server", "format", "disk_full", "cancelled", "dependency",
    "parse", "unknown",
];

/// Ordered most-specific first: the first matching pattern wins. Same order
/// and words as errorKind.ts.
const PATTERNS: &[(&str, &str)] = &[
    ("cancelled", r"\b(abort(ed)?|cancell?ed|user cancelled|operation was cancelled)\b"),
    ("rate_limit", r"\b(429|rate ?limit(ed)?|too many requests|quota exceeded)\b"),
    ("auth", r"\b(401|403|unauthor(ized|ised)|forbidden|invalid (api ?key|token|credentials)|authentication failed|login required)\b"),
    ("disk_full", r"\b(enospc|no space left|disk (is )?full|insufficient (disk )?space|out of space)\b"),
    ("permission", r"\b(eacces|eperm|permission denied|access is denied|operation not permitted|read-?only file ?system)\b"),
    ("server", r"\b(5\d{2}|internal server error|bad gateway|service unavailable|gateway timeout)\b"),
    ("timeout", r"\b(etimedout|timed? ?out|timeout|deadline exceeded)\b"),
    ("not_found", r"\b(404|enoent|not found|no such file|does not exist|missing file|unavailable|removed by)\b"),
    ("format", r"\b(unsupported|not supported|no decoder|codec|demux|decode (error|failed)|malformed (stream|media)|src not supported|media_err_src_not_supported|no playable source)\b"),
    ("parse", r"\b(json|unexpected token|syntax ?error|failed to parse|invalid (response|json|xml))\b"),
    ("network", r"\b(network|fetch (failed|error)|econnrefused|econnreset|enotfound|eai_again|dns|offline|connection (refused|reset|closed|failed)|ssl|tls|certificate|err_internet_disconnected|load failed)\b"),
];

fn patterns() -> &'static [(&'static str, Regex)] {
    static COMPILED: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    COMPILED.get_or_init(|| {
        PATTERNS
            .iter()
            .filter_map(|(kind, p)| match Regex::new(p) {
                Ok(re) => Some((*kind, re)),
                Err(e) => {
                    log::error!("error_kind: the {kind} pattern doesn't compile: {e}");
                    None
                }
            })
            .collect()
    })
}

/// One of the fixed kinds for `message`; `unknown` when nothing matches.
pub fn classify(message: &str) -> &'static str {
    let text = message.to_lowercase();
    if text.trim().is_empty() {
        return "unknown";
    }
    patterns().iter().find(|(_, re)| re.is_match(&text)).map_or("unknown", |(kind, _)| kind)
}

/// The kind for a Media3 `PlaybackException` code name (what the player's
/// `error` event and a given-up station carry), else `classify(message)`.
pub fn of_player_error(code: &str, message: Option<&str>) -> &'static str {
    let code = code.trim_start_matches("ERROR_CODE_");
    let kind = match code {
        "IO_NETWORK_CONNECTION_FAILED" | "IO_CLEARTEXT_NOT_PERMITTED" | "REMOTE_ERROR" => "network",
        "IO_NETWORK_CONNECTION_TIMEOUT" | "TIMEOUT" => "timeout",
        "IO_FILE_NOT_FOUND" => "not_found",
        "IO_NO_PERMISSION" => "permission",
        "IO_READ_POSITION_OUT_OF_RANGE" | "BEHIND_LIVE_WINDOW" => "server",
        c if c.starts_with("DECODER_")
            || c.starts_with("DECODING_")
            || c.starts_with("AUDIO_TRACK_")
            || c.starts_with("DRM_")
            || c == "IO_INVALID_HTTP_CONTENT_TYPE" =>
        {
            "format"
        }
        c if c.starts_with("PARSING_") => "parse",
        _ => "",
    };
    if !kind.is_empty() {
        return kind;
    }
    // A bad HTTP status, an unspecified IO error and the rest: the message
    // (Media3's, e.g. "Response code: 404") says which.
    match message.map(classify) {
        Some(k) if k != "unknown" => k,
        _ if code.starts_with("IO_") => "network",
        _ => "unknown",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_the_webviews_classifier_on_the_shared_fixture() {
        let cases: Vec<(String, String)> = serde_json::from_str(include_str!("../tests/fixtures/error-kinds.json")).unwrap();
        assert!(!cases.is_empty());
        for (message, kind) in cases {
            assert_eq!(classify(&message), kind, "{message:?}");
        }
    }

    #[test]
    fn every_pattern_compiles_to_a_listed_kind() {
        assert_eq!(patterns().len(), PATTERNS.len());
        assert!(PATTERNS.iter().all(|(kind, _)| KINDS.contains(kind)));
    }

    #[test]
    fn player_codes_map_to_kinds_and_never_echo_the_message() {
        assert_eq!(of_player_error("ERROR_CODE_IO_NETWORK_CONNECTION_FAILED", None), "network");
        assert_eq!(of_player_error("ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT", Some("x")), "timeout");
        assert_eq!(of_player_error("ERROR_CODE_DECODING_FORMAT_UNSUPPORTED", None), "format");
        assert_eq!(of_player_error("ERROR_CODE_PARSING_CONTAINER_MALFORMED", None), "parse");
        assert_eq!(of_player_error("ERROR_CODE_IO_BAD_HTTP_STATUS", Some("Response code: 404")), "not_found");
        assert_eq!(of_player_error("ERROR_CODE_IO_BAD_HTTP_STATUS", Some("Response code: 503")), "server");
        assert_eq!(of_player_error("ERROR_CODE_IO_BAD_HTTP_STATUS", Some("Radio Paradise")), "network");
        assert_eq!(of_player_error("ERROR_CODE_UNSPECIFIED", Some("Radio Paradise")), "unknown");
    }
}
