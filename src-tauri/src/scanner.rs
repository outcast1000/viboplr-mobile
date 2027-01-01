// Copied from ViboPLR src-tauri/src/scanner.rs @ d0c97b9e; trimmed for mobile.
//
// Mobile has no folder scanner. This keeps only what the copied server sync
// and DB code call through `crate::scanner::`: the video container list,
// tag-string cleaning, genre splitting, the repair of garbled stream titles
// (live radio; @ d71a4fc5), and the video tag noise list (used by radio's title
// words in db/history.rs). Walking folders and reading file tags are
// desktop-only.

use std::collections::HashSet;
use std::sync::LazyLock;

use encoding_rs::{WINDOWS_1251, WINDOWS_1252, WINDOWS_1253, WINDOWS_1254, WINDOWS_1255, WINDOWS_1256};

pub const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "m4v", "mov", "webm", "mkv", "avi", "wmv",
];

/// Whether a Latin-1-range string plausibly came from a non-Latin codepage.
///
/// Text written in Greek, Cyrillic, Hebrew etc. and mis-read as Latin-1 has
/// *every* letter above U+007F, because those alphabets live entirely in the
/// high half of their codepage — garbled samples score 1.00. A genuine Western
/// name carries only a few accents among ASCII letters: "Björk" scores 0.20,
/// "Crème Brûlée" 0.27, "Grüße" 0.40. A 0.5 cutoff separates the two with room
/// to spare.
///
/// The extra `high >= 2` condition keeps a lone accented letter ("Ó") from
/// tripping the ratio on a very short field.
fn looks_like_codepage_text(s: &str) -> bool {
    let letters = s.chars().filter(|c| c.is_alphabetic()).count();
    if letters == 0 {
        return false;
    }
    let high = s
        .chars()
        .filter(|c| c.is_alphabetic() && (*c as u32) > 0x7F)
        .count();
    high >= 2 && (high * 2) >= letters
}

/// Fix misencoded tag strings from ID3v1 or Latin-1-declared ID3v2 frames.
///
/// Lofty reads non-Unicode tag strings as Latin-1 (ISO 8859-1). If the actual
/// encoding was a different codepage (e.g. Windows-1253 for Greek, Windows-1251
/// for Cyrillic), the resulting string will contain garbled Latin characters.
///
/// This function detects that case by checking if all characters are ≤ U+00FF
/// with high-byte characters present, then tries UTF-8 and common Windows
/// codepages. It picks the decoding that produces the most Unicode letters.
///
/// Codepage re-decoding is gated on [`looks_like_codepage_text`]: without that
/// guard a correctly-encoded Latin-1 name ("Björk") would be "repaired" into
/// Greek ("Bjφrk"), because the garbled reading scores 0 and *any* codepage
/// reinterpretation scores at least 1.
pub(crate) fn fix_encoding(s: &str) -> String {
    // If the string is pure ASCII, or already contains characters > U+00FF
    // (i.e. real Unicode from a properly encoded tag), return as-is.
    let has_high = s.chars().any(|c| c as u32 > 0x7F);
    if !has_high {
        return s.to_string();
    }
    let all_latin1 = s.chars().all(|c| (c as u32) <= 0x00FF);
    if !all_latin1 {
        return s.to_string();
    }

    // Extract the raw bytes (Latin-1: each char maps 1:1 to a byte)
    let bytes: Vec<u8> = s.chars().map(|c| c as u8).collect();

    // Try UTF-8 first — many modern taggers write UTF-8 into legacy fields
    if let Ok(decoded) = std::str::from_utf8(&bytes) {
        if decoded.chars().any(|c| c as u32 > 0x7F) {
            return decoded.to_string();
        }
    }

    // Only re-decode when the text actually looks like mis-decoded non-Latin
    // script. A real Latin-1 name has a few accents among ASCII letters and
    // must be left alone.
    if !looks_like_codepage_text(s) {
        return s.to_string();
    }

    redecode_codepage(s, &bytes)
}

