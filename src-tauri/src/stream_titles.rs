//! The song a station's stream title names. Mobile's own, shared by the
//! narration (`narration.rs`) and the songs heard (`live_radio::heard`). Also
//! the playback service's way to the repair of a garbled title (`entry`).

use std::sync::LazyLock;

use regex::Regex;

/// A station's title without its signature at the end ("... - Classic Vinyl on
/// walmradio.com"), or `None` when it has none. `station` is lowercase.
fn without_signature<'a>(title: &'a str, station: &str) -> Option<&'a str> {
    static LAST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(.+)\s+[-–—]\s+(.+)$").unwrap());
    static SITE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b[a-z0-9-]+\.(com|net|org|fm|radio|eu)\b").unwrap());
    let c = LAST.captures(title)?;
    let last = c[2].trim().to_lowercase();
    let named = !station.is_empty()
        && (last == station || (station.contains(char::is_whitespace) && last.starts_with(&format!("{station} "))));
    (named || SITE.is_match(&last)).then(|| c.get(1).map_or("", |m| m.as_str()).trim())
}

/// The song in a station's "Artist - Title" (or "Title by Artist - Station")
/// as (artist, title), or `None` when it names none: `parseStreamSong` in `src/utils/liveStream.ts`,
/// pinned to it by the stream-songs.json fixture.
pub fn stream_song(stream_title: &str, station: &str) -> Option<(String, String)> {
    static SHAPE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(.+?)\s+[-–—]\s+(.+)$").unwrap());
    static NOT_A_SONG: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(advert(isement|s|ising)?|ads?|commercial( break)?|station id|jingle|news|unknown( artist)?|n/a|on air|live)$").unwrap()
    });
    static BY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(.+)\s+by\s+(.+)$").unwrap());
    let station = station.trim().to_lowercase();
    let unsigned = without_signature(stream_title.trim(), &station);
    let text = unsigned.unwrap_or(stream_title.trim());
    let (artist, title) = match (SHAPE.captures(text), unsigned) {
        (Some(c), _) => (c.get(1)?, c.get(2)?),
        // Only once the station is off its end: "Stand by Me" is a title.
        (None, Some(_)) => BY.captures(text).and_then(|c| Some((c.get(2)?, c.get(1)?)))?,
        (None, None) => return None,
    };
    let (artist, title) = (artist.as_str().trim(), title.as_str().trim());
    for side in [artist, title] {
        if !side.chars().any(char::is_alphanumeric) || NOT_A_SONG.is_match(side) || side.to_lowercase() == station {
            return None;
        }
    }
    Some((artist.into(), title.into()))
}

/// `StreamTitleCore.repair` (the player plugin): the title as the station
/// meant it, asked once as it arrives, so everything after reads it repaired.
#[cfg(target_os = "android")]
mod entry {
    use jni::objects::{JClass, JString};
    use jni::EnvUnowned;

    #[unsafe(no_mangle)]
    pub extern "system" fn Java_com_alex_viboplr_player_StreamTitleCore_repair<'caller>(
        mut unowned_env: EnvUnowned<'caller>,
        _class: JClass<'caller>,
        raw: JString<'caller>,
    ) -> JString<'caller> {
        unowned_env
            .with_env(|env| -> Result<_, jni::errors::Error> {
                let raw = raw.try_to_string(env)?;
                JString::from_str(env, crate::scanner::fix_stream_title_encoding(&raw))
            })
            .resolve::<jni::errors::ThrowRuntimeExAndDefault>()
    }
}
