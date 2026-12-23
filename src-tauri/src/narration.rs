//! "Tell me about this song": what the playback service says over the music
//! (`Narrator.kt`). Mobile's own.
//!
//! The service calls this over JNI, not the plugins: they run in the webview,
//! which Android pauses with the screen off, and that is when it is asked
//! for. So the core asks Last.fm itself, with the key the bundled Last.fm
//! plugin uses, and falls back to what the plugins already saved in the
//! information store.
//!
//! The song's own story first, then its album's, then its artist's. Nothing
//! found, or Last.fm out of reach, is said aloud: the user isn't looking.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use crate::db::Database;

#[cfg_attr(test, allow(dead_code))]
const API: &str = "https://ws.audioscrobbler.com/2.0/";
/// About 25 seconds of speech.
const MAX_CHARS: usize = 420;
const MAX_SENTENCES: usize = 3;

/// What is playing, as the service knows it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Song {
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub year: Option<i32>,
}

#[derive(Debug, PartialEq)]
enum About {
    Song,
    Album,
    Artist,
}

/// Asks Last.fm: `(method, parameters)`; `None` when it doesn't know the name.
type Ask<'a> = &'a dyn Fn(&str, &[(&str, &str)]) -> Result<Option<Value>, String>;
/// A saved answer from the information store: `(type id, entity key)`.
type Saved<'a> = &'a dyn Fn(&str, &str) -> Option<String>;

fn filled(s: Option<&str>) -> Option<String> {
    s.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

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

/// The song in a station's "Artist - Title" (or "Title by Artist - Station"),
/// or `None` when it names none: `parseStreamSong` in `src/utils/liveStream.ts`,
/// pinned to it by the stream-songs.json fixture.
fn stream_song(stream_title: &str, station: &str) -> Option<Song> {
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
    Some(Song { title: title.into(), artist: Some(artist.into()), ..Song::default() })
}

/// The title without a trailing edition note ("(2011 Remaster)", "- Live"):
/// Last.fm keeps the story on the plain title.
fn plain_title(title: &str) -> &str {
    static EDITION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(\s*[(\[][^()\[\]]*\b(remaster(ed)?|version|edit|mix|live|feat|ft|mono|stereo|bonus)\b[^()\[\]]*[)\]]|\s+-\s+[^-]*\b(remaster(ed)?|version|edit|mix|live|mono|stereo)\b[^-]*)$").unwrap()
    });
    match EDITION.find(title) {
        Some(m) if m.start() > 0 => title[..m.start()].trim_end(),
        _ => title,
    }
}

/// Last.fm's text as it can be read aloud: no links, tags, licence line or
/// footnote marks.
fn clean_text(raw: &str) -> String {
    static TAIL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?is)(<a [^>]*>\s*read more( on last\.fm)?.*|user-contributed text is available.*)$").unwrap());
    static MARKUP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]+>|\[\d+\]").unwrap());
    let text = TAIL.replace(raw, "");
    let text = MARKUP.replace_all(&text, "");
    let text = text
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&");
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Byte offsets just past each sentence of `text`.
fn sentence_ends(text: &str) -> Vec<usize> {
    const SHORT: [&str; 14] = ["mr", "mrs", "ms", "dr", "st", "no", "vs", "feat", "ft", "jr", "sr", "vol", "approx", "etc"];
    let mut ends = Vec::new();
    let mut from = 0;
    for (i, c) in text.char_indices() {
        if !matches!(c, '.' | '!' | '?') {
            continue;
        }
        let rest = &text[i + 1..];
        let after = rest.trim_start_matches(['"', '\'', ')', '”', '’']);
        let end = text.len() - after.len();
        if end < from {
            continue;
        }
        let next = after.trim_start();
        if !next.is_empty() {
            if next.len() == after.len() || next.starts_with(char::is_lowercase) {
                continue;
            }
            if c == '.' {
                let word = text[..i].rsplit(|c: char| !c.is_alphanumeric()).next().unwrap_or("");
                // "J. Cole", "No. 1", "U.S. Billboard"
                if word.chars().count() == 1 && word.starts_with(char::is_alphabetic) || SHORT.contains(&word.to_lowercase().as_str()) {
                    continue;
                }
            }
        }
        ends.push(end);
        from = end;
    }
    ends
}