/// [`fix_encoding`] for an internet-radio stream title (ICY `StreamTitle`).
///
/// Many stations send the title in their local codepage (Windows-1253 for a
/// Greek station) and Media3, finding it isn't valid UTF-8, reads it as
/// Latin-1. A stream title mixes scripts far more than a tag does —
/// "PANX ROMANA - Αθηνα" is half ASCII — so the whole-string ratio of
/// [`looks_like_codepage_text`] misses it. Here any one *word* that looks
/// mis-decoded ([`looks_like_codepage_word`]) is enough; the whole title is
/// then re-decoded with one codepage (ASCII is the same in all of them). A
/// Western title still passes untouched: "Björk - Jóga" has no word written
/// only in accented letters.
///
/// HTML character references are decoded last ([`decode_char_refs`]): Icecast
/// sends titles as Latin-1 unless told otherwise and writes every letter that
/// doesn't fit as `&#920;`, so a Greek title arrives as nothing but codes.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) fn fix_stream_title_encoding(s: &str) -> String {
    decode_char_refs(&fix_stream_title_codepage(s))
}

/// Decode `&#920;`, `&#x398;` and the basic named references (`&amp;` …), once:
/// `&amp;#920;` becomes the text `&#920;`. Anything else with an `&` in it
/// ("Simon & Garfunkel", an unknown name, a control character) stays as it is.
fn decode_char_refs(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let decoded = rest
            .find(';')
            .and_then(|end| char_ref(&rest[1..end]).map(|c| (c, end + 1)));
        match decoded {
            Some((c, len)) => {
                out.push(c);
                rest = &rest[len..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The character a reference names, given what stands between `&` and `;`.
fn char_ref(name: &str) -> Option<char> {
    if let Some(num) = name.strip_prefix('#') {
        let (digits, radix) = match num.strip_prefix(['x', 'X']) {
            Some(hex) => (hex, 16),
            None => (num, 10),
        };
        // `from_str_radix` accepts a leading '+', which is not a reference.
        if !digits.chars().all(|c| c.is_digit(radix)) {
            return None;
        }
        let c = char::from_u32(u32::from_str_radix(digits, radix).ok()?)?;
        return (!c.is_control()).then_some(c);
    }
    match name {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        "nbsp" => Some(' '),
        _ => None,
    }
}

/// Whether one word of a stream title plausibly came from a non-Latin
/// codepage: three letters or more, none of them ASCII. Mobile's own, stricter
/// than the ratio of [`looks_like_codepage_text`], which short Western words
/// reach ("Déjà" and "Häät" are half accents, "Þú" nothing else): it turned
/// "Beyoncé - Déjà Vu" into Greek.
fn looks_like_codepage_word(word: &str) -> bool {
    let letters = word.chars().filter(|c| c.is_alphabetic());
    letters.clone().all(|c| !c.is_ascii()) && letters.count() >= 3
}

fn fix_stream_title_codepage(s: &str) -> String {
    if !s.chars().any(|c| c as u32 > 0x7F) || !s.chars().all(|c| (c as u32) <= 0x00FF) {
        return s.to_string();
    }
    let bytes: Vec<u8> = s.chars().map(|c| c as u8).collect();
    if let Ok(decoded) = std::str::from_utf8(&bytes) {
        return decoded.to_string();
    }
    let mut words = s.split(|c: char| c.is_whitespace() || c.is_ascii_punctuation());
    if !words.any(looks_like_codepage_word) {
        return s.to_string();
    }
    redecode_codepage(s, &bytes)
}

/// Re-decode Latin-1-read bytes with the common Windows codepages, keeping the
/// decoding that yields the most characters above U+00FF (the garbled original
/// scores 0, so it is kept when nothing does better).
fn redecode_codepage(s: &str, bytes: &[u8]) -> String {
    // Try common Windows codepages and pick the best result.
    // Score = number of chars above U+00FF. The garbled Latin-1 text always
    // scores 0 (all chars ≤ 0xFF). A correct decoding into Greek, Cyrillic,
    // etc. scores > 0 because those scripts live above U+00FF.
    let codepages = [
        WINDOWS_1253, // Greek
        WINDOWS_1251, // Cyrillic
        WINDOWS_1256, // Arabic
        WINDOWS_1255, // Hebrew
        WINDOWS_1254, // Turkish
        WINDOWS_1252, // Western European
    ];

    let mut best = s.to_string();
    let mut best_score: usize = 0; // original garbled text always scores 0

    for encoding in &codepages {
        let (decoded, _, had_errors) = encoding.decode(bytes);
        if had_errors {
            continue;
        }
        let score = decoded.chars().filter(|&c| c as u32 > 0xFF).count();
        if score > best_score {
            best_score = score;
            best = decoded.into_owned();
        }
    }

    best
}

/// Normalize one tag string for ingest: repair its encoding, strip the
/// surrounding whitespace (and the NUL padding some ID3 writers leave), and
/// treat what's left being empty as "no value". Without the trim, " Artist"
/// and "Artist " become separate artist/album/tag rows from the same library.
fn clean_tag(s: &str) -> Option<String> {
    let fixed = fix_encoding(s);
    let trimmed = fixed.trim_matches(|c: char| c.is_whitespace() || c == '\0');
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// Characters that separate several genres inside one genre value.
const GENRE_SEPARATORS: &[char] = &[',', ';', '|', '/', '\0'];

/// Turn a file's (or a server's) genre values into tag names: every value is
/// split on [`GENRE_SEPARATORS`], each part cleaned like any tag string, and
/// repeats dropped (case-insensitively, first spelling kept).
///
/// Splitting is load-bearing, not cosmetic: the tag writer stores a track's
/// whole tag set as one `"A, B"` genre string (`bulk_update_tracks`), and
/// other taggers use `;`, `/` or `|`. Read back as one value, every edit
/// minted a new combined tag ("Pop, Rock") on the next scan.
pub(crate) fn split_genres<I, S>(values: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut out: Vec<String> = Vec::new();
    for value in values {
        for part in fix_encoding(value.as_ref()).split(GENRE_SEPARATORS) {
            if let Some(name) = clean_tag(part) {
                let folded = name.to_lowercase();
                if !out.iter().any(|n| n.to_lowercase() == folded) {
                    out.push(name);
                }
            }
        }
    }
    out
}

/// Noise terms to filter out of video filename tags (case-insensitive).
pub(crate) static VIDEO_TAG_NOISE: LazyLock<HashSet<&'static str>> = LazyLock::new(|| {
    HashSet::from([
        // Resolutions
        "1080p", "720p", "4k", "2160p", "uhd", "hd", "fhd", "qhd", "480p", "360p",
        // Codecs
        "h264", "h265", "hevc", "av1", "vp9", "x264", "x265", "aac", "h.264", "h.265",
        // Sources
        "bluray", "bdrip", "webrip", "hdtv", "dvdrip", "web-dl", "brrip",
        // Other noise
        "official video", "music video", "mv", "hq", "lq", "official", "video",
    ])
});

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_clean_tag_trims_and_drops_empty() {
        assert_eq!(clean_tag("  Radiohead \t"), Some("Radiohead".to_string()));
        assert_eq!(clean_tag("OK Computer\0\0"), Some("OK Computer".to_string()));
        assert_eq!(clean_tag("Massive  Attack"), Some("Massive  Attack".to_string()));
        assert_eq!(clean_tag("   "), None);
        assert_eq!(clean_tag(""), None);
    }

    #[test]
    fn test_split_genres_splits_joined_values() {
        // What the tag writer itself produces from a track's tag set.
        assert_eq!(split_genres(["Pop, Rock"]), vec!["Pop", "Rock"]);
        // Other taggers' separators.
        assert_eq!(split_genres(["Rock; Metal"]), vec!["Rock", "Metal"]);
        assert_eq!(
            split_genres(["Garage Rock|Psychedelic Rock|Rock & Roll"]),
            vec!["Garage Rock", "Psychedelic Rock", "Rock & Roll"]
        );
        assert_eq!(split_genres(["Folk/Rock"]), vec!["Folk", "Rock"]);
        // Several genre items, repeats folded case-insensitively, first spelling kept.
        assert_eq!(split_genres(["rock", "Jazz, Rock", " jazz "]), vec!["rock", "Jazz"]);
        // Blanks and padding vanish; a lone genre is untouched.
        assert_eq!(split_genres(["Ελληνικό Ροκ\0", " , ;"]), vec!["Ελληνικό Ροκ"]);
        assert!(split_genres(Vec::<String>::new()).is_empty());
        assert!(split_genres(None::<&str>).is_empty());
    }

    #[test]
    fn test_fix_encoding_ascii_unchanged() {
        assert_eq!(fix_encoding("Hello World"), "Hello World");
    }

    #[test]
    fn test_fix_encoding_real_unicode_unchanged() {
        // Already proper Unicode (e.g. from a UTF-16 ID3v2 tag) — leave as-is
        assert_eq!(fix_encoding("Θεοί Του Φόβου"), "Θεοί Του Φόβου");
    }

    #[test]
    fn test_stream_title_greek_cp1253_with_ascii_artist() {
        // A Greek station's ICY title: ASCII artist, Greek song, sent in
        // Windows-1253 and read by Media3 as Latin-1.
        let (encoded, _, _) = WINDOWS_1253.encode("PANX ROMANA - Αθηνα");
        let garbled: String = encoded.iter().map(|&b| b as char).collect();
        assert_eq!(garbled, "PANX ROMANA - Áèçíá");
        assert_eq!(fix_stream_title_encoding(&garbled), "PANX ROMANA - Αθηνα");
        // The whole-string rule alone misses it.
        assert_eq!(fix_encoding(&garbled), garbled);
    }

    #[test]
    fn test_stream_title_leaves_western_and_unicode_titles_alone() {
        for t in ["Björk - Jóga", "Sigur Rós - Hoppípolla", "Crème Brûlée", "Plain ASCII", "Ξύλινα Σπαθιά - Πρωτοβρόχια"] {
            assert_eq!(fix_stream_title_encoding(t), t);
        }
    }

    /// Mobile's own: a short word can be half accents and still be Western.
    #[test]
    fn test_stream_title_leaves_heavily_accented_words_alone() {
        for t in ["Beyoncé - Déjà Vu", "Zaz - Été", "Häät", "Þú og ég"] {
            assert_eq!(fix_stream_title_encoding(t), t);
        }
    }

    /// Mobile's own: punctuation glued to a name doesn't hide the Greek.
    #[test]
    fn test_stream_title_greek_next_to_ascii_letters() {
        for t in ["Goin' Through feat.Νίνο", "Stavento-Μέσα Σου", "X - Ναι"] {
            let garbled: String = WINDOWS_1253.encode(t).0.iter().map(|&b| b as char).collect();
            assert_eq!(fix_stream_title_encoding(&garbled), t);
        }
    }

    #[test]
    fn test_stream_title_utf8_read_as_latin1() {
        let garbled: String = "Αθηνα".as_bytes().iter().map(|&b| b as char).collect();
        assert_eq!(fix_stream_title_encoding(&format!("X - {garbled}")), "X - Αθηνα");
    }

    #[test]
    fn test_stream_title_decodes_html_character_references() {
        // What Icecast 2.4 sent for a Greek title on a Latin-1 mount.
        assert_eq!(
            fix_stream_title_encoding("&#928;&#945;&#955;&#953;&#940; - &#x3A0;&#x3BB;&#x3B7;&#x3B3;&#x3AE;"),
            "Παλιά - Πληγή"
        );
        // Letters Latin-1 does have arrive as themselves beside the codes.
        assert_eq!(fix_stream_title_encoding("Björk - &#920;"), "Björk - Θ");
        assert_eq!(fix_stream_title_encoding("Simon &amp; Garfunkel - Don&apos;t"), "Simon & Garfunkel - Don't");
        // Decoded once, never twice.
        assert_eq!(fix_stream_title_encoding("&amp;#920;"), "&#920;");
    }

    #[test]
    fn test_stream_title_leaves_other_ampersands_alone() {
        for t in ["Simon & Garfunkel - America", "R&B; Soul", "&#; &#x; &#+65; &#0; &#10; &#xD800; &#99999999999;", "A &", "&#920"] {
            assert_eq!(fix_stream_title_encoding(t), t);
        }
    }

    #[test]
    fn test_fix_encoding_greek_cp1253() {
        // Simulate: "Θεοί" in Windows-1253 is bytes [0xC8, 0xE5, 0xEF, 0xDF]
        // Lofty reads them as Latin-1: "Èåïß"
        let (encoded, _, _) = WINDOWS_1253.encode("Θεοί");
        let garbled: String = encoded.iter().map(|&b| b as char).collect();
        assert_eq!(fix_encoding(&garbled), "Θεοί");
    }

    #[test]
    fn test_fix_encoding_cyrillic_cp1251() {
        // Simulate: "Тест" in Windows-1251 (Т=0xD2 is undefined in CP1253, so Greek is skipped)
        let (encoded, _, _) = WINDOWS_1251.encode("Тест");
        let garbled: String = encoded.iter().map(|&b| b as char).collect();
        assert_eq!(fix_encoding(&garbled), "Тест");
    }

    /// Regression: correctly-encoded Latin-1 accents must survive a scan.
    ///
    /// Before the `looks_like_codepage_text` guard, every one of these was
    /// rewritten into Greek on each rescan — "Björk" became "Bjφrk", "Ótta"
    /// became "Σtta" — because the correct reading scores 0 and any codepage
    /// reinterpretation scores higher. Writing the name back through the tag
    /// editor then fed the same string in again, so the corruption was a loop.
    #[test]
    fn test_fix_encoding_latin1_accents_unchanged() {
        for name in [
            "Björk",
            "Sólstafir",
            "João Gilberto / Stan Getz",
            "Gabriel Fauré",
            "Hüsker Dü",
            "Dälek",
            "Niccolò Paganini",
            "Cesária Evora",
            "Bomba Estéreo",
            "César Franck",
            "Celina González",
            "Ótta",
            "Ænima",
            "Crème Brûlée",
            "Señor (Tales of Yankee Power)",
            "Má Vlast - Vltava",
            "Elävä kivi",
            "Próxima Estación: Esperanza",
            "Buying Truth (Tack & Förlåt)",
            "Die Zauberflöte (K. 620) - Overture",
            "Grüße",
        ] {
            assert_eq!(fix_encoding(name), name, "corrupted a valid Latin-1 name");
        }
    }

    /// A short all-Greek field still has to be repaired: the ratio guard passes
    /// it (every letter is high), unlike an accented Latin word.
    #[test]
    fn test_fix_encoding_short_greek_still_fixed() {
        let (encoded, _, _) = WINDOWS_1253.encode("Ναι");
        let garbled: String = encoded.iter().map(|&b| b as char).collect();
        assert_eq!(fix_encoding(&garbled), "Ναι");
    }

    #[test]
    fn test_looks_like_codepage_text_discriminates() {
        // Garbled Greek: every letter above U+007F.
        let (encoded, _, _) = WINDOWS_1253.encode("Στέλιος Καζαντζίδης");
        let garbled: String = encoded.iter().map(|&b| b as char).collect();
        assert!(looks_like_codepage_text(&garbled));
        // Real Latin-1 names: a few accents among ASCII.
        assert!(!looks_like_codepage_text("Björk"));
        assert!(!looks_like_codepage_text("Crème Brûlée"));
        assert!(!looks_like_codepage_text("Grüße"));
        // A single accented letter must never qualify.
        assert!(!looks_like_codepage_text("Ó"));
    }

    #[test]
    fn test_fix_encoding_utf8_in_latin1() {
        // Simulate: UTF-8 bytes for "café" read as Latin-1
        let utf8_bytes = "café".as_bytes();
        let garbled: String = utf8_bytes.iter().map(|&b| b as char).collect();
        assert_eq!(fix_encoding(&garbled), "café");
    }
}