/// The first sentences of a text, as many as are worth listening to.
fn opening(text: &str) -> String {
    let ends = sentence_ends(text);
    let fits = |end: &&usize| text[..**end].chars().count() <= MAX_CHARS;
    if let Some(end) = ends.iter().take(MAX_SENTENCES).take_while(fits).last() {
        return text[..*end].to_string();
    }
    if text.chars().count() <= MAX_CHARS {
        return text.to_string();
    }
    // One endless sentence: stop between two words.
    let cut: String = text.chars().take(MAX_CHARS).collect();
    let cut = cut.rsplit_once(' ').map_or(cut.as_str(), |(head, _)| head);
    format!("{}…", cut.trim_end_matches([',', ';', ':']))
}

/// The text worth saying in a `{content, summary}` (Last.fm) or `{full,
/// summary}` (saved) block.
fn story_in(block: &Value) -> Option<String> {
    ["content", "full", "summary"]
        .iter()
        .filter_map(|k| block[*k].as_str())
        .map(|raw| opening(&clean_text(raw)))
        .find(|s| s.chars().any(char::is_alphanumeric))
}

/// The song's story. `song.album` is filled in from Last.fm when unknown.
/// The error is why Last.fm couldn't be asked; a saved story may still be there.
fn find_story(song: &mut Song, ask: Ask, saved: Saved) -> (Option<(About, String)>, Option<String>) {
    let Some(artist) = song.artist.clone() else { return (None, None) };
    // The first failure ends the asking: the next call would wait as long.
    let mut failed: Option<String> = None;
    let mut ask = |method: &str, params: &[(&str, &str)]| -> Option<Value> {
        if failed.is_some() {
            return None;
        }
        ask(method, params).unwrap_or_else(|e| {
            failed = Some(e);
            None
        })
    };
    let kept = |type_id: &str, key: String| {
        saved(type_id, &key).and_then(|v| serde_json::from_str::<Value>(&v).ok()).and_then(|v| story_in(&v))
    };

    let title = song.title.clone();
    let plain = plain_title(&title);
    for name in if plain == title { vec![plain] } else { vec![title.as_str(), plain] } {
        let Some(answer) = ask("track.getInfo", &[("artist", &artist), ("track", name)]) else { continue };
        if song.album.is_none() {
            song.album = filled(answer["track"]["album"]["title"].as_str());
        }
        if let Some(s) = story_in(&answer["track"]["wiki"]) {
            return (Some((About::Song, s)), failed);
        }
    }
    if let Some(album) = song.album.clone() {
        let story = kept("album_wiki", format!("album:{artist}:{album}"))
            .or_else(|| ask("album.getInfo", &[("artist", &artist), ("album", &album)]).and_then(|a| story_in(&a["album"]["wiki"])));
        if let Some(s) = story {
            return (Some((About::Album, s)), failed);
        }
    }
    let story = kept("artist_bio", format!("artist:{artist}"))
        .or_else(|| ask("artist.getInfo", &[("artist", &artist)]).and_then(|a| story_in(&a["artist"]["bio"])));
    (story.map(|s| (About::Artist, s)), failed)
}

/// What the service is told, as JSON (`Narrator.kt`).
#[derive(Debug, Default, PartialEq, serde::Serialize)]
pub struct Told {
    /// All of it: the song's name, then its story or why there is none.
    speech: String,
    /// The name alone, for the radio host when there is no story: it wasn't
    /// asked, so it doesn't go on about finding nothing. `None` when no song
    /// is known (a station's jingle).
    brief: Option<String>,
    /// There is a story in `speech`.
    story: bool,
    /// Last.fm couldn't be asked.
    failed: bool,
}

/// "This is Roads, by Portishead, from the 1994 album Dummy."
fn name_line(song: &Song) -> String {
    let mut s = format!("This is {}", song.title);
    if let Some(artist) = &song.artist {
        s += &format!(", by {artist}");
    }
    if let Some(album) = &song.album {
        let year = song.year.map(|y| format!("{y} ")).unwrap_or_default();
        if album.to_lowercase() == song.title.to_lowercase() {
            s += &format!(", from the {year}album of the same name");
        } else {
            s += &format!(", from the {year}album {album}");
        }
    }
    s + "."
}

fn script(song: &Song, story: Option<&(About, String)>, failed: bool) -> Told {
    let brief = name_line(song);
    let rest = match story {
        Some((About::Song, text)) => format!("Last.fm says: {text}"),
        Some((About::Album, text)) => format!("About the album, Last.fm says: {text}"),
        Some((About::Artist, text)) => format!("About the artist, Last.fm says: {text}"),
        None if failed => "I couldn't get anything from Last.fm.".to_string(),
        None if song.artist.is_none() => "I can't look it up without the artist's name.".to_string(),
        None => "I found nothing more about it on Last.fm.".to_string(),
    };
    Told { speech: format!("{brief} {rest}"), brief: Some(brief), story: story.is_some(), failed }
}

#[cfg_attr(test, allow(dead_code))]
/// One Last.fm call. The URL carries the API key: never logged.
fn ask_lastfm(method: &str, params: &[(&str, &str)]) -> Result<Option<Value>, String> {
    static CLIENT: LazyLock<Result<reqwest::blocking::Client, String>> = LazyLock::new(|| {
        reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(8))
            .user_agent("vibo-mobile")
            .build()
            .map_err(|e| e.to_string())
    });
    let key = crate::plugins::plugin_getenv("LASTFM_API_KEY".into())?.ok_or("this build has no Last.fm key")?;
    let mut url = format!("{API}?format=json&autocorrect=1&method={method}&api_key={}", urlencoding::encode(&key));
    for (k, v) in params {
        url += &format!("&{k}={}", urlencoding::encode(v));
    }
    let answer = CLIENT.as_ref().map_err(Clone::clone)?.get(url).send().map_err(|e| e.without_url().to_string())?;
    let status = answer.status();
    let body: Value = answer.json().map_err(|e| format!("HTTP {status}: {}", e.without_url()))?;
    read_answer(body)
}

/// Last.fm says "no such song" as error 6; any other error is a failure.
fn read_answer(body: Value) -> Result<Option<Value>, String> {
    match body["error"].as_i64() {
        None => Ok(Some(body)),
        Some(6) => Ok(None),
        Some(code) => Err(format!("Last.fm error {code}: {}", body["message"].as_str().unwrap_or("no reason given"))),
    }
}

#[cfg_attr(test, allow(dead_code))]
/// What to say about the song playing. `station` is set for live radio, where
/// `title` is what the station says is on the air ("" when it says nothing).
/// Never fails: what went wrong is part of what is said (and logged).
pub fn tell(db: &Database, title: &str, artist: Option<&str>, album: Option<&str>, station: Option<&str>) -> Told {
    tell_with(db, title, artist, album, station, &ask_lastfm)
}

fn tell_with(db: &Database, title: &str, artist: Option<&str>, album: Option<&str>, station: Option<&str>, ask: Ask) -> Told {
    let song = match station {
        Some(station) => stream_song(title, station),
        None => filled(Some(title)).map(|title| Song { title, artist: filled(artist), album: filled(album), year: None }),
    };
    let Some(mut song) = song else {
        let speech = if station.is_some() { "The station doesn't say which song this is." } else { "I don't know which song this is." };
        return Told { speech: speech.into(), ..Told::default() };
    };
    // The library's own album and year, for a song that is in it.
    if song.artist.is_some() {
        match db.find_track_by_metadata(&song.title, song.artist.as_deref(), song.album.as_deref()) {
            Ok(Some(t)) => {
                if song.album.is_none() {
                    song.album = filled(t.album_title.as_deref());
                }
                if song.album.is_some() && song.album == filled(t.album_title.as_deref()) {
                    song.year = t.year.filter(|y| *y > 0);
                }
            }
            Ok(None) => {}
            Err(e) => log::error!("narration: finding \"{}\" in the library failed: {e}", song.title),
        }
    }
    let saved = |type_id: &str, key: &str| {
        let rows = db.info_get_values_for_entity(key).unwrap_or_else(|e| {
            log::error!("narration: reading the saved information failed: {e}");
            Vec::new()
        });
        // Only Last.fm fills these two types here, so "Last.fm says" holds.
        rows.into_iter().find(|r| r.1 == type_id && r.3 == "ok").map(|r| r.2)
    };
    let (story, failed) = find_story(&mut song, ask, &saved);
    if let Some(e) = &failed {
        log::error!("narration: asking Last.fm about \"{}\" failed: {e}", song.title);
    }
    script(&song, story.as_ref(), failed.is_some())
}

/// `Narrator.story` (the player plugin): the service's way in, also when the
/// app's core isn't running.
#[cfg(target_os = "android")]
mod entry {
    use jni::objects::{JClass, JObject, JString};
    use jni::EnvUnowned;

    #[unsafe(no_mangle)]
    pub extern "system" fn Java_com_alex_viboplr_player_StoryCore_story<'caller>(
        mut unowned_env: EnvUnowned<'caller>,
        _class: JClass<'caller>,
        context: JObject<'caller>,
        data_dir: JString<'caller>,
        title: JString<'caller>,
        artist: JString<'caller>,
        album: JString<'caller>,
        station: JString<'caller>,
    ) -> JString<'caller> {
        unowned_env
            .with_env(|env| -> Result<_, jni::errors::Error> {
                // As in background.rs. Without it the lookup fails, and says so.
                if let Err(e) = rustls_platform_verifier::android::init_with_env(env, context) {
                    log::error!("narration: certificate checks are unavailable: {e}");
                }
                let dir = data_dir.try_to_string(env)?;
                let title = title.try_to_string(env)?;
                // "" stands for "none": a null string can't be read.
                let artist = artist.try_to_string(env)?;
                let album = album.try_to_string(env)?;
                let station = station.try_to_string(env)?;
                let some = |s: &'_ str| if s.is_empty() { None } else { Some(s.to_string()) };
                let told = match crate::background::db(&dir) {
                    Ok(db) => super::tell(&db, &title, some(&artist).as_deref(), some(&album).as_deref(), some(&station).as_deref()),
                    Err(e) => {
                        log::error!("narration: {e}");
                        super::Told { speech: "I couldn't open Vibo's library.".into(), failed: true, ..Default::default() }
                    }
                };
                JString::from_str(env, serde_json::json!(told).to_string())
            })
            .resolve::<jni::errors::ThrowRuntimeExAndDefault>()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::RefCell;

    fn song(title: &str, artist: &str, album: Option<&str>) -> Song {
        Song { title: title.into(), artist: Some(artist.into()), album: album.map(Into::into), year: None }
    }

    fn nothing_saved(_: &str, _: &str) -> Option<String> {
        None
    }

    /// The webview reads the same titles (`liveRadio.test.ts`), pinned by the
    /// same fixture.
    #[test]
    fn a_station_title_is_read_as_artist_and_song() {
        let cases: Vec<Value> = serde_json::from_str(include_str!("../tests/fixtures/stream-songs.json")).unwrap();
        for c in cases {
            let got = stream_song(c["title"].as_str().unwrap(), c["station"].as_str().unwrap());
            assert_eq!(got.as_ref().map(|s| s.title.as_str()), c["song"].as_str(), "{c}");
            assert_eq!(got.as_ref().and_then(|s| s.artist.as_deref()), c["artist"].as_str(), "{c}");
        }
    }

    #[test]
    fn edition_notes_are_left_out_of_the_lookup() {
        assert_eq!(plain_title("Heroes (2017 Remaster)"), "Heroes");
        assert_eq!(plain_title("Heroes - 2017 Remastered Version"), "Heroes");
        assert_eq!(plain_title("Roads - Live"), "Roads");
        assert_eq!(plain_title("(Don't Fear) The Reaper"), "(Don't Fear) The Reaper");
        assert_eq!(plain_title("Live Forever"), "Live Forever");
    }

    #[test]
    fn lastfm_text_loses_its_link_markup_and_licence() {
        let raw = "\"Roads\" is a song&nbsp;by <b>Portishead</b> &amp; co.[1]\n\nIt is slow. <a href=\"https://www.last.fm/x\">Read more on Last.fm</a>. User-contributed text is available under the Creative Commons By-SA License.";
        assert_eq!(clean_text(raw), "\"Roads\" is a song by Portishead & co. It is slow.");
    }

    #[test]
    fn it_stops_after_three_sentences_and_not_at_abbreviations() {
        let text = "It reached No. 1 on the U.S. Billboard chart. J. Cole sampled it! Dr. Dre did too. A fourth sentence.";
        assert_eq!(opening(text), "It reached No. 1 on the U.S. Billboard chart. J. Cole sampled it! Dr. Dre did too.");
        assert_eq!(opening("He said \"no.\" Then he left."), "He said \"no.\" Then he left.");
        assert_eq!(opening("No full stop"), "No full stop");
    }

    #[test]
    fn a_long_text_is_cut_between_sentences_or_words() {
        let long = format!("Short one. Then {}.", "word ".repeat(200).trim());
        assert_eq!(opening(&long), "Short one.");
        let endless = "λέξη ".repeat(200);
        let cut = opening(endless.trim());
        assert!(cut.ends_with("λέξη…") && cut.chars().count() <= MAX_CHARS + 1, "{cut}");
    }

    #[test]
    fn the_songs_own_story_wins_and_names_the_album() {
        let ask = |m: &str, _: &[(&str, &str)]| {
            assert_eq!(m, "track.getInfo");
            Ok(Some(json!({"track": {"album": {"title": "Dummy"}, "wiki": {"summary": "Short.", "content": "A song about roads."}}})))
        };
        let mut s = song("Roads", "Portishead", None);
        let (story, failed) = find_story(&mut s, &ask, &nothing_saved);
        assert_eq!(failed, None);
        assert_eq!(
            script(&s, story.as_ref(), false),
            Told {
                speech: "This is Roads, by Portishead, from the album Dummy. Last.fm says: A song about roads.".into(),
                brief: Some("This is Roads, by Portishead, from the album Dummy.".into()),
                story: true,
                failed: false,
            }
        );
    }

    #[test]
    fn it_falls_back_from_song_to_album_to_artist() {
        let asked = RefCell::new(Vec::new());
        let ask = |m: &str, p: &[(&str, &str)]| {
            asked.borrow_mut().push(format!("{m} {}", p.last().unwrap().1));
            Ok(match m {
                "track.getInfo" => None,
                "album.getInfo" => Some(json!({"album": {"title": "Heroes"}})),
                _ => Some(json!({"artist": {"bio": {"content": "", "summary": "A singer."}}})),
            })
        };
        let mut s = song("Heroes (2017 Remaster)", "David Bowie", Some("Heroes"));
        let (story, _) = find_story(&mut s, &ask, &nothing_saved);
        assert_eq!(story, Some((About::Artist, "A singer.".into())));
        assert_eq!(
            *asked.borrow(),
            ["track.getInfo Heroes (2017 Remaster)", "track.getInfo Heroes", "album.getInfo Heroes", "artist.getInfo David Bowie"]
        );
    }

    #[test]
    fn offline_it_asks_once_and_uses_what_was_saved() {
        let calls = RefCell::new(0);
        let ask = |_: &str, _: &[(&str, &str)]| {
            *calls.borrow_mut() += 1;
            Err("no route to host".to_string())
        };
        let saved = |t: &str, k: &str| (t == "artist_bio" && k == "artist:Portishead").then(|| json!({"summary": "A band from Bristol."}).to_string());
        let mut s = song("Roads (Live)", "Portishead", Some("Dummy"));
        let (story, failed) = find_story(&mut s, &ask, &saved);
        assert_eq!(*calls.borrow(), 1);
        assert!(failed.is_some());
        assert_eq!(story, Some((About::Artist, "A band from Bristol.".into())));
        let (none, failed) = find_story(&mut s, &ask, &nothing_saved);
        let told = script(&s, none.as_ref(), failed.is_some());
        assert!(told.failed && !told.story && told.speech.ends_with("I couldn't get anything from Last.fm."));
    }

    #[test]
    fn an_unknown_song_is_a_miss_and_a_bad_key_a_failure() {
        assert_eq!(read_answer(json!({"error": 6, "message": "Track not found"})), Ok(None));
        assert_eq!(read_answer(json!({"error": 10, "message": "Invalid API key"})), Err("Last.fm error 10: Invalid API key".into()));
    }

    #[test]
    fn what_cannot_be_looked_up_is_said() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::new(dir.path()).unwrap();
        let unknown = |_: &str, _: &[(&str, &str)]| Ok(None);
        let jingle = tell_with(&db, "", None, None, Some("Groove Salad"), &unknown);
        assert_eq!(jingle.brief, None);
        assert_eq!(jingle.speech, "The station doesn't say which song this is.");
        assert_eq!(
            tell_with(&db, "Dummy", Some("Portishead"), Some("Dummy"), None, &unknown).speech,
            "This is Dummy, by Portishead, from the album of the same name. I found nothing more about it on Last.fm."
        );
        assert_eq!(tell_with(&db, "Intro", None, None, None, &unknown).speech, "This is Intro. I can't look it up without the artist's name.");
    }
}
